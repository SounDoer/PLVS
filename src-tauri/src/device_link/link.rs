//! The device link worker: finds the display by USB identity, opens its port, answers Hello,
//! keeps the connection alive, and relays content and actions.
//!
//! Runs on its own thread, never on the audio callback. Timing follows protocol draft 1:
//! discard input for 300 ms after opening (queued Hellos come from a device instance that the open
//! has usually just reset), send KeepAlive after 200 ms without other traffic, and treat 3 s of
//! silence from the device as a lost connection.

use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serialport::{SerialPort, SerialPortType};

use super::codec::{frame, FrameReader, MAX_FRAME};
use super::message::{self, kind, Outgoing};

/// Espressif's USB Serial/JTAG identity, shared by every ESP32-S3 using native USB. Opening a port
/// resets the board, so the link never opens a port to find out what it is: it selects by USB
/// serial number when one is configured, and otherwise only when exactly one such device exists.
const ESPRESSIF_VID: u16 = 0x303A;
const USB_SERIAL_JTAG_PID: u16 = 0x1001;

const STALE_INPUT: Duration = Duration::from_millis(300);
const KEEP_ALIVE_AFTER: Duration = Duration::from_millis(200);
const DEVICE_TIMEOUT: Duration = Duration::from_secs(3);
const RETRY_AFTER: Duration = Duration::from_secs(1);
const READ_TIMEOUT: Duration = Duration::from_millis(5);
/// What the link sends at most, in bytes a second, all messages together, to a display that does
/// not report it: below what the first board reliably receives (about 250 KiB/s, PLVS-Hardware
/// experiment 04), whose USB receive path drops overflow silently. Without one budget, a history
/// backfill paced on its own plus the heavy panels' frames overflowed it, and the backfill rows lost
/// there left lasting gaps.
const DEFAULT_BYTES_PER_SEC: f64 = 200_000.0;
/// How far the budget may build up while the link is quiet, likewise. Also the least taken from a
/// display: a frame and the backfill's headroom must fit.
const DEFAULT_BURST_BYTES: f64 = 12_000.0;
/// The slowest budget taken from a display; readings alone need about this much.
const MIN_BYTES_PER_SEC: f64 = 20_000.0;
/// Budget a backfill leaves untouched, so the next frame of every panel still fits.
const BACKFILL_HEADROOM_BYTES: f64 = 6_000.0;
/// Between paced messages (History, PanelRows, Parts): the budget's rate for messages this long.
const PACED_MESSAGE_BYTES: f64 = 3_000.0;
/// How often the log records the display's receive and redraw rates.
const STATUS_LOG_EVERY: Duration = Duration::from_secs(5);

/// A Config the display has not reported by then is sent again, a few times: it is sent only when
/// something changes, so one lost frame would leave the display on an old layout.
const CONFIG_RETRY_AFTER: Duration = Duration::from_millis(2500);
const CONFIG_RETRIES: u32 = 3;
const TOO_LARGE: &str = "This layout is too large for the display";

/// The last Config sent on this connection.
struct SentConfig {
  config: Outgoing,
  revision: u64,
  at: Instant,
  retries: u32,
}

pub enum Command {
  Send(Outgoing),
  Stop,
}

/// What the link reports to the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(
  tag = "state",
  rename_all = "camelCase",
  rename_all_fields = "camelCase"
)]
pub enum LinkEvent {
  Searching { reason: String },
  Opened { port: String },
  Connected { port: String, hello: message::Hello },
  Incompatible { hello: message::Hello },
  Disconnected { reason: String },
  DeviceStatus { status: message::DeviceStatus },
  Action { action: message::Action },
}

pub trait Sink: Send + 'static {
  fn emit(&self, event: LinkEvent);
}

struct Port {
  name: String,
}

fn find_port(serial: Option<&str>) -> Result<Port, String> {
  let ports =
    serialport::available_ports().map_err(|e| format!("cannot list serial ports: {e}"))?;
  let candidates: Vec<_> = ports
    .into_iter()
    .filter_map(|p| match p.port_type {
      SerialPortType::UsbPort(usb)
        if usb.vid == ESPRESSIF_VID && usb.pid == USB_SERIAL_JTAG_PID =>
      {
        Some((p.port_name, usb.serial_number))
      }
      _ => None,
    })
    // macOS lists each device as both /dev/tty.* and /dev/cu.*; the call-out device is the one
    // that opens without waiting for carrier detect.
    .filter(|(name, _)| !name.starts_with("/dev/tty."))
    .collect();
  let chosen = match serial {
    Some(wanted) => candidates
      .into_iter()
      .find(|(_, number)| number.as_deref() == Some(wanted))
      .ok_or_else(|| format!("device {wanted} not found"))?,
    None => match candidates.len() {
      0 => return Err("no display connected".into()),
      1 => candidates.into_iter().next().unwrap(),
      n => {
        return Err(format!(
          "{n} possible displays; choose one by serial number"
        ))
      }
    },
  };
  Ok(Port { name: chosen.0 })
}

fn connection_id() -> u64 {
  let mut bytes = [0u8; 4];
  if getrandom::fill(&mut bytes).is_err() {
    // Only uniqueness across reconnects matters; the clock is good enough.
    let nanos = std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH)
      .map(|d| d.subsec_nanos())
      .unwrap_or(1);
    bytes = nanos.to_le_bytes();
  }
  u64::from(u32::from_le_bytes(bytes)).max(1)
}

/// Bytes the link may still send now; may go negative after a message that cannot wait.
struct Budget {
  bytes_per_sec: f64,
  burst: f64,
  left: f64,
  at: Instant,
}

impl Budget {
  /// The budget a Hello reports, or the default.
  fn new(link: Option<[u64; 2]>) -> Self {
    let (rate, burst) = match link {
      Some([rate, burst]) => (
        (rate as f64).max(MIN_BYTES_PER_SEC),
        (burst as f64).max(DEFAULT_BURST_BYTES),
      ),
      None => (DEFAULT_BYTES_PER_SEC, DEFAULT_BURST_BYTES),
    };
    Budget {
      bytes_per_sec: rate,
      burst,
      left: burst,
      at: Instant::now(),
    }
  }

  fn refill(&mut self, now: Instant) -> f64 {
    let earned = now.duration_since(self.at).as_secs_f64() * self.bytes_per_sec;
    self.left = (self.left + earned).min(self.burst);
    self.at = now;
    self.left
  }

  fn pace(&self) -> Duration {
    Duration::from_secs_f64(PACED_MESSAGE_BYTES / self.bytes_per_sec)
  }
}

struct Session {
  port: Box<dyn SerialPort>,
  port_name: String,
  reader: FrameReader,
  conn: Option<u64>,
  seq: u64,
  generation: u64,
  last_sent: Instant,
  last_received: Instant,
  host: String,
  /// The longest message the display joins from Parts; `None` if it cannot.
  max_message: Option<u64>,
  config: Option<SentConfig>,
  /// History message bodies waiting for their turn, with their generation.
  /// Paced messages waiting for their turn (History and PanelRows): generation, type, body.
  history: VecDeque<(u32, u64, ciborium::Value)>,
  /// PanelRows of the past, newest first: (generation, panel, epoch, body). Sent last.
  backfill: VecDeque<(u32, u64, u64, ciborium::Value)>,
  last_history: Instant,
  /// The last DeviceStatus logged, and when: frames are counted since the display booted.
  logged_status: Option<(Instant, message::DeviceStatus)>,
  budget: Budget,
}

enum End {
  Stop,
  PortLost(String),
}

impl Session {
  fn write(&mut self, kind: u64, conn: Option<u64>, body: ciborium::Value) -> Result<(), String> {
    let bytes = frame(&message::encode(kind, self.seq, conn, body));
    self.write_frame(&bytes)
  }

  fn write_frame(&mut self, bytes: &[u8]) -> Result<(), String> {
    self.seq = (self.seq + 1) & 0xFFFF_FFFF;
    self
      .port
      .write_all(bytes)
      .map_err(|e| format!("write failed: {e}"))?;
    self.last_sent = Instant::now();
    self.budget.left -= bytes.len() as f64;
    Ok(())
  }

  /// The budget available now.
  fn refill(&mut self) -> f64 {
    self.budget.refill(Instant::now())
  }

  fn handle(&mut self, bytes: &[u8], sink: &dyn Sink) -> Result<(), String> {
    let Some(envelope) = message::decode(bytes) else {
      return Ok(());
    };
    if envelope.kind == kind::HELLO {
      let hello = message::parse_hello(&envelope.body);
      if hello.protocol != message::PROTOCOL_VERSION {
        self.conn = None;
        self.write(
          kind::INCOMPATIBLE,
          None,
          message::incompatible(hello.protocol),
        )?;
        sink.emit(LinkEvent::Incompatible { hello });
        return Ok(());
      }
      // A Hello while connected means the device restarted: start a new connection.
      log::info!(
        "device link: connected to {} (firmware {}, {} a Hello while connected; frames since boot {:?}, body {:?}, budget {:?})",
        self.port_name,
        hello.firmware,
        if self.conn.is_some() { "after" } else { "not after" },
        hello.frames,
        hello.body,
        hello.link
      );
      let conn = connection_id();
      self.conn = Some(conn);
      self.seq = 0;
      // The frontend sends the history again on `connected`.
      self.history.clear();
      self.backfill.clear();
      self.max_message = hello.max_message;
      self.budget = Budget::new(hello.link);
      self.config = None;
      self.last_received = Instant::now();
      self.write(kind::WELCOME, None, message::welcome(conn, &self.host))?;
      sink.emit(LinkEvent::Connected {
        port: self.port_name.clone(),
        hello,
      });
      return Ok(());
    }
    let Some(conn) = self.conn else {
      return Ok(());
    };
    if envelope.conn != Some(conn) {
      return Ok(()); // From an earlier connection.
    }
    self.last_received = Instant::now();
    match envelope.kind {
      kind::DEVICE_STATUS => {
        let status = message::parse_device_status(&envelope.body);
        self.log_status(&status);
        self.check_config(&status)?;
        sink.emit(LinkEvent::DeviceStatus { status });
      }
      kind::ACTION => {
        if let Some(action) = message::parse_action(&envelope.body) {
          sink.emit(LinkEvent::Action { action });
        }
      }
      _ => {}
    }
    Ok(())
  }

  fn send(&mut self, outgoing: Outgoing) -> Result<(), String> {
    // Content belongs to a connection; before Welcome there is nobody to receive it, and the
    // frontend sends the full Config and State again on `connected`.
    let Some(conn) = self.conn else {
      return Ok(());
    };
    if let Outgoing::State { generation, .. } = &outgoing {
      self.generation = u64::from(*generation);
      // Rows of an earlier generation would only be dropped by the display.
      let current = *generation;
      self.history.retain(|(g, _, _)| *g == current);
      self.backfill.retain(|(g, _, _, _)| *g == current);
    }
    if let Outgoing::History {
      generation,
      start,
      momentary,
      short_term,
    } = &outgoing
    {
      for body in message::history_chunks(*generation, *start, momentary, short_term) {
        self.history.push_back((*generation, kind::HISTORY, body));
      }
      return Ok(());
    }
    if let Outgoing::PanelRows {
      generation,
      panel,
      epoch,
      seqs,
      times,
      row_bytes,
      rows,
      palette,
      backfill,
    } = &outgoing
    {
      if *backfill {
        // A newer epoch of the panel makes its earlier backfill stale.
        self
          .backfill
          .retain(|(_, p, e, _)| *p != *panel || *e == *epoch);
      }
      for body in message::panel_rows_chunks(
        *generation,
        *panel,
        *epoch,
        seqs,
        times,
        *row_bytes,
        rows,
        palette.as_deref(),
      ) {
        if *backfill {
          self.backfill.push_back((*generation, *panel, *epoch, body));
        } else {
          self
            .history
            .push_back((*generation, kind::PANEL_ROWS, body));
        }
      }
      return Ok(());
    }
    if let Outgoing::Config { revision, .. } = &outgoing {
      self.config = Some(SentConfig {
        revision: u64::from(*revision),
        config: outgoing.clone(),
        at: Instant::now(),
        retries: 0,
      });
      return self.send_config(conn, &outgoing);
    }
    let droppable = matches!(outgoing, Outgoing::PanelData { .. });
    let (kind, body) = outgoing.to_message();
    let encoded = message::encode(kind, self.seq, Some(conn), body);
    if encoded.len() + 4 > MAX_FRAME {
      // The display would drop it as damaged.
      log::warn!(
        "device link: message type {kind} of {} bytes exceeds a frame",
        encoded.len()
      );
      return Ok(());
    }
    let bytes = frame(&encoded);
    // A heavy panel's frame is only its latest picture, and the next follows within about 33 ms:
    // skipping one when the budget is spent keeps History and PanelRows, which must arrive, from
    // being crowded out.
    // While rows wait, frames leave them a message's worth, so a backfill is not starved.
    let reserve = if self.history.is_empty() { 0.0 } else { 4096.0 };
    if droppable && self.refill() < bytes.len() as f64 + reserve {
      return Ok(());
    }
    self.write_frame(&bytes)
  }

  /// Sends a Config, in Parts when it is longer than a frame. Nothing else is sent in between, so
  /// the content that follows finds the display on the new layout.
  fn send_config(&mut self, conn: u64, config: &Outgoing) -> Result<(), String> {
    let (kind, body) = config.to_message();
    let encoded = message::encode(kind, self.seq, Some(conn), body);
    if encoded.len() + 4 <= MAX_FRAME {
      return self.write_frame(&frame(&encoded));
    }
    if encoded.len() as u64 > self.max_message.unwrap_or(0) {
      log::warn!(
        "device link: Config of {} bytes exceeds the display",
        encoded.len()
      );
      let (kind, body) = config.without_layout(TOO_LARGE).to_message();
      return self.write(kind, Some(conn), body);
    }
    let id = self.seq;
    for part in message::parts(id, &encoded) {
      let bytes = frame(&message::encode(kind::PART, self.seq, Some(conn), part));
      // At the pace the display receives reliably: it needs all of them.
      while self.refill() < bytes.len() as f64 {
        std::thread::sleep(READ_TIMEOUT);
      }
      self.write_frame(&bytes)?;
      std::thread::sleep(self.budget.pace());
    }
    Ok(())
  }

  /// Sends the last Config again if the display reports another.
  fn check_config(&mut self, status: &message::DeviceStatus) -> Result<(), String> {
    let (Some(conn), Some(shown), Some(sent)) =
      (self.conn, status.config_revision, self.config.as_mut())
    else {
      return Ok(());
    };
    if shown == sent.revision
      || sent.retries >= CONFIG_RETRIES
      || sent.at.elapsed() < CONFIG_RETRY_AFTER
    {
      return Ok(());
    }
    log::warn!(
      "device link: the display shows Config {shown}, not {}; sending it again",
      sent.revision
    );
    sent.retries += 1;
    sent.at = Instant::now();
    let config = sent.config.clone();
    self.send_config(conn, &config)
  }

  /// Logs, every few seconds, how many frames the display took intact and damaged since the last
  /// log and how fast it redraws. Damaged frames mostly mean its USB receive path overflowed.
  fn log_status(&mut self, status: &message::DeviceStatus) {
    let due = self
      .logged_status
      .as_ref()
      .is_none_or(|(at, _)| at.elapsed() >= STATUS_LOG_EVERY);
    if !due {
      return;
    }
    if let Some((at, previous)) = &self.logged_status {
      let secs = at.elapsed().as_secs_f64().max(0.001);
      let ok = status.frames_ok.saturating_sub(previous.frames_ok);
      let bad = status.frames_bad.saturating_sub(previous.frames_bad);
      log::info!(
        "device link: display took {:.0} frames/s intact, {bad} damaged in {secs:.0} s; redraws {:.0} fps",
        ok as f64 / secs,
        status.render_fps
      );
    }
    self.logged_status = Some((Instant::now(), status.clone()));
  }

  /// Sends the next waiting History message once the pace allows.
  fn send_history(&mut self) -> Result<(), String> {
    let Some(conn) = self.conn else {
      return Ok(());
    };
    if self.last_history.elapsed() < self.budget.pace() {
      return Ok(());
    }
    // Waits for the budget rather than overflowing the display: these rows are sent once.
    if !self.history.is_empty() {
      if self.refill() < 4096.0 {
        return Ok(());
      }
      if let Some((_, message_kind, body)) = self.history.pop_front() {
        self.write(message_kind, Some(conn), body)?;
        self.last_history = Instant::now();
      }
      return Ok(());
    }
    // A backfill only takes budget beyond what new rows and every panel's next frame need.
    if self.backfill.is_empty() || self.refill() < 4096.0 + BACKFILL_HEADROOM_BYTES {
      return Ok(());
    }
    if let Some((_, _, _, body)) = self.backfill.pop_front() {
      self.write(kind::PANEL_ROWS, Some(conn), body)?;
      self.last_history = Instant::now();
    }
    Ok(())
  }

  fn run(&mut self, commands: &Receiver<Command>, sink: &dyn Sink) -> End {
    let mut buffer = [0u8; 4096];
    loop {
      match self.port.read(&mut buffer) {
        Ok(0) => {}
        Ok(n) => {
          for message in self.reader.feed(&buffer[..n]) {
            if let Err(error) = self.handle(&message, sink) {
              return End::PortLost(error);
            }
          }
        }
        Err(e) if e.kind() == ErrorKind::TimedOut || e.kind() == ErrorKind::Interrupted => {}
        Err(e) => return End::PortLost(format!("read failed: {e}")),
      }
      loop {
        match commands.try_recv() {
          Ok(Command::Send(outgoing)) => {
            if let Err(error) = self.send(outgoing) {
              return End::PortLost(error);
            }
          }
          Ok(Command::Stop) | Err(std::sync::mpsc::TryRecvError::Disconnected) => return End::Stop,
          Err(std::sync::mpsc::TryRecvError::Empty) => break,
        }
      }
      if let Err(error) = self.send_history() {
        return End::PortLost(error);
      }
      if let Some(conn) = self.conn {
        if self.last_received.elapsed() > DEVICE_TIMEOUT {
          log::info!("device link: no message from the display for {DEVICE_TIMEOUT:?}");
          self.conn = None;
          sink.emit(LinkEvent::Disconnected {
            reason: "the display stopped responding".into(),
          });
        } else if self.last_sent.elapsed() >= KEEP_ALIVE_AFTER {
          if let Err(error) = self.write(
            kind::KEEP_ALIVE,
            Some(conn),
            message::keep_alive(self.generation),
          ) {
            return End::PortLost(error);
          }
        }
      }
    }
  }
}

/// Waits `duration` while still honouring Stop; content arriving meanwhile is dropped.
fn wait(commands: &Receiver<Command>, duration: Duration) -> bool {
  let deadline = Instant::now() + duration;
  loop {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
      return true;
    }
    match commands.recv_timeout(left) {
      Ok(Command::Send(_)) => {}
      Ok(Command::Stop) | Err(RecvTimeoutError::Disconnected) => return false,
      Err(RecvTimeoutError::Timeout) => return true,
    }
  }
}

pub fn run(serial: Option<String>, host: String, commands: Receiver<Command>, sink: Box<dyn Sink>) {
  loop {
    let port = match find_port(serial.as_deref()) {
      Ok(port) => port,
      Err(reason) => {
        sink.emit(LinkEvent::Searching { reason });
        if !wait(&commands, RETRY_AFTER) {
          return;
        }
        continue;
      }
    };
    let opened = serialport::new(&port.name, 115_200)
      .timeout(READ_TIMEOUT)
      // DTR low with RTS high holds the ESP32-S3 in reset; keep both low.
      .dtr_on_open(false)
      .open();
    let mut handle = match opened {
      Ok(handle) => handle,
      Err(e) => {
        sink.emit(LinkEvent::Searching {
          reason: format!("cannot open {}: {e}", port.name),
        });
        if !wait(&commands, RETRY_AFTER) {
          return;
        }
        continue;
      }
    };
    let _ = handle.write_request_to_send(false);
    sink.emit(LinkEvent::Opened {
      port: port.name.clone(),
    });
    if !wait(&commands, STALE_INPUT) {
      return;
    }
    let _ = handle.clear(serialport::ClearBuffer::Input);
    let mut session = Session {
      port: handle,
      port_name: port.name,
      reader: FrameReader::default(),
      conn: None,
      seq: 0,
      generation: 0,
      last_sent: Instant::now(),
      last_received: Instant::now(),
      host: host.clone(),
      max_message: None,
      config: None,
      history: VecDeque::new(),
      backfill: VecDeque::new(),
      last_history: Instant::now(),
      logged_status: None,
      budget: Budget::new(None),
    };
    match session.run(&commands, sink.as_ref()) {
      End::Stop => return,
      End::PortLost(reason) => {
        log::info!("device link: port lost: {reason}");
        sink.emit(LinkEvent::Disconnected { reason });
        if !wait(&commands, RETRY_AFTER) {
          return;
        }
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_budget_follows_what_the_display_reports() {
    let start = Instant::now();
    let after = |budget: &mut Budget, ms| {
      budget.at = start;
      budget.left = 0.0;
      budget.refill(start + Duration::from_millis(ms))
    };
    let mut default = Budget::new(None);
    assert_eq!(after(&mut default, 10), 2_000.0);
    assert_eq!(after(&mut default, 10_000), DEFAULT_BURST_BYTES);
    assert_eq!(default.pace(), Duration::from_millis(15));

    let mut fast = Budget::new(Some([800_000, 50_000]));
    assert_eq!(after(&mut fast, 10), 8_000.0);
    assert_eq!(after(&mut fast, 10_000), 50_000.0);

    // A useless report must not stop the link: a frame always fits the burst.
    let mut none = Budget::new(Some([0, 0]));
    assert!(after(&mut none, 10_000) >= 4096.0 + BACKFILL_HEADROOM_BYTES);
  }
}

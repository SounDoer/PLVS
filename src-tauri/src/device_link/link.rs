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

use super::codec::{frame, FrameReader};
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
/// Between History messages: about 210 KiB/s, below what the display reliably receives
/// (PLVS-Hardware experiment 04). Its USB receive path drops overflow silently.
const HISTORY_PACE: Duration = Duration::from_millis(15);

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
  /// History message bodies waiting for their turn, with their generation.
  history: VecDeque<(u32, ciborium::Value)>,
  last_history: Instant,
}

enum End {
  Stop,
  PortLost(String),
}

impl Session {
  fn write(&mut self, kind: u64, conn: Option<u64>, body: ciborium::Value) -> Result<(), String> {
    let bytes = frame(&message::encode(kind, self.seq, conn, body));
    self.seq = (self.seq + 1) & 0xFFFF_FFFF;
    self
      .port
      .write_all(&bytes)
      .map_err(|e| format!("write failed: {e}"))?;
    self.last_sent = Instant::now();
    Ok(())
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
      let conn = connection_id();
      self.conn = Some(conn);
      self.seq = 0;
      // The frontend sends the history again on `connected`.
      self.history.clear();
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
      kind::DEVICE_STATUS => sink.emit(LinkEvent::DeviceStatus {
        status: message::parse_device_status(&envelope.body),
      }),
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
      self.history.retain(|(g, _)| *g == current);
    }
    if let Outgoing::History {
      generation,
      start,
      momentary,
      short_term,
    } = &outgoing
    {
      for body in message::history_chunks(*generation, *start, momentary, short_term) {
        self.history.push_back((*generation, body));
      }
      return Ok(());
    }
    let (kind, body) = outgoing.to_message();
    self.write(kind, Some(conn), body)
  }

  /// Sends the next waiting History message once the pace allows.
  fn send_history(&mut self) -> Result<(), String> {
    let Some(conn) = self.conn else {
      return Ok(());
    };
    if self.history.is_empty() || self.last_history.elapsed() < HISTORY_PACE {
      return Ok(());
    }
    if let Some((_, body)) = self.history.pop_front() {
      self.write(kind::HISTORY, Some(conn), body)?;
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
      history: VecDeque::new(),
      last_history: Instant::now(),
    };
    match session.run(&commands, sink.as_ref()) {
      End::Stop => return,
      End::PortLost(reason) => {
        sink.emit(LinkEvent::Disconnected { reason });
        if !wait(&commands, RETRY_AFTER) {
          return;
        }
      }
    }
  }
}

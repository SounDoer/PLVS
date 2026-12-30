//! The Hardware Display worker: finds the display by USB identity, opens its port, answers Hello,
//! keeps the connection alive, and relays content and actions.
//!
//! Runs on its own thread, never on the audio callback. Timing follows protocol draft 1:
//! discard input for 300 ms after opening (queued Hellos come from a device instance that the open
//! has usually just reset), send KeepAlive after 200 ms without other traffic, and treat 3 s of
//! silence from the device as a lost connection.

use std::collections::{BTreeMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::json;
use serialport::SerialPortType;

use super::codec::{frame, FrameReader, MAX_FRAME};
use super::message::{self, kind, Outgoing};
use super::record::Recorder;
use super::{GUITION_10, GUITION_7};

// The TinyUSB CDC identity is shared with unrelated hardware. Only a matching USB product
// descriptor permits a port to be opened. Never probe a generic CDC or Serial/JTAG port.
const ESPRESSIF_VID: u16 = 0x303A;
const USB_TINYUSB_CDC_PID: u16 = 0x4001;
const P4_PRODUCTS: &[(&str, &str)] = &[
  ("Guition ESP32-P4 7\"", GUITION_7),
  ("Guition ESP32-P4 10.1\"", GUITION_10),
];

fn usb_model(vid: u16, pid: u16, product: Option<&str>) -> Option<&'static str> {
  if vid != ESPRESSIF_VID || pid != USB_TINYUSB_CDC_PID {
    return None;
  }
  P4_PRODUCTS
    .iter()
    .find_map(|&(name, model)| (Some(name) == product).then_some(model))
}

fn candidate_usb_product(usb: &serialport::UsbPortInfo) -> Option<&str> {
  // Windows serialport reports the COM friendly name, so verify the USB product on the parent.
  #[cfg(target_os = "windows")]
  if usb.vid == ESPRESSIF_VID && usb.pid == USB_TINYUSB_CDC_PID {
    return usb
      .serial_number
      .as_deref()
      .and_then(windows_p4_usb_product);
  }
  usb.product.as_deref()
}

#[cfg(target_os = "windows")]
fn windows_p4_usb_product(serial: &str) -> Option<&'static str> {
  use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_DevNode_PropertyW, CM_Locate_DevNodeW, CM_LOCATE_DEVNODE_NORMAL, CR_SUCCESS,
  };
  use windows_sys::Win32::Devices::Properties::{
    DEVPKEY_Device_BusReportedDeviceDesc, DEVPROP_TYPE_STRING,
  };

  // serialport returns the parent USB instance's serial for composite devices. Locate that
  // instance rather than the CDC interface, whose bus description can describe the function.
  let instance: Vec<u16> =
    format!(r"USB\VID_{ESPRESSIF_VID:04X}&PID_{USB_TINYUSB_CDC_PID:04X}\{serial}")
      .encode_utf16()
      .chain([0])
      .collect();
  let mut node = 0;
  let mut property_type = 0;
  let mut value = [0u16; 256];
  let mut bytes = std::mem::size_of_val(&value) as u32;
  // SAFETY: instance is NUL-terminated. The property call receives an initialized output buffer
  // and its size in bytes. Both calls borrow their arguments only for the duration of the call.
  let found = unsafe {
    CM_Locate_DevNodeW(&mut node, instance.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) == CR_SUCCESS
      && CM_Get_DevNode_PropertyW(
        node,
        &DEVPKEY_Device_BusReportedDeviceDesc,
        &mut property_type,
        value.as_mut_ptr().cast(),
        &mut bytes,
        0,
      ) == CR_SUCCESS
  };
  if !found || property_type != DEVPROP_TYPE_STRING {
    return None;
  }
  let units = value.split(|unit| *unit == 0).next()?;
  P4_PRODUCTS.iter().find_map(|&(name, _)| {
    units
      .iter()
      .copied()
      .eq(name.encode_utf16())
      .then_some(name)
  })
}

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
/// Headroom that backfill and off-cadence frames leave for the regular panel updates.
const PANEL_FRAME_HEADROOM_BYTES: f64 = 6_000.0;
/// Between the Parts of a Config and between Polar Sample messages: the budget's rate for
/// messages this long.
const PACED_MESSAGE_BYTES: f64 = 3_000.0;
/// Budget a paced message waits for: the longest row message still fits.
const PACED_RESERVE_BYTES: f64 = 4_096.0;
/// The longest a row may wait. Beyond it the panels produce rows faster than the display takes
/// them: their queued rows are dropped and the frontend sends their window again, so the display
/// falls behind by at most about this much instead of by minutes.
const MAX_ROW_LAG: Duration = Duration::from_secs(1);
/// Hellos this soon after a Welcome were sent before it: after a pause of PLVS's they arrive
/// together, one for every 500 ms of it, and each answered would start the connection over.
const WELCOME_COVERS: Duration = Duration::from_millis(400);
/// A round of the link this slow is logged by itself: the display gives PLVS up after 1 s.
const STALL: Duration = Duration::from_millis(500);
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
  Send(u64, Outgoing),
  Screenshot {
    connection_id: u64,
    deadline: Instant,
    result: Sender<Result<super::DisplayFrame, String>>,
  },
  ScreenPower {
    connection_id: u64,
    on: bool,
  },
  Firmware {
    connection_id: u64,
    operation: u64,
    body: ciborium::Value,
    result: Sender<Result<u64, String>>,
  },
  ResumeAfterFirmware {
    connection_id: u64,
  },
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
  Searching {
    code: SearchCode,
    reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    replacement: Option<Replacement>,
  },
  Opened {
    port: String,
  },
  Connected {
    port: String,
    connection_id: u64,
    hello: message::Hello,
    trial_id: Option<String>,
  },
  /// `update` names the side to update: `"device"` (its firmware) or `"host"` (PLVS).
  Incompatible {
    #[serde(skip_serializing_if = "Option::is_none")]
    connection_id: Option<u64>,
    hello: message::Hello,
    update: &'static str,
  },
  Disconnected {
    reason: String,
  },
  DeviceStatus {
    connection_id: u64,
    status: message::DeviceStatus,
  },
  StatsScroll {
    connection_id: u64,
    revision: u32,
    panel: u32,
    progress: u32,
    serial: u32,
  },
  Action {
    connection_id: u64,
    action: message::Action,
  },
  /// Rows of these panels were dropped because they fell behind; their streams start again.
  RowsDropped {
    connection_id: u64,
    panels: Vec<u64>,
  },
}

/// A paced message waiting for its turn: History, or PanelRows of one panel's epoch.
struct Paced {
  generation: u32,
  kind: u64,
  /// The panel and epoch of PanelRows.
  rows: Option<(u64, u64)>,
  queued: Instant,
  body: ciborium::Value,
}

#[derive(PartialEq, Eq)]
enum TrialPhase {
  Pending { deadline: Option<Instant> },
  Adopted,
  Failed,
}

/// One explicit enable. The worker and the persistence command serialize failure and adoption:
/// a lost unadopted port is terminal, and a committed adoption can use normal reconnects.
pub(super) struct Trial {
  pub(super) id: String,
  phase: Mutex<TrialPhase>,
}

impl Trial {
  pub(super) fn new(id: String) -> Self {
    Self {
      id,
      phase: Mutex::new(TrialPhase::Pending { deadline: None }),
    }
  }

  fn pending(&self) -> bool {
    self
      .phase
      .lock()
      .is_ok_and(|phase| matches!(*phase, TrialPhase::Pending { .. }))
  }

  fn publish_hello(
    &self,
    now: Instant,
    publish: impl FnOnce(Option<String>),
  ) -> Result<(), String> {
    let mut phase = self.phase.lock().map_err(|error| error.to_string())?;
    let id = match &mut *phase {
      TrialPhase::Pending { deadline } => {
        deadline.get_or_insert(now + DEVICE_TIMEOUT);
        Some(self.id.clone())
      }
      TrialPhase::Adopted => None,
      TrialPhase::Failed => return Err("The Hardware Display trial ended.".into()),
    };
    // Publishing and adoption take the trial lock in the same order. A second Hello cannot
    // overwrite the confirmed session with an earlier pending marker.
    publish(id);
    Ok(())
  }

  fn accepts_actions(&self) -> bool {
    // A touch received while adoption holds the lock belongs to the pending session. Drop it
    // immediately so a successful save cannot authorize a command that was already waiting.
    self
      .phase
      .try_lock()
      .is_ok_and(|phase| *phase == TrialPhase::Adopted)
  }

  fn expire(&self, now: Instant) -> bool {
    let Ok(mut phase) = self.phase.lock() else {
      return true;
    };
    if matches!(*phase, TrialPhase::Pending { deadline: Some(deadline) } if now >= deadline) {
      *phase = TrialPhase::Failed;
    }
    *phase == TrialPhase::Failed
  }

  pub(super) fn adopt(
    &self,
    save: impl FnOnce(Instant) -> Result<bool, String>,
  ) -> Result<bool, String> {
    let mut phase = self.phase.lock().map_err(|error| error.to_string())?;
    let TrialPhase::Pending {
      deadline: Some(deadline),
    } = *phase
    else {
      return Ok(false);
    };
    if Instant::now() >= deadline {
      *phase = TrialPhase::Failed;
      return Ok(false);
    }
    if !save(deadline)? {
      return Ok(false);
    }
    *phase = TrialPhase::Adopted;
    Ok(true)
  }

  /// Returns whether the worker may reopen the port after this failure.
  fn allow_retry(&self) -> bool {
    let Ok(mut phase) = self.phase.lock() else {
      return false;
    };
    if *phase == TrialPhase::Adopted {
      return true;
    }
    *phase = TrialPhase::Failed;
    false
  }
}

pub trait Sink: Send + 'static {
  fn emit(&self, event: LinkEvent);
}

/// Why the link is still looking for its display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchCode {
  /// No possible display is plugged in.
  NoDisplay,
  /// The chosen display is not plugged in.
  NotFound,
  /// A selectable USB candidate is present, but none has been chosen.
  ChooseDisplay,
  /// Another process holds the port: another PLVS window, or another app.
  InUse,
  OpenFailed,
  ListFailed,
}

#[derive(PartialEq, Eq)]
pub(super) struct Port {
  name: String,
  pub(super) serial: String,
  model: &'static str,
}

/// A supported USB product listed without opening its port.
/// `id` is its USB serial number, the display's `deviceId`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Candidate {
  pub id: Option<String>,
  pub port: String,
  pub model: &'static str,
}

pub fn candidates() -> Result<Vec<Candidate>, String> {
  let ports =
    serialport::available_ports().map_err(|e| format!("cannot list serial ports: {e}"))?;
  Ok(
    ports
      .into_iter()
      .filter_map(|p| match p.port_type {
        SerialPortType::UsbPort(usb) => {
          let model = usb_model(usb.vid, usb.pid, candidate_usb_product(&usb))?;
          Some(Candidate {
            id: usb.serial_number,
            port: p.port_name,
            model,
          })
        }
        _ => None,
      })
      // macOS lists each device as both /dev/tty.* and /dev/cu.*; the call-out device is the one
      // that opens without waiting for carrier detect.
      .filter(|c| !c.port.starts_with("/dev/tty."))
      .collect(),
  )
}

/// Resolves an explicitly requested trial against one snapshot of the USB ports. A serial-less
/// device or a second candidate makes the selection ambiguous, even if their IDs match.
pub(super) fn sole_trial_port() -> Result<Option<Port>, String> {
  Ok(sole_candidate(candidates()?))
}

fn sole_candidate(candidates: Vec<Candidate>) -> Option<Port> {
  let [candidate] = candidates.as_slice() else {
    return None;
  };
  let serial = candidate.id.as_ref().filter(|id| !id.trim().is_empty())?;
  Some(Port {
    name: candidate.port.clone(),
    serial: serial.clone(),
    model: candidate.model,
  })
}

/// Finds the chosen serial without opening ports to identify them.
fn choose(candidates: Vec<Candidate>, serial: Option<&str>) -> Result<Port, (SearchCode, String)> {
  let Some(serial) = serial.filter(|id| !id.trim().is_empty()) else {
    return Err(if candidates.is_empty() {
      (SearchCode::NoDisplay, "no display connected".into())
    } else if candidates.iter().any(|candidate| {
      candidate
        .id
        .as_ref()
        .is_some_and(|id| !id.trim().is_empty())
    }) {
      (
        SearchCode::ChooseDisplay,
        "choose a display in Settings".into(),
      )
    } else {
      (
        SearchCode::OpenFailed,
        "the USB devices did not report a serial number".into(),
      )
    });
  };
  let mut matching = candidates
    .into_iter()
    .filter(|candidate| candidate.id.as_deref() == Some(serial));
  let chosen = matching
    .next()
    .ok_or_else(|| (SearchCode::NotFound, "Selected display not found.".into()))?;
  if matching.next().is_some() {
    return Err((
      SearchCode::OpenFailed,
      "Multiple displays reported the same USB serial number.".into(),
    ));
  }
  Ok(Port {
    name: chosen.port,
    serial: serial.into(),
    model: chosen.model,
  })
}

/// A hint for the Workbench that owns the selection. The worker still opens only its
/// selected serial. Only the Workbench knows which other displays have saved routes.
#[derive(Debug, Clone, Serialize)]
pub struct Replacement {
  missing: String,
  candidate: String,
}

#[derive(Default)]
struct ReplacementWatch {
  pending: Option<(String, Instant)>,
}

impl ReplacementWatch {
  fn observe(
    &mut self,
    selected: Option<&str>,
    ports: &[Candidate],
    now: Instant,
  ) -> Option<Replacement> {
    let previous = self.pending.take();
    let missing = selected?;
    let [only] = ports else { return None };
    let candidate = only.id.as_deref()?;
    if missing.trim().is_empty() || candidate.trim().is_empty() || candidate == missing {
      return None;
    }
    let since = match previous {
      Some((id, since)) if id == candidate => since,
      _ => now,
    };
    self.pending = Some((candidate.to_owned(), since));
    (now.duration_since(since) >= Duration::from_secs(2)).then(|| Replacement {
      missing: missing.to_owned(),
      candidate: candidate.to_owned(),
    })
  }
}

/// Serializes cancellation with claiming the port. Enumeration stays outside the lock so it
/// cannot hold up a stop. A cancelled worker can no longer open a port it found earlier.
#[derive(Default)]
pub(super) struct PortOpening {
  cancelled: Mutex<bool>,
}

impl PortOpening {
  pub(super) fn cancel(&self) {
    if let Ok(mut cancelled) = self.cancelled.lock() {
      *cancelled = true;
    }
  }

  /// Cancel pending discovery without waiting for an OS open already in progress.
  pub(super) fn cancel_on_exit(&self) {
    if let Ok(mut cancelled) = self.cancelled.try_lock() {
      *cancelled = true;
    }
  }

  pub(super) fn is_cancelled(&self) -> bool {
    self.cancelled.lock().map_or(true, |cancelled| *cancelled)
  }

  pub(super) fn claim<T>(&self, open: impl FnOnce() -> T) -> Option<T> {
    let cancelled = self.cancelled.lock().ok()?;
    if *cancelled {
      return None;
    }
    Some(open())
  }
}

fn open_port(name: &str) -> serialport::Result<Box<dyn serialport::SerialPort>> {
  let settings = serialport::new(name, 115_200).timeout(READ_TIMEOUT);
  #[cfg(not(target_os = "windows"))]
  {
    settings.open()
  }

  #[cfg(target_os = "windows")]
  {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Devices::Communication::{
      GetCommTimeouts, SetCommTimeouts, COMMTIMEOUTS,
    };

    let port = settings.open_native()?;
    let handle = port.as_raw_handle();
    let mut timeouts = COMMTIMEOUTS::default();
    // SAFETY: port owns the live handle and timeouts is writable for the duration of this call.
    if unsafe { GetCommTimeouts(handle, &mut timeouts) } == 0 {
      return Err(std::io::Error::last_os_error().into());
    }
    // serialport sets both deadlines to READ_TIMEOUT on Windows. Keep reads responsive while
    // giving USB writes more time to complete during continuous Live traffic.
    timeouts.WriteTotalTimeoutConstant = 50;
    // SAFETY: port still owns the handle and timeouts remains valid throughout this call.
    if unsafe { SetCommTimeouts(handle, &timeouts) } == 0 {
      return Err(std::io::Error::last_os_error().into());
    }
    Ok(Box::new(port))
  }
}

/// Why a listed port did not open. The port is opened exclusively; serialport reports a port held
/// by another process (EBUSY on macOS and Linux, access denied on Windows) as `NoDevice`, which
/// for a port listed a moment ago means it is in use.
fn open_failure(error: &serialport::Error) -> SearchCode {
  if error.kind() == serialport::ErrorKind::NoDevice {
    SearchCode::InUse
  } else {
    SearchCode::OpenFailed
  }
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

/// The open port: a serial port, or a stand-in in tests.
trait Wire: Read + Write + Send {}
impl<T: Read + Write + Send> Wire for T {}

/// Ordering information for one Polar Sample stream. Layout tokens and epochs are host-only.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct PolarStreamKey {
  layout: u32,
  generation: u32,
  epoch: u32,
}

/// Bounded per slot. Keep the reset and most recent rows so a Config retry can replay them.
struct PolarStream {
  key: PolarStreamKey,
  reset: Option<ciborium::Value>,
  latest: Option<(f64, ciborium::Value)>,
  // Protect the rest of a long trail from live coalescing during reset.
  tail: Option<ciborium::Value>,
  tail_waiting: bool,
  reset_copies_sent: u8,
  latest_waiting: bool,
}

impl PolarStream {
  fn new(key: PolarStreamKey) -> Self {
    Self {
      key,
      reset: None,
      latest: None,
      tail: None,
      tail_waiting: false,
      reset_copies_sent: 0,
      latest_waiting: false,
    }
  }

  /// The firmware clears on every reset. Send two identical copies before releasing any
  /// following rows, so either copy can be lost without a later reset erasing fresh rows.
  fn reset_complete(&self) -> bool {
    self.reset_copies_sent == 2
  }

  fn pending(&self) -> bool {
    if self.reset_complete() {
      self.tail_waiting || self.latest_waiting
    } else {
      self.reset.is_some()
    }
  }

  fn next(&mut self) -> Option<ciborium::Value> {
    if !self.reset_complete() {
      let reset = self.reset.clone()?;
      self.reset_copies_sent += 1;
      return Some(reset);
    }
    if self.tail_waiting {
      self.tail_waiting = false;
      return self.tail.clone();
    }
    self.latest_waiting = false;
    self.latest.as_ref().map(|(_, body)| body.clone())
  }

  fn replay(&mut self) {
    self.reset_copies_sent = 0;
    self.tail_waiting = self.tail.is_some();
    self.latest_waiting = self.latest.is_some();
  }
}

struct Screenshot {
  format: super::ScreenshotFormat,
  request: u64,
  deadline: Instant,
  bytes: Vec<u8>,
  result: Sender<Result<super::DisplayFrame, String>>,
}

/// State precedes the rows for its generation. Once a display has discarded
/// part of that prefix, replaying State alone cannot restore the missing rows.
#[derive(Default)]
struct GenerationCheck {
  stale: Option<u64>,
  mismatch: Option<u32>,
  confirmed: Option<u32>,
  discarded: Option<u32>,
}

impl GenerationCheck {
  fn needs_baseline(&mut self, shown: Option<u32>, status: &message::DeviceStatus) -> bool {
    let previous = self.stale.replace(status.stale_measures);
    let rejected = previous.is_some_and(|last| status.stale_measures > last);
    // A later State can repair the header before the second report. It cannot
    // bring back rows discarded before the first acknowledgement of this generation.
    if let (Some(expected), Some(actual)) = (shown, status.generation) {
      if rejected && self.confirmed != shown {
        self.discarded = shown;
      }
      if actual == expected {
        self.confirmed = shown;
        if self.discarded == shown {
          return true;
        }
      }
    }
    let wrong = shown.filter(|expected| match status.generation {
      Some(actual) => actual != *expected,
      // Legacy devices count rejected content since boot, across connections.
      None => rejected,
    });
    // A report in flight can predate the State. Require two reports for the same generation.
    let persistent = wrong.is_some() && self.mismatch == wrong;
    self.mismatch = wrong;
    persistent
  }
}

struct Session {
  screenshot: Option<Screenshot>,
  screenshot_format: Option<super::ScreenshotFormat>,
  port: Box<dyn Wire>,
  display: Port,
  handshake_deadline: Option<Instant>,
  trial: Option<Arc<Trial>>,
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
  /// Paced messages waiting for their turn (History and PanelRows), oldest first.
  history: VecDeque<Paced>,
  /// For each panel whose rows were dropped, the newest epoch dropped: rows of that epoch or an
  /// earlier one still on their way are dropped too, until the frontend starts a newer one.
  stale_rows: BTreeMap<u64, u64>,
  /// A delayed IPC call must not displace a newer stream already admitted for this slot.
  latest_row_epoch: BTreeMap<u64, u64>,
  /// When the last Polar Sample message went: its two reset copies stay a pace apart, so one
  /// burst lost on the USB path cannot take both.
  last_polar: Instant,
  polar_streams: BTreeMap<u64, PolarStream>,
  /// PanelRows of the past, newest first: (generation, panel, epoch, body). Sent last.
  backfill: VecDeque<(u32, u64, u64, ciborium::Value)>,
  /// The last DeviceStatus logged, and when: frames are counted since the display booted.
  logged_status: Option<(Instant, message::DeviceStatus)>,
  budget: Budget,
  /// The generation of the last State sent on this connection. The display drops content of any
  /// other, and the frontend's messages can overtake one another on their way here: content waits
  /// for its State (rows) or is dropped (frames, which the next replaces).
  shown: Option<u32>,
  generation_check: GenerationCheck,
  // The display permits only one outstanding request on this ordered link.
  last_action: Option<u64>,
  welcomed: Option<Instant>,
  bytes_sent: u64,
  /// The slowest round since the last status log, and where its time went.
  slowest: (Duration, &'static str),
  recorder: Recorder,
  firmware_pending: Option<(u64, Sender<Result<u64, String>>)>,
  record_performance: bool,
  firmware_supported: bool,
  firmware_paused: bool,
  firmware_reconnect: bool,
}

enum End {
  Stop,
  PortLost(String),
  TrialFailed(String),
}

impl Session {
  fn new(port: Box<dyn Wire>, display: Port, host: String, recorder: Recorder) -> Self {
    Session {
      screenshot: None,
      screenshot_format: None,
      port,
      display,
      handshake_deadline: Some(Instant::now() + DEVICE_TIMEOUT),
      trial: None,
      reader: FrameReader::default(),
      conn: None,
      seq: 0,
      generation: 0,
      last_sent: Instant::now(),
      last_received: Instant::now(),
      host,
      max_message: None,
      config: None,
      history: VecDeque::new(),
      stale_rows: BTreeMap::new(),
      latest_row_epoch: BTreeMap::new(),
      last_polar: Instant::now(),
      polar_streams: BTreeMap::new(),
      backfill: VecDeque::new(),
      logged_status: None,
      budget: Budget::new(None),
      shown: None,
      generation_check: GenerationCheck::default(),
      last_action: None,
      welcomed: None,
      bytes_sent: 0,
      slowest: (Duration::ZERO, "nothing"),
      recorder,
      firmware_pending: None,
      record_performance: false,
      firmware_supported: false,
      firmware_paused: false,
      firmware_reconnect: false,
    }
  }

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
    self.bytes_sent += bytes.len() as u64;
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
      if hello.protocol == message::PROTOCOL_VERSION && hello.device_id.trim().is_empty() {
        return Err("the Hardware Display did not provide its USB serial number".into());
      }
      if !hello.device_id.trim().is_empty() && self.display.serial != hello.device_id {
        return Err("the USB port answered with a different Hardware Display".into());
      }
      let pending_trial = self.trial.as_ref().filter(|trial| trial.pending());
      if pending_trial.is_some()
        && (hello.protocol != message::PROTOCOL_VERSION
          || semver::Version::parse(&hello.firmware).is_err())
      {
        return Err(
          "The USB device did not identify itself as a compatible Hardware Display.".into(),
        );
      }
      if hello.protocol != message::PROTOCOL_VERSION {
        // A protocol mismatch never grants display control. Negotiate only the versioned
        // update transport, and only after independently binding the USB and Hello identities.
        let connection_id = (hello.firmware_protocol == Some(1)
          && hello.firmware_chunk_bytes.is_some()
          && hello.device_id == self.display.serial
          && hello.model == self.display.model
          && semver::Version::parse(&hello.firmware).is_ok())
        .then(connection_id);
        self.conn = connection_id;
        self.record_performance = false;
        self.firmware_supported = connection_id.is_some();
        self.screenshot = None;
        self.screenshot_format = None;
        self.welcomed = None;
        self.firmware_pending = None;
        self.firmware_paused = true;
        self.firmware_reconnect = false;
        self.last_received = Instant::now();
        self.handshake_deadline = connection_id
          .is_none()
          .then(|| Instant::now() + DEVICE_TIMEOUT);
        self.write(
          kind::INCOMPATIBLE,
          connection_id,
          message::incompatible(hello.protocol, connection_id.is_some()),
        )?;
        let update = message::side_to_update(hello.protocol);
        sink.emit(LinkEvent::Incompatible {
          hello,
          update,
          connection_id,
        });
        return Ok(());
      }
      if hello.model != self.display.model {
        return Err("The Hardware Display model does not match its USB product.".into());
      }
      self.handshake_deadline = None;
      if self.conn.is_some()
        && self
          .welcomed
          .is_some_and(|at| at.elapsed() < WELCOME_COVERS)
      {
        return Ok(());
      }
      // A Hello while connected means the display restarted or gave PLVS up: start a new connection.
      let again = self.conn.is_some() || self.welcomed.is_some();
      log::info!(
        "Hardware Display: connected (boot reason {}, frames since boot {:?})",
        hello.boot_reason(),
        hello.frames
      );
      let conn = connection_id();
      self.conn = Some(conn);
      self.logged_status = None;
      self.record_performance = self.recorder.enabled()
        && hello.firmware_build == Some(plvs_firmware_verifier::FirmwareBuild::Performance);
      self.firmware_supported = hello.firmware_chunk_bytes.is_some();
      self.seq = 0;
      self.screenshot = None;
      self.screenshot_format = hello.screenshot_format;
      self.firmware_pending = None;
      self.firmware_paused = false;
      self.firmware_reconnect = false;
      // The frontend sends the history again on `connected`.
      self.history.clear();
      self.stale_rows.clear();
      self.latest_row_epoch.clear();
      self.polar_streams.clear();
      self.backfill.clear();
      self.max_message = hello.max_message;
      self.budget = Budget::new(hello.link);
      // A display that has just started builds its first layout meanwhile, and its USB receive
      // path drops what it cannot take: start from an empty budget rather than a burst.
      self.budget.left = 0.0;
      self.config = None;
      self.shown = None;
      self.generation_check = GenerationCheck::default();
      self.last_action = None;
      self.last_received = Instant::now();
      self.write(kind::WELCOME, None, message::welcome(conn, &self.host))?;
      self.welcomed = Some(Instant::now());
      let publish = |trial_id: Option<String>| {
        self.recorder.add("connected", json!({
          "firmware": hello.firmware, "firmwareBuild": hello.firmware_build, "model": self.display.model,
          "frames": hello.frames, "again": again, "automatic": trial_id.is_some()
        }));
        sink.emit(LinkEvent::Connected {
          port: self.display.name.clone(),
          connection_id: conn,
          hello,
          trial_id,
        });
      };
      if let Some(trial) = &self.trial {
        trial.publish_hello(Instant::now(), publish)?;
      } else {
        publish(None);
      }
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
      kind::SCREENSHOT_CHUNK => {
        if let Some(mut shot) = self.screenshot.take() {
          let body = &envelope.body;
          if message::uint(message::field(body, 0)) != Some(shot.request) {
            self.screenshot = Some(shot);
            return Ok(());
          }
          let offset = message::uint(message::field(body, 1));
          let data = message::field(body, 2).and_then(ciborium::Value::as_bytes);
          if let Some(bytes) = data.filter(|bytes| {
            bytes.len() == (shot.format.byte_len() - shot.bytes.len()).min(3072)
              && offset == Some(shot.bytes.len() as u64)
          }) {
            shot.bytes.extend_from_slice(bytes);
            if shot.bytes.len() == shot.format.byte_len() {
              let _ = shot.result.send(Ok(super::DisplayFrame {
                format: shot.format,
                bytes: shot.bytes,
              }));
            } else {
              self.screenshot = Some(shot);
            }
          } else {
            let _ = shot
              .result
              .send(Err("Invalid or refused display screenshot.".into()));
          }
        }
      }
      kind::FIRMWARE_UPDATE_RESULT => {
        let request = message::uint(message::field(&envelope.body, 0));
        if self
          .firmware_pending
          .as_ref()
          .is_some_and(|(seq, _)| Some(*seq) == request)
        {
          let (_, reply) = self
            .firmware_pending
            .take()
            .expect("matched pending request");
          let code = message::field(&envelope.body, 1)
            .and_then(ciborium::Value::as_text)
            .unwrap_or("invalidResponse");
          let result = if code == "ok" {
            message::uint(message::field(&envelope.body, 2))
              .ok_or("The display did not report its firmware write offset.".into())
          } else {
            Err(format!(
              "The display refused the firmware request ({code})."
            ))
          };
          let _ = reply.send(result);
        }
      }
      kind::DEVICE_STATUS => {
        let status = message::parse_device_status(&envelope.body);
        if self.record_performance && !self.firmware_paused {
          if let Some(sample) = message::performance(&envelope.body) {
            self.recorder.add(
              "performance",
              json!({
                "uptimeMs": status.reported_uptime_ms,
                "generation": status.generation,
                "configRevision": status.config_revision,
                "sample": &sample[..],
              }),
            );
          }
        }
        self.log_status(&status);
        if !self.firmware_paused {
          if self.generation_check.needs_baseline(self.shown, &status) {
            self.await_hello(sink, "the display did not apply the measurement");
            return Ok(());
          }
          if !self.check_config(&status)? {
            self.await_hello(sink, "the display did not apply the layout");
            return Ok(());
          }
        }
        sink.emit(LinkEvent::DeviceStatus {
          connection_id: conn,
          status,
        });
      }
      kind::ACTION | kind::STATS_SCROLL
        if !self.firmware_paused
          && self
            .trial
            .as_ref()
            .is_none_or(|trial| trial.accepts_actions()) =>
      {
        if envelope.kind == kind::STATS_SCROLL {
          let read = |key| u32::try_from(message::uint(message::field(&envelope.body, key))?).ok();
          if let (Some(revision), Some(panel), Some(progress), Some(serial)) =
            (read(0), read(1), read(2), read(3))
          {
            if panel != 0 && progress <= 1000 && serial != 0 {
              sink.emit(LinkEvent::StatsScroll {
                connection_id: conn,
                revision,
                panel,
                progress,
                serial,
              });
            }
          }
        } else if let Some(action) = message::parse_action(&envelope.body) {
          if self.last_action.replace(action.request) == Some(action.request) {
            return Ok(());
          }
          sink.emit(LinkEvent::Action {
            connection_id: conn,
            action,
          });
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
      self.shown = Some(current);
      self.history.retain(|paced| paced.generation == current);
      self.backfill.retain(|(g, _, _, _)| *g == current);
      self
        .polar_streams
        .retain(|_, stream| stream.key.generation >= current);
    }
    if let Outgoing::History {
      generation,
      start,
      momentary,
      short_term,
      times,
    } = &outgoing
    {
      for body in message::history_chunks(*generation, *start, momentary, short_term, times) {
        self.history.push_back(Paced {
          generation: *generation,
          kind: kind::HISTORY,
          rows: None,
          queued: Instant::now(),
          body,
        });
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
      if let Some(SentConfig {
        config: Outgoing::Config {
          row_boundary: Some(boundary),
          ..
        },
        ..
      }) = &self.config
      {
        if !boundary.accepts(*epoch) {
          return Ok(());
        }
      }
      let latest = self.latest_row_epoch.entry(*panel).or_default();
      if *epoch < *latest {
        return Ok(());
      }
      *latest = *epoch;
      match self.stale_rows.get(panel) {
        Some(dropped) if *epoch <= *dropped => return Ok(()),
        Some(_) => {
          self.stale_rows.remove(panel);
        }
        None => {}
      }
      // The first message of a new epoch can be an empty clear or a live row.
      // Older queued rows must never repaint that slot after the replacement.
      self
        .backfill
        .retain(|(_, p, e, _)| *p != *panel || *e == *epoch);
      self
        .history
        .retain(|item| !matches!(item.rows, Some((p, e)) if p == *panel && e != *epoch));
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
          self.history.push_back(Paced {
            generation: *generation,
            kind: kind::PANEL_ROWS,
            rows: Some((*panel, *epoch)),
            queued: Instant::now(),
            body,
          });
        }
      }
      return Ok(());
    }
    if let Outgoing::Config {
      revision,
      polar_layouts,
      row_boundary,
      ..
    } = &outgoing
    {
      if self
        .config
        .as_ref()
        .is_some_and(|sent| sent.revision > u64::from(*revision))
      {
        return Ok(());
      }
      // Retire old streams immediately, including backfill. A replacement's
      // first row may already be waiting if its IPC call overtook Config.
      if let Some(boundary) = row_boundary {
        self
          .history
          .retain(|item| item.rows.is_none_or(|(_, epoch)| boundary.accepts(epoch)));
        self
          .backfill
          .retain(|(_, _, epoch, _)| boundary.accepts(*epoch));
      }
      self.polar_streams.retain(|panel, stream| {
        let layout = stream.key.layout;
        layout > *revision || polar_layouts.contains(&(*panel, layout))
      });
      self.config = Some(SentConfig {
        revision: u64::from(*revision),
        config: outgoing.clone(),
        at: Instant::now(),
        retries: 0,
      });
      return self.send_config(conn, &outgoing);
    }
    if self.defer_polar_transition(&outgoing, conn) {
      return Ok(());
    }
    let generation = match &outgoing {
      Outgoing::Measure { generation, .. } | Outgoing::PanelData { generation, .. } => {
        Some(*generation)
      }
      _ => None,
    };
    if generation.is_some() && generation != self.shown {
      return Ok(()); // The display would drop it.
    }
    let droppable = matches!(outgoing, Outgoing::PanelData { .. });
    let (kind, body) = outgoing.to_message();
    let encoded = message::encode(kind, self.seq, Some(conn), body);
    if encoded.len() + 4 > MAX_FRAME {
      // The display would drop it as damaged.
      log::warn!(
        "Hardware Display: message type {kind} of {} bytes exceeds a frame",
        encoded.len()
      );
      return Ok(());
    }
    let bytes = frame(&encoded);
    // A heavy panel's frame is only its latest picture, and the next follows within about 33 ms:
    // skipping one when the budget is spent keeps History and PanelRows, which must arrive, from
    // being crowded out.
    let extra_frame = matches!(
      outgoing,
      Outgoing::PanelData {
        extra_frame: true,
        ..
      }
    );
    // An extra frame leaves both reserves. A later command in this tick can queue rows.
    let reserve = if extra_frame {
      PANEL_FRAME_HEADROOM_BYTES + PACED_RESERVE_BYTES
    } else if !self.history.is_empty() || self.ready_polar_panel().is_some() {
      PACED_RESERVE_BYTES
    } else {
      0.0
    };
    if droppable && self.refill() < bytes.len() as f64 + reserve {
      return Ok(());
    }
    self.write_frame(&bytes)
  }

  /// Keeps the reset and newest following rows in order when normal PanelData would be skipped.
  fn defer_polar_transition(&mut self, outgoing: &Outgoing, conn: u64) -> bool {
    let Outgoing::PanelData {
      generation,
      panel,
      polar_layout: Some(layout),
      polar_epoch: Some(epoch),
      data,
      ..
    } = outgoing
    else {
      return false;
    };
    if self.shown.is_some_and(|shown| *generation < shown) {
      return true;
    }
    let configured = self.polar_layout_is_current(*panel, *layout);
    if !configured
      && self
        .config
        .as_ref()
        .is_some_and(|sent| sent.revision >= u64::from(*layout))
    {
      return true;
    }
    let key = PolarStreamKey {
      layout: *layout,
      generation: *generation,
      epoch: *epoch,
    };
    let ready = configured && self.shown == Some(*generation);
    let stream = self
      .polar_streams
      .entry(*panel)
      .or_insert_with(|| PolarStream::new(key));
    if key < stream.key {
      return true;
    }
    if key != stream.key {
      *stream = PolarStream::new(key);
    }
    let reset = data.get("reset").and_then(serde_json::Value::as_bool) == Some(true);
    // Retain only the first reset from the frontend. The link owns redundancy and replay.
    if reset && stream.reset.is_some() {
      return true;
    }
    let latest_time = data
      .get("rowTimes")
      .and_then(serde_json::Value::as_array)
      .and_then(|rows| rows.last())
      .and_then(serde_json::Value::as_f64);
    if !reset && latest_time.is_none() {
      return !ready || !stream.reset_complete() || stream.latest_waiting;
    }
    let tail = data.get("trailTail").and_then(serde_json::Value::as_bool) == Some(true);
    if !reset
      && !tail
      && stream
        .latest
        .as_ref()
        .is_some_and(|(latest, _)| latest_time.is_some_and(|time| time <= *latest))
    {
      return true;
    }
    let (kind, body) = outgoing.to_message();
    if message::encode(kind, self.seq, Some(conn), body.clone()).len() + 4 > MAX_FRAME {
      log::warn!("Hardware Display: Polar Sample frame exceeds the display frame limit");
      return true;
    }
    if reset {
      stream.reset = Some(body);
      stream.replay();
      return true;
    }
    if tail {
      if stream.tail.is_none() {
        stream.tail = Some(body);
        stream.tail_waiting = true;
      }
      return true;
    }
    if let Some(time) = latest_time {
      stream.latest = Some((time, body));
      stream.latest_waiting |= !ready || !stream.reset_complete() || stream.tail_waiting;
    }
    stream.latest_waiting
  }

  fn polar_layout_is_current(&self, panel: u64, layout: u32) -> bool {
    let Some(SentConfig {
      config: Outgoing::Config { polar_layouts, .. },
      ..
    }) = &self.config
    else {
      return false;
    };
    polar_layouts.contains(&(panel, layout))
  }

  fn ready_polar_panel(&self) -> Option<u64> {
    self.polar_streams.iter().find_map(|(panel, stream)| {
      (stream.pending()
        && self.shown == Some(stream.key.generation)
        && self.polar_layout_is_current(*panel, stream.key.layout))
      .then_some(*panel)
    })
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
      // A multilingual label must not displace a layout that previously fit.
      if let Some(text_only) = config.without_dashboard_masks() {
        return self.send_config(conn, &text_only);
      }
      log::warn!(
        "Hardware Display: Config of {} bytes exceeds the display",
        encoded.len()
      );
      let fallback = config.without_layout(TOO_LARGE);
      let (kind, body) = fallback.to_message();
      if let Some(sent) = &mut self.config {
        sent.config = fallback;
      }
      if let Outgoing::Config { revision, .. } = config {
        self
          .polar_streams
          .retain(|_, stream| stream.key.layout > *revision);
      }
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

  /// Stop sending, including KeepAlive. The display times out and offers a
  /// fresh Hello on the same port. Only that Welcome can restart delivery.
  fn await_hello(&mut self, sink: &dyn Sink, reason: &str) {
    self.conn = None;
    self.screenshot = None;
    self.handshake_deadline = Some(Instant::now() + DEVICE_TIMEOUT);
    self.firmware_pending = None;
    sink.emit(LinkEvent::Disconnected {
      reason: reason.into(),
    });
  }

  /// False when the last retry also went unconfirmed for the full grace period.
  fn check_config(&mut self, status: &message::DeviceStatus) -> Result<bool, String> {
    let (Some(conn), Some(shown), Some(sent)) =
      (self.conn, status.config_revision, self.config.as_mut())
    else {
      return Ok(true);
    };
    if shown == sent.revision || sent.at.elapsed() < CONFIG_RETRY_AFTER {
      return Ok(true);
    }
    if sent.retries >= CONFIG_RETRIES {
      return Ok(false);
    }
    log::warn!(
      "Hardware Display: the display shows Config {shown}, not {}; sending it again",
      sent.revision
    );
    sent.retries += 1;
    sent.at = Instant::now();
    let config = sent.config.clone();
    self.send_config(conn, &config)?;
    if let Outgoing::Config { polar_layouts, .. } = &config {
      for (panel, layout) in polar_layouts {
        if let Some(stream) = self.polar_streams.get_mut(panel) {
          if stream.key.layout == *layout && self.shown == Some(stream.key.generation) {
            stream.replay();
          }
        }
      }
    }
    Ok(true)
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
        "Hardware Display: display took {:.0} frames/s intact, {bad} damaged in {secs:.0} s; redraws {:.0} fps; slowest round {} ms in {}",
        ok as f64 / secs,
        status.render_fps,
        self.slowest.0.as_millis(),
        self.slowest.1
      );
    }
    self.recorder.add(
      "status",
      json!({
        "uptimeMs": status.uptime_ms,
        "hostGeneration": self.shown,
        "ok": status.frames_ok,
        "bad": status.frames_bad,
        "stale": status.stale_measures,
        "fps": status.render_fps,
        "memory": status.memory,
        "sent": self.bytes_sent,
        "waiting": self.history.len() + self.backfill.len(),
        "roundMs": self.slowest.0.as_millis() as u64,
        "roundIn": self.slowest.1,
      }),
    );
    self.slowest = (Duration::ZERO, "nothing");
    self.logged_status = Some((Instant::now(), status.clone()));
  }

  /// Sends waiting paced messages while the budget lasts: by bytes, so short rows are not held
  /// to the pace of long ones. Returns the panels whose rows fell too far behind and were dropped.
  fn send_history(&mut self) -> Result<Vec<u64>, String> {
    let Some(conn) = self.conn else {
      return Ok(Vec::new());
    };
    let dropped = self.drop_lagging_rows();
    while self.send_next_paced(conn)? {}
    Ok(dropped)
  }

  /// Drops every queued PanelRows once the oldest of them has waited longer than `MAX_ROW_LAG`.
  /// History is kept: it is small, and the loudness graph has no way to ask for it again.
  fn drop_lagging_rows(&mut self) -> Vec<u64> {
    let lagging = self
      .history
      .iter()
      .find(|paced| paced.rows.is_some())
      .is_some_and(|paced| {
        Some(paced.generation) == self.shown && paced.queued.elapsed() > MAX_ROW_LAG
      });
    if !lagging {
      return Vec::new();
    }
    let mut dropped = BTreeMap::<u64, u64>::new();
    self.history.retain(|paced| match paced.rows {
      Some((panel, epoch)) => {
        let newest = dropped.entry(panel).or_insert(epoch);
        *newest = (*newest).max(epoch);
        false
      }
      None => true,
    });
    // Their backfill belongs to the dropped epochs too.
    self
      .backfill
      .retain(|(_, panel, epoch, _)| dropped.get(panel).is_none_or(|newest| epoch > newest));
    for (panel, epoch) in &dropped {
      let newest = self.stale_rows.entry(*panel).or_insert(*epoch);
      *newest = (*newest).max(*epoch);
    }
    dropped.into_keys().collect()
  }

  /// Sends one paced message if the budget allows; false when nothing more can go this round.
  fn send_next_paced(&mut self, conn: u64) -> Result<bool, String> {
    // Waits for the budget rather than overflowing the display: these rows are sent once.
    let waits = |generation: u32| Some(generation) != self.shown;
    // A Polar Sample keeps its copies a pace apart; until its next is due, rows use the budget.
    if let Some(panel) = self
      .ready_polar_panel()
      .filter(|_| self.last_polar.elapsed() >= self.budget.pace())
    {
      if self.refill() < PACED_RESERVE_BYTES {
        return Ok(false);
      }
      let Some(body) = self
        .polar_streams
        .get_mut(&panel)
        .and_then(PolarStream::next)
      else {
        return Ok(false);
      };
      self.write(kind::PANEL_DATA, Some(conn), body)?;
      self.last_polar = Instant::now();
      return Ok(false);
    }
    if let Some(paced) = self.history.front() {
      if waits(paced.generation) || self.refill() < PACED_RESERVE_BYTES {
        return Ok(false);
      }
      let Some(paced) = self.history.pop_front() else {
        return Ok(false);
      };
      self.write(paced.kind, Some(conn), paced.body)?;
      return Ok(true);
    }
    // A backfill only takes budget beyond what new rows and every panel's next frame need.
    let ready = self.backfill.front().is_some_and(|b| !waits(b.0));
    if !ready || self.refill() < PACED_RESERVE_BYTES + PANEL_FRAME_HEADROOM_BYTES {
      return Ok(false);
    }
    let Some((_, _, _, body)) = self.backfill.pop_front() else {
      return Ok(false);
    };
    self.write(kind::PANEL_ROWS, Some(conn), body)?;
    Ok(true)
  }

  /// Keeps the slowest round, and logs one that keeps the display waiting.
  fn note_round(&mut self, start: Instant, read: Instant, asked: Instant) {
    let end = Instant::now();
    let parts = [
      (read - start, "receiving"),
      (asked - read, "sending content"),
      (end - asked, "sending rows"),
    ];
    let total = end - start;
    if total <= self.slowest.0 {
      return;
    }
    let place = parts
      .into_iter()
      .max_by_key(|(spent, _)| *spent)
      .map_or("nothing", |(_, place)| place);
    self.slowest = (total, place);
    if total >= STALL {
      log::warn!(
        "Hardware Display: a round took {} ms in {place}",
        total.as_millis()
      );
      self.recorder.add(
        "stall",
        json!({ "ms": total.as_millis() as u64, "in": place }),
      );
    }
  }

  fn run(&mut self, commands: &Receiver<Command>, sink: &dyn Sink) -> End {
    loop {
      match self.tick(commands, sink) {
        Ok(true) => {}
        Ok(false) => return End::Stop,
        Err(error) => {
          // Retire the trial before releasing the serial handle or leaving a queued Hello usable.
          return if self
            .trial
            .as_ref()
            .is_some_and(|trial| !trial.allow_retry())
          {
            End::TrialFailed(error)
          } else {
            End::PortLost(error)
          };
        }
      }
    }
  }

  /// One round of the link: what the display sent, what the frontend asked for, then what waits.
  /// `false` once the link should stop; an error when the port is lost.
  fn tick(&mut self, commands: &Receiver<Command>, sink: &dyn Sink) -> Result<bool, String> {
    let mut buffer = [0u8; 4096];
    let start = Instant::now();
    if self
      .screenshot
      .as_ref()
      .is_some_and(|s| start >= s.deadline)
    {
      self.screenshot = None;
    }
    match self.port.read(&mut buffer) {
      Ok(0) => {}
      Ok(n) => {
        for message in self.reader.feed(&buffer[..n]) {
          self.handle(&message, sink)?;
        }
      }
      Err(e) if e.kind() == ErrorKind::TimedOut || e.kind() == ErrorKind::Interrupted => {}
      Err(e) => return Err(format!("read failed: {e}")),
    }
    let read = Instant::now();
    loop {
      match commands.try_recv() {
        Ok(Command::Send(connection_id, outgoing))
          if self.conn == Some(connection_id) && !self.firmware_paused =>
        {
          self.send(outgoing)?
        }
        Ok(Command::Send(..)) => {}
        Ok(Command::Screenshot {
          connection_id,
          deadline,
          result,
        }) => {
          if let Some(format) = self.screenshot_format.filter(|_| {
            self.conn == Some(connection_id)
              && !self.firmware_paused
              && self.screenshot.is_none()
              && Instant::now() < deadline
              && self
                .trial
                .as_ref()
                .is_none_or(|trial| trial.accepts_actions())
          }) {
            self.screenshot = Some(Screenshot {
              request: self.seq,
              deadline,
              format,
              bytes: Vec::with_capacity(format.byte_len()),
              result,
            });
            self.write(kind::SCREENSHOT, self.conn, ciborium::Value::Map(vec![]))?;
          } else {
            let _ = result.send(Err("Display screenshot unavailable.".into()));
          }
        }
        Ok(Command::ScreenPower { connection_id, on }) => {
          if self.conn == Some(connection_id) && !self.firmware_paused {
            self.write(
              kind::SCREEN_POWER,
              Some(connection_id),
              message::screen_power(on),
            )?;
          }
        }
        Ok(Command::Firmware {
          connection_id,
          operation,
          body,
          result,
        }) => {
          if self.conn != Some(connection_id) {
            let _ = result.send(Err("The Hardware Display connection changed.".into()));
          } else if !self.firmware_supported
            || self
              .trial
              .as_ref()
              .is_some_and(|trial| !trial.accepts_actions())
          {
            let _ = result.send(Err(
              "This display does not support firmware updates.".into(),
            ));
          } else if self.firmware_pending.is_some() && operation != 4 {
            let _ = result.send(Err("A firmware request is already pending.".into()));
          } else {
            self.screenshot = None;
            self.firmware_paused = true;
            self.firmware_pending = Some((self.seq, result));
            self.write(kind::FIRMWARE_UPDATE, Some(connection_id), body)?;
          }
        }
        Ok(Command::ResumeAfterFirmware { connection_id }) => {
          if self.conn == Some(connection_id) {
            self.firmware_pending = None;
            // Let the display time out and ask for a new Config and State. Otherwise the
            // readings and layout changes discarded during the transfer never reappear.
            self.firmware_reconnect = self.firmware_paused;
          }
        }
        Ok(Command::Stop) => {
          // Only an intentional stop ends a live display session cleanly. A failed
          // final write must not restart discovery or interfere with an update.
          if let Some(conn) = self.conn.filter(|_| !self.firmware_paused) {
            let _ = self.write(kind::GOODBYE, Some(conn), ciborium::Value::Map(vec![]));
          }
          return Ok(false);
        }
        Err(std::sync::mpsc::TryRecvError::Disconnected) => return Ok(false),
        Err(std::sync::mpsc::TryRecvError::Empty) => break,
      }
    }
    let asked = Instant::now();
    if !self.firmware_paused {
      let dropped = self.send_history()?;
      if let (Some(connection_id), false) = (self.conn, dropped.is_empty()) {
        log::info!(
          "Hardware Display: rows of panels {dropped:?} fell behind; sending their window again"
        );
        self
          .recorder
          .add("rowsDropped", json!({ "panels": dropped }));
        sink.emit(LinkEvent::RowsDropped {
          connection_id,
          panels: dropped,
        });
      }
    }
    self.note_round(start, read, asked);
    if self
      .trial
      .as_ref()
      .is_some_and(|trial| trial.expire(Instant::now()))
    {
      return Err("The Hardware Display trial was not confirmed.".into());
    }
    if self
      .handshake_deadline
      .is_some_and(|deadline| asked >= deadline)
    {
      return Err("the serial device did not send a Hardware Display handshake".into());
    }
    if let Some(conn) = self.conn {
      if self.last_received.elapsed() > DEVICE_TIMEOUT {
        log::info!("Hardware Display: no message from the display for {DEVICE_TIMEOUT:?}");
        self.recorder.add("silent", json!({}));
        self.await_hello(sink, "the display stopped responding");
      } else if !self.firmware_reconnect && self.last_sent.elapsed() >= KEEP_ALIVE_AFTER {
        self.write(
          kind::KEEP_ALIVE,
          Some(conn),
          message::keep_alive(self.generation),
        )?;
      }
    }
    Ok(true)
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
      Ok(Command::Firmware { result, .. }) => {
        let _ = result.send(Err("The Hardware Display is reconnecting.".into()));
      }
      Ok(
        Command::Send(..)
        | Command::Screenshot { .. }
        | Command::ScreenPower { .. }
        | Command::ResumeAfterFirmware { .. },
      ) => {}
      Ok(Command::Stop) | Err(RecvTimeoutError::Disconnected) => return false,
      Err(RecvTimeoutError::Timeout) => return true,
    }
  }
}

/// Keeps macOS from slowing PLVS down while a display is connected; ends when dropped. With the window
/// hidden and no capture running, App Nap held the link's thread up for 1 to 3 s on a busy machine,
/// whatever the thread's own priority, and the display gives PLVS up after 1 s. The computer may still
/// sleep when idle.
fn stay_on_time() -> OnTime<impl Sized> {
  #[cfg(target_os = "macos")]
  {
    use objc2_foundation::{ns_string, NSActivityOptions, NSProcessInfo};
    OnTime(
      NSProcessInfo::processInfo().beginActivityWithOptions_reason(
        NSActivityOptions::UserInitiatedAllowingIdleSystemSleep
          | NSActivityOptions::LatencyCritical,
        ns_string!("Hardware display connected"),
      ),
    )
  }
  #[cfg(not(target_os = "macos"))]
  OnTime(())
}

/// The activity; macOS ends it when its object goes.
struct OnTime<T>(#[allow(dead_code)] T);

impl<T> Drop for OnTime<T> {
  fn drop(&mut self) {}
}

pub(super) type DisplayPortResult = Result<Box<dyn serialport::SerialPort>, (SearchCode, String)>;

pub(super) fn open_display_port(port: &Port) -> DisplayPortResult {
  let mut handle = open_port(&port.name).map_err(|error| {
    (
      open_failure(&error),
      format!("cannot open {}: {error}", port.name),
    )
  })?;
  // Opening raises both lines. Lower RTS first to avoid a reset on DTR transitions.
  let _ = handle.write_request_to_send(false);
  let _ = handle.write_data_terminal_ready(false);
  Ok(handle)
}

pub(super) fn run(
  serial: Option<String>,
  mut trial_port: Option<(Port, Arc<Trial>)>,
  host: String,
  commands: Receiver<Command>,
  sink: Box<dyn Sink>,
  port_opening: &Arc<PortOpening>,
  open_trial: impl Fn(&str, &Port, &Arc<PortOpening>) -> Option<DisplayPortResult>,
) {
  let recorder = Recorder::from_env();
  let mut watch = ReplacementWatch::default();
  loop {
    let mut replacement = None;
    let (port, trial) = match trial_port.take() {
      Some((port, trial)) => (Ok(port), Some(trial)),
      None => {
        let ports = candidates();
        replacement = watch.observe(
          serial.as_deref(),
          ports.as_deref().unwrap_or_default(),
          Instant::now(),
        );
        let port = ports
          .map_err(|reason| (SearchCode::ListFailed, reason))
          .and_then(|ports| choose(ports, serial.as_deref()));
        (port, None)
      }
    };
    let port = match port {
      Ok(port) => port,
      Err((code, reason)) => {
        sink.emit(LinkEvent::Searching {
          code,
          reason,
          replacement,
        });
        if !wait(&commands, RETRY_AFTER) {
          return;
        }
        continue;
      }
    };
    let opened = match &trial {
      Some(trial) => open_trial(&trial.id, &port, port_opening),
      None => port_opening.claim(|| open_display_port(&port)),
    };
    let Some(opened) = opened else { return };
    let handle = match opened {
      Ok(handle) => handle,
      Err((code, reason)) => {
        sink.emit(LinkEvent::Searching {
          code,
          reason,
          replacement: None,
        });
        if trial.as_ref().is_some_and(|trial| !trial.allow_retry()) || !wait(&commands, RETRY_AFTER)
        {
          return;
        }
        continue;
      }
    };
    recorder.add("opened", json!({}));
    sink.emit(LinkEvent::Opened {
      port: port.name.clone(),
    });
    if !wait(&commands, STALE_INPUT) {
      return;
    }
    let _ = handle.clear(serialport::ClearBuffer::Input);
    let mut session = Session::new(Box::new(handle), port, host.clone(), recorder.clone());
    session.trial = trial.clone();
    let on_time = stay_on_time();
    let end = session.run(&commands, sink.as_ref());
    drop(session);
    drop(on_time);
    match end {
      End::Stop => return,
      End::TrialFailed(reason) => {
        recorder.add("portLost", json!({ "reason": reason }));
        sink.emit(LinkEvent::Searching {
          code: SearchCode::OpenFailed,
          reason,
          replacement: None,
        });
        return;
      }
      End::PortLost(reason) => {
        log::info!("Hardware Display: port lost");
        recorder.add("portLost", json!({ "reason": reason }));
        sink.emit(LinkEvent::Disconnected { reason });
        if !wait(&commands, RETRY_AFTER) {
          return;
        }
      }
    }
  }
}

#[cfg(test)]
#[path = "link_tests.rs"]
pub(super) mod tests;

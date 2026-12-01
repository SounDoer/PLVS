//! Experimental hardware display link (PLVS-Hardware, device protocol draft 1).
//!
//! Disabled unless `PLVS_DEVICE_LINK` is set when PLVS starts: `1` connects to the only
//! Espressif USB Serial/JTAG device present, any other value is the USB serial number of the
//! display to use. Rust owns discovery, the port, framing, CBOR, the handshake and heartbeats; the
//! frontend decides what to show and runs the actions through PLVS's own transport functions.
//!
//! Every Workbench is its own process and a serial port opens in only one of them. The first to
//! start the link holds it; others report the port as busy and keep retrying.

mod codec;
mod link;
mod message;
mod record;

use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::thread::JoinHandle;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub use link::LinkEvent;
use link::{Command, Sink};
pub use message::Outgoing;

const ENV: &str = "PLVS_DEVICE_LINK";
pub const EVENT: &str = "device-link";

/// The configured display, or `None` when the link is disabled.
fn configured() -> Option<Option<String>> {
  let value = std::env::var(ENV).ok()?;
  let value = value.trim();
  match value {
    "" | "0" => None,
    "1" => Some(None),
    serial => Some(Some(serial.to_owned())),
  }
}

struct Running {
  commands: Sender<Command>,
  thread: JoinHandle<()>,
}

#[derive(Default)]
pub struct DeviceLinkState(Mutex<Option<Running>>);

struct AppSink(AppHandle);

impl Sink for AppSink {
  fn emit(&self, event: LinkEvent) {
    let _ = self.0.emit(EVENT, event);
  }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkInfo {
  enabled: bool,
  running: bool,
}

#[tauri::command]
pub fn device_link_info(state: State<'_, DeviceLinkState>) -> DeviceLinkInfo {
  let running = state.0.lock().map(|r| r.is_some()).unwrap_or(false);
  DeviceLinkInfo {
    enabled: configured().is_some(),
    running,
  }
}

/// Starts the link if it is enabled and not running. Returns whether it is running.
#[tauri::command]
pub fn device_link_start(
  app: AppHandle,
  state: State<'_, DeviceLinkState>,
) -> Result<bool, String> {
  let Some(serial) = configured() else {
    return Ok(false);
  };
  let mut running = state
    .0
    .lock()
    .map_err(|_| "device link state poisoned".to_string())?;
  if let Some(current) = running.as_ref() {
    if !current.thread.is_finished() {
      return Ok(true);
    }
  }
  let (commands, receiver) = mpsc::channel();
  let host = format!("PLVS {}", env!("CARGO_PKG_VERSION"));
  let sink = Box::new(AppSink(app));
  let thread = std::thread::Builder::new()
    .name("device-link".into())
    .spawn(move || link::run(serial, host, receiver, sink))
    .map_err(|e| format!("cannot start the device link: {e}"))?;
  *running = Some(Running { commands, thread });
  Ok(true)
}

#[tauri::command]
pub fn device_link_stop(state: State<'_, DeviceLinkState>) {
  if let Ok(mut running) = state.0.lock() {
    if let Some(current) = running.take() {
      let _ = current.commands.send(Command::Stop);
    }
  }
}

/// Queues content for the display. Dropped silently when the link is not running or not
/// connected; the frontend resends Config and State on every `connected` event.
#[tauri::command]
pub fn device_link_send(message: Outgoing, state: State<'_, DeviceLinkState>) {
  if let Ok(running) = state.0.lock() {
    if let Some(current) = running.as_ref() {
      let _ = current.commands.send(Command::Send(message));
    }
  }
}

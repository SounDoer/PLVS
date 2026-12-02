//! Experimental hardware display link (PLVS-Hardware, device protocol 1).
//!
//! Started and stopped by the frontend from the Hardware Display setting, with the USB serial
//! number of the chosen display, or none to take the only possible display present. Rust owns
//! discovery, the port, framing, CBOR, the handshake and heartbeats; the frontend decides what to
//! show and runs the actions through PLVS's own transport functions.
//!
//! Every Workbench is its own process and a serial port opens in only one of them. The frontend
//! starts the link only in the Workbench the setting names; while another still holds the port
//! during a switch, the link reports it as in use and keeps retrying.

mod codec;
mod link;
mod message;
mod record;

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub use link::LinkEvent;
use link::{Candidate, Command, Sink};
pub use message::Outgoing;

pub const EVENT: &str = "device-link";

struct Running {
  commands: Sender<Command>,
  thread: JoinHandle<()>,
  /// The chosen display's USB serial number; `None` takes the only possible display.
  display_id: Option<String>,
}

/// The latest connection event of the running link, kept for windows that open later (Settings in
/// Dock is a window of its own). `run` tells a stopped link's late events from the current one's.
#[derive(Default)]
struct Status {
  run: u64,
  event: Option<LinkEvent>,
}

#[derive(Default)]
pub struct DeviceLinkState {
  running: Mutex<Option<Running>>,
  status: Arc<Mutex<Status>>,
}

struct AppSink {
  app: AppHandle,
  status: Arc<Mutex<Status>>,
  run: u64,
}

impl Sink for AppSink {
  fn emit(&self, event: LinkEvent) {
    if let Ok(mut status) = self.status.lock() {
      if status.run != self.run {
        return;
      }
      // Device status and actions arrive every second and on presses; they do not change the
      // connection.
      if !matches!(
        event,
        LinkEvent::DeviceStatus { .. } | LinkEvent::Action { .. }
      ) {
        status.event = Some(event.clone());
      }
    }
    let _ = self.app.emit(EVENT, event);
  }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLinkInfo {
  running: bool,
  display_id: Option<String>,
  /// The latest connection event, `None` while stopped or before the first.
  status: Option<LinkEvent>,
}

#[tauri::command]
pub fn device_link_info(state: State<'_, DeviceLinkState>) -> DeviceLinkInfo {
  let (running, display_id) = state
    .running
    .lock()
    .ok()
    .and_then(|r| r.as_ref().map(|r| (true, r.display_id.clone())))
    .unwrap_or((false, None));
  let status = if running {
    state.status.lock().ok().and_then(|s| s.event.clone())
  } else {
    None
  };
  DeviceLinkInfo {
    running,
    display_id,
    status,
  }
}

/// The possible displays plugged in, listed without opening their ports.
#[tauri::command]
pub fn device_link_displays() -> Result<Vec<Candidate>, String> {
  link::candidates()
}

fn stop(state: &DeviceLinkState, running: &mut Option<Running>) {
  if let Some(current) = running.take() {
    let _ = current.commands.send(Command::Stop);
  }
  if let Ok(mut status) = state.status.lock() {
    status.run += 1;
    status.event = None;
  }
}

fn connected_to(state: &DeviceLinkState, display_id: Option<&str>) -> bool {
  let Some(wanted) = display_id else {
    return false;
  };
  state.status.lock().is_ok_and(|status| {
    matches!(&status.event, Some(LinkEvent::Connected { hello, .. }) if hello.device_id == wanted)
  })
}

/// Starts the link for `display_id`, restarting it if it runs for another display.
#[tauri::command]
pub fn device_link_start(
  app: AppHandle,
  state: State<'_, DeviceLinkState>,
  display_id: Option<String>,
) -> Result<(), String> {
  let display_id = display_id.filter(|id| !id.trim().is_empty());
  let mut running = state
    .running
    .lock()
    .map_err(|_| "device link state poisoned".to_string())?;
  if let Some(current) = running.as_mut() {
    if !current.thread.is_finished() {
      if current.display_id == display_id {
        return Ok(());
      }
      // The frontend remembers the only display present once it connects; choosing the display
      // the link already holds keeps the connection.
      if current.display_id.is_none() && connected_to(&state, display_id.as_deref()) {
        current.display_id = display_id;
        return Ok(());
      }
    }
  }
  stop(&state, &mut running);
  let run = state.status.lock().map(|s| s.run).unwrap_or_default();
  let (commands, receiver) = mpsc::channel();
  let host = format!("PLVS {}", env!("CARGO_PKG_VERSION"));
  let sink = Box::new(AppSink {
    app,
    status: Arc::clone(&state.status),
    run,
  });
  let serial = display_id.clone();
  let thread = std::thread::Builder::new()
    .name("device-link".into())
    .spawn(move || link::run(serial, host, receiver, sink))
    .map_err(|e| format!("cannot start the device link: {e}"))?;
  *running = Some(Running {
    commands,
    thread,
    display_id,
  });
  Ok(())
}

/// Stops the link and tells every window of this Workbench, so views showing which Workbench
/// drives the display stop counting this one.
#[tauri::command]
pub fn device_link_stop(app: AppHandle, state: State<'_, DeviceLinkState>) {
  let was_running = state
    .running
    .lock()
    .map(|mut running| {
      let was = running.is_some();
      stop(&state, &mut running);
      was
    })
    .unwrap_or(false);
  if was_running {
    let _ = app.emit(EVENT, serde_json::json!({ "state": "stopped" }));
  }
}

/// Queues content for the display. Dropped silently when the link is not running or not
/// connected; the frontend resends Config and State on every `connected` event.
#[tauri::command]
pub fn device_link_send(message: Outgoing, state: State<'_, DeviceLinkState>) {
  if let Ok(running) = state.running.lock() {
    if let Some(current) = running.as_ref() {
      let _ = current.commands.send(Command::Send(message));
    }
  }
}

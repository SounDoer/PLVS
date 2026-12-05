//! Experimental hardware display link (PLVS-Hardware, device protocol 1).
//!
//! Started and stopped by the frontend from the Hardware Display setting, with the USB serial
//! number of the chosen display. Without a selection, only an explicit enable may try a sole
//! candidate before binding. Rust owns
//! discovery, the port, framing, CBOR, the handshake and heartbeats; the frontend decides what to
//! show and runs the actions through PLVS's own transport functions.
//!
//! Every Workbench is its own process and a serial port opens in only one of them. The frontend
//! starts the link only in the Workbench the setting names; while another still holds the port
//! during a switch, the link reports it as in use and keeps retrying.

mod codec;
pub mod firmware;
mod firmware_catalog;
mod link;
mod message;
mod record;

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub use link::LinkEvent;
use link::{Candidate, Command, PortOpening, Sink};
pub use message::Outgoing;

pub const EVENT: &str = "device-link";

struct Running {
  commands: Sender<Command>,
  thread: JoinHandle<()>,
  port_opening: Arc<PortOpening>,
  /// The chosen or trial display's USB serial number; `None` only lists candidates.
  display_id: Option<String>,
  trial: bool,
}

/// The latest connection event of the running link, kept for windows that open later (Settings in
/// Dock is a window of its own). `run` tells a stopped link's late events from the current one's.
#[derive(Default)]
struct Status {
  run: u64,
  event: Option<LinkEvent>,
  screen_on: Option<bool>,
}

#[derive(Default)]
struct LinkStatus {
  current: Mutex<Status>,
  changed: Condvar,
}

#[derive(Default)]
pub struct DeviceLinkState {
  running: Mutex<Option<Running>>,
  status: Arc<LinkStatus>,
  firmware_update: Arc<Mutex<()>>,
  firmware_candidate: Mutex<Option<firmware_catalog::Candidate>>,
}

struct AppSink {
  app: AppHandle,
  status: Arc<LinkStatus>,
  run: u64,
}

impl Sink for AppSink {
  fn emit(&self, event: LinkEvent) {
    if let Ok(mut status) = self.status.current.lock() {
      if status.run != self.run {
        return;
      }
      match &event {
        LinkEvent::DeviceStatus { status: device, .. } => {
          if status.screen_on != device.screen_on {
            status.screen_on = device.screen_on;
            self.status.changed.notify_all();
          }
        }
        LinkEvent::Action { .. } => {}
        _ => {
          status.event = Some(event.clone());
          status.screen_on = None;
          self.status.changed.notify_all();
        }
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
  screen_on: Option<bool>,
}

#[tauri::command]
pub fn device_link_info(state: State<'_, DeviceLinkState>) -> DeviceLinkInfo {
  let (running, display_id) = state
    .running
    .lock()
    .ok()
    .and_then(|r| r.as_ref().map(|r| (true, r.display_id.clone())))
    .unwrap_or((false, None));
  let (status, screen_on) = if running {
    state
      .status
      .current
      .lock()
      .ok()
      .map(|s| (s.event.clone(), s.screen_on))
      .unwrap_or_default()
  } else {
    (None, None)
  };
  DeviceLinkInfo {
    running,
    display_id,
    status,
    screen_on,
  }
}

/// The possible displays plugged in, listed without opening their ports.
#[tauri::command]
pub fn device_link_displays() -> Result<Vec<Candidate>, String> {
  link::candidates()
}

fn stop(state: &DeviceLinkState, running: &mut Option<Running>) {
  if let Some(current) = running.take() {
    current.port_opening.cancel();
    let _ = current.commands.send(Command::Stop);
  }
  if let Ok(mut status) = state.status.current.lock() {
    status.run += 1;
    status.event = None;
    status.screen_on = None;
    state.status.changed.notify_all();
  }
}

/// Starts the link for a chosen display or tries one USB candidate on explicit enable.
#[tauri::command]
pub fn device_link_start(
  app: AppHandle,
  state: State<'_, DeviceLinkState>,
  display_id: Option<String>,
  try_single_display: Option<bool>,
) -> Result<(), String> {
  let display_id = display_id.filter(|id| !id.trim().is_empty());
  let trial = display_id.is_none() && try_single_display == Some(true);
  let mut running = state
    .running
    .lock()
    .map_err(|_| "device link state poisoned".to_string())?;
  if !trial && display_id.is_none() && running.as_ref().is_some_and(|current| current.trial) {
    return Ok(()); // A settings refresh must not interrupt the trial or clear its result.
  }
  if let Some(current) = running
    .as_mut()
    .filter(|current| !current.thread.is_finished())
  {
    if trial {
      // A regular start without a selection may already be listing ports by the time the
      // switch's trial request arrives. Never replace a selected or already-tried link.
      if current.display_id.is_some() {
        return Ok(());
      }
    } else if current.trial {
      let connected = state.status.current.lock().ok().is_some_and(|status| {
        matches!(&status.event, Some(LinkEvent::Connected { hello, .. })
          if Some(&hello.device_id) == display_id.as_ref())
      });
      if connected && current.display_id == display_id {
        current.trial = false;
        return Ok(()); // The verified serial was saved. Keep its existing session.
      }
    } else if current.display_id == display_id {
      return Ok(());
    }
  }
  let trial_port = if trial {
    let Some(port) = link::sole_trial_port()? else {
      return Ok(());
    };
    Some(port)
  } else {
    None
  };
  let display_id = trial_port
    .as_ref()
    .map(|port| port.serial.clone())
    .or(display_id);
  stop(&state, &mut running);
  let run = state
    .status
    .current
    .lock()
    .map(|s| s.run)
    .unwrap_or_default();
  let (commands, receiver) = mpsc::channel();
  let host = format!("PLVS {}", env!("CARGO_PKG_VERSION"));
  let sink = Box::new(AppSink {
    app,
    status: Arc::clone(&state.status),
    run,
  });
  let serial = display_id.clone();
  let port_opening = Arc::new(PortOpening::default());
  let worker_opening = Arc::clone(&port_opening);
  let thread = std::thread::Builder::new()
    .name("device-link".into())
    .spawn(move || link::run(serial, trial_port, host, receiver, sink, &worker_opening))
    .map_err(|e| format!("cannot start the device link: {e}"))?;
  *running = Some(Running {
    commands,
    thread,
    port_opening,
    display_id,
    trial,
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

/// Change the screen power for the connection the UI observed, and wait for the device's state.
/// Requests from an earlier connection cannot affect the display after a reconnect or handover.
#[tauri::command]
pub async fn device_link_set_screen_on(
  state: State<'_, DeviceLinkState>,
  display_id: String,
  connection_id: u64,
  on: bool,
) -> Result<(), String> {
  let same_display = move |status: &Status| {
    matches!(
      &status.event,
      Some(LinkEvent::Connected { hello, connection_id: current, .. })
        if *current == connection_id && hello.device_id == display_id
    )
  };
  let run = {
    let running = state.running.lock().map_err(|error| error.to_string())?;
    let link = running
      .as_ref()
      .ok_or("The Hardware Display is disconnected.")?;
    let current = state
      .status
      .current
      .lock()
      .map_err(|error| error.to_string())?;
    if !same_display(&current) {
      return Err("The Hardware Display connection changed.".into());
    }
    let Some(screen_on) = current.screen_on else {
      return Err("This display does not report screen power.".into());
    };
    if screen_on == on {
      return Ok(());
    }
    link
      .commands
      .send(Command::ScreenPower { connection_id, on })
      .map_err(|_| "The Hardware Display is disconnected.")?;
    current.run
  };
  let status = Arc::clone(&state.status);
  tauri::async_runtime::spawn_blocking(move || {
    let current = status.current.lock().map_err(|error| error.to_string())?;
    let (current, _) = status
      .changed
      .wait_timeout_while(current, Duration::from_secs(3), |current| {
        current.run == run && same_display(current) && current.screen_on != Some(on)
      })
      .map_err(|error| error.to_string())?;
    if current.run != run || !same_display(&current) {
      return Err("The Hardware Display connection changed.".into());
    }
    if current.screen_on != Some(on) {
      return Err("The Hardware Display did not confirm the screen power change.".into());
    }
    Ok(())
  })
  .await
  .map_err(|error| error.to_string())?
}

//! Hardware Display (PLVS-Hardware, device protocol 1).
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
mod diagnostics;
pub mod firmware;
pub(crate) mod firmware_cache;
mod firmware_catalog;
mod link;
mod message;
mod record;

use plvs_firmware_verifier::{GUITION_10, GUITION_7};

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use crate::persistence::{commands::PersistenceRuntime, HARDWARE_DISPLAY_KEY};
use tauri::{AppHandle, Emitter, Manager, State};

/// All desktop identities expose Hardware Display. Scanning still requires explicit enable.
pub const AVAILABLE: bool = true;

pub use link::LinkEvent;
use link::{Candidate, Command, PortOpening, Sink, Trial};
pub use message::Outgoing;

pub const EVENT: &str = "hardware-display-event";

struct Running {
  commands: Sender<Command>,
  thread: JoinHandle<()>,
  port_opening: Arc<PortOpening>,
  /// The chosen or trial display's USB serial number; `None` only lists candidates.
  display_id: Option<String>,
  trial: Option<Arc<Trial>>,
}

/// The latest connection event of the running link, kept for windows that open later (Settings in
/// Dock is a window of its own). `run` tells a stopped link's late events from the current one's.
#[derive(Default)]
struct Status {
  diagnostics: diagnostics::Snapshot,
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
pub struct HardwareDisplayState {
  running: Mutex<Option<Running>>,
  retiring: Mutex<Option<JoinHandle<()>>>,
  status: Arc<LinkStatus>,
  firmware_update: Arc<std::sync::atomic::AtomicBool>,
  firmware_generation: std::sync::atomic::AtomicU64,
  firmware_candidate: Mutex<Option<firmware::Authorization>>,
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
      status.diagnostics.observe(&event);
      match &event {
        LinkEvent::DeviceStatus { status: device, .. } => {
          if status.screen_on != device.screen_on {
            status.screen_on = device.screen_on;
            self.status.changed.notify_all();
          }
        }
        LinkEvent::Action { .. }
        | LinkEvent::RowsDropped { .. }
        | LinkEvent::StatsScroll { .. } => {}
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
pub struct HardwareDisplayInfo {
  running: bool,
  display_id: Option<String>,
  /// The latest connection event, `None` while stopped or before the first.
  status: Option<LinkEvent>,
  screen_on: Option<bool>,
}

#[tauri::command]
pub fn hardware_display_info(state: State<'_, HardwareDisplayState>) -> HardwareDisplayInfo {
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
  HardwareDisplayInfo {
    running,
    display_id,
    status,
    screen_on,
  }
}

/// The possible displays plugged in, listed without opening their ports.
#[tauri::command]
pub fn hardware_display_displays() -> Result<Vec<Candidate>, String> {
  link::candidates()
}

fn stop(state: &HardwareDisplayState, running: &mut Option<Running>) {
  if let Some(current) = running.take() {
    current.port_opening.cancel();
    let _ = current.commands.send(Command::Stop);
    if let Ok(mut retiring) = state.retiring.lock() {
      *retiring = Some(current.thread);
    }
  }
  if let Ok(mut status) = state.status.current.lock() {
    status.run += 1;
    status.diagnostics = diagnostics::Snapshot::default();
    status.event = None;
    status.screen_on = None;
    state.status.changed.notify_all();
  }
}

fn matches_trial(value: &Value, trial_id: &str, workspace_id: &str) -> bool {
  value.get("trialId").and_then(Value::as_str) == Some(trial_id)
    && value.get("enabled").and_then(Value::as_bool) == Some(true)
    && value.get("displayId").is_none_or(Value::is_null)
    && value.get("workbenchId").and_then(Value::as_str) == Some(workspace_id)
}

#[cfg(test)]
mod trial_tests {
  use super::*;

  #[test]
  fn a_queued_hello_cannot_bind_after_the_enable_changes() {
    let setting = |trial_id: Value| {
      json!({
        "enabled": true, "displayId": null, "workbenchId": "default", "trialId": trial_id,
      })
    };
    assert!(matches_trial(&setting(json!("old")), "old", "default"));
    assert!(!matches_trial(&setting(json!("new")), "old", "default"));
    assert!(!matches_trial(&setting(Value::Null), "old", "default"));
    assert!(!matches_trial(&setting(json!("old")), "old", "another"));
  }
}

fn current_trial(persistence: &PersistenceRuntime, trial_id: &str) -> Result<bool, String> {
  persistence.with_session_raw(|session| {
    let preference = session
      .library()
      .read_global_preference(HARDWARE_DISPLAY_KEY)
      .map_err(|error| error.to_string())?;
    Ok(preference.is_some_and(|pref| matches_trial(&pref.value, trial_id, session.workspace_id())))
  })
}

fn open_current_trial(
  persistence: &PersistenceRuntime,
  trial_id: &str,
  port: &link::Port,
  opening: &Arc<PortOpening>,
) -> Option<link::DisplayPortResult> {
  use link::SearchCode;
  // A busy Library may wait off-thread. Neither the persistence session nor the local
  // cancellation mutex should be held while waiting for a peer's transaction.
  let (library, workspace_id) = match persistence
    .with_session_raw(|session| Ok((session.library().clone(), session.workspace_id().to_owned())))
  {
    Ok(context) => context,
    Err(error) => return Some(Err((SearchCode::OpenFailed, error))),
  };
  let cancellation = Arc::clone(opening);
  let result = library.with_locked_global_preference(
    HARDWARE_DISPLAY_KEY,
    move || cancellation.is_cancelled(),
    |pref| {
      if !pref.is_some_and(|pref| matches_trial(&pref.value, trial_id, &workspace_id)) {
        return Some(Err((
          SearchCode::ChooseDisplay,
          "This display trial was superseded.".into(),
        )));
      }
      let candidate = match link::sole_trial_port() {
        Ok(candidate) => candidate,
        Err(error) => return Some(Err((SearchCode::ListFailed, error))),
      };
      if candidate.as_ref() != Some(port) {
        return Some(Err((
          SearchCode::ChooseDisplay,
          "The available USB displays changed.".into(),
        )));
      }
      opening.claim(|| link::open_display_port(port))
    },
  );
  result.unwrap_or_else(|error| {
    (!opening.is_cancelled()).then(|| Err((SearchCode::OpenFailed, error.to_string())))
  })
}

/// Starts the link for a chosen display or tries one USB candidate on explicit enable.
#[tauri::command]
pub fn hardware_display_start(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  display_id: Option<String>,
  trial_id: Option<String>,
) -> Result<(), String> {
  let display_id = display_id.filter(|id| !id.trim().is_empty());
  let mut running = state
    .running
    .lock()
    .map_err(|_| "Hardware Display state poisoned".to_string())?;
  state.ensure_idle()?;
  let trial_port = if let Some(id) = trial_id.filter(|_| display_id.is_none()) {
    if !current_trial(&persistence, &id)?
      || running
        .as_ref()
        .and_then(|current| current.trial.as_ref())
        .is_some_and(|trial| trial.id == id)
    {
      return Ok(());
    }
    let Some(port) = link::sole_trial_port()? else {
      return Ok(());
    };
    Some((port, Arc::new(Trial::new(id))))
  } else {
    if let Some(current) = running.as_ref() {
      let same_selected = current.trial.is_none()
        && current.display_id == display_id
        && !current.thread.is_finished();
      let same_trial = display_id.is_none()
        && current
          .trial
          .as_ref()
          .is_some_and(|trial| current_trial(&persistence, &trial.id).unwrap_or(false));
      if same_selected || same_trial {
        return Ok(());
      }
    }
    None
  };
  let display_id = trial_port
    .as_ref()
    .map(|(port, _)| port.serial.clone())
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
    app: app.clone(),
    status: Arc::clone(&state.status),
    run,
  });
  let serial = display_id.clone();
  let trial = trial_port.as_ref().map(|(_, trial)| Arc::clone(trial));
  let port_opening = Arc::new(PortOpening::default());
  let worker_opening = Arc::clone(&port_opening);
  let retiring = state
    .retiring
    .lock()
    .map_err(|error| error.to_string())?
    .take();
  let thread = std::thread::Builder::new()
    .name("hardware-display".into())
    .spawn(move || {
      // A replacement must wait for our previous handle to close, without blocking Settings.
      if let Some(previous) = retiring {
        let _ = previous.join();
      }
      link::run(
        serial,
        trial_port,
        host,
        receiver,
        sink,
        &worker_opening,
        |id, port, opening| {
          open_current_trial(&app.state::<PersistenceRuntime>(), id, port, opening)
        },
      );
    })
    .map_err(|e| format!("cannot start the Hardware Display: {e}"))?;
  *running = Some(Running {
    commands,
    thread,
    port_opening,
    display_id,
    trial,
  });
  Ok(())
}

/// Bind a verified Hello only to the saved enable that started this trial. No optimistic setting
/// write can promote the worker: the Library first saves the matching preference revision.
#[tauri::command]
pub fn hardware_display_adopt_trial(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  trial_id: String,
  connection_id: u64,
) -> Result<bool, String> {
  let mut running = state.running.lock().map_err(|error| error.to_string())?;
  let Some(current) = running.as_mut() else {
    return Ok(false);
  };
  let Some(trial) = current.trial.as_ref().filter(|trial| trial.id == trial_id) else {
    return Ok(false);
  };
  let adopted = trial.adopt(|deadline| {
    let mut status = state
      .status
      .current
      .lock()
      .map_err(|error| error.to_string())?;
    let Some(mut event) = status.event.clone() else {
      return Ok(false);
    };
    let LinkEvent::Connected {
      connection_id: observed,
      hello,
      trial_id: observed_trial,
      ..
    } = &mut event
    else {
      return Ok(false);
    };
    if *observed != connection_id || observed_trial.as_deref() != Some(trial_id.as_str()) {
      return Ok(false);
    }
    let saved = persistence.with_session_raw(|session| {
      let library = session.library();
      let Some(mut pref) = library
        .read_global_preference(HARDWARE_DISPLAY_KEY)
        .map_err(|error| error.to_string())?
      else {
        return Ok(false);
      };
      if !matches_trial(&pref.value, &trial_id, session.workspace_id()) {
        return Ok(false);
      }
      let Some(value) = pref.value.as_object_mut() else {
        return Ok(false);
      };
      value.remove("trialId");
      value.insert("adoptedTrialId".into(), json!(trial_id));
      value.insert("displayId".into(), json!(hello.device_id));
      value.insert("displayModel".into(), json!(hello.model));
      match library.try_set_global_preference_before(
        HARDWARE_DISPLAY_KEY,
        pref.revision,
        &pref.value,
        deadline,
      ) {
        Ok(saved) => Ok(saved.is_some()),
        Err(crate::persistence::LibraryError::Conflict(_)) => Ok(false),
        Err(error) => Err(error.to_string()),
      }
    })?;
    if saved {
      *observed_trial = None;
      status.event = Some(event.clone());
      let _ = app.emit(EVENT, event);
    }
    Ok(saved)
  })?;
  if adopted {
    current.trial = None;
  }
  Ok(adopted)
}

/// Stops the link and tells every window of this Workbench, so views showing which Workbench
/// drives the display stop counting this one.
#[tauri::command]
pub fn hardware_display_stop(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
) -> Result<(), String> {
  let was_running = {
    let mut running = state.running.lock().map_err(|e| e.to_string())?;
    state.ensure_idle()?;
    let was = running.is_some();
    stop(&state, &mut running);
    was
  };
  if was_running {
    let _ = app.emit(EVENT, serde_json::json!({ "state": "stopped" }));
  }
  Ok(())
}

/// Queues content for the display. Dropped silently when the link is not running or not
/// connected; the frontend resends Config and State on every `connected` event.
#[tauri::command]
pub fn hardware_display_send(
  connection_id: u64,
  message: Outgoing,
  following: Option<Vec<Outgoing>>,
  state: State<'_, HardwareDisplayState>,
) -> Result<(), String> {
  let running = state.running.lock().map_err(|e| e.to_string())?;
  if let Some(current) = running.as_ref() {
    queue_display_messages(
      &current.commands,
      connection_id,
      message,
      following.unwrap_or_default(),
    )?;
  }
  Ok(())
}

/// Validate the whole submission before accepting its prefix. Config, State
/// and ordered control messages always have their own acknowledgement.
/// Each row still follows the worker's normal connection and budget checks.
fn queue_display_messages(
  commands: &Sender<Command>,
  connection_id: u64,
  first: Outgoing,
  following: Vec<Outgoing>,
) -> Result<(), String> {
  fn row_generation(message: &Outgoing) -> Option<u32> {
    match message {
      Outgoing::History { generation, .. } | Outgoing::PanelRows { generation, .. } => {
        Some(*generation)
      }
      _ => None,
    }
  }
  if !following.is_empty() {
    let generation = row_generation(&first);
    if following.len() >= 8
      || generation.is_none()
      || following
        .iter()
        .any(|row| row_generation(row) != generation)
    {
      return Err("Invalid Hardware Display history batch".into());
    }
  }
  for message in std::iter::once(first).chain(following) {
    commands
      .send(Command::Send(connection_id, message))
      .map_err(|_| "Hardware Display link closed".to_string())?;
  }
  Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ScreenshotFormat {
  pub native_width: u32,
  pub native_height: u32,
  pub clockwise: u16,
}

impl ScreenshotFormat {
  fn byte_len(self) -> usize {
    (self.native_width * self.native_height * 2) as usize
  }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct DisplayFrame {
  pub format: ScreenshotFormat,
  pub bytes: Vec<u8>,
}

impl HardwareDisplayState {
  /// The WebView may already have requested a stop, or vanished without one.
  /// Give the USB worker a bounded chance to finish its last write in either case.
  pub(crate) fn shutdown(&self) {
    let deadline = Instant::now() + Duration::from_millis(250);
    let mut running = loop {
      match self.running.try_lock() {
        Ok(guard) => break guard,
        Err(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(2)),
        Err(_) => return,
      }
    };
    let worker = match running.take() {
      Some(current) => {
        current.port_opening.cancel_on_exit();
        let _ = current.commands.send(Command::Stop);
        Some(current.thread)
      }
      None => self.retiring.try_lock().ok().and_then(|mut old| old.take()),
    };
    drop(running);
    if let Some(worker) = worker {
      while !worker.is_finished() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(2));
      }
    }
  }

  pub(crate) fn ensure_idle(&self) -> Result<(), String> {
    if self
      .firmware_update
      .load(std::sync::atomic::Ordering::Acquire)
    {
      Err(firmware_cache::BUSY.into())
    } else {
      Ok(())
    }
  }

  pub(crate) fn feedback_snapshot(&self) -> Value {
    self
      .status
      .current
      .try_lock()
      .map(|s| s.diagnostics.export())
      .unwrap_or_else(|_| json!({"status":"busy"}))
  }

  pub(crate) fn screenshot(&self, connection_id: u64) -> Result<DisplayFrame, String> {
    self.ensure_idle()?;
    let timeout = Duration::from_secs(5);
    let (result, reply) = mpsc::channel();
    self
      .running
      .lock()
      .map_err(|e| e.to_string())?
      .as_ref()
      .ok_or("No connected Hardware Display.")?
      .commands
      .send(Command::Screenshot {
        connection_id,
        deadline: std::time::Instant::now() + timeout,
        result,
      })
      .map_err(|_| "The Hardware Display disconnected.")?;
    reply
      .recv_timeout(timeout)
      .map_err(|_| "The display screenshot did not complete.")?
  }
}

/// Change the screen power for the connection the UI observed, and wait for the device's state.
/// Requests from an earlier connection cannot affect the display after a reconnect or handover.
#[tauri::command]
pub async fn hardware_display_set_screen_on(
  state: State<'_, HardwareDisplayState>,
  display_id: String,
  connection_id: u64,
  on: bool,
) -> Result<(), String> {
  state.ensure_idle()?;
  let same_display = move |status: &Status| {
    matches!(
      &status.event,
      Some(LinkEvent::Connected { hello, connection_id: current, trial_id: None, .. })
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

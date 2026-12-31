use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fmt;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Emitter;

use super::protocol::{JsonRpcError, JsonRpcRequest, JsonRpcResponse};

pub const AGENT_CONTROL_REQUEST_EVENT: &str = "agent-control://request";
pub const DEFAULT_MAX_PENDING_REQUESTS: usize = 8;
pub const DEFAULT_RESPONSE_TIMEOUT: Duration = Duration::from_secs(10);

/// Long-poll methods whose frontend budget is set by the caller, not by the default above.
const APP_WAIT_METHOD: &str = "app.wait";
const FILE_WAIT_METHOD: &str = "transport.file.wait";
const MEASUREMENT_WAIT_METHOD: &str = "measurement.wait";
const MEASUREMENT_WAIT_UNTIL_METHOD: &str = "measurement.waitUntil";
const VISUAL_RECORDING_WAIT_METHOD: &str = "visual.recording.wait";
const VISUAL_RECORDING_STOP_METHOD: &str = "visual.recording.stop";
const VISUAL_RECORDING_STOP_TIMEOUT: Duration = Duration::from_secs(10);
/// Quit PLVS waits for every workbench to stop and save, and Open Workbench for a new process to
/// register; both answer outside the serialized queue within this budget.
const WORKBENCH_LIFECYCLE_METHODS: [&str; 2] = ["workbench.quitAll", "workbench.open"];
const WORKBENCH_LIFECYCLE_TIMEOUT: Duration = Duration::from_secs(25);
const DEVELOPMENT_PERFORMANCE_STALL_METHOD: &str = "dev.performance.stall";
const MIN_DEVELOPMENT_PERFORMANCE_STALL_MS: u64 = 100;
const MAX_DEVELOPMENT_PERFORMANCE_STALL_MS: u64 = 30_000;
/// Mirrors the long-wait contracts the frontend validates.
const DEFAULT_WAIT_TIMEOUT_MS: u64 = 30_000;
const MIN_WAIT_TIMEOUT_MS: u64 = 100;
const MAX_WAIT_TIMEOUT_MS: u64 = 300_000;
/// Grace the broker allows on top of the frontend's own budget, so the frontend's answer —
/// including its own `outcome: "timeout"` — always wins the race against this timer.
const BROKER_GRACE: Duration = Duration::from_secs(1);
/// The client waits one grace period longer again, for the same reason.
pub const CLIENT_GRACE: Duration = Duration::from_secs(2);

/// How long the frontend itself may take to answer this request.
///
/// Every layer between the caller and the frontend has to agree on this, or whichever one gives up
/// first replaces the real outcome with its own error. Long-running methods deliberately hold a
/// request open, so they need more than the default.
/// The value is clamped rather than trusted: the frontend rejects out-of-range duration fields,
/// but the broker has to pick its own deadline before the frontend ever sees the request, and an
/// unbounded one would pin a pending slot.
pub fn frontend_budget(request: &JsonRpcRequest) -> Duration {
  extended_budget(request).unwrap_or(DEFAULT_RESPONSE_TIMEOUT)
}

/// The caller-supplied budget for long-running methods. `None` for every other method,
/// which leaves the broker free to keep using its own configured default.
fn extended_budget(request: &JsonRpcRequest) -> Option<Duration> {
  if request.method == VISUAL_RECORDING_STOP_METHOD {
    return Some(VISUAL_RECORDING_STOP_TIMEOUT);
  }
  if WORKBENCH_LIFECYCLE_METHODS.contains(&request.method.as_str()) {
    return Some(WORKBENCH_LIFECYCLE_TIMEOUT);
  }
  if request.method == DEVELOPMENT_PERFORMANCE_STALL_METHOD {
    let milliseconds = request
      .params
      .get("milliseconds")
      .and_then(Value::as_u64)
      .unwrap_or(MIN_DEVELOPMENT_PERFORMANCE_STALL_MS)
      .clamp(
        MIN_DEVELOPMENT_PERFORMANCE_STALL_MS,
        MAX_DEVELOPMENT_PERFORMANCE_STALL_MS,
      );
    return Some(Duration::from_millis(milliseconds));
  }
  if !matches!(
    request.method.as_str(),
    APP_WAIT_METHOD
      | FILE_WAIT_METHOD
      | MEASUREMENT_WAIT_METHOD
      | MEASUREMENT_WAIT_UNTIL_METHOD
      | VISUAL_RECORDING_WAIT_METHOD
  ) {
    return None;
  }
  let milliseconds = request
    .params
    .get("timeoutMs")
    .and_then(Value::as_u64)
    .unwrap_or(DEFAULT_WAIT_TIMEOUT_MS)
    .clamp(MIN_WAIT_TIMEOUT_MS, MAX_WAIT_TIMEOUT_MS);
  Some(Duration::from_millis(milliseconds))
}

pub trait FrontendEmitter: Send + Sync {
  fn emit(&self, request: &JsonRpcRequest) -> Result<(), String>;

  fn cancel(&self, _request_id: &str) -> Result<(), String> {
    Ok(())
  }
}

#[derive(Debug, Clone, PartialEq)]
pub enum FrontendOutcome {
  Success(Value),
  Error(JsonRpcError),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerErrorReason {
  FrontendNotReady,
  FrontendUnavailable,
  DuplicateRequest,
  Busy,
  DeliveryFailed,
  Timeout,
  ClientDisconnected,
  Shutdown,
  UnknownRequest,
  InvalidResponse,
  Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BrokerError {
  pub reason: BrokerErrorReason,
  pub message: String,
}

impl BrokerError {
  pub fn new(reason: BrokerErrorReason, message: impl Into<String>) -> Self {
    Self {
      reason,
      message: message.into(),
    }
  }

  pub fn rpc_error(&self) -> JsonRpcError {
    let code = match self.reason {
      BrokerErrorReason::FrontendNotReady => -32003,
      BrokerErrorReason::FrontendUnavailable => -32004,
      BrokerErrorReason::DuplicateRequest => -32005,
      BrokerErrorReason::Busy => -32006,
      BrokerErrorReason::DeliveryFailed => -32007,
      BrokerErrorReason::Timeout => -32008,
      BrokerErrorReason::Shutdown => -32009,
      BrokerErrorReason::UnknownRequest => -32010,
      BrokerErrorReason::InvalidResponse => -32011,
      BrokerErrorReason::Disabled => -32012,
      BrokerErrorReason::ClientDisconnected => -32013,
    };
    JsonRpcError {
      code,
      message: self.message.clone(),
      // `layer` says the request never produced a valid app result, so the caller can keep the
      // real reason and still classify it as a transport failure. It also separates this `busy`
      // — the broker's pending limit — from the frontend's own `busy` for concurrent waits.
      data: serde_json::json!({ "reason": self.reason, "layer": "transport" }),
    }
  }
}

impl fmt::Display for BrokerError {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter.write_str(&self.message)
  }
}

impl std::error::Error for BrokerError {}

type DeliverySender = SyncSender<Result<(), BrokerError>>;

struct FrontendSubmission {
  outcome: FrontendOutcome,
  delivery: Option<DeliverySender>,
}

type PendingSender = SyncSender<Result<FrontendSubmission, BrokerError>>;

struct BrokerInner {
  ready: bool,
  shutdown: bool,
  pending: HashMap<String, PendingSender>,
}

struct BrokerCore {
  emitter: Arc<dyn FrontendEmitter>,
  max_pending: usize,
  response_timeout: Duration,
  inner: Mutex<BrokerInner>,
}

#[derive(Clone)]
pub struct Broker {
  core: Arc<BrokerCore>,
}

impl Broker {
  pub fn new(
    emitter: Arc<dyn FrontendEmitter>,
    max_pending: usize,
    response_timeout: Duration,
  ) -> Self {
    Self {
      core: Arc::new(BrokerCore {
        emitter,
        max_pending,
        response_timeout,
        inner: Mutex::new(BrokerInner {
          ready: false,
          shutdown: false,
          pending: HashMap::new(),
        }),
      }),
    }
  }

  pub fn frontend_ready(&self) -> Result<(), BrokerError> {
    let mut inner = self
      .core
      .inner
      .lock()
      .expect("agent-control broker poisoned");
    if inner.shutdown {
      return Err(BrokerError::new(
        BrokerErrorReason::Shutdown,
        "Agent control is shutting down.",
      ));
    }
    inner.ready = true;
    Ok(())
  }

  pub fn frontend_not_ready(&self) {
    self.fail_all(
      BrokerErrorReason::FrontendUnavailable,
      "The PLVS frontend is no longer available.",
      false,
    );
  }

  pub fn shutdown(&self) {
    self.fail_all(
      BrokerErrorReason::Shutdown,
      "Agent control is shutting down.",
      true,
    );
  }

  fn fail_all(&self, reason: BrokerErrorReason, message: &str, shutdown: bool) {
    let senders = {
      let mut inner = self
        .core
        .inner
        .lock()
        .expect("agent-control broker poisoned");
      inner.ready = false;
      if shutdown {
        inner.shutdown = true;
      }
      inner
        .pending
        .drain()
        .map(|(_, sender)| sender)
        .collect::<Vec<_>>()
    };
    for sender in senders {
      let _ = sender.send(Err(BrokerError::new(reason, message)));
    }
  }

  pub fn dispatch(&self, request: JsonRpcRequest) -> Result<PendingRequest, BrokerError> {
    // Read the deadline before `request` is moved into the pending map. Long-running methods carry
    // their own budget; everything else keeps this broker's configured default.
    let response_timeout =
      extended_budget(&request).map_or(self.core.response_timeout, |budget| budget + BROKER_GRACE);
    let (sender, receiver) = mpsc::sync_channel(1);
    {
      let mut inner = self
        .core
        .inner
        .lock()
        .expect("agent-control broker poisoned");
      if inner.shutdown {
        return Err(BrokerError::new(
          BrokerErrorReason::Shutdown,
          "Agent control is shutting down.",
        ));
      }
      if !inner.ready {
        return Err(BrokerError::new(
          BrokerErrorReason::FrontendNotReady,
          "The PLVS frontend is not ready for agent control.",
        ));
      }
      if inner.pending.contains_key(&request.id) {
        return Err(BrokerError::new(
          BrokerErrorReason::DuplicateRequest,
          format!("Request ID {} is already in flight.", request.id),
        ));
      }
      if inner.pending.len() >= self.core.max_pending {
        return Err(BrokerError::new(
          BrokerErrorReason::Busy,
          "PLVS has reached the agent-control request limit.",
        ));
      }
      inner.pending.insert(request.id.clone(), sender);
    }

    if let Err(error) = self.core.emitter.emit(&request) {
      self.cancel(&request.id);
      return Err(BrokerError::new(
        BrokerErrorReason::DeliveryFailed,
        format!("Unable to deliver the request to the PLVS frontend: {error}"),
      ));
    }

    Ok(PendingRequest {
      audited_action: audited_action(&request),
      request_id: request.id,
      receiver: Some(receiver),
      core: self.core.clone(),
      response_timeout,
      completed: false,
    })
  }

  pub fn respond(&self, request_id: &str, outcome: FrontendOutcome) -> Result<(), BrokerError> {
    self.submit_response(request_id, outcome, None)
  }

  pub fn respond_and_wait_for_delivery(
    &self,
    request_id: &str,
    outcome: FrontendOutcome,
  ) -> Result<(), BrokerError> {
    let (sender, receiver) = mpsc::sync_channel(1);
    self.submit_response(request_id, outcome, Some(sender))?;
    match receiver.recv_timeout(CLIENT_GRACE) {
      Ok(result) => result,
      Err(RecvTimeoutError::Timeout) => Err(BrokerError::new(
        BrokerErrorReason::DeliveryFailed,
        "The agent-control client did not receive the response before the delivery timeout.",
      )),
      Err(RecvTimeoutError::Disconnected) => Err(BrokerError::new(
        BrokerErrorReason::DeliveryFailed,
        "The response delivery confirmation channel closed.",
      )),
    }
  }

  fn submit_response(
    &self,
    request_id: &str,
    outcome: FrontendOutcome,
    delivery: Option<DeliverySender>,
  ) -> Result<(), BrokerError> {
    let sender = self
      .core
      .inner
      .lock()
      .expect("agent-control broker poisoned")
      .pending
      .remove(request_id)
      .ok_or_else(|| {
        BrokerError::new(
          BrokerErrorReason::UnknownRequest,
          format!("Request ID {request_id} is not pending."),
        )
      })?;
    sender
      .send(Ok(FrontendSubmission { outcome, delivery }))
      .map_err(|_| {
        BrokerError::new(
          BrokerErrorReason::UnknownRequest,
          format!("Request ID {request_id} is no longer waiting."),
        )
      })
  }

  fn cancel(&self, request_id: &str) {
    let removed = self
      .core
      .inner
      .lock()
      .expect("agent-control broker poisoned")
      .pending
      .remove(request_id)
      .is_some();
    if removed {
      let _ = self.core.emitter.cancel(request_id);
    }
  }

  #[cfg(test)]
  fn pending_count(&self) -> usize {
    self
      .core
      .inner
      .lock()
      .expect("agent-control broker poisoned")
      .pending
      .len()
  }
}

// Only fixed action names are logged. No client IDs, arguments, tokens, results or error text.
fn audited_action(request: &JsonRpcRequest) -> Option<&'static str> {
  if request
    .params
    .get("dryRun")
    .and_then(serde_json::Value::as_bool)
    == Some(true)
  {
    return None;
  }
  [
    "display.startWeb",
    "display.stopWeb",
    "display.startRemote",
    "display.stopRemote",
    "display.remoteConnection",
    "display.allow",
    "display.deny",
    "display.assign",
    "display.unassign",
    "display.rename",
    "display.resetName",
    "display.forget",
    "desktop.closeChoice",
    "desktop.saveAndQuit",
    "desktop.retryAutostart",
    "panel.confirmPlacement",
    "display.webLink",
    "display.copyWebLink",
    "display.rotateWeb",
    "display.showWebQr",
    "display.closeWebQr",
    "display.showRemoteQr",
    "display.closeRemoteQr",
    "display.issueRemote",
    "display.revokeRemote",
    "firmware.install",
    "firmware.retry",
    "config.reset",
    "config.import",
  ]
  .into_iter()
  .find(|name| *name == request.method)
}

pub struct PendingRequest {
  audited_action: Option<&'static str>,
  request_id: String,
  receiver: Option<Receiver<Result<FrontendSubmission, BrokerError>>>,
  core: Arc<BrokerCore>,
  response_timeout: Duration,
  completed: bool,
}

impl fmt::Debug for PendingRequest {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("PendingRequest")
      .field("request_id", &self.request_id)
      .finish_non_exhaustive()
  }
}

impl PendingRequest {
  pub fn wait(mut self) -> Result<JsonRpcResponse, BrokerError> {
    self
      .wait_submission_until(|| false)
      .map(|submission| submission.response)
  }

  pub fn wait_until<F>(
    &mut self,
    mut client_disconnected: F,
  ) -> Result<JsonRpcResponse, BrokerError>
  where
    F: FnMut() -> bool,
  {
    self
      .wait_submission_until(&mut client_disconnected)
      .map(|submission| submission.response)
  }

  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
  pub(crate) fn wait_with_delivery_until<F>(
    &mut self,
    client_disconnected: F,
  ) -> Result<PendingResponse, BrokerError>
  where
    F: FnMut() -> bool,
  {
    self.wait_submission_until(client_disconnected)
  }

  fn wait_submission_until<F>(
    &mut self,
    mut client_disconnected: F,
  ) -> Result<PendingResponse, BrokerError>
  where
    F: FnMut() -> bool,
  {
    let receiver = self.receiver.take().expect("pending receiver missing");
    let started = std::time::Instant::now();
    let poll_interval = Duration::from_millis(25);
    loop {
      let elapsed = started.elapsed();
      if elapsed >= self.response_timeout {
        self.cancel_pending();
        return Err(BrokerError::new(
          BrokerErrorReason::Timeout,
          "The PLVS frontend did not respond before the timeout.",
        ));
      }
      let remaining = self.response_timeout - elapsed;
      match receiver.recv_timeout(remaining.min(poll_interval)) {
        Ok(Ok(FrontendSubmission {
          outcome: FrontendOutcome::Success(result),
          delivery: _delivery,
        })) => {
          if let Some(action) = self.audited_action {
            log::info!("Agent Control {action} succeeded");
          }
          self.completed = true;
          return Ok(PendingResponse {
            response: JsonRpcResponse::success(self.request_id.clone(), result),
            #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
            delivery: _delivery,
          });
        }
        Ok(Ok(FrontendSubmission {
          outcome: FrontendOutcome::Error(error),
          delivery: _delivery,
        })) => {
          if let Some(action) = self.audited_action {
            log::info!("Agent Control {action} failed");
          }
          self.completed = true;
          return Ok(PendingResponse {
            response: JsonRpcResponse::error(self.request_id.clone(), error),
            #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
            delivery: _delivery,
          });
        }
        Ok(Err(error)) => {
          self.completed = true;
          return Err(error);
        }
        Err(RecvTimeoutError::Disconnected) => {
          self.completed = true;
          return Err(BrokerError::new(
            BrokerErrorReason::FrontendUnavailable,
            "The PLVS frontend response channel closed.",
          ));
        }
        Err(RecvTimeoutError::Timeout) if client_disconnected() => {
          self.cancel_pending();
          return Err(BrokerError::new(
            BrokerErrorReason::ClientDisconnected,
            "The agent-control client disconnected before the response was ready.",
          ));
        }
        Err(RecvTimeoutError::Timeout) => {}
      }
    }
  }

  fn cancel_pending(&mut self) {
    let removed = self
      .core
      .inner
      .lock()
      .expect("agent-control broker poisoned")
      .pending
      .remove(&self.request_id)
      .is_some();
    if removed {
      let _ = self.core.emitter.cancel(&self.request_id);
    }
    self.completed = true;
  }
}

pub(crate) struct PendingResponse {
  pub response: JsonRpcResponse,
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
  delivery: Option<DeliverySender>,
}

impl PendingResponse {
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
  pub fn requires_delivery_confirmation(&self) -> bool {
    self.delivery.is_some()
  }

  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
  pub fn confirm_delivery(self, result: Result<(), BrokerError>) {
    if let Some(sender) = self.delivery {
      let _ = sender.send(result);
    }
  }
}

impl Drop for PendingRequest {
  fn drop(&mut self) {
    if !self.completed {
      let removed = self
        .core
        .inner
        .lock()
        .expect("agent-control broker poisoned")
        .pending
        .remove(&self.request_id)
        .is_some();
      if removed {
        let _ = self.core.emitter.cancel(&self.request_id);
      }
    }
  }
}

pub struct TauriFrontendEmitter {
  app: tauri::AppHandle,
}

impl TauriFrontendEmitter {
  pub fn new(app: tauri::AppHandle) -> Self {
    Self { app }
  }
}

impl FrontendEmitter for TauriFrontendEmitter {
  fn emit(&self, request: &JsonRpcRequest) -> Result<(), String> {
    self
      .app
      .emit_to("main", AGENT_CONTROL_REQUEST_EVENT, request.clone())
      .map_err(|error| error.to_string())
  }

  fn cancel(&self, request_id: &str) -> Result<(), String> {
    self
      .app
      .emit_to(
        "main",
        AGENT_CONTROL_REQUEST_EVENT,
        serde_json::json!({ "type": "cancel", "requestId": request_id }),
      )
      .map_err(|error| error.to_string())
  }
}

#[derive(Default)]
pub struct AgentControlState {
  broker: Mutex<Option<Broker>>,
  /// Whether the main window's bridge is listening. This belongs to the process, not to one
  /// broker: an endpoint restart installs a new broker while the same frontend keeps listening.
  frontend_listening: Mutex<bool>,
}

impl AgentControlState {
  /// Installs the broker for a newly started endpoint. A frontend that announced itself to the
  /// previous broker is still listening, so the new one starts ready; otherwise a restart that
  /// the frontend never sees, such as the handoff to a promoted coordinator, would leave every
  /// request answered with `frontendNotReady` until the window reloaded.
  pub fn install(&self, broker: Broker) {
    let listening = *self
      .frontend_listening
      .lock()
      .expect("agent-control state poisoned");
    if listening {
      let _ = broker.frontend_ready();
    }
    *self.broker.lock().expect("agent-control state poisoned") = Some(broker);
  }

  fn set_frontend_listening(&self, listening: bool) {
    *self
      .frontend_listening
      .lock()
      .expect("agent-control state poisoned") = listening;
  }

  pub fn broker(&self) -> Option<Broker> {
    self
      .broker
      .lock()
      .expect("agent-control state poisoned")
      .clone()
  }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrontendResponse {
  pub request_id: String,
  pub result: Option<Value>,
  pub error: Option<JsonRpcError>,
  #[serde(default)]
  pub await_delivery: bool,
}

fn main_broker(window_label: &str, state: &AgentControlState) -> Result<Broker, String> {
  // The Settings toggle owns endpoint access in both installed and dev-identity builds.
  // Frontend commands still belong exclusively to the main window.
  if window_label != "main" {
    return Err("Only the main PLVS window can handle agent-control requests.".to_string());
  }
  state
    .broker()
    .ok_or_else(|| "Agent control is unavailable for this PLVS process.".to_string())
}

#[tauri::command]
pub fn agent_control_frontend_ready(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AgentControlState>,
) -> Result<(), String> {
  main_broker(window.label(), &state)?
    .frontend_ready()
    .map_err(|error| error.to_string())?;
  state.set_frontend_listening(true);
  Ok(())
}

#[tauri::command]
pub fn agent_control_frontend_not_ready(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AgentControlState>,
) -> Result<(), String> {
  let broker = main_broker(window.label(), &state)?;
  state.set_frontend_listening(false);
  broker.frontend_not_ready();
  Ok(())
}

#[tauri::command]
pub fn agent_control_respond(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AgentControlState>,
  response: FrontendResponse,
) -> Result<(), String> {
  let outcome = match (response.result, response.error) {
    (Some(result), None) => FrontendOutcome::Success(result),
    (None, Some(error)) => FrontendOutcome::Error(error),
    _ => {
      return Err(
        BrokerError::new(
          BrokerErrorReason::InvalidResponse,
          "A frontend response must contain exactly one of result or error.",
        )
        .to_string(),
      )
    }
  };
  let broker = main_broker(window.label(), &state)?;
  let result = if response.await_delivery {
    broker.respond_and_wait_for_delivery(&response.request_id, outcome)
  } else {
    broker.respond(&response.request_id, outcome)
  };
  result.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;
  use std::sync::Mutex;

  #[derive(Default)]
  struct FakeEmitter {
    requests: Mutex<Vec<JsonRpcRequest>>,
    cancellations: Mutex<Vec<String>>,
    fail: bool,
  }

  impl FrontendEmitter for FakeEmitter {
    fn emit(&self, request: &JsonRpcRequest) -> Result<(), String> {
      if self.fail {
        return Err("event unavailable".to_string());
      }
      self.requests.lock().unwrap().push(request.clone());
      Ok(())
    }

    fn cancel(&self, request_id: &str) -> Result<(), String> {
      self
        .cancellations
        .lock()
        .unwrap()
        .push(request_id.to_string());
      Ok(())
    }
  }

  fn request(id: &str) -> JsonRpcRequest {
    JsonRpcRequest {
      id: id.to_string(),
      method: "app.inspect".to_string(),
      params: json!({}),
    }
  }

  #[test]
  fn audit_only_records_fixed_action_names_and_omits_dry_runs() {
    let mut req = request("private-id");
    req.params = json!({"request":"private-token"});
    for name in [
      "display.allow",
      "display.deny",
      "display.assign",
      "display.unassign",
      "display.rename",
      "display.resetName",
      "display.forget",
      "display.startWeb",
      "display.stopWeb",
      "display.startRemote",
      "display.stopRemote",
      "display.remoteConnection",
      "config.reset",
      "config.import",
    ] {
      req.method = name.to_string();
      assert_eq!(audited_action(&req), Some(name));
    }
    req.params = json!({"dryRun":true});
    assert_eq!(audited_action(&req), None);
    req.method = "display.allow private-token".into();
    req.params = json!({});
    assert_eq!(audited_action(&req), None);
  }

  fn broker(limit: usize, timeout: Duration) -> (Broker, Arc<FakeEmitter>) {
    let emitter = Arc::new(FakeEmitter::default());
    (Broker::new(emitter.clone(), limit, timeout), emitter)
  }

  #[test]
  fn main_window_can_ready_and_answer_requests_in_either_build_identity() {
    let state = AgentControlState::default();
    let (installed, emitter) = broker(4, Duration::from_secs(1));
    state.install(installed.clone());
    let frontend = main_broker("main", &state).unwrap();
    frontend.frontend_ready().unwrap();
    let pending = installed.dispatch(request("installed-app")).unwrap();
    assert_eq!(emitter.requests.lock().unwrap().len(), 1);
    frontend
      .respond(
        "installed-app",
        FrontendOutcome::Success(json!({ "ok": true })),
      )
      .unwrap();
    assert_eq!(
      serde_json::to_value(pending.wait().unwrap()).unwrap()["result"],
      json!({ "ok": true })
    );
    frontend.frontend_not_ready();
    assert_eq!(
      installed
        .dispatch(request("after-unmount"))
        .unwrap_err()
        .reason,
      BrokerErrorReason::FrontendNotReady
    );
  }

  #[test]
  fn a_restarted_endpoint_stays_ready_for_a_frontend_that_is_still_listening() {
    let state = AgentControlState::default();
    let (first, _) = broker(4, Duration::from_secs(1));
    state.install(first.clone());
    first.frontend_ready().unwrap();
    state.set_frontend_listening(true);

    // Coordinator promotion: the endpoint stops and a new broker is installed, unseen by the
    // frontend, which therefore never announces itself again.
    first.shutdown();
    let (second, emitter) = broker(4, Duration::from_secs(1));
    state.install(second.clone());

    second.dispatch(request("after-handoff")).unwrap();
    assert_eq!(emitter.requests.lock().unwrap().len(), 1);
  }

  #[test]
  fn a_new_endpoint_waits_for_a_frontend_that_is_not_listening() {
    let state = AgentControlState::default();
    let (first, _) = broker(4, Duration::from_secs(1));
    state.install(first);
    state.set_frontend_listening(false);
    let (second, _) = broker(4, Duration::from_secs(1));
    state.install(second.clone());
    assert_eq!(
      second.dispatch(request("before-ready")).unwrap_err().reason,
      BrokerErrorReason::FrontendNotReady
    );
  }

  #[test]
  fn delivery_aware_response_waits_for_the_transport_confirmation() {
    let (broker, _) = broker(4, Duration::from_secs(1));
    broker.frontend_ready().unwrap();
    let mut pending = broker.dispatch(request("delivery-aware")).unwrap();
    let responder = broker.clone();
    let response_thread = std::thread::spawn(move || {
      responder.respond_and_wait_for_delivery(
        "delivery-aware",
        FrontendOutcome::Success(json!({ "persisted": true })),
      )
    });

    let delivery = pending.wait_with_delivery_until(|| false).unwrap();
    assert_eq!(
      serde_json::to_value(&delivery.response).unwrap()["result"],
      json!({ "persisted": true })
    );
    assert!(!response_thread.is_finished());
    delivery.confirm_delivery(Ok(()));
    assert!(response_thread.join().unwrap().is_ok());
  }

  #[test]
  fn frontend_access_requires_the_main_window_and_an_installed_broker() {
    let state = AgentControlState::default();
    assert!(main_broker("main", &state).is_err());
    let (installed, _) = broker(4, Duration::from_secs(1));
    state.install(installed);
    assert!(main_broker("dock-editor", &state).is_err());
    assert!(main_broker("", &state).is_err());
  }

  fn wait_request(id: &str, method: &str, params: Value) -> JsonRpcRequest {
    JsonRpcRequest {
      id: id.to_string(),
      method: method.to_string(),
      params,
    }
  }

  #[test]
  fn long_running_requests_carry_bounded_frontend_budgets() {
    assert_eq!(frontend_budget(&request("plain")), DEFAULT_RESPONSE_TIMEOUT);
    // The documented default, for a caller that omits the field entirely.
    assert_eq!(
      frontend_budget(&wait_request(
        "default",
        APP_WAIT_METHOD,
        json!({ "afterRevision": 0 })
      )),
      Duration::from_millis(DEFAULT_WAIT_TIMEOUT_MS)
    );
    assert_eq!(
      frontend_budget(&wait_request(
        "explicit",
        MEASUREMENT_WAIT_METHOD,
        json!({ "timeoutMs": 30_000 })
      )),
      Duration::from_millis(30_000)
    );
    assert_eq!(
      frontend_budget(&wait_request(
        "predicate",
        MEASUREMENT_WAIT_UNTIL_METHOD,
        json!({ "timeoutMs": 12_345 })
      )),
      Duration::from_millis(12_345)
    );
    // Never trusted: the broker picks its deadline before the frontend can reject the value.
    assert_eq!(
      frontend_budget(&wait_request(
        "huge",
        APP_WAIT_METHOD,
        json!({ "timeoutMs": 999_999_999_u64 })
      )),
      Duration::from_millis(MAX_WAIT_TIMEOUT_MS)
    );
    assert_eq!(
      frontend_budget(&wait_request(
        "tiny",
        MEASUREMENT_WAIT_METHOD,
        json!({ "timeoutMs": 1 })
      )),
      Duration::from_millis(MIN_WAIT_TIMEOUT_MS)
    );
    assert_eq!(
      frontend_budget(&wait_request(
        "visual-wait",
        VISUAL_RECORDING_WAIT_METHOD,
        json!({ "timeoutMs": 45_000 })
      )),
      Duration::from_millis(45_000)
    );
    assert_eq!(
      frontend_budget(&wait_request(
        "visual-stop",
        VISUAL_RECORDING_STOP_METHOD,
        json!({})
      )),
      VISUAL_RECORDING_STOP_TIMEOUT
    );
    for method in WORKBENCH_LIFECYCLE_METHODS {
      assert_eq!(
        frontend_budget(&wait_request(
          "workbench",
          method,
          json!({ "expectedRevision": 0 })
        )),
        WORKBENCH_LIFECYCLE_TIMEOUT
      );
    }
    assert_eq!(
      frontend_budget(&wait_request(
        "development-stall",
        DEVELOPMENT_PERFORMANCE_STALL_METHOD,
        json!({ "milliseconds": 12_100 })
      )),
      Duration::from_millis(12_100)
    );
    assert_eq!(
      frontend_budget(&wait_request(
        "development-stall-huge",
        DEVELOPMENT_PERFORMANCE_STALL_METHOD,
        json!({ "milliseconds": 999_999_u64 })
      )),
      Duration::from_millis(MAX_DEVELOPMENT_PERFORMANCE_STALL_MS)
    );
  }

  #[test]
  fn a_long_poll_outlives_the_brokers_default_response_timeout() {
    // A default far shorter than the wait's own budget: before per-request deadlines, this is
    // exactly the shape that failed every `app.wait` longer than ten seconds.
    let (broker, _) = broker(4, Duration::from_millis(20));
    broker.frontend_ready().unwrap();

    let pending = broker
      .dispatch(wait_request(
        "wait-1",
        APP_WAIT_METHOD,
        json!({ "timeoutMs": 100 }),
      ))
      .unwrap();
    let responder = broker.clone();
    let answered = std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(120));
      responder.respond(
        "wait-1",
        FrontendOutcome::Success(json!({ "outcome": "timeout" })),
      )
    });

    let response = pending.wait().unwrap();
    answered.join().unwrap().unwrap();
    assert_eq!(
      serde_json::to_value(response).unwrap()["result"]["outcome"],
      "timeout"
    );

    // Anything that is not a long poll still answers to the configured default.
    let plain = broker.dispatch(request("plain")).unwrap();
    assert_eq!(plain.wait().unwrap_err().reason, BrokerErrorReason::Timeout);
  }

  #[test]
  fn starts_not_ready_and_does_not_queue_boot_requests() {
    let (broker, emitter) = broker(2, Duration::from_secs(1));
    let error = broker.dispatch(request("one")).unwrap_err();
    assert_eq!(error.reason, BrokerErrorReason::FrontendNotReady);
    assert_eq!(broker.pending_count(), 0);
    assert!(emitter.requests.lock().unwrap().is_empty());
  }

  #[test]
  fn bounds_pending_work_and_rejects_duplicate_ids() {
    let (broker, emitter) = broker(2, Duration::from_secs(1));
    broker.frontend_ready().unwrap();
    let first = broker.dispatch(request("one")).unwrap();
    assert_eq!(
      broker.dispatch(request("one")).unwrap_err().reason,
      BrokerErrorReason::DuplicateRequest
    );
    let second = broker.dispatch(request("two")).unwrap();
    assert_eq!(
      broker.dispatch(request("three")).unwrap_err().reason,
      BrokerErrorReason::Busy
    );
    assert_eq!(broker.pending_count(), 2);
    assert_eq!(emitter.requests.lock().unwrap().len(), 2);
    drop(first);
    drop(second);
    assert_eq!(*emitter.cancellations.lock().unwrap(), vec!["one", "two"]);
    assert_eq!(broker.pending_count(), 0);
  }

  #[test]
  fn exactly_the_matching_response_resolves_a_request_once() {
    let (broker, _) = broker(2, Duration::from_secs(1));
    broker.frontend_ready().unwrap();
    let pending_one = broker.dispatch(request("one")).unwrap();
    let pending_two = broker.dispatch(request("two")).unwrap();

    assert_eq!(
      broker
        .respond("missing", FrontendOutcome::Success(json!({})))
        .unwrap_err()
        .reason,
      BrokerErrorReason::UnknownRequest
    );
    broker
      .respond("two", FrontendOutcome::Success(json!({ "revision": 4 })))
      .unwrap();
    let response = pending_two.wait().unwrap();
    assert_eq!(
      serde_json::to_value(response).unwrap()["result"]["revision"],
      4
    );
    assert_eq!(broker.pending_count(), 1);
    assert_eq!(
      broker
        .respond("two", FrontendOutcome::Success(json!({})))
        .unwrap_err()
        .reason,
      BrokerErrorReason::UnknownRequest
    );

    broker
      .respond(
        "one",
        FrontendOutcome::Error(JsonRpcError {
          code: -32004,
          message: "conflict".to_string(),
          data: json!({ "reason": "revisionConflict" }),
        }),
      )
      .unwrap();
    let response = pending_one.wait().unwrap();
    assert_eq!(
      serde_json::to_value(response).unwrap()["error"]["code"],
      -32004
    );
  }

  #[test]
  fn timeout_teardown_and_shutdown_remove_pending_entries() {
    let (broker, _) = broker(4, Duration::from_millis(1));
    broker.frontend_ready().unwrap();
    let timed_out = broker.dispatch(request("timeout")).unwrap();
    assert_eq!(
      timed_out.wait().unwrap_err().reason,
      BrokerErrorReason::Timeout
    );
    assert_eq!(broker.pending_count(), 0);

    let teardown = broker.dispatch(request("teardown")).unwrap();
    broker.frontend_not_ready();
    assert_eq!(
      teardown.wait().unwrap_err().reason,
      BrokerErrorReason::FrontendUnavailable
    );
    assert_eq!(broker.pending_count(), 0);

    broker.frontend_ready().unwrap();
    let shutdown = broker.dispatch(request("shutdown")).unwrap();
    broker.shutdown();
    assert_eq!(
      shutdown.wait().unwrap_err().reason,
      BrokerErrorReason::Shutdown
    );
    assert_eq!(broker.pending_count(), 0);
    assert_eq!(
      broker.frontend_ready().unwrap_err().reason,
      BrokerErrorReason::Shutdown
    );
  }

  #[test]
  fn failed_event_delivery_never_leaves_a_pending_request() {
    let emitter = Arc::new(FakeEmitter {
      requests: Mutex::new(Vec::new()),
      cancellations: Mutex::new(Vec::new()),
      fail: true,
    });
    let broker = Broker::new(emitter, 2, Duration::from_secs(1));
    broker.frontend_ready().unwrap();
    assert_eq!(
      broker.dispatch(request("one")).unwrap_err().reason,
      BrokerErrorReason::DeliveryFailed
    );
    assert_eq!(broker.pending_count(), 0);
  }

  #[test]
  fn client_disconnect_cancels_the_pending_frontend_request() {
    let (broker, _) = broker(2, Duration::from_secs(1));
    broker.frontend_ready().unwrap();
    let mut pending = broker.dispatch(request("one")).unwrap();

    assert_eq!(
      pending.wait_until(|| true).unwrap_err().reason,
      BrokerErrorReason::ClientDisconnected
    );
    assert_eq!(broker.pending_count(), 0);
  }
}

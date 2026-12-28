use std::{
  fs::{self, File, OpenOptions},
  path::{Path, PathBuf},
  sync::Mutex,
  time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use super::write_json_atomic;
use fs4::{FileExt, TryLockError};
use serde::{Deserialize, Serialize};

/// How long a stale instance's acknowledgement is kept for an issuer that may still be waiting.
/// Well above the frontend's 10-second coordinated-operation wait.
const ACKNOWLEDGEMENT_RETENTION: Duration = Duration::from_secs(60);
const COMMAND_SCHEMA_VERSION: u32 = 1;
pub(super) const TRANSIENT_COMMAND_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCommand {
  schema_version: u32,
  pub command_id: String,
  pub operation_id: String,
  pub instance_id: String,
  pub action: String,
  #[serde(default)]
  pub payload: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub expires_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCommandAck {
  schema_version: u32,
  pub command_id: String,
  pub operation_id: String,
  pub instance_id: String,
  pub outcome: String,
  pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuedRuntimeCommand {
  pub command_id: String,
  pub instance_id: String,
}

#[derive(Debug, Clone)]
pub struct RuntimeCommandMailbox {
  directory: PathBuf,
}

#[derive(Debug, Default)]
pub struct RuntimeOperationCoordinator {
  lease: Mutex<Option<RuntimeOperationLease>>,
}

#[derive(Debug)]
struct RuntimeOperationLease {
  operation_id: String,
  file: File,
}

impl RuntimeOperationCoordinator {
  pub(crate) fn try_launch_admission(identity_root: &Path) -> Result<Option<File>, String> {
    let path = identity_root.join("runtime").join("operation.lock");
    if let Some(parent) = path.parent() {
      fs::create_dir_all(parent)
        .map_err(|error| format!("Unable to create runtime operation directory: {error}"))?;
    }
    let file = OpenOptions::new()
      .read(true)
      .write(true)
      .create(true)
      .truncate(false)
      .open(path)
      .map_err(|error| format!("Unable to open runtime operation lock: {error}"))?;
    match FileExt::try_lock(&file) {
      Ok(()) => Ok(Some(file)),
      Err(TryLockError::WouldBlock) => Ok(None),
      Err(TryLockError::Error(error)) => {
        Err(format!("Unable to lock the runtime operation: {error}"))
      }
    }
  }

  pub fn require_idle(&self) -> Result<(), String> {
    if self
      .lease
      .lock()
      .expect("runtime operation lease poisoned")
      .is_none()
    {
      Ok(())
    } else {
      Err("Another identity-wide PLVS operation is already running.".to_string())
    }
  }

  pub fn begin(&self, identity_root: &Path, operation_id: &str) -> Result<(), String> {
    validate_component(operation_id)?;
    let mut lease = self.lease.lock().expect("runtime operation lease poisoned");
    if let Some(current) = lease.as_ref() {
      return if current.operation_id == operation_id {
        Ok(())
      } else {
        Err("Another identity-wide PLVS operation is already running.".to_string())
      };
    }
    let file = Self::try_launch_admission(identity_root)?.ok_or_else(|| {
      // Admission is already denied. Only distinguish a live firmware reservation
      // for the user, without taking the display lock during a normal operation.
      use crate::hardware_display::firmware_cache::{idle_guard, BUSY};
      if idle_guard(identity_root).is_err_and(|reason| reason == BUSY) {
        BUSY.to_owned()
      } else {
        "Another identity-wide PLVS operation is already running.".to_string()
      }
    })?;
    *lease = Some(RuntimeOperationLease {
      operation_id: operation_id.to_string(),
      file,
    });
    Ok(())
  }

  pub fn require_owner(&self, operation_id: &str) -> Result<(), String> {
    let lease = self.lease.lock().expect("runtime operation lease poisoned");
    if lease.as_ref().map(|lease| lease.operation_id.as_str()) == Some(operation_id) {
      Ok(())
    } else {
      Err("This process does not own the identity-wide PLVS operation.".to_string())
    }
  }

  pub fn finish(&self, operation_id: &str) -> Result<(), String> {
    self.require_owner(operation_id)?;
    let lease = self
      .lease
      .lock()
      .expect("runtime operation lease poisoned")
      .take()
      .expect("owned runtime operation lease disappeared");
    FileExt::unlock(&lease.file)
      .map_err(|error| format!("Unable to release the runtime operation: {error}"))
  }
}

impl RuntimeCommandMailbox {
  pub fn open(identity_root: &Path) -> Result<Self, String> {
    let directory = identity_root.join("runtime").join("commands");
    fs::create_dir_all(directory.join("pending"))
      .and_then(|_| fs::create_dir_all(directory.join("acks")))
      .map_err(|error| format!("Unable to create runtime command mailbox: {error}"))?;
    Ok(Self { directory })
  }

  pub fn issue(
    &self,
    instance_id: &str,
    operation_id: &str,
    action: &str,
  ) -> Result<IssuedRuntimeCommand, String> {
    self.issue_with_payload(instance_id, operation_id, action, None)
  }

  pub fn issue_with_payload(
    &self,
    instance_id: &str,
    operation_id: &str,
    action: &str,
    payload: Option<&str>,
  ) -> Result<IssuedRuntimeCommand, String> {
    validate_component(instance_id)?;
    validate_component(operation_id)?;
    if !matches!(
      action,
      "show"
        | "locate"
        | "hide"
        | "settings"
        | "selectSource"
        | "selectLoudnessProfile"
        | "applyPreset"
        | "clearActiveSource"
        | "toggleLiveCapture"
        | "toggleLiveSnapshot"
        | "setDeviceScreenOn"
        | "displayFirmware"
        | "quitInstance"
        | "prepareGlobal"
        | "abortGlobal"
        | "commitGlobal"
    ) {
      return Err("Unknown runtime coordination action.".to_string());
    }
    let needs_payload = matches!(
      action,
      "selectSource"
        | "selectLoudnessProfile"
        | "applyPreset"
        | "setDeviceScreenOn"
        | "displayFirmware"
    );
    if needs_payload != payload.is_some()
      || payload.is_some_and(|value| value.is_empty() || value.len() > 4096)
    {
      return Err("Invalid runtime coordination payload.".to_string());
    }
    if action == "displayFirmware" {
      #[derive(Deserialize)]
      #[serde(rename_all = "camelCase", deny_unknown_fields)]
      struct Request {
        action: String,
        display_id: String,
        connection_id: u32,
        id: Option<String>,
      }
      let request: Request = serde_json::from_str(payload.unwrap_or_default())
        .map_err(|_| "Invalid firmware request.")?;
      if request.display_id.trim().is_empty()
        || request.connection_id == 0
        || !matches!(
          (request.action.as_str(), request.id.as_deref()),
          ("check", None) | ("details", Some(_))
        )
        || request.id.is_some_and(|id| id.trim().is_empty())
      {
        return Err("Only check and details may be routed to the display Workbench.".into());
      }
    }
    let _lock = self.lock_mailbox()?;
    if let Some(pending) = self.poll(instance_id)? {
      let replaces_same_operation =
        pending.operation_id == operation_id && matches!(action, "abortGlobal" | "commitGlobal");
      if !replaces_same_operation {
        return Err(format!(
          "PLVS instance {instance_id} already has a pending command."
        ));
      }
    }
    let command_id = random_id()?;
    let expires_at_ms = if matches!(
      action,
      "clearActiveSource"
        | "toggleLiveCapture"
        | "toggleLiveSnapshot"
        | "setDeviceScreenOn"
        | "displayFirmware"
    ) {
      let deadline = SystemTime::now() + TRANSIENT_COMMAND_TIMEOUT;
      Some(
        deadline
          .duration_since(UNIX_EPOCH)
          .map_err(|error| format!("Unable to set runtime command deadline: {error}"))?
          .as_millis() as u64,
      )
    } else {
      None
    };
    let command = RuntimeCommand {
      schema_version: COMMAND_SCHEMA_VERSION,
      command_id: command_id.clone(),
      operation_id: operation_id.to_string(),
      instance_id: instance_id.to_string(),
      action: action.to_string(),
      payload: payload.map(str::to_string),
      expires_at_ms,
    };
    write_json_atomic(&self.pending_path(instance_id), &command)?;
    Ok(IssuedRuntimeCommand {
      command_id,
      instance_id: instance_id.to_string(),
    })
  }

  pub fn issue_many(
    &self,
    instance_ids: &[String],
    operation_id: &str,
    action: &str,
  ) -> Result<Vec<IssuedRuntimeCommand>, String> {
    self.issue_many_with_payload(instance_ids, operation_id, action, None)
  }

  pub fn issue_many_with_payload(
    &self,
    instance_ids: &[String],
    operation_id: &str,
    action: &str,
    payload: Option<&str>,
  ) -> Result<Vec<IssuedRuntimeCommand>, String> {
    let mut issued = Vec::with_capacity(instance_ids.len());
    for instance_id in instance_ids {
      match self.issue_with_payload(instance_id, operation_id, action, payload) {
        Ok(command) => issued.push(command),
        Err(error) if action == "abortGlobal" => {
          log::warn!("Unable to send runtime abort to {instance_id}: {error}");
        }
        Err(error) => {
          if action == "prepareGlobal" {
            for command in &issued {
              let _ = self.issue(&command.instance_id, operation_id, "abortGlobal");
            }
          }
          return Err(error);
        }
      }
    }
    Ok(issued)
  }

  pub(super) fn watch_pending(
    &self,
    instance_id: &str,
    mut wake: impl FnMut() + Send + 'static,
  ) -> Result<notify::RecommendedWatcher, String> {
    use notify::Watcher;

    validate_component(instance_id)?;
    // Watch the directory because issuing a command replaces the pending file atomically.
    let directory = fs::canonicalize(self.directory.join("pending"))
      .map_err(|error| format!("Unable to resolve the runtime command directory: {error}"))?;
    let command_path = directory.join(format!("{instance_id}.json"));
    let mut watcher =
      notify::recommended_watcher(move |result: notify::Result<notify::Event>| match result {
        Ok(event)
          if event.need_rescan()
            || (!event.kind.is_access()
              && !event.kind.is_remove()
              && event.paths.contains(&command_path)) =>
        {
          wake();
        }
        Ok(_) => {}
        Err(error) => log::warn!("Runtime command watch error: {error}"),
      })
      .map_err(|error| format!("Unable to create the runtime command watch: {error}"))?;
    watcher
      .watch(&directory, notify::RecursiveMode::NonRecursive)
      .map_err(|error| format!("Unable to watch pending runtime commands: {error}"))?;
    Ok(watcher)
  }

  pub fn poll(&self, instance_id: &str) -> Result<Option<RuntimeCommand>, String> {
    validate_component(instance_id)?;
    let path = self.pending_path(instance_id);
    let bytes = match fs::read(&path) {
      Ok(bytes) => bytes,
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
      Err(error) => return Err(format!("Unable to read runtime command: {error}")),
    };
    let command: RuntimeCommand = serde_json::from_slice(&bytes)
      .map_err(|error| format!("Unable to parse runtime command: {error}"))?;
    if command.schema_version != COMMAND_SCHEMA_VERSION || command.instance_id != instance_id {
      return Err("The runtime command is invalid.".to_string());
    }
    Ok(Some(command))
  }

  pub fn acknowledge(
    &self,
    command: &RuntimeCommand,
    outcome: &str,
    detail: Option<String>,
  ) -> Result<(), String> {
    if !matches!(outcome, "ready" | "completed" | "blocked" | "failed") {
      return Err("Unknown runtime command outcome.".to_string());
    }
    let _lock = self.lock_mailbox()?;
    let ack = RuntimeCommandAck {
      schema_version: COMMAND_SCHEMA_VERSION,
      command_id: command.command_id.clone(),
      operation_id: command.operation_id.clone(),
      instance_id: command.instance_id.clone(),
      outcome: outcome.to_string(),
      detail,
    };
    write_json_atomic(&self.ack_path(&command.command_id), &ack)?;
    let path = self.pending_path(&command.instance_id);
    if self.poll(&command.instance_id)?.as_ref() == Some(command) {
      #[cfg(test)]
      tests::pause_if_consuming_matched_command(&command.command_id);
      fs::remove_file(path)
        .map_err(|error| format!("Unable to consume runtime command: {error}"))?;
    }
    Ok(())
  }

  /// The frontend has finished its business guards. Once completion is published there must be
  /// no further fallible step or frontend continuation that can veto this process's exit.
  pub fn commit_exit(
    &self,
    instance_id: &str,
    command_id: &str,
    exit: impl FnOnce(bool),
  ) -> Result<(), String> {
    let _lock = self.lock_mailbox()?;
    let command = self
      .poll(instance_id)?
      .filter(|command| command.command_id == command_id)
      .ok_or_else(|| "The runtime command is no longer pending.".to_string())?;
    if !matches!(command.action.as_str(), "quitInstance" | "commitGlobal") {
      return Err("Only a pending quit command can commit exit.".into());
    }
    let ack = RuntimeCommandAck {
      schema_version: COMMAND_SCHEMA_VERSION,
      command_id: command.command_id.clone(),
      operation_id: command.operation_id,
      instance_id: command.instance_id,
      outcome: "completed".into(),
      detail: None,
    };
    write_json_atomic(&self.ack_path(command_id), &ack)?;
    // Completion is now durable. Cleanup failure must not turn an accepted exit into a refusal.
    if let Err(error) = fs::remove_file(self.pending_path(instance_id)) {
      log::warn!("Unable to consume committed quit command: {error}");
    }
    exit(command.action == "quitInstance");
    Ok(())
  }

  pub fn wait_for(
    &self,
    issued: &[IssuedRuntimeCommand],
    timeout: Duration,
  ) -> Result<Vec<RuntimeCommandAck>, String> {
    let started = Instant::now();
    loop {
      let mut acknowledgements = Vec::with_capacity(issued.len());
      for command in issued {
        let path = self.ack_path(&command.command_id);
        let bytes = match fs::read(path) {
          Ok(bytes) => bytes,
          Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
          Err(error) => return Err(format!("Unable to read runtime acknowledgement: {error}")),
        };
        let ack: RuntimeCommandAck = serde_json::from_slice(&bytes)
          .map_err(|error| format!("Unable to parse runtime acknowledgement: {error}"))?;
        acknowledgements.push(ack);
      }
      if acknowledgements.len() == issued.len() {
        for command in issued {
          let _ = fs::remove_file(self.ack_path(&command.command_id));
        }
        return Ok(acknowledgements);
      }
      if started.elapsed() >= timeout {
        return Err(
          "A PLVS instance did not answer the coordinated operation in time.".to_string(),
        );
      }
      std::thread::sleep(Duration::from_millis(25));
    }
  }

  pub fn discard_instance(&self, instance_id: &str) -> Result<(), String> {
    validate_component(instance_id)?;
    let _lock = self.lock_mailbox()?;
    match fs::remove_file(self.pending_path(instance_id)) {
      Ok(()) => {}
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
      Err(error) => return Err(format!("Unable to remove stale runtime command: {error}")),
    }
    let acknowledgements = self.directory.join("acks");
    for entry in fs::read_dir(&acknowledgements)
      .map_err(|error| format!("Unable to read runtime acknowledgements: {error}"))?
    {
      let path = entry
        .map_err(|error| format!("Unable to read runtime acknowledgement entry: {error}"))?
        .path();
      if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
        continue;
      }
      let belongs_to_instance = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RuntimeCommandAck>(&bytes).ok())
        .is_some_and(|ack| ack.instance_id == instance_id);
      // An instance that acknowledges a quit exits at once, so it can be stale before the issuer
      // reads its answer. The acknowledgement belongs to the issuer, which removes it on read;
      // only one nobody can still be waiting for is garbage.
      let unread_by_a_live_wait = fs::metadata(&path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_none_or(|age| age < ACKNOWLEDGEMENT_RETENTION);
      if belongs_to_instance && !unread_by_a_live_wait {
        match fs::remove_file(path) {
          Ok(()) => {}
          Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
          Err(error) => {
            return Err(format!(
              "Unable to remove stale runtime acknowledgement: {error}"
            ))
          }
        }
      }
    }
    Ok(())
  }

  fn pending_path(&self, instance_id: &str) -> PathBuf {
    self
      .directory
      .join("pending")
      .join(format!("{instance_id}.json"))
  }

  pub(crate) fn ack_path(&self, command_id: &str) -> PathBuf {
    self
      .directory
      .join("acks")
      .join(format!("{command_id}.json"))
  }

  fn command_lock_path(&self) -> PathBuf {
    self.directory.join("mailbox.lock")
  }

  fn lock_mailbox(&self) -> Result<File, String> {
    let lock = OpenOptions::new()
      .read(true)
      .write(true)
      .create(true)
      .truncate(false)
      .open(self.command_lock_path())
      .map_err(|error| format!("Unable to open runtime command lock: {error}"))?;
    FileExt::lock(&lock)
      .map_err(|error| format!("Unable to lock the runtime command mailbox: {error}"))?;
    Ok(lock)
  }
}

fn validate_component(value: &str) -> Result<(), String> {
  if value.is_empty()
    || value.len() > 128
    || !value
      .bytes()
      .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
  {
    return Err("Runtime coordination identifier is invalid.".to_string());
  }
  Ok(())
}

pub(super) fn random_id() -> Result<String, String> {
  let mut bytes = [0_u8; 16];
  getrandom::fill(&mut bytes)
    .map_err(|error| format!("Unable to generate runtime command identity: {error}"))?;
  Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
  use std::sync::{Mutex, OnceLock};

  use super::*;

  #[test]
  fn watch_wakes_only_for_its_instances_atomic_command_write() {
    let root = tempfile::tempdir().unwrap();
    let mailbox = RuntimeCommandMailbox::open(root.path()).unwrap();
    let (wake, received) = std::sync::mpsc::channel();
    let _watch = mailbox
      .watch_pending("watch-target", move || {
        let _ = wake.send(());
      })
      .unwrap();

    mailbox.issue("unrelated", "op-unrelated", "show").unwrap();
    assert!(received.recv_timeout(Duration::from_millis(200)).is_err());
    let issued = mailbox.issue("watch-target", "op-target", "show").unwrap();
    received.recv_timeout(Duration::from_secs(3)).unwrap();
    let command = mailbox.poll("watch-target").unwrap().unwrap();
    assert_eq!(command.command_id, issued.command_id);
    assert_eq!(command.action, "show");
  }

  #[test]
  fn firmware_routing_expires_and_cannot_authorize_an_install() {
    let root = tempfile::tempdir().unwrap();
    let mailbox = RuntimeCommandMailbox::open(root.path()).unwrap();
    let send = |payload: &str| {
      mailbox.issue_with_payload("owner", "operation", "displayFirmware", Some(payload))
    };
    for payload in [
      r#"{"action":"check","displayId":"unit","connectionId":4}"#,
      r#"{"action":"details","displayId":"unit","connectionId":4,"id":"offer"}"#,
    ] {
      send(payload).unwrap();
      let command = mailbox.poll("owner").unwrap().unwrap();
      assert!(command.expires_at_ms.is_some());
      assert_eq!(command.payload.as_deref(), Some(payload));
      mailbox.acknowledge(&command, "completed", None).unwrap();
    }
    for invalid in [
      r#"{"action":"install","displayId":"unit","connectionId":4,"id":"offer"}"#,
      r#"{"action":"check","displayId":"unit","connectionId":4,"install":true}"#,
      r#"{"action":"details","displayId":"unit","connectionId":4}"#,
      r#"{"action":"check","displayId":"unit","connectionId":0}"#,
    ] {
      assert!(send(invalid).is_err());
      assert!(mailbox.poll("owner").unwrap().is_none());
    }
  }

  #[test]
  fn tray_commands_preserve_target_payloads_and_reject_invalid_shapes() {
    let root = test_root("tray-payload");
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    for action in ["selectSource", "selectLoudnessProfile", "applyPreset"] {
      assert!(mailbox.issue("instance-a", "operation-a", action).is_err());
      mailbox
        .issue_with_payload("instance-a", "operation-a", action, Some("selected-id"))
        .unwrap();
      let command = mailbox.poll("instance-a").unwrap().unwrap();
      assert_eq!(command.payload.as_deref(), Some("selected-id"));
      assert_eq!(command.action, action);
      mailbox.acknowledge(&command, "completed", None).unwrap();
    }
    for action in ["hide", "settings"] {
      assert!(mailbox
        .issue_with_payload("instance-a", "operation-a", action, Some("unexpected"))
        .is_err());
      mailbox.issue("instance-a", "operation-a", action).unwrap();
      let command = mailbox.poll("instance-a").unwrap().unwrap();
      mailbox.acknowledge(&command, "completed", None).unwrap();
    }
    assert!(mailbox
      .issue_with_payload("instance-a", "operation-a", "selectSource", Some(""))
      .is_err());
    let _ = fs::remove_dir_all(root);
  }

  fn matched_command_pause() -> &'static Mutex<Option<(String, Duration)>> {
    static PAUSE: OnceLock<Mutex<Option<(String, Duration)>>> = OnceLock::new();
    PAUSE.get_or_init(|| Mutex::new(None))
  }

  pub(super) fn pause_if_consuming_matched_command(command_id: &str) {
    let pause = matched_command_pause()
      .lock()
      .expect("matched command pause poisoned")
      .clone();
    if let Some((id, duration)) = pause {
      if id == command_id {
        std::thread::sleep(duration);
      }
    }
  }

  #[test]
  fn a_failed_abort_does_not_prevent_delivery_to_other_workbenches() {
    let root = test_root("abort-partial-delivery");
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    let issued = mailbox
      .issue_many(
        &["bad/path".into(), "peer".into()],
        "operation",
        "abortGlobal",
      )
      .unwrap();
    assert_eq!(issued.len(), 1);
    assert_eq!(mailbox.poll("peer").unwrap().unwrap().action, "abortGlobal");
    std::fs::remove_dir_all(root).unwrap();
  }

  fn test_root(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
      "plvs-runtime-commands-{name}-{}",
      std::process::id()
    ))
  }

  #[test]
  fn committed_quit_publishes_completion_and_consumes_the_command_before_exit() {
    for action in ["quitInstance", "commitGlobal"] {
      let root = tempfile::tempdir().unwrap();
      let mailbox = RuntimeCommandMailbox::open(root.path()).unwrap();
      let issued = mailbox.issue("peer", "operation", action).unwrap();
      let mut exited = false;
      mailbox
        .commit_exit("peer", &issued.command_id, |individual_quit| {
          assert_eq!(individual_quit, action == "quitInstance");
          let ack: RuntimeCommandAck =
            serde_json::from_slice(&fs::read(mailbox.ack_path(&issued.command_id)).unwrap())
              .unwrap();
          assert_eq!(ack.outcome, "completed");
          assert!(mailbox.poll("peer").unwrap().is_none());
          exited = true;
        })
        .unwrap();
      assert!(exited);
    }
  }

  #[test]
  fn failed_or_mismatched_quit_commit_never_publishes_success_or_exits() {
    let root = tempfile::tempdir().unwrap();
    let mailbox = RuntimeCommandMailbox::open(root.path()).unwrap();
    let issued = mailbox.issue("peer", "operation", "quitInstance").unwrap();
    assert!(mailbox
      .commit_exit("peer", "wrong-command", |_| panic!("must not exit"))
      .is_err());
    fs::create_dir(mailbox.ack_path(&issued.command_id)).unwrap();
    assert!(mailbox
      .commit_exit("peer", &issued.command_id, |_| panic!("must not exit"))
      .is_err());
    assert_eq!(
      mailbox.poll("peer").unwrap().unwrap().command_id,
      issued.command_id
    );

    let other = mailbox.issue("other", "operation", "show").unwrap();
    assert!(mailbox
      .commit_exit("other", &other.command_id, |_| panic!("must not exit"))
      .is_err());
    assert!(!mailbox.ack_path(&other.command_id).exists());
  }

  #[test]
  fn commands_are_targeted_acknowledged_and_consumed() {
    let root = test_root("ack");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    let issued = mailbox
      .issue("instance-a", "operation-a", "prepareGlobal")
      .unwrap();
    assert!(mailbox.poll("instance-b").unwrap().is_none());
    let command = mailbox.poll("instance-a").unwrap().unwrap();
    mailbox
      .acknowledge(&command, "ready", Some("flushed".to_string()))
      .unwrap();
    assert!(mailbox.poll("instance-a").unwrap().is_none());
    let acknowledgements = mailbox
      .wait_for(&[issued], Duration::from_millis(100))
      .unwrap();
    assert_eq!(acknowledgements[0].outcome, "ready");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn wait_times_out_instead_of_guessing_that_a_peer_is_ready() {
    let root = test_root("timeout");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    let issued = mailbox
      .issue("instance-a", "operation-a", "prepareGlobal")
      .unwrap();
    assert!(mailbox
      .wait_for(&[issued], Duration::from_millis(30))
      .unwrap_err()
      .contains("did not answer"));
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn an_unrelated_command_cannot_overwrite_a_pending_global_operation() {
    let root = test_root("pending-conflict");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    mailbox
      .issue("instance-a", "operation-a", "prepareGlobal")
      .unwrap();

    assert!(mailbox
      .issue("instance-a", "show-a", "show")
      .unwrap_err()
      .contains("already has a pending command"));
    assert_eq!(
      mailbox.poll("instance-a").unwrap().unwrap().action,
      "prepareGlobal"
    );
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn abort_can_replace_the_same_operations_unacknowledged_prepare() {
    let root = test_root("abort-replaces-prepare");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    mailbox
      .issue("instance-a", "operation-a", "prepareGlobal")
      .unwrap();
    mailbox
      .issue("instance-a", "operation-a", "abortGlobal")
      .unwrap();

    assert_eq!(
      mailbox.poll("instance-a").unwrap().unwrap().action,
      "abortGlobal"
    );
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn a_partial_prepare_batch_aborts_targets_that_were_already_issued() {
    let root = test_root("partial-prepare");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    mailbox.issue("instance-b", "show-b", "show").unwrap();

    assert!(mailbox
      .issue_many(
        &["instance-a".to_string(), "instance-b".to_string()],
        "operation-a",
        "prepareGlobal"
      )
      .is_err());
    let first = mailbox.poll("instance-a").unwrap().unwrap();
    assert_eq!(first.operation_id, "operation-a");
    assert_eq!(first.action, "abortGlobal");
    assert_eq!(mailbox.poll("instance-b").unwrap().unwrap().action, "show");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn one_process_owns_an_identity_wide_operation_until_it_finishes() {
    let root = test_root("operation-lock");
    let _ = fs::remove_dir_all(&root);
    let first = RuntimeOperationCoordinator::default();
    let second = RuntimeOperationCoordinator::default();
    first.begin(&root, "operation-a").unwrap();
    assert!(second.begin(&root, "operation-b").is_err());
    first.finish("operation-a").unwrap();
    second.begin(&root, "operation-b").unwrap();
    second.finish("operation-b").unwrap();
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn a_firmware_reservation_refuses_admission_without_acquiring_a_partial_lease() {
    use crate::hardware_display::firmware_cache::{idle_guard, BUSY};
    let root = tempfile::tempdir().unwrap();
    let operations = RuntimeOperationCoordinator::default();
    {
      let _admission = RuntimeOperationCoordinator::try_launch_admission(root.path())
        .unwrap()
        .unwrap();
      let _display = idle_guard(root.path()).unwrap();
      assert_eq!(operations.begin(root.path(), "quit").unwrap_err(), BUSY);
      assert!(operations.require_owner("quit").is_err());
      assert!(operations.require_idle().is_ok());
    }
    operations.begin(root.path(), "retry").unwrap();
    assert!(
      RuntimeOperationCoordinator::try_launch_admission(root.path())
        .unwrap()
        .is_none()
    );
    operations.finish("retry").unwrap();
  }

  #[test]
  fn unrelated_commands_are_refused_while_a_global_operation_is_owned() {
    let root = test_root("operation-busy");
    let _ = fs::remove_dir_all(&root);
    let operations = RuntimeOperationCoordinator::default();
    operations.begin(&root, "operation-a").unwrap();
    assert!(RuntimeOperationCoordinator::try_launch_admission(&root)
      .unwrap()
      .is_none());
    assert!(operations.require_idle().is_err());
    operations.finish("operation-a").unwrap();
    assert!(operations.require_idle().is_ok());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn stale_instance_cleanup_removes_its_pending_commands_and_old_acknowledgements() {
    let root = test_root("stale-instance-cleanup");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    let first = mailbox.issue("instance-a", "show-a", "show").unwrap();
    mailbox.issue("instance-b", "show-b", "show").unwrap();
    let command = mailbox.poll("instance-a").unwrap().unwrap();
    mailbox.acknowledge(&command, "completed", None).unwrap();
    assert!(mailbox.ack_path(&first.command_id).is_file());
    fs::File::options()
      .write(true)
      .open(mailbox.ack_path(&first.command_id))
      .unwrap()
      .set_modified(std::time::SystemTime::now() - ACKNOWLEDGEMENT_RETENTION * 2)
      .unwrap();

    mailbox.discard_instance("instance-a").unwrap();

    assert!(!mailbox.ack_path(&first.command_id).exists());
    assert!(mailbox.poll("instance-a").unwrap().is_none());
    assert!(mailbox.poll("instance-b").unwrap().is_some());
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn an_instance_that_exits_after_acknowledging_still_answers_the_waiting_issuer() {
    let root = test_root("ack-after-exit");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    let issued = mailbox
      .issue("instance-a", "operation-a", "commitGlobal")
      .unwrap();
    let command = mailbox.poll("instance-a").unwrap().unwrap();
    mailbox.acknowledge(&command, "completed", None).unwrap();

    // The instance exits after acknowledging; stale-instance cleanup runs before the issuer reads.
    mailbox.discard_instance("instance-a").unwrap();

    let acknowledgements = mailbox
      .wait_for(&[issued], Duration::from_millis(100))
      .unwrap();
    assert_eq!(acknowledgements[0].outcome, "completed");
    let _ = fs::remove_dir_all(root);
  }

  #[test]
  fn acknowledgement_keeps_a_command_replaced_after_the_pending_file_matched() {
    let root = test_root("ack-replacement");
    let _ = fs::remove_dir_all(&root);
    let mailbox = RuntimeCommandMailbox::open(&root).unwrap();
    mailbox
      .issue("instance-a", "operation-a", "prepareGlobal")
      .unwrap();
    let prepare = mailbox.poll("instance-a").unwrap().unwrap();
    *matched_command_pause()
      .lock()
      .expect("matched command pause poisoned") =
      Some((prepare.command_id.clone(), Duration::from_millis(500)));
    let pause_guard = scopeguard_clear_pause();

    let acknowledging = mailbox.clone();
    let command = prepare.clone();
    let acknowledged = std::thread::spawn(move || {
      acknowledging.acknowledge(&command, "ready", None).unwrap();
    });
    let started = Instant::now();
    while !mailbox.ack_path(&prepare.command_id).is_file() {
      assert!(
        started.elapsed() < Duration::from_secs(2),
        "acknowledgement was not published"
      );
      std::thread::sleep(Duration::from_millis(5));
    }

    let commit = mailbox
      .issue("instance-a", "operation-a", "commitGlobal")
      .unwrap();
    acknowledged
      .join()
      .expect("acknowledgement thread panicked");
    drop(pause_guard);

    let pending = mailbox
      .poll("instance-a")
      .unwrap()
      .expect("replacement command must remain pending");
    assert_eq!(pending.command_id, commit.command_id);
    assert_eq!(pending.action, "commitGlobal");
    let _ = fs::remove_dir_all(root);
  }

  fn scopeguard_clear_pause() -> impl Drop {
    struct Guard;
    impl Drop for Guard {
      fn drop(&mut self) {
        *matched_command_pause()
          .lock()
          .expect("matched command pause poisoned") = None;
      }
    }
    Guard
  }
}

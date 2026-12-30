//! Firmware packages and their transfer over the existing Hardware Display link.

use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use ciborium::Value;
use minisign_verify::PublicKey;
use plvs_firmware_verifier::{firmware_key, Package};
use tauri::{AppHandle, Emitter, Manager, State};

use super::diagnostics::{Attempt, Trigger};
use super::firmware_cache::{
  idle_guard, receipt, reserve_install, Cache, FirmwareLease, Lookup, BUSY,
};
use super::firmware_catalog::{Candidate, Feed, Offer};
use super::link::{Command, LinkEvent};
use super::message::{int_map, Hello};
use super::{HardwareDisplayState, LinkStatus};
use crate::coordinator::{read_coordinator_descriptor, RuntimeOperationCoordinator};
use crate::persistence::commands::PersistenceRuntime;

const RESPONSE_TIMEOUT: Duration = Duration::from_secs(3);
const RESTART_TIMEOUT: Duration = Duration::from_secs(20);

// Keep this independent of the desktop updater and never trust a fixture in a shipped app.
const FIRMWARE_PUBLIC_KEY: &str = include_str!("../../../firmware/firmware.pub");

pub(super) fn release_key() -> Result<PublicKey, String> {
  parse_release_key(FIRMWARE_PUBLIC_KEY)
}

fn parse_release_key(encoded: &str) -> Result<PublicKey, String> {
  if encoded.trim().is_empty() {
    return Err("The PLVS Firmware public key is not configured.".into());
  }
  firmware_key(encoded)
}

fn request(
  commands: &mpsc::Sender<Command>,
  connection_id: u64,
  operation: u64,
  fields: Vec<(u64, Value)>,
) -> Result<u64, String> {
  let (result, reply) = mpsc::channel();
  let mut body = vec![(0, operation.into())];
  body.extend(fields);
  commands
    .send(Command::Firmware {
      connection_id,
      operation,
      body: int_map(body),
      result,
    })
    .map_err(|_| "The Hardware Display is disconnected.")?;
  reply
    .recv_timeout(RESPONSE_TIMEOUT)
    .map_err(|_| "The display did not acknowledge the firmware request.")?
}

fn transfer(
  mut on_progress: impl FnMut(u64),
  commands: &mpsc::Sender<Command>,
  connection_id: u64,
  package: Package,
  chunk_bytes: usize,
) -> Result<(), String> {
  let size = package.image.len();
  let offset = request(
    commands,
    connection_id,
    1,
    vec![
      (1, package.model.into()),
      (2, (size as u64).into()),
      (3, Value::Bytes(package.digest.to_vec())),
    ],
  )?;
  if offset != 0 {
    return Err("The display reported an unexpected firmware write offset.".into());
  }
  let mut progress = 0;
  for (index, chunk) in package.image.chunks(chunk_bytes).enumerate() {
    let offset = index * chunk_bytes;
    let written = request(
      commands,
      connection_id,
      2,
      vec![
        (1, (offset as u64).into()),
        (2, Value::Bytes(chunk.to_vec())),
      ],
    )?;
    if written != (offset + chunk.len()) as u64 {
      return Err("The display reported an unexpected firmware write offset.".into());
    }
    let next = 100 * written / size as u64;
    if next != progress {
      progress = next;
      on_progress(progress);
    }
  }
  Ok(())
}

fn identity(event: &LinkEvent) -> Option<(u64, &Hello)> {
  match event {
    LinkEvent::Connected {
      connection_id,
      hello,
      trial_id: None,
      ..
    }
    | LinkEvent::Incompatible {
      connection_id: Some(connection_id),
      hello,
      ..
    } => Some((*connection_id, hello)),
    _ => None,
  }
}

fn verify_reboot(
  status: &LinkStatus,
  run: u64,
  connection: u64,
  before: &Hello,
  version: &str,
  build: Option<plvs_firmware_verifier::FirmwareBuild>,
) -> Result<(u64, Hello), String> {
  let current = status.current.lock().map_err(|error| error.to_string())?;
  let (current, _) = status
    .changed
    .wait_timeout_while(current, RESTART_TIMEOUT, |current| {
      current.run == run
        && current
          .event
          .as_ref()
          .and_then(identity)
          .is_none_or(|(id, _)| id == connection)
    })
    .map_err(|error| error.to_string())?;
  let Some(LinkEvent::Connected {
    connection_id: id,
    hello,
    trial_id: None,
    ..
  }) = current.event.as_ref()
  else {
    return Err("The updated display did not resume a compatible display connection.".into());
  };
  if current.run != run
    || *id == connection
    || hello.device_id != before.device_id
    || hello.model != before.model
  {
    return Err("The updated display did not reconnect with the expected identity.".into());
  }
  if hello.firmware_build != build {
    return Err("The display restarted with a different firmware build.".into());
  }
  if hello.firmware != version {
    return Err(format!(
      "The display restarted with firmware {}, expected {version}.",
      hello.firmware
    ));
  }
  if before.update_slot().is_none()
    || hello.update_slot().is_none()
    || hello.update_slot() == before.update_slot()
    || hello.firmware_chunk_bytes.is_none()
    || hello.chip != before.chip
    || !matches!(&hello.ota, Some((_,state,false)) if state=="valid")
  {
    return Err("The updated display did not confirm the new firmware partition.".into());
  }
  Ok((*id, hello.clone()))
}

fn observed_display(
  state: &HardwareDisplayState,
  display_id: &str,
  connection_id: u64,
) -> Result<Hello, String> {
  let current = state
    .status
    .current
    .lock()
    .map_err(|error| error.to_string())?;
  let (_, hello) = current
    .event
    .as_ref()
    .and_then(identity)
    .filter(|(id, h)| {
      *id == connection_id && h.device_id == display_id && h.firmware_chunk_bytes.is_some()
    })
    .ok_or("The Hardware Display connection changed or does not support updates.")?;
  Ok(hello.clone())
}

#[derive(Clone)]
pub(super) struct Authorization {
  candidate: Candidate,
  serial: String,
  installed: String,
  coordinator: u64,
}

impl Authorization {
  fn matches(&self, id: &str, connection_id: u64, hello: &Hello, coordinator: u64) -> bool {
    self.candidate.id() == id
      && self.candidate.connection_id == connection_id
      && self.candidate.model == hello.model
      && self.serial == hello.device_id
      && self.installed == hello.firmware
      && self.coordinator == coordinator
  }
}

const STALE: &str = "The available update or display changed. Check for updates again.";

struct Request<'a> {
  state: &'a HardwareDisplayState,
  persistence: &'a PersistenceRuntime,
  app: &'a AppHandle,
  root: PathBuf,
  feed: Feed,
  hello: Hello,
  connection_id: u64,
  coordinator: u64,
  automatic: bool,
  generation: u64,
}

impl<'a> Request<'a> {
  fn new(
    app: &'a AppHandle,
    state: &'a HardwareDisplayState,
    persistence: &'a PersistenceRuntime,
    display_id: &str,
    connection_id: u64,
    automatic: bool,
  ) -> Result<Self, String> {
    let hello = observed_display(state, display_id, connection_id)?;
    let root = persistence.identity_root()?;
    let coordinator = read_coordinator_descriptor(&root)?.generation;
    let request = Self {
      state,
      persistence,
      app,
      root,
      hello,
      connection_id,
      coordinator,
      automatic,
      generation: state.firmware_generation.load(Ordering::Acquire),
      feed: Feed::configured()?,
    };
    request.validate(false)?;
    Ok(request)
  }

  fn validate(&self, download: bool) -> Result<(), String> {
    if read_coordinator_descriptor(&self.root)?.generation != self.coordinator
      || observed_display(self.state, &self.hello.device_id, self.connection_id)? != self.hello
    {
      return Err(STALE.into());
    }
    let owns = self.persistence.with_session_raw(|session| {
      let pref = session
        .library()
        .read_global_preference(super::HARDWARE_DISPLAY_KEY)
        .map_err(|e| e.to_string())?;
      Ok(pref.is_some_and(|entry| {
        let v = entry.value;
        v["enabled"] == true
          && v["displayId"] == self.hello.device_id
          && match v["workbenchId"].as_str() {
            Some(id) => id == session.workspace_id(),
            None => self
              .app
              .state::<crate::coordinator::CoordinatorRole>()
              .is_coordinator(),
          }
      }))
    })?;
    if !owns {
      return Err(STALE.into());
    }
    if self.automatic {
      let prefs = self
        .persistence
        .global_preference("updatePreferences")?
        .map(|p| p.value)
        .unwrap_or_default();
      if self.state.firmware_generation.load(Ordering::Acquire) != self.generation
        || prefs["choiceMade"] != true
        || prefs["autoCheck"] != true
        || (download && prefs["autoDownload"] != true)
      {
        return Err("Automatic firmware updates are disabled.".into());
      }
    }
    Ok(())
  }

  async fn cancellable<T>(
    &self,
    future: impl Future<Output = Result<T, String>>,
    download: bool,
  ) -> Result<T, String> {
    tokio::pin!(future);
    loop {
      tokio::select! {
        result=&mut future=>return result,
        _=tokio::time::sleep(Duration::from_millis(500))=>self.validate(download)?,
      }
    }
  }

  fn progress(&self, id: &str, phase: &str, progress: u64) {
    let _ = self.app.emit(
      "hardware-display-firmware-progress",
      serde_json::json!({
        "connectionId":self.connection_id,"id":id,"phase":phase,"progress":progress,
      }),
    );
  }

  async fn check(&self, offline: bool) -> Result<Option<Offer>, String> {
    let mut attempt = (!offline).then(|| {
      Attempt::begin(
        &self.state.status,
        "check",
        Trigger::discovery(self.automatic),
      )
    });
    let cache = self.cancellable(Cache::acquire(&self.root), false).await?;
    self.validate(false)?;
    // A crash between the preference save and the cancellation IPC must not
    // restore an automatic download on a later manual or offline check.
    let prefs = self.persistence.global_preference("updatePreferences")?;
    if !prefs.is_some_and(|entry| super::firmware_cache::auto_download(&entry.value)) {
      cache.clear_automatic()?;
    }
    let key = receipt(
      &self.hello.model,
      &self.hello.device_id,
      &self.hello.firmware,
    );
    let ledger = cache.ledger();
    let recent = self.automatic
      && ledger
        .as_ref()
        .is_ok_and(|l| l.fresh(&key) && l.catalog(&self.feed).is_ok());
    let (ledger, lookup) = if offline || recent {
      (ledger?, Lookup::Cached)
    } else {
      let bytes = self.cancellable(self.feed.catalog_bytes(), false).await?;
      self.validate(false)?;
      if let Some(attempt) = attempt.as_mut() {
        attempt.stage("verify");
      }
      (
        cache.refresh(&self.feed, key, bytes.as_deref())?,
        Lookup::Latest,
      )
    };
    let (offer, candidate) = cache.resolve(
      &ledger,
      &self.feed,
      &self.hello.model,
      &self.hello.firmware,
      self.connection_id,
      lookup,
    )?;
    self.validate(false)?;
    *self
      .state
      .firmware_candidate
      .lock()
      .map_err(|e| e.to_string())? = candidate.map(|candidate| Authorization {
      candidate,
      serial: self.hello.device_id.clone(),
      installed: self.hello.firmware.clone(),
      coordinator: self.coordinator,
    });
    if let Some(attempt) = attempt.as_mut() {
      attempt.target(match &offer {
        Offer::Available { version, .. } => Some(version),
        _ => None,
      });
      attempt.finish(match &offer {
        Offer::Available { .. } => "available",
        Offer::UpToDate => "upToDate",
        Offer::NoRelease => "noRelease",
        Offer::RequiresPlvs { .. } => "requiresPlvs",
      });
    }
    Ok((!offline || !matches!(offer, Offer::NoRelease)).then_some(offer))
  }

  fn current(&self, cache: &Cache, id: &str) -> Result<Candidate, String> {
    self.validate(true)?;
    let guard = self
      .state
      .firmware_candidate
      .lock()
      .map_err(|e| e.to_string())?;
    let auth = guard
      .as_ref()
      .filter(|auth| auth.matches(id, self.connection_id, &self.hello, self.coordinator))
      .ok_or(STALE)?;
    let (_, candidate) = cache.resolve(
      &cache.ledger()?,
      &self.feed,
      &self.hello.model,
      &self.hello.firmware,
      self.connection_id,
      Lookup::Confirmed(id),
    )?;
    candidate
      .filter(|c| c.id() == id && c.version == auth.candidate.version)
      .ok_or_else(|| STALE.into())
  }

  async fn prepare(
    &self,
    cache: &Cache,
    id: &str,
    attempt: &mut Attempt,
    retain_manual_download: bool,
  ) -> Result<Package, InstallFailure> {
    let candidate = self.current(cache, id).map_err(InstallFailure::Check)?;
    attempt.target(Some(&candidate.version.to_string()));
    if let Some(package) = cache
      .load_for_use(&self.feed, &candidate, retain_manual_download)
      .map_err(InstallFailure::Cache)?
    {
      return Ok(package);
    }
    attempt.stage("download");
    self.progress(id, "download", 0);
    let bytes = self
      .cancellable(
        self
          .feed
          .fetch(&candidate, |n| self.progress(id, "download", n)),
        true,
      )
      .await
      .map_err(InstallFailure::Download)?;
    attempt.stage("verify");
    self.current(cache, id).map_err(InstallFailure::Check)?;
    let package = cache.stage(&self.feed, &candidate, &bytes, self.automatic)?;
    self.progress(id, "download", 100);
    Ok(package)
  }
}

#[tauri::command]
pub async fn hardware_display_firmware_check(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  display_id: String,
  connection_id: u64,
  automatic: Option<bool>,
) -> Result<Option<Offer>, String> {
  Request::new(
    &app,
    &state,
    &persistence,
    &display_id,
    connection_id,
    automatic.unwrap_or(false),
  )?
  .check(false)
  .await
}

#[tauri::command]
pub async fn hardware_display_firmware_cached(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  display_id: String,
  connection_id: u64,
) -> Result<Option<Offer>, String> {
  Request::new(
    &app,
    &state,
    &persistence,
    &display_id,
    connection_id,
    false,
  )?
  .check(true)
  .await
}

#[tauri::command]
pub async fn hardware_display_firmware_stage(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  display_id: String,
  connection_id: u64,
  id: String,
  automatic: Option<bool>,
) -> Result<(), InstallFailure> {
  let request = Request::new(
    &app,
    &state,
    &persistence,
    &display_id,
    connection_id,
    automatic.unwrap_or(false),
  )
  .map_err(InstallFailure::Check)?;
  let cache = request
    .cancellable(Cache::acquire(&request.root), true)
    .await
    .map_err(InstallFailure::Cache)?;
  let mut attempt = Attempt::begin(
    &state.status,
    "verify",
    Trigger::discovery(request.automatic),
  );
  request
    .prepare(&cache, &id, &mut attempt, !request.automatic)
    .await?;
  attempt.finish("ready");
  Ok(())
}

#[tauri::command]
pub async fn hardware_display_firmware_cancel_background(
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  clear_cache: bool,
) -> Result<(), String> {
  state.firmware_generation.fetch_add(1, Ordering::AcqRel);
  if clear_cache {
    Cache::request_cleanup(&persistence.identity_root()?)?;
  }
  Ok(())
}

#[tauri::command]
pub fn hardware_display_firmware_busy(
  persistence: State<'_, PersistenceRuntime>,
) -> Result<bool, String> {
  match idle_guard(&persistence.identity_root()?) {
    Ok(_) => Ok(false),
    Err(e) if e == BUSY => Ok(true),
    Err(e) => Err(e),
  }
}

// Holding the runtime admission lease prevents a concurrent coordinated desktop restart.
// The identity-wide display lock excludes desktop installs and peer selection changes.
// Reserve the package cache separately so cleanup cannot discard confirmed bytes.
struct Reservation {
  active: Arc<AtomicBool>,
  _operation: std::fs::File,
  _idle: std::fs::File,
  display: FirmwareLease,
}

impl Reservation {
  fn acquire(state: &HardwareDisplayState, root: &std::path::Path) -> Result<Self, String> {
    let operation = RuntimeOperationCoordinator::try_launch_admission(root)?
      .ok_or("A desktop operation is already in progress.")?;
    let idle = idle_guard(root)?;
    let display = reserve_install(root)?;
    let _running = state.running.lock().map_err(|e| e.to_string())?;
    state.ensure_idle()?;
    state.firmware_update.store(true, Ordering::Release);
    Ok(Self {
      active: state.firmware_update.clone(),
      display,
      _operation: operation,
      _idle: idle,
    })
  }
}

impl Drop for Reservation {
  fn drop(&mut self) {
    self.active.store(false, Ordering::Release);
  }
}

// Progress events are best effort. Report the failing operation in the command
// result even if the listener was unavailable or the cached file disappeared.
#[derive(Debug, serde::Serialize)]
#[serde(tag = "stage", content = "message", rename_all = "camelCase")]
pub enum InstallFailure {
  Check(String),
  Cache(String),
  Download(String),
  Install(String),
  Reboot(String),
}

impl InstallFailure {
  fn stale() -> Self {
    Self::Check(STALE.into())
  }
}

#[tauri::command]
pub async fn hardware_display_firmware_install(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  persistence: State<'_, PersistenceRuntime>,
  display_id: String,
  connection_id: u64,
  id: String,
) -> Result<(), InstallFailure> {
  let operation = Request::new(
    &app,
    &state,
    &persistence,
    &display_id,
    connection_id,
    false,
  )
  .map_err(InstallFailure::Check)?;
  let reservation = Reservation::acquire(&state, &operation.root).map_err(InstallFailure::Check)?;
  let cache = operation
    .cancellable(Cache::for_install(&reservation.display), true)
    .await
    .map_err(InstallFailure::Cache)?;
  let mut attempt = Attempt::begin(&state.status, "verify", Trigger::Install);
  let package = operation.prepare(&cache, &id, &mut attempt, false).await?;
  operation
    .current(&cache, &id)
    .map_err(InstallFailure::Check)?;
  let commands = state
    .running
    .lock()
    .map_err(|e| InstallFailure::Check(e.to_string()))?
    .as_ref()
    .ok_or_else(InstallFailure::stale)?
    .commands
    .clone();
  let status = state.status.clone();
  let before = operation.hello.clone();
  tauri::async_runtime::spawn_blocking(move || {
    let _reservation = reservation;
    let (run, chunk_bytes) = {
      let current = status
        .current
        .lock()
        .map_err(|error| InstallFailure::Check(error.to_string()))?;
      let (observed, hello) = current
        .event
        .as_ref()
        .and_then(identity)
        .ok_or_else(InstallFailure::stale)?;
      if observed != connection_id
        || hello != &before
        || hello.model != package.model
        || semver::Version::parse(&hello.firmware).map_err(|_| InstallFailure::stale())?
          >= semver::Version::parse(&package.version).map_err(|_| InstallFailure::stale())?
      {
        return Err(InstallFailure::stale());
      }
      (
        current.run,
        hello
          .firmware_chunk_bytes
          .ok_or_else(InstallFailure::stale)? as usize,
      )
    };
    let build = package.build;
    let model = package.model.clone();
    let version = package.version.clone();
    let report = |phase: &str, progress: u64| {
      let _ = app.emit(
        "hardware-display-firmware-progress",
        serde_json::json!({
          "connectionId":connection_id,"id":id,"phase":phase,"progress":progress
        }),
      );
    };
    attempt.stage("install");
    report("install", 0);
    if let Err(error) = transfer(
      |n| report("install", n),
      &commands,
      connection_id,
      package,
      chunk_bytes,
    ) {
      let _ = request_abort(&commands, connection_id);
      return Err(InstallFailure::Install(error));
    }
    attempt.stage("reboot");
    report("reboot", 100);
    let finish = request(&commands, connection_id, 3, vec![]);
    // A reboot can race the acknowledgement. Only a fresh matching Hello proves success.
    match verify_reboot(&status, run, connection_id, &before, &version, build) {
      Ok(_) => {
        attempt.finish("installed");
        if cache.remove(&model).is_err() {
          log::warn!("Could not remove the installed firmware package.");
        }
        Ok(())
      }
      Err(error) => {
        if finish.is_err() {
          let _ = request_abort(&commands, connection_id);
        } else {
          let _ = commands.send(Command::ResumeAfterFirmware { connection_id });
        }
        Err(InstallFailure::Reboot(error))
      }
    }
  })
  .await
  .map_err(|e| InstallFailure::Install(e.to_string()))?
}

fn request_abort(commands: &mpsc::Sender<Command>, connection_id: u64) -> Result<(), String> {
  let aborted = request(commands, connection_id, 4, vec![]);
  let _ = commands.send(Command::ResumeAfterFirmware { connection_id });
  aborted.map(|_| ())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn firmware_trust_is_separate_from_the_desktop_and_fails_closed_until_provisioned() {
    let desktop: serde_json::Value =
      serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert!(firmware_key(desktop["plugins"]["updater"]["pubkey"].as_str().unwrap()).is_err());
    assert!(parse_release_key("").is_err());
    assert!(parse_release_key("  ").is_err());
    release_key().expect("the desktop must embed the approved PLVS Firmware public key");
    // Pin the exact recovery-tested file so a valid rehearsal key cannot silently replace it.
    let fingerprint: String = plvs_firmware_verifier::hash(FIRMWARE_PUBLIC_KEY.as_bytes())
      .iter()
      .map(|byte| format!("{byte:02x}"))
      .collect();
    assert_eq!(
      fingerprint,
      "91885ac0b2e5f38a0744e4744eda66cf4496ce2bfac59282ebf30c3803d6efdd"
    );
  }

  #[test]
  fn installation_errors_identify_the_failed_operation_without_a_progress_listener() {
    for (stage, failure, message) in [
      ("check", InstallFailure::stale(), STALE),
      (
        "cache",
        InstallFailure::Cache("read failed".into()),
        "read failed",
      ),
      (
        "download",
        InstallFailure::Download("offline".into()),
        "offline",
      ),
      (
        "install",
        InstallFailure::Install("write failed".into()),
        "write failed",
      ),
      (
        "reboot",
        InstallFailure::Reboot("no hello".into()),
        "no hello",
      ),
    ] {
      let payload = serde_json::to_value(&failure).unwrap();
      assert_eq!(
        payload,
        serde_json::json!({"stage": stage, "message": message})
      );
    }
  }

  #[test]
  fn reservation_excludes_another_workbench_and_releases_on_failure() {
    let root = tempfile::tempdir().unwrap();
    let state = HardwareDisplayState::default();
    let peer = HardwareDisplayState::default();
    {
      let _install = Reservation::acquire(&state, root.path()).unwrap();
      assert!(state.ensure_idle().is_err());
      assert!(idle_guard(root.path()).is_err());
      assert!(Reservation::acquire(&peer, root.path()).is_err());
      assert!(
        RuntimeOperationCoordinator::try_launch_admission(root.path())
          .unwrap()
          .is_none()
      );
    }
    assert!(state.ensure_idle().is_ok());
    let _desktop = RuntimeOperationCoordinator::try_launch_admission(root.path())
      .unwrap()
      .unwrap();
    assert!(Reservation::acquire(&peer, root.path()).is_err());
    assert!(idle_guard(root.path()).is_ok());
  }

  #[test]
  fn desktop_install_stays_available_when_firmware_storage_is_unusable() {
    let identity = tempfile::tempdir().unwrap();
    let root = identity.path();
    let state = HardwareDisplayState::default();
    let cache = root.join("firmware");
    // A regular file reliably prevents opening the cache on every platform.
    std::fs::write(&cache, b"unavailable").unwrap();
    let desktop = idle_guard(root).unwrap();
    assert_eq!(idle_guard(root).unwrap_err(), BUSY);
    drop(desktop);
    assert!(Reservation::acquire(&state, root).is_err());
    assert!(state.ensure_idle().is_ok());
    assert_eq!(std::fs::read(&cache).unwrap(), b"unavailable");
    let desktop = idle_guard(root).unwrap();
    std::fs::remove_file(&cache).unwrap();
    // Once storage recovers, an active desktop installation still excludes firmware.
    assert!(Reservation::acquire(&state, root).is_err());
    drop(desktop);
    let _install = Reservation::acquire(&state, root).unwrap();
    assert_eq!(idle_guard(root).unwrap_err(), BUSY);
  }

  fn test_hello() -> Hello {
    use super::super::message::{int, parse_hello};
    parse_hello(&int_map(vec![
      (0, int(1)),
      (1, "0.1.0".into()),
      (2, super::super::GUITION_7.into()),
      (3, "unit-a".into()),
      (20, int(1024)),
      (30, int(1)),
      (
        31,
        Value::Array(vec![int(0x20000), "initial".into(), false.into()]),
      ),
      (32, Value::Array(vec![int(302), int(16 << 20)])),
    ]))
  }

  #[test]
  fn confirmation_is_bound_to_offer_serial_model_version_connection_and_coordinator() {
    let hello = test_hello();
    let auth = Authorization {
      serial: hello.device_id.clone(),
      installed: hello.firmware.clone(),
      coordinator: 3,
      candidate: Candidate {
        connection_id: 7,
        model: hello.model.clone(),
        version: semver::Version::new(0, 2, 0),
        digest: [42; 32],
        asset: reqwest::Url::parse("https://example.invalid/fw").unwrap(),
      },
    };
    let id = auth.candidate.id();
    assert!(auth.matches(&id, 7, &hello, 3));
    assert!(!auth.matches("another", 7, &hello, 3));
    assert!(!auth.matches(&id, 8, &hello, 3));
    assert!(!auth.matches(&id, 7, &hello, 4));
    for changed in [
      Hello {
        device_id: "unit-b".into(),
        ..hello.clone()
      },
      Hello {
        model: super::super::GUITION_10.into(),
        ..hello.clone()
      },
      Hello {
        firmware: "0.0.9".into(),
        ..hello.clone()
      },
    ] {
      assert!(!auth.matches(&id, 7, &changed, 3));
    }
  }

  #[test]
  fn reboot_requires_a_new_matching_hello_and_verifies_the_installed_version() {
    let status = LinkStatus::default();
    let hello = test_hello();
    let verify = |changed: Hello, run| {
      status.current.lock().unwrap().event = Some(LinkEvent::Connected {
        connection_id: 8,
        hello: changed,
        port: "fake".into(),
        trial_id: None,
      });
      verify_reboot(&status, run, 7, &hello, "0.2.0", None)
    };
    assert!(verify(hello.clone(), 0).is_err());
    let installed = Hello {
      firmware: "0.2.0".into(),
      ota: Some((0x420000, "valid".into(), false)),
      ..hello.clone()
    };
    assert!(verify(installed.clone(), 1).is_err());
    assert!(verify(
      Hello {
        firmware_build: Some(plvs_firmware_verifier::FirmwareBuild::Dev),
        ..installed.clone()
      },
      0
    )
    .is_err());
    assert!(verify(
      Hello {
        device_id: "another".into(),
        ..installed.clone()
      },
      0
    )
    .is_err());
    assert!(verify(
      Hello {
        model: super::super::GUITION_10.into(),
        ..installed.clone()
      },
      0
    )
    .is_err());
    for ota in [
      None,
      Some((0x20000, "valid".into(), false)),
      Some((0x20000, "initial".into(), false)),
      Some((0x420000, "unknown".into(), false)),
      Some((0x420000, "valid".into(), true)),
      Some((0x12345, "valid".into(), false)),
    ] {
      assert!(verify(
        Hello {
          ota,
          ..installed.clone()
        },
        0
      )
      .is_err());
    }
    for chip in [
      None,
      Some([302, 8 << 20]),
      Some([299, 16 << 20]),
      Some([303, 16 << 20]),
    ] {
      assert!(verify(
        Hello {
          chip,
          ..installed.clone()
        },
        0
      )
      .is_err());
    }
    assert!(verify(
      Hello {
        firmware_protocol: Some(2),
        ..installed.clone()
      },
      0
    )
    .is_err());
    assert!(verify(
      Hello {
        firmware_chunk_bytes: None,
        ..installed.clone()
      },
      0
    )
    .is_err());
    status.current.lock().unwrap().event = Some(LinkEvent::Incompatible {
      connection_id: Some(8),
      hello: installed.clone(),
      update: "host",
    });
    assert!(verify_reboot(&status, 0, 7, &hello, "0.2.0", None).is_err());
    assert_eq!(verify(installed, 0).unwrap().0, 8);
  }

  #[cfg(feature = "dev-identity")]
  #[tokio::test]
  #[ignore = "writes a locally prepared package to the explicitly named development board"]
  async fn usb_firmware_package_updates_physical_display() {
    use plvs_firmware_verifier::{hash, Catalog, Channel, MAX_CATALOG_BYTES, MAX_PACKAGE_BYTES};
    use std::io::{Read, Write};
    let required = |name: &str| std::env::var(name).expect(name);
    let read_file = |name: &str, limit: usize| {
      let mut bytes = Vec::new();
      std::fs::File::open(required(name))
        .unwrap()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .unwrap();
      assert!(bytes.len() <= limit);
      bytes
    };
    let serial = required("PLVS_TEST_FIRMWARE_SERIAL");
    let model = required("PLVS_TEST_FIRMWARE_MODEL");
    let from = required("PLVS_TEST_FIRMWARE_FROM");
    let version = required("PLVS_TEST_FIRMWARE_VERSION");
    let key = firmware_key(&required("PLVS_DEV_FIRMWARE_PUBLIC_KEY")).unwrap();
    let catalog = Catalog::verify(
      &read_file("PLVS_TEST_FIRMWARE_CATALOG", MAX_CATALOG_BYTES),
      &key,
      Channel::Stable,
    )
    .unwrap();
    let release = catalog.get(&model).expect("approved board");
    assert_eq!(release.version.to_string(), version);
    assert!(release.version > semver::Version::parse(&from).unwrap());
    assert!(release.minimum_plvs <= semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap());
    let bytes = read_file("PLVS_TEST_FIRMWARE_PACKAGE", MAX_PACKAGE_BYTES);
    let package = Package::verify(
      &bytes,
      &key,
      Channel::Stable,
      &model,
      &release.version,
      &release.digest,
    )
    .unwrap();
    let digest: String = hash(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    let mut result = std::fs::File::create_new(required("PLVS_TEST_FIRMWARE_RESULT")).unwrap();
    let status = Arc::new(LinkStatus::default());
    struct Capture(
      Arc<LinkStatus>,
      mpsc::Sender<(u64, Hello)>,
      mpsc::Sender<(u64, u64)>,
    );
    impl super::super::link::Sink for Capture {
      fn emit(&self, event: LinkEvent) {
        let mut current = self.0.current.lock().unwrap();
        if let LinkEvent::Connected {
          connection_id,
          hello,
          ..
        } = &event
        {
          let _ = self.1.send((*connection_id, hello.clone()));
        }
        if let LinkEvent::DeviceStatus {
          connection_id,
          status,
        } = event
        {
          let _ = self.2.send((connection_id, status.frames_ok));
          return;
        }
        if !matches!(
          event,
          LinkEvent::Action { .. } | LinkEvent::StatsScroll { .. } | LinkEvent::RowsDropped { .. }
        ) {
          current.event = Some(event);
        }
        self.0.changed.notify_all();
      }
    }
    let (commands, receiver) = mpsc::channel();
    let (connected, hello) = mpsc::channel();
    let board = serial.clone();
    let (received, frames) = mpsc::channel();
    let sink = Capture(Arc::clone(&status), connected, received);
    let worker = std::thread::spawn(move || {
      super::super::link::run(
        Some(board),
        None,
        "PLVS Firmware Test".into(),
        receiver,
        Box::new(sink),
        &Arc::new(super::super::link::PortOpening::default()),
        |_, _, _| unreachable!("the firmware test targets a chosen USB serial"),
      );
    });
    let checked = async {
      let (connection, hello) = hello
        .recv_timeout(RESTART_TIMEOUT)
        .map_err(|error| error.to_string())?;
      if hello.device_id!=serial || hello.model!=model || hello.firmware!=from {
        return Err("The connected board or starting firmware did not match the test.".to_owned());
      }
      let slot=hello.update_slot().ok_or("The current OTA slot is unknown.")?;
      if !matches!(slot,0x20000|0x420000){return Err("Unexpected starting partition.".into());}
      let chunk = hello
        .firmware_chunk_bytes
        .ok_or("The board cannot self-update.")? as usize;
      eprintln!(
        "Installing {version} on {} from {}",
        hello.model, hello.firmware
      );
      let build = package.build;
      transfer(|_| {}, &commands, connection, package, chunk)?;
      let finish = request(&commands, connection, 3, vec![]);
      eprintln!("Finish acknowledgement: {finish:?}");
      let (new_connection, fresh)=verify_reboot(&status, 0, connection, &hello, &version, build)?;
      let (new_slot,valid,rollback)=fresh.ota.ok_or("No boot evidence.")?;
      if !matches!(new_slot,0x20000|0x420000) || slot==new_slot || valid!="valid" {
        return Err("The new OTA partition was not confirmed.".into());
      }
      let boot_reason=fresh.reset_reason.filter(|n|*n>0).ok_or("No boot reason.")?;
      let deadline=std::time::Instant::now()+RESTART_TIMEOUT;
      let frames=loop {
        let (id,count)=frames.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())).map_err(|e|e.to_string())?;
        if id==new_connection && count>0 {break count;}
      };
      let evidence=serde_json::json!({"model":model,"from":from,"version":version,"packageSha256":digest,"connectionId":connection,"rebootConnectionId":new_connection,"bootReason":boot_reason,"frames":frames,"previousSlot":slot,"slot":new_slot,"otaState":valid,"rollbackVerified":rollback});
      result.write_all(evidence.to_string().as_bytes()).map_err(|e|e.to_string())?;
      result.sync_all().map_err(|e|e.to_string())
    }
    .await;
    let _ = commands.send(Command::Stop);
    worker.join().unwrap();
    checked.unwrap();
  }
}

#[cfg(test)]
#[path = "firmware_install_tests.rs"]
mod install_tests;

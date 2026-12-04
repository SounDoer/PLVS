//! Confirmed installer handoff. The helper has no webviews and performs no network requests.
use crate::{update_cache::UpdateCache, update_gate::InstallGate};
use serde::{Deserialize, Serialize};
use std::{
  fs,
  io::Write,
  path::{Path, PathBuf},
  process::{Child, Command},
  time::{Duration, Instant},
};

use tauri_plugin_updater::UpdaterExt;

const ACCEPTANCE_INTERRUPTION_MARKER: &str = "acceptance-helper-paused";

#[derive(Clone, Serialize, Deserialize)]
pub struct Ticket {
  pub nonce: String,
  pub package_id: String,
  pub target: PathBuf,
  pub app_data: PathBuf,
  pub args: Vec<String>,
  pub identity: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
  pub version: String,
  pub phase: String,
  pub error: Option<String>,
  pub installer_pid: Option<u32>,
  pub installer_start: Option<u64>,
  /// The helper is recorded before `installing`, so an interruption before the installer starts
  /// still leaves a process whose liveness can be checked.
  #[serde(default)]
  pub helper_pid: Option<u32>,
  #[serde(default)]
  pub helper_start: Option<u64>,
}

pub struct PendingWorker {
  pub ticket: Ticket,
  pub child: Child,
}

/// Restore grants are one-use credentials. An ordinary relaunch restores the saved workbench set
/// and must not replay the grant used to open this particular process.
pub fn relaunch_args(args: impl IntoIterator<Item = String>) -> Vec<String> {
  let mut result = Vec::new();
  let mut args = args.into_iter();
  while let Some(arg) = args.next() {
    if matches!(
      arg.as_str(),
      "--plvs-restore-workspace" | "--plvs-restore-nonce" | "--plvs-restore-generation"
    ) {
      args.next();
    } else if arg != crate::coordinator::NEW_WORKBENCH_ARG {
      result.push(arg);
    }
  }
  result
}

pub fn save_attempt(root: &Path, attempt: &Attempt) -> Result<(), String> {
  let mut file = atomic_write_file::AtomicWriteFile::open(root.join("attempt.json"))
    .map_err(|e| e.to_string())?;
  file
    .write_all(&serde_json::to_vec(attempt).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  file.commit().map_err(|e| e.to_string())
}

pub fn read_attempt(root: &Path) -> Result<Option<Attempt>, String> {
  match fs::read(root.join("attempt.json")) {
    Ok(bytes) => serde_json::from_slice(&bytes)
      .map(Some)
      .map_err(|e| e.to_string()),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
    Err(e) => Err(e.to_string()),
  }
}

fn process_alive(pid: Option<u32>, start: Option<u64>) -> bool {
  pid.zip(start).is_some_and(|(pid, start)| {
    crate::coordinator::registry::process_start_identity(pid) == Some(start)
  })
}

/// A live helper or installer keeps the startup fence. Once neither process remains, the attempt
/// can no longer change files: record it as failed and open the installed version rather than
/// refusing every later launch.
pub fn check_abandoned_attempt(root: &Path) -> Result<(), String> {
  let Some(mut attempt) = read_attempt(root)? else {
    return Ok(());
  };
  if attempt.phase != "installing" {
    return Ok(());
  }
  if process_alive(attempt.installer_pid, attempt.installer_start)
    || process_alive(attempt.helper_pid, attempt.helper_start)
  {
    return Err(
      "An update installer is still running. Wait for it to finish before starting PLVS.".into(),
    );
  }
  if semver::Version::parse(&attempt.version)
    .ok()
    .zip(semver::Version::parse(env!("CARGO_PKG_VERSION")).ok())
    .is_some_and(|(target, current)| current >= target)
  {
    return Ok(());
  }
  attempt.phase = "failed".into();
  attempt.error = Some(
    "The previous installation was interrupted before it finished. If PLVS behaves unexpectedly, reinstall it from the release page.".into(),
  );
  save_attempt(root, &attempt)
}

/// Remove the previous helper copy and handshake files. Only a fresh session may do this: while
/// any workbench runs, a helper may be between spawn and claiming the installation gate.
pub fn remove_helper_files(root: &Path) {
  for name in [
    "plvs-update-worker.exe",
    "plvs-update-worker",
    "worker-ticket.json",
    "worker-ready",
    "worker-commit",
    "linux-installer-ticket.json",
    ACCEPTANCE_INTERRUPTION_MARKER,
  ] {
    let _ = fs::remove_file(root.join(name));
  }
  let _ = fs::remove_dir_all(root.join("plvs-update-worker.app"));
}

#[cfg(target_os = "macos")]
fn prepare_worker_executable(root: &Path, current_exe: &Path) -> Result<PathBuf, String> {
  // A Developer ID signature on the main executable is sealed against the surrounding app
  // bundle. Copy the complete sealed bundle so the helper remains valid after the installed app
  // is replaced; copying only the Mach-O preserves its bytes but AMFI refuses to launch it.
  let macos = current_exe
    .parent()
    .filter(|path| path.file_name().is_some_and(|name| name == "MacOS"))
    .ok_or("The macOS executable is outside an application bundle.")?;
  let contents = macos
    .parent()
    .filter(|path| path.file_name().is_some_and(|name| name == "Contents"))
    .ok_or("The macOS executable is outside an application bundle.")?;
  let bundle = contents
    .parent()
    .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
    .ok_or("The macOS executable is outside an application bundle.")?;
  let worker_bundle = root.join("plvs-update-worker.app");
  match fs::remove_dir_all(&worker_bundle) {
    Ok(()) => {}
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
    Err(error) => return Err(error.to_string()),
  }
  let status = Command::new("/usr/bin/ditto")
    .arg(bundle)
    .arg(&worker_bundle)
    .status()
    .map_err(|error| error.to_string())?;
  if !status.success() {
    return Err("The signed update helper could not be copied.".into());
  }
  worker_bundle
    .join("Contents/MacOS")
    .join(
      current_exe
        .file_name()
        .ok_or("The update helper executable has no file name.")?,
    )
    .canonicalize()
    .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
fn prepare_worker_executable(root: &Path, current_exe: &Path) -> Result<PathBuf, String> {
  let worker_name = if cfg!(windows) {
    "plvs-update-worker.exe"
  } else {
    "plvs-update-worker"
  };
  let worker = root.join(worker_name);
  fs::copy(current_exe, &worker).map_err(|e| e.to_string())?;
  Ok(worker)
}

#[cfg(target_os = "macos")]
fn approved_worker_executable(cache: &UpdateCache, ticket: &Ticket) -> Result<PathBuf, String> {
  cache
    .root()
    .join("plvs-update-worker.app/Contents/MacOS")
    .join(
      ticket
        .target
        .file_name()
        .ok_or("The update target has no file name.")?,
    )
    .canonicalize()
    .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
fn approved_worker_executable(cache: &UpdateCache, _ticket: &Ticket) -> Result<PathBuf, String> {
  let worker_name = if cfg!(windows) {
    "plvs-update-worker.exe"
  } else {
    "plvs-update-worker"
  };
  cache
    .root()
    .join(worker_name)
    .canonicalize()
    .map_err(|e| e.to_string())
}

#[cfg(debug_assertions)]
fn acceptance_interruption_requested(value: Option<&std::ffi::OsStr>, identity: &str) -> bool {
  identity.starts_with("com.soundoer.plvs.updatetest.h") && value.is_some_and(|value| value == "1")
}

#[cfg(debug_assertions)]
fn pause_for_acceptance_interruption(root: &Path) -> Result<(), String> {
  if !acceptance_interruption_requested(
    std::env::var_os("PLVS_UPDATE_ACCEPTANCE_INTERRUPT_HELPER").as_deref(),
    env!("PLVS_APP_ID"),
  ) {
    return Ok(());
  }
  fs::write(root.join(ACCEPTANCE_INTERRUPTION_MARKER), b"ready").map_err(|e| e.to_string())?;
  let deadline = Instant::now() + Duration::from_secs(120);
  while Instant::now() <= deadline {
    std::thread::sleep(Duration::from_millis(25));
  }
  Err("The acceptance helper interruption was not delivered before its deadline.".into())
}

#[cfg(not(debug_assertions))]
fn pause_for_acceptance_interruption(_root: &Path) -> Result<(), String> {
  Ok(())
}

pub fn spawn(root: &Path, ticket: Ticket) -> Result<PendingWorker, String> {
  let current_exe = std::env::current_exe()
    .map_err(|e| e.to_string())?
    .canonicalize()
    .map_err(|e| e.to_string())?;
  let target = ticket.target.canonicalize().map_err(|e| e.to_string())?;
  if current_exe != target {
    return Err("The update target is not the running application.".into());
  }
  let worker = prepare_worker_executable(root, &current_exe)?;
  fs::write(
    root.join("worker-ticket.json"),
    serde_json::to_vec(&ticket).map_err(|e| e.to_string())?,
  )
  .map_err(|e| e.to_string())?;
  let mut command = Command::new(worker);
  command
    .arg("--plvs-update-worker")
    .arg(root.join("worker-ticket.json"));
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000);
  }
  let mut child = command.spawn().map_err(|e| e.to_string())?;
  let deadline = Instant::now() + Duration::from_secs(20);
  loop {
    if child.try_wait().map_err(|e| e.to_string())?.is_some() {
      return Err("The update helper could not prepare installation.".into());
    }
    if let Ok(ack) = fs::read_to_string(root.join("worker-ready")) {
      if ack == ticket.nonce {
        return Ok(PendingWorker { ticket, child });
      }
    }
    if Instant::now() > deadline {
      // No commit marker has been issued. Stopping this helper cannot interrupt an installer.
      let _ = child.kill();
      let _ = child.wait();
      return Err("The update helper did not become ready.".into());
    }
    std::thread::sleep(Duration::from_millis(25));
  }
}

pub fn abort(worker: &mut PendingWorker) {
  let _ = worker.child.kill();
  let _ = worker.child.wait();
}

pub fn commit(root: &Path, worker: &mut PendingWorker) -> Result<(), String> {
  if worker
    .child
    .try_wait()
    .map_err(|e| e.to_string())?
    .is_some()
  {
    return Err("The update helper exited. Please try again.".into());
  }
  fs::write(root.join("worker-commit"), &worker.ticket.nonce).map_err(|e| e.to_string())
}

pub fn run(ticket_path: &Path) -> Result<(), String> {
  if cfg!(feature = "preview-identity") {
    return Err("Preview has no updater.".into());
  }
  let ticket: Ticket = serde_json::from_slice(&fs::read(ticket_path).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  if ticket.identity != env!("PLVS_APP_ID") {
    return Err("Update identity mismatch.".into());
  }
  let cache = UpdateCache::open(&ticket.app_data, &ticket.target)?;
  let worker = std::env::current_exe()
    .map_err(|e| e.to_string())?
    .canonicalize()
    .map_err(|e| e.to_string())?;
  let approved_worker = approved_worker_executable(&cache, &ticket)?;
  let approved_ticket = cache.root().join("worker-ticket.json");
  let ticket_path = ticket_path.canonicalize().map_err(|e| e.to_string())?;
  if worker != approved_worker || ticket_path != approved_ticket {
    return Err("The helper is outside the approved update context.".into());
  }
  let mut context = crate::update_runtime::app_context();
  context.config_mut().app.windows.clear();
  let app = tauri::Builder::default()
    .plugin(tauri_plugin_updater::Builder::new().build())
    .setup(move |app| {
      let handle = app.handle().clone();
      std::thread::spawn(move || {
        let outcome = install(&handle, &cache, &ticket);
        if let Err(error) = outcome {
          let previous = read_attempt(cache.root())
            .ok()
            .flatten()
            .unwrap_or_default();
          let _ = save_attempt(
            cache.root(),
            &Attempt {
              phase: "failed".into(),
              error: Some(error),
              ..previous
            },
          );
        }
        handle.exit(0);
      });
      Ok(())
    })
    .build(context)
    .map_err(|e| e.to_string())?;
  app.run(|_, _| {});
  Ok(())
}

#[cfg(windows)]
fn install_windows_update(
  bytes: &[u8],
  executable: &Path,
  config: &tauri_plugin_updater::Config,
  verify: impl FnOnce(&[u8]) -> tauri_plugin_updater::Result<()>,
  on_spawn: impl FnOnce(u32) -> std::io::Result<()>,
) -> tauri_plugin_updater::Result<()> {
  use std::{ffi::OsStr, os::windows::process::CommandExt};
  use tauri_plugin_updater::Error;

  verify(bytes)?;
  if !infer::app::is_exe(bytes) {
    return Err(Error::InvalidUpdaterFormat);
  }

  let destination = tauri_plugin_updater::extract_path_from_executable(executable)?;
  let destination = destination
    .to_str()
    .ok_or_else(|| std::io::Error::other("Installer destination is not valid Unicode."))?;
  // NSIS expects a DOS or UNC destination, without Rust's extended-length prefix.
  let destination = if let Some(unc) = destination.strip_prefix(r"\\?\UNC\") {
    format!(r"\\{unc}")
  } else {
    destination
      .strip_prefix(r"\\?\")
      .unwrap_or(destination)
      .to_owned()
  };

  let mode = config.windows.clone().unwrap_or_default();
  let args: Vec<_> = mode
    .install_mode
    .nsis_args()
    .iter()
    .map(OsStr::new)
    .chain(std::iter::once(OsStr::new("/UPDATE")))
    .chain(mode.installer_args.iter().map(OsStr::new))
    .collect();
  let staging = tempfile::Builder::new().prefix("plvs-update-").tempdir()?;
  let installer = staging.path().join("setup.exe");
  fs::write(&installer, bytes)?;
  let mut child = Command::new(&installer)
    .raw_arg(args.join(OsStr::new(" ")))
    // NSIS requires /D to be last and unquoted, including paths with spaces.
    .raw_arg(format!("/D={destination}"))
    .creation_flags(0x08000000)
    .spawn()?;
  let recorded = on_spawn(child.id());
  // Keep the startup fence and staged installer alive even if recording failed.
  let status = child.wait()?;
  recorded?;
  if !status.success() {
    return Err(std::io::Error::other(format!("Installer exited with {status}.")).into());
  }
  Ok(())
}

fn install(app: &tauri::AppHandle, cache: &UpdateCache, ticket: &Ticket) -> Result<(), String> {
  let gate = InstallGate::claim(cache.root())?;
  let (ready, bytes) = cache.load(&ticket.package_id)?;
  let updater = app
    .updater_builder()
    .executable_path(&ticket.target)
    .restart_after_install(false)
    .build()
    .map_err(|e| e.to_string())?;
  let update = updater
    .restore_update(ready.manifest)
    .map_err(|e| e.to_string())?
    .ok_or("The staged version is no longer newer.")?;
  update.verify(&bytes).map_err(|e| e.to_string())?;
  if ready.version != update.version {
    return Err("Cached update version metadata is inconsistent.".into());
  }
  fs::write(cache.root().join("worker-ready"), &ticket.nonce).map_err(|e| e.to_string())?;
  let deadline = Instant::now() + Duration::from_secs(120);
  while fs::read_to_string(cache.root().join("worker-commit"))
    .ok()
    .as_deref()
    != Some(&ticket.nonce)
  {
    if Instant::now() > deadline {
      return Err("Installation confirmation expired.".into());
    }
    std::thread::sleep(Duration::from_millis(25));
  }
  let version = ready.version.clone();
  let result = (|| -> Result<(), String> {
    let _running = gate.wait_until_closed(Duration::from_secs(300))?;
    // Recheck after all workbenches have exited. Cancellation cannot revive a removed candidate.
    let (_, bytes) = cache.load(&ticket.package_id)?;
    #[cfg(target_os = "linux")]
    drop(bytes);
    let helper_pid = std::process::id();
    let mut attempt = Attempt {
      version: ready.version,
      phase: "installing".into(),
      helper_pid: Some(helper_pid),
      helper_start: crate::coordinator::registry::process_start_identity(helper_pid),
      ..Default::default()
    };
    save_attempt(cache.root(), &attempt)?;
    pause_for_acceptance_interruption(cache.root())?;
    #[cfg(windows)]
    let result = {
      let config: tauri_plugin_updater::Config = serde_json::from_value(
        app
          .config()
          .plugins
          .0
          .get("updater")
          .cloned()
          .ok_or("Missing updater configuration.")?,
      )
      .map_err(|e| e.to_string())?;
      install_windows_update(
        &bytes,
        &ticket.target,
        &config,
        |bytes| update.verify(bytes),
        |pid| {
          attempt.installer_pid = Some(pid);
          attempt.installer_start = crate::coordinator::registry::process_start_identity(pid);
          save_attempt(cache.root(), &attempt).map_err(std::io::Error::other)
        },
      )
    };
    #[cfg(target_os = "macos")]
    let result = update.install(&bytes);
    #[cfg(target_os = "linux")]
    let result = crate::linux_update::install(
      cache,
      &ticket.target,
      &ticket.package_id,
      &update.version,
      &update.signature,
      |pid| {
        attempt.installer_pid = Some(pid);
        attempt.installer_start = crate::coordinator::registry::process_start_identity(pid);
        save_attempt(cache.root(), &attempt)
      },
    );
    attempt.phase = if result.is_ok() { "finished" } else { "failed" }.into();
    attempt.error = result.err().map(|e| e.to_string());
    save_attempt(cache.root(), &attempt)?;
    // Release only after the installer has returned, then restore the application/workbench set.
    Ok(())
  })();
  if let Err(error) = &result {
    let mut attempt = read_attempt(cache.root())
      .ok()
      .flatten()
      .unwrap_or_default();
    attempt.version = version;
    attempt.phase = "failed".into();
    attempt.error = Some(error.clone());
    let _ = save_attempt(cache.root(), &attempt);
  }
  drop(gate);
  let mut command = Command::new(&ticket.target);
  command.args(&ticket.args);
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x08000000);
  }
  command.spawn().map_err(|e| e.to_string())?;
  result
}

#[cfg(test)]
mod tests {
  use super::*;

  #[cfg(windows)]
  #[test]
  #[ignore = "Runs only the isolated NSIS fixture built by scripts/probe-cached-updater.mjs"]
  fn windows_cached_installer_probe() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use minisign_verify::{PublicKey, Signature};

    let root =
      PathBuf::from(std::env::var_os("PLVS_UPDATER_PROBE_ROOT").expect("isolated probe root"));
    assert!(root.join("isolated-probe.marker").is_file());
    let target = root.join("nondefault installation with spaces");
    fs::create_dir_all(&target).unwrap();
    let executable = target.canonicalize().unwrap().join("PLVS.exe");
    let config = serde_json::from_value(serde_json::json!({
      "pubkey": "",
      "windows": { "installerArgs": ["/TEST-CUSTOM"] }
    }))
    .unwrap();
    let decode = |name| {
      let text = fs::read_to_string(root.join(name)).unwrap();
      String::from_utf8(STANDARD.decode(text.trim()).unwrap()).unwrap()
    };
    let key = PublicKey::decode(&decode("probe.key.pub")).unwrap();
    let signature = Signature::decode(&decode("probe.exe.sig")).unwrap();
    let verify = |bytes: &[u8]| {
      key
        .verify(bytes, &signature, true)
        .map_err(std::io::Error::other)?;
      Ok(())
    };
    let bytes = fs::read(root.join("probe.exe")).unwrap();
    let started = Instant::now();
    let mut pid = None;
    install_windows_update(&bytes, &executable, &config, verify, |child| {
      pid = Some(child);
      Ok(())
    })
    .unwrap();
    assert!(pid.is_some());
    assert!(started.elapsed().as_millis() >= 600);
    assert_eq!(
      fs::read_to_string(target.join("installed-version.txt")).unwrap(),
      "2.0.0"
    );
    let args = fs::read_to_string(target.join("installer-arguments.txt")).unwrap();
    assert!(args.contains("/UPDATE"), "{args}");
    assert!(args.contains("/TEST-CUSTOM"), "{args}");
    assert!(!args.split_whitespace().any(|arg| arg == "/R"), "{args}");

    let mut damaged = bytes.clone();
    *damaged.last_mut().unwrap() ^= 1;
    assert!(
      install_windows_update(&damaged, &executable, &config, verify, |_| {
        panic!("tampered installer spawned")
      })
      .is_err()
    );
    let started = Instant::now();
    let error = install_windows_update(&bytes, &executable, &config, verify, |_| {
      Err(std::io::Error::other("recording failed"))
    })
    .unwrap_err();
    assert!(error.to_string().contains("recording failed"), "{error}");
    assert!(started.elapsed().as_millis() >= 600);

    fs::write(target.join("fail.marker"), b"fail").unwrap();
    let error =
      install_windows_update(&bytes, &executable, &config, verify, |_| Ok(())).unwrap_err();
    assert!(
      error.to_string().contains("Installer exited with"),
      "{error}"
    );
  }

  #[cfg(target_os = "macos")]
  #[test]
  fn macos_helper_copies_the_complete_signed_bundle() {
    let root = tempfile::tempdir().unwrap();
    let executable = root.path().join("PLVS.app/Contents/MacOS/plvs");
    fs::create_dir_all(executable.parent().unwrap()).unwrap();
    fs::create_dir_all(root.path().join("PLVS.app/Contents/_CodeSignature")).unwrap();
    fs::write(&executable, b"executable").unwrap();
    fs::write(
      root
        .path()
        .join("PLVS.app/Contents/_CodeSignature/CodeResources"),
      b"signature",
    )
    .unwrap();
    let cache = root.path().join("cache");
    fs::create_dir(&cache).unwrap();
    let worker = prepare_worker_executable(&cache, &executable).unwrap();
    assert_eq!(
      worker,
      cache
        .join("plvs-update-worker.app/Contents/MacOS/plvs")
        .canonicalize()
        .unwrap()
    );
    assert_eq!(fs::read(worker).unwrap(), b"executable");
    assert_eq!(
      fs::read(cache.join("plvs-update-worker.app/Contents/_CodeSignature/CodeResources")).unwrap(),
      b"signature"
    );
  }

  #[test]
  fn relaunch_does_not_replay_consumed_restore_grants() {
    assert_eq!(
      relaunch_args(
        [
          "--test-app-data",
          "isolated path",
          "--plvs-restore-workspace",
          "workspace",
          "--plvs-restore-nonce",
          "consumed",
          "--plvs-restore-generation",
          "5",
          "--plvs-new-workbench",
          "--other"
        ]
        .map(str::to_owned)
      ),
      ["--test-app-data", "isolated path", "--other"]
    );
  }

  #[test]
  fn interrupted_attempts_block_only_while_a_recorded_process_lives() {
    let root = tempfile::tempdir().unwrap();
    assert!(check_abandoned_attempt(root.path()).is_ok());
    let mut attempt = Attempt {
      version: "999.0.0".into(),
      phase: "installing".into(),
      ..Default::default()
    };
    save_attempt(root.path(), &attempt).unwrap();
    // No recorded process remains: the launch proceeds and the attempt is reported as failed.
    assert!(check_abandoned_attempt(root.path()).is_ok());
    let recorded = read_attempt(root.path()).unwrap().unwrap();
    assert_eq!(recorded.phase, "failed");
    assert!(recorded.error.is_some());
    // A live helper keeps the fence even before an installer process exists.
    attempt.helper_pid = Some(std::process::id());
    attempt.helper_start = crate::coordinator::registry::process_start_identity(std::process::id());
    save_attempt(root.path(), &attempt).unwrap();
    assert!(check_abandoned_attempt(root.path()).is_err());
    attempt.helper_pid = None;
    attempt.helper_start = None;
    attempt.version = "0.0.1".into();
    save_attempt(root.path(), &attempt).unwrap();
    assert!(check_abandoned_attempt(root.path()).is_ok());
    attempt.version = "999.0.0".into();
    attempt.phase = "failed".into();
    save_attempt(root.path(), &attempt).unwrap();
    assert!(check_abandoned_attempt(root.path()).is_ok());
  }

  #[test]
  fn acceptance_interruption_is_limited_to_isolated_debug_packages() {
    assert!(acceptance_interruption_requested(
      Some(std::ffi::OsStr::new("1")),
      "com.soundoer.plvs.updatetest.h01234567"
    ));
    assert!(!acceptance_interruption_requested(
      Some(std::ffi::OsStr::new("1")),
      "com.soundoer.plvs"
    ));
    assert!(!acceptance_interruption_requested(
      Some(std::ffi::OsStr::new("0")),
      "com.soundoer.plvs.updatetest.h01234567"
    ));
  }
}

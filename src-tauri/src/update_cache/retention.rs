use super::{io_error, UpdateCache};
use fs4::FileExt;
use std::{
  fs, io,
  path::Path,
  time::{Duration, SystemTime},
};

const INACTIVE: Duration = Duration::from_secs(90 * 86400);

fn cache_id(id: &str) -> bool {
  id.len() == 64
    && id
      .bytes()
      .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn expired(path: &Path, now: SystemTime) -> bool {
  fs::symlink_metadata(path).is_ok_and(|m| {
    m.is_file()
      && m
        .modified()
        .is_ok_and(|t| now.duration_since(t).is_ok_and(|age| age >= INACTIVE))
  })
}

// Reuse the same cross-process gates as startup, installation and publication.
// Never create a missing installation or wait for a busy one.
fn try_exclusive(path: &Path) -> Option<fs::File> {
  if !fs::symlink_metadata(path).ok()?.is_file() {
    return None;
  }
  let file = fs::OpenOptions::new()
    .read(true)
    .write(true)
    .open(path)
    .ok()?;
  FileExt::try_lock(&file).ok()?;
  Some(file)
}

impl UpdateCache {
  pub(crate) fn clean_inactive_packages(&self, app_data: &Path) -> Result<(), String> {
    let updates = app_data.join("updates");
    if !fs::symlink_metadata(&updates).map_err(io_error)?.is_dir() {
      return Ok(());
    }
    let parent = updates.canonicalize().map_err(io_error)?;
    if self.root.parent() != Some(parent.as_path()) {
      return Ok(());
    }
    let now = SystemTime::now();
    for entry in fs::read_dir(parent).map_err(io_error)? {
      let entry = entry.map_err(io_error)?;
      if !entry.file_type().map_err(io_error)?.is_dir()
        || !entry.file_name().to_str().is_some_and(cache_id)
        || entry.path() == self.root
      {
        continue;
      }
      let other = Self { root: entry.path() };
      if let Err(error) = other.expire_packages(now) {
        log::warn!("Unable to retire inactive update packages: {error}");
      }
    }
    Ok(())
  }

  fn expire_packages(&self, now: SystemTime) -> Result<(), String> {
    // Even older builds rewrite state.json on every successful startup reconciliation.
    let state_path = self.root.join("state.json");
    if !expired(&state_path, now) {
      return Ok(());
    }
    let mut leases = Vec::new();
    for name in [
      "admission.lock",
      "entry.lock",
      "running.lock",
      "download.lock",
      "state.lock",
    ] {
      let path = self.root.join(name);
      if name == "download.lock" && !path.try_exists().map_err(io_error)? {
        continue;
      }
      let Some(lock) = try_exclusive(&path) else {
        return Ok(());
      };
      leases.push(lock);
    }
    if !expired(&state_path, now) {
      return Ok(());
    }
    let attempt = self.root.join("attempt.json");
    if attempt.try_exists().map_err(io_error)? {
      if !fs::symlink_metadata(&attempt).map_err(io_error)?.is_file() {
        return Ok(());
      }
      let record: serde_json::Value =
        serde_json::from_slice(&fs::read(attempt).map_err(io_error)?).map_err(io_error)?;
      if !matches!(record["phase"].as_str(), Some("finished" | "failed")) {
        return Ok(());
      }
    }
    let mut state = self.read()?;
    let mut invalidate_ready = false;
    let mut packages = Vec::new();
    for entry in fs::read_dir(&self.root).map_err(io_error)? {
      let entry = entry.map_err(io_error)?;
      let file = entry.file_name();
      let Some(id) = file
        .to_str()
        .and_then(|name| name.strip_suffix(".package"))
        .filter(|s| cache_id(s))
      else {
        continue;
      };
      if !expired(&entry.path(), now) {
        continue;
      }
      if state.ready.as_ref().is_some_and(|ready| ready.id == id) {
        invalidate_ready = true;
      }
      packages.push(entry.path());
    }
    if invalidate_ready {
      state.generation = state
        .generation
        .checked_add(1)
        .ok_or("Update generation exhausted.")?;
      state.ready = None;
      // Invalidating a stale package is maintenance, not a new startup. Preserve
      // inactivity under the same leases so interrupted deletions can retry.
      let inactive_since = fs::metadata(&state_path)
        .and_then(|m| m.modified())
        .map_err(io_error)?;
      self.save(&state)?;
      fs::OpenOptions::new()
        .write(true)
        .open(&state_path)
        .and_then(|file| file.set_modified(inactive_since))
        .map_err(io_error)?;
    }
    for path in packages {
      if let Err(error) = fs::remove_file(path) {
        if error.kind() != io::ErrorKind::NotFound {
          return Err(io_error(error));
        }
      }
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::update_gate::{InstallGate, RunningInstallation};
  use std::path::PathBuf;

  fn age(path: &Path) {
    fs::OpenOptions::new()
      .write(true)
      .open(path)
      .unwrap()
      .set_modified(SystemTime::now() - INACTIVE - Duration::from_secs(60))
      .unwrap();
  }

  fn installation(root: &Path, name: &str) -> (UpdateCache, PathBuf) {
    let exe = root.join(name);
    fs::write(&exe, b"test").unwrap();
    let cache = UpdateCache::open(root, &exe).unwrap();
    let _running = RunningInstallation::enter(cache.root()).unwrap();
    cache.reconcile().unwrap();
    let ready = cache
      .publish_verified(0, "1.0.0".into(), serde_json::Value::Null, b"test package")
      .unwrap()
      .unwrap();
    let path = cache.package_path(&ready.id).unwrap();
    age(&path);
    age(&cache.root.join("state.json"));
    (cache, path)
  }

  #[test]
  fn upgrade_expires_other_installations_only_and_preserves_metadata_and_unknown_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (current, own) = installation(root, "current.exe");
    let (old, package) = installation(root, "old.exe");
    fs::remove_file(root.join("old.exe")).unwrap();
    let unknown = old.root.join("notes.package");
    fs::write(&unknown, b"keep").unwrap();
    age(&unknown);
    let orphan = old.package_path(&"a".repeat(64)).unwrap();
    fs::write(&orphan, b"unreferenced").unwrap();
    age(&orphan);
    let recent = old.package_path(&"b".repeat(64)).unwrap();
    fs::write(&recent, b"recent").unwrap();
    for _ in 0..2 {
      current.clean_inactive_packages(root).unwrap();
    }
    assert!(own.exists() && unknown.exists() && recent.exists());
    assert!(!package.exists() && !orphan.exists());
    assert_eq!(old.generation().unwrap(), 1);
    assert!(old.ready().unwrap().is_none());
    assert!(current.ready().unwrap().is_some());
    assert!(old.root.join("entry.lock").exists());
  }

  #[test]
  fn invalidating_ready_does_not_postpone_retry_for_leftover_packages() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (current, _) = installation(root, "current.exe");
    let (other, path) = installation(root, "old.exe");
    current.clean_inactive_packages(root).unwrap();
    assert!(!path.exists());
    // Recreate the state left by a blocked deletion after metadata was saved.
    fs::write(&path, b"leftover").unwrap();
    age(&path);
    current.clean_inactive_packages(root).unwrap();
    assert!(!path.exists());
    assert_eq!(other.generation().unwrap(), 1);
  }

  #[test]
  fn inactive_packages_survive_all_busy_gates_and_recent_startup() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (current, _) = installation(root, "current.exe");
    let (other, path) = installation(root, "other.exe");
    let check = || {
      current.clean_inactive_packages(root).unwrap();
      assert!(path.exists());
    };
    let running = RunningInstallation::enter(other.root()).unwrap();
    check();
    drop(running);
    let installing = InstallGate::claim(other.root()).unwrap();
    check();
    drop(installing);
    let download = other.download_lease().unwrap();
    check();
    drop(download);
    let state = other.lock().unwrap();
    check();
    drop(state);
    let attempt = other.root.join("attempt.json");
    fs::write(&attempt, br#"{"phase":"installing"}"#).unwrap();
    check();
    fs::remove_file(attempt).unwrap();
    other.reconcile().unwrap();
    check();
    assert!(other.ready().unwrap().is_some());
  }

  #[test]
  fn unknown_directories_and_invalid_metadata_are_never_reclaimed() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let (current, _) = installation(root, "current.exe");
    let (other, path) = installation(root, "other.exe");
    let state = other.root.join("state.json");
    fs::write(&state, b"invalid").unwrap();
    age(&state);
    current.clean_inactive_packages(root).unwrap();
    assert!(path.exists());
    let (renamed, package) = installation(root, "renamed.exe");
    let unknown = root.join("updates").join("saved");
    fs::rename(renamed.root(), &unknown).unwrap();
    current.clean_inactive_packages(root).unwrap();
    assert!(unknown.join(package.file_name().unwrap()).exists());
  }
}

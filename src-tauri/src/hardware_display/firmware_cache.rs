//! A private cache shared only by Workbenches of the same PLVS identity.
//! The lock serializes refresh, publication, consumption and cleanup across processes.
//! The ledger never authorizes an install. Its signed catalog and the complete package are
//! verified again for every connection, including offline installs after restart.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use fs4::{FileExt, TryLockError};
use plvs_firmware_verifier::{
  hash, Catalog, Package, MAX_CATALOG_BYTES, MAX_PACKAGE_BYTES, MODELS,
};
use serde::{Deserialize, Serialize};

use super::firmware::InstallFailure;
use super::firmware_catalog::{Candidate, Feed, Offer};

const FRESH_SECS: u64 = 12 * 60 * 60;
const MAX_RECEIPTS: usize = 16;
// One current signed index plus at most one distinct staged index per model.
const MAX_LEDGER: usize = MAX_CATALOG_BYTES * 2 * (MODELS.len() + 1) + 4096;
pub(crate) const BUSY: &str = "PLVS Firmware installation is in progress.";

fn problem(error: io::Error) -> String {
  format!(
    "PLVS Firmware cache unavailable ({:?}). Check free space and try again.",
    error.kind()
  )
}

fn private_directory(identity: &Path) -> Result<PathBuf, String> {
  let root = identity.join("firmware");
  let mut builder = fs::DirBuilder::new();
  #[cfg(unix)]
  {
    use std::os::unix::fs::DirBuilderExt;
    builder.mode(0o700);
  }
  builder.recursive(true).create(&root).map_err(problem)?;
  if !fs::symlink_metadata(&root)
    .map_err(problem)?
    .file_type()
    .is_dir()
  {
    return Err("Invalid firmware cache directory.".into());
  }
  Ok(root)
}

fn lock_file(path: &Path) -> Result<File, String> {
  OpenOptions::new()
    .create(true)
    .truncate(false)
    .read(true)
    .write(true)
    .open(path)
    .map_err(problem)
}

fn lock(path: &Path) -> Result<Option<File>, String> {
  let file = lock_file(path)?;
  match FileExt::try_lock(&file) {
    Ok(()) => Ok(Some(file)),
    Err(TryLockError::WouldBlock) => Ok(None),
    Err(TryLockError::Error(error)) => Err(problem(error)),
  }
}

const CLEAR_REQUEST: &str = "clear-automatic";

// Both leases can outlive the window that changed the shared preference. A requester
// records intent before trying either lock. Each holder checks again *after* releasing
// its lock, so a cancellation racing the end of a transfer cannot miss the last unlock.
#[derive(Debug)]
pub(crate) struct FirmwareLease {
  file: Option<File>,
  root: PathBuf,
}

impl Drop for FirmwareLease {
  fn drop(&mut self) {
    drop(self.file.take());
    if flush_cleanup(&self.root).is_err() {
      log::warn!("PLVS Firmware will retry deferred cache cleanup.");
    }
  }
}

// Desktop updates and display selection must be able to exclude firmware installs
// even if the optional package cache cannot be created or written.
pub(crate) fn idle_guard(identity: &Path) -> Result<File, String> {
  let runtime = identity.join("runtime");
  fs::create_dir_all(&runtime).map_err(problem)?;
  lock(&runtime.join("firmware-install.lock"))?.ok_or_else(|| BUSY.to_owned())
}

// Only an actual firmware install needs to reserve cached bytes against cleanup.
pub(super) fn reserve_install(identity: &Path) -> Result<FirmwareLease, String> {
  let root = private_directory(identity)?;
  let file = lock(&root.join("install.lock"))?.ok_or_else(|| BUSY.to_owned())?;
  Ok(FirmwareLease {
    file: Some(file),
    root,
  })
}

fn pending(root: &Path) -> Result<bool, String> {
  root.join(CLEAR_REQUEST).try_exists().map_err(problem)
}

fn flush_cleanup(root: &Path) -> Result<(), String> {
  if !pending(root)? {
    return Ok(());
  }
  // Serialize only these short probes. Otherwise two simultaneous releases could
  // each see the other's lock, leaving the marker until a future startup.
  // Never wait for the installation or download itself. Raw locks avoid recursive drops.
  let cleanup = lock_file(&root.join("cleanup.lock"))?;
  FileExt::lock(&cleanup).map_err(problem)?;
  if let Some(_cache) = lock(&root.join("staging.lock"))? {
    if let Some(_install) = lock(&root.join("install.lock"))? {
      if pending(root)? {
        clear_automatic_files(root)?;
      }
    }
  }
  Ok(())
}

fn remove_partials(root: &Path) -> Result<(), String> {
  // Only this lock holder creates temporary files. Earlier fragments cannot be live.
  for entry in fs::read_dir(root).map_err(problem)? {
    let entry = entry.map_err(problem)?;
    if entry.file_name().to_string_lossy().starts_with(".partial-")
      && entry.file_type().map_err(problem)?.is_file()
    {
      remove(&entry.path())?;
    }
  }
  Ok(())
}

fn clear_automatic_files(root: &Path) -> Result<(), String> {
  remove_partials(root)?;
  for model in MODELS {
    let path = root.join(format!("{model}.stage"));
    let metadata = match fs::symlink_metadata(&path) {
      Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
      other => other.map_err(problem)?,
    };
    if !metadata.file_type().is_file() {
      return Err("Invalid cached firmware file.".into());
    }
    // Only the local retention byte is needed. Leave signature checks to load().
    let mut flag = [0];
    if metadata.len() > (MAX_PACKAGE_BYTES + 1) as u64
      || File::open(&path)
        .and_then(|mut f| f.read(&mut flag))
        .map_err(problem)?
        != 1
      || flag[0] != 0
    {
      remove(&path)?;
    }
  }
  // A failed removal leaves the request durable and prevents a stale offline restore.
  remove(&root.join(CLEAR_REQUEST))
}

fn read(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, String> {
  let metadata = match fs::symlink_metadata(path) {
    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
    other => other.map_err(problem)?,
  };
  if !metadata.file_type().is_file() || metadata.len() > limit as u64 {
    return Err("Invalid cached firmware file.".into());
  }
  let mut bytes = Vec::new();
  File::open(path)
    .map_err(problem)?
    .take(limit as u64 + 1)
    .read_to_end(&mut bytes)
    .map_err(problem)?;
  if bytes.len() != metadata.len() as usize {
    return Err("Cached firmware changed during verification.".into());
  }
  Ok(Some(bytes))
}

fn remove(path: &Path) -> Result<(), String> {
  match fs::remove_file(path) {
    Err(error) if error.kind() != io::ErrorKind::NotFound => Err(problem(error)),
    _ => Ok(()),
  }
}

pub(super) struct Cache {
  root: PathBuf,
  _lease: FirmwareLease,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ledger {
  signed: Option<String>,
  #[serde(default)]
  retained: BTreeMap<String, String>,
  checked: BTreeMap<String, u64>,
}

pub(super) enum Lookup<'a> {
  Latest,
  Cached,
  Confirmed(&'a str),
}

pub(super) fn receipt(model: &str, serial: &str, version: &str) -> String {
  use base64::{engine::general_purpose::STANDARD, Engine};
  STANDARD.encode(hash(format!("{model}\0{serial}\0{version}").as_bytes()))
}

fn now() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_secs()
}

impl Ledger {
  pub fn fresh(&self, key: &str) -> bool {
    self
      .checked
      .get(key)
      .and_then(|at| now().checked_sub(*at))
      .is_some_and(|elapsed| elapsed < FRESH_SECS)
  }

  pub fn catalog(&self, feed: &Feed) -> Result<Option<Catalog>, String> {
    self
      .signed
      .as_ref()
      .map(|bytes| Catalog::verify(bytes.as_bytes(), &feed.key, feed.channel()))
      .transpose()
  }
}

pub(super) fn auto_download(value: &serde_json::Value) -> bool {
  value["choiceMade"] == true && value["autoCheck"] == true && value["autoDownload"] == true
}

// A crash can interrupt cancellation after a preference save but before any marker
// is written. Reconcile existing storage even if no display connects on restart.
pub(crate) fn recover_at_startup(
  session: &crate::persistence::WorkspacePersistenceSession,
) -> Result<(), String> {
  let identity = session.identity_root();
  if !identity.join("firmware").try_exists().map_err(problem)? {
    return Ok(());
  }
  let prefs = session
    .library()
    .read_global_preference("updatePreferences")
    .map_err(|e| e.to_string())?;
  if prefs.is_some_and(|entry| auto_download(&entry.value)) {
    flush_cleanup(&private_directory(identity)?)
  } else {
    Cache::request_cleanup(identity)
  }
}

impl Cache {
  pub fn request_cleanup(identity: &Path) -> Result<(), String> {
    let root = private_directory(identity)?;
    match File::create_new(root.join(CLEAR_REQUEST)) {
      Ok(file) => file.sync_all().map_err(problem)?,
      Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
      Err(error) => return Err(problem(error)),
    }
    flush_cleanup(&root)
  }

  pub async fn acquire(identity: &Path) -> Result<Self, String> {
    Self::open(private_directory(identity)?, false).await
  }

  // The reservation predates any concurrent cleanup. Let this one operation
  // consume the confirmed offline bytes, even while waiting for the staging lease.
  pub async fn for_install(reservation: &FirmwareLease) -> Result<Self, String> {
    Self::open(reservation.root.clone(), true).await
  }

  async fn open(root: PathBuf, installing: bool) -> Result<Self, String> {
    let start = Instant::now();
    let path = root.join("staging.lock");
    let lease = loop {
      if let Some(file) = lock(&path)? {
        break file;
      }
      if start.elapsed() > Duration::from_secs(65) {
        return Err("Another Workbench is updating firmware.".into());
      }
      tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let lease = FirmwareLease {
      file: Some(lease),
      root: root.clone(),
    };
    if !installing && pending(&root)? {
      let _idle = lock(&root.join("install.lock"))?.ok_or(BUSY)?;
      clear_automatic_files(&root)?;
    } else {
      remove_partials(&root)?;
    }
    Ok(Self {
      root,
      _lease: lease,
    })
  }

  fn publish(&self, path: &Path, parts: &[&[u8]]) -> Result<(), String> {
    let mut file = tempfile::Builder::new()
      .prefix(".partial-")
      .tempfile_in(&self.root)
      .map_err(problem)?;
    for part in parts {
      file.write_all(part).map_err(problem)?;
    }
    file.as_file().sync_all().map_err(problem)?;
    file.persist(path).map_err(|e| problem(e.error))?;
    Ok(())
  }

  pub fn ledger(&self) -> Result<Ledger, String> {
    let bytes = read(&self.root.join("ledger.json"), MAX_LEDGER)?;
    match bytes {
      Some(bytes) => serde_json::from_slice(&bytes)
        .map_err(|_| "Damaged firmware catalog. Check for updates again.".to_owned()),
      None => Ok(Ledger::default()),
    }
  }

  // A retained offer is useful only while the newer offer is still eligible, and only
  // for the exact signed package already on disk. Never download an older version.
  pub fn resolve(
    &self,
    ledger: &Ledger,
    feed: &Feed,
    model: &str,
    installed: &str,
    connection_id: u64,
    lookup: Lookup<'_>,
  ) -> Result<(Offer, Option<Candidate>), String> {
    let Some(latest) = ledger.catalog(feed)? else {
      return Ok((Offer::NoRelease, None));
    };
    let (mut offer, candidate) = feed.resolve(&latest, model, installed, connection_id)?;
    if let (Offer::Available { ready, .. }, Some(next)) = (&mut offer, &candidate) {
      if !matches!(lookup, Lookup::Confirmed(_)) {
        *ready = self.load(feed, next)?.is_some();
      }
      let previous = match lookup {
        Lookup::Latest => false,
        Lookup::Cached => !*ready,
        Lookup::Confirmed(id) => next.id() != id,
      };
      if previous {
        if let Some(signed) = ledger.retained.get(model) {
          let old = Catalog::verify(signed.as_bytes(), &feed.key, feed.channel())?;
          let (mut prior, staged) = feed.resolve(&old, model, installed, connection_id)?;
          if let (Offer::Available { ready, .. }, Some(old)) = (&mut prior, &staged) {
            if old.version < next.version
              && !matches!(lookup,Lookup::Confirmed(id) if old.id()!=id)
              && self.load(feed, old)?.is_some()
            {
              *ready = true;
              return Ok((prior, staged));
            }
          }
        }
      }
    }
    Ok((offer, candidate))
  }

  fn retain(
    &self,
    feed: &Feed,
    ledger: &Ledger,
    catalog: &Catalog,
    model: &str,
  ) -> Result<Option<String>, String> {
    let Some(next) = catalog.get(model) else {
      return Ok(None);
    };
    let Some(previous) = ledger.catalog(feed).ok().flatten() else {
      return Ok(None);
    };
    let Some(last) = previous.get(model) else {
      return Ok(None);
    };
    let plvs = semver::Version::parse(env!("CARGO_PKG_VERSION")).map_err(|e| e.to_string())?;
    if next.minimum_plvs > plvs
      || last.minimum_plvs > plvs
      || next.version < last.version
      || (next.version == last.version && next.digest != last.digest)
    {
      return Ok(None);
    }
    let Some(bytes) = Self::staged_bytes(&self.path(model)?)? else {
      return Ok(None);
    };
    let Some((0 | 1, package)) = bytes.split_first() else {
      return Ok(None);
    };
    let digest = hash(package);
    if digest == next.digest {
      return Ok(None);
    }
    for signed in ledger.signed.iter().chain(ledger.retained.get(model)) {
      let Ok(old) = Catalog::verify(signed.as_bytes(), &feed.key, feed.channel()) else {
        continue;
      };
      if old.get(model).is_some_and(|entry| {
        entry.version < next.version && entry.minimum_plvs <= plvs && entry.digest == digest
      }) {
        return Ok(Some(signed.clone()));
      }
    }
    Ok(None)
  }

  pub fn refresh(&self, feed: &Feed, key: String, signed: Option<&[u8]>) -> Result<Ledger, String> {
    let mut ledger = self.ledger().unwrap_or_default();
    if let Some(bytes) = signed {
      let catalog = Catalog::verify(bytes, &feed.key, feed.channel())?;
      // Preserve only metadata matching the one previously verified file per model.
      let mut retained = BTreeMap::new();
      for model in MODELS {
        // A damaged cache entry must not block a signed withdrawal on the other board.
        if let Ok(Some(old)) = self.retain(feed, &ledger, &catalog, model) {
          retained.insert(model.to_owned(), old);
        }
      }
      ledger.retained = retained;
      // Persist the authenticated withdrawal before removing the corresponding files.
      // A missing remote catalog (HTTP 404) cannot revoke a signed offline offer.
      ledger.signed = Some(
        std::str::from_utf8(bytes)
          .map_err(|e| e.to_string())?
          .to_owned(),
      );
      self.save_receipt(&mut ledger, key)?;
      // A withdrawal can restore a signed predecessor instead of removing the
      // board. Keep the exact offered bytes and eligible retained downloads only.
      // Attempt both cleanups even if one path is inaccessible.
      let mut cleanup = Ok(());
      for model in MODELS {
        if !ledger.retained.contains_key(model) {
          cleanup = cleanup.and(self.remove_unlisted(&catalog, model));
        }
      }
      cleanup?;
    } else {
      self.save_receipt(&mut ledger, key)?;
    }
    Ok(ledger)
  }

  fn remove_unlisted(&self, catalog: &Catalog, model: &str) -> Result<(), String> {
    let path = self.path(model)?;
    if let Some(entry) = catalog.get(model) {
      let Some(bytes) = Self::staged_bytes(&path)? else {
        return Ok(());
      };
      if matches!(bytes.split_first(), Some((0 | 1, package)) if hash(package) == entry.digest) {
        return Ok(());
      }
    }
    remove(&path)
  }

  fn save_receipt(&self, ledger: &mut Ledger, key: String) -> Result<(), String> {
    ledger.checked.insert(key, now());
    while ledger.checked.len() > MAX_RECEIPTS {
      let oldest = ledger
        .checked
        .iter()
        .min_by_key(|(_, time)| *time)
        .unwrap()
        .0
        .clone();
      ledger.checked.remove(&oldest);
    }
    let bytes = serde_json::to_vec(ledger).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_LEDGER {
      return Err("Firmware catalog exceeded the cache limit.".into());
    }
    self.publish(&self.root.join("ledger.json"), &[&bytes])
  }

  fn path(&self, model: &str) -> Result<PathBuf, String> {
    if !MODELS.contains(&model) {
      return Err("Unknown firmware model.".into());
    }
    Ok(self.root.join(format!("{model}.stage")))
  }

  pub fn remove(&self, model: &str) -> Result<(), String> {
    remove(&self.path(model)?)
  }

  fn staged_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    if fs::symlink_metadata(path)
      .is_ok_and(|m| m.file_type().is_file() && m.len() > (MAX_PACKAGE_BYTES + 1) as u64)
    {
      remove(path)?;
      return Ok(None);
    }
    read(path, MAX_PACKAGE_BYTES + 1)
  }

  pub fn clear_automatic(&self) -> Result<(), String> {
    let _idle = lock(&self.root.join("install.lock"))?.ok_or(BUSY)?;
    clear_automatic_files(&self.root)
  }

  pub fn stage(
    &self,
    feed: &Feed,
    candidate: &Candidate,
    bytes: &[u8],
    automatic: bool,
  ) -> Result<Package, InstallFailure> {
    // The local retention flag is outside the signed bytes. It never affects verification.
    let verified = candidate
      .verify(feed, bytes)
      .map_err(InstallFailure::Check)?;
    self
      .publish(
        &self.path(&candidate.model).map_err(InstallFailure::Cache)?,
        &[&[u8::from(automatic)], bytes],
      )
      .map_err(InstallFailure::Cache)?;
    Ok(verified)
  }

  pub fn load(&self, feed: &Feed, candidate: &Candidate) -> Result<Option<Package>, String> {
    self.load_for_use(feed, candidate, false)
  }

  pub fn load_for_use(
    &self,
    feed: &Feed,
    candidate: &Candidate,
    retain_manually: bool,
  ) -> Result<Option<Package>, String> {
    let path = self.path(&candidate.model)?;
    let Some(bytes) = Self::staged_bytes(&path)? else {
      return Ok(None);
    };
    let Some((&retention @ (0 | 1), bytes)) = bytes.split_first() else {
      return Ok(None);
    };
    if hash(bytes) != candidate.digest {
      // A replacement may still be downloading. Promote it only after full verification.
      return Ok(None);
    }
    let package = candidate.verify(feed, bytes)?;
    // A manual staging request can wait behind an automatic download. Change only
    // the retention flag, atomically, after authenticating the exact cached bytes.
    if retain_manually && retention == 1 {
      self.publish(&path, &[&[0], bytes])?;
    }
    Ok(Some(package))
  }
}

#[cfg(test)]
#[path = "firmware_cache_tests.rs"]
mod tests;

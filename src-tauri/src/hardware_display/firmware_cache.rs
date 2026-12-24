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

use super::firmware_catalog::{Candidate, Feed};

const FRESH_SECS: u64 = 12 * 60 * 60;
const MAX_RECEIPTS: usize = 16;
const MAX_LEDGER: usize = MAX_CATALOG_BYTES * 2 + 4096;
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

fn lock(path: &Path) -> Result<Option<File>, String> {
  let file = OpenOptions::new()
    .create(true)
    .truncate(false)
    .read(true)
    .write(true)
    .open(path)
    .map_err(problem)?;
  match FileExt::try_lock(&file) {
    Ok(()) => Ok(Some(file)),
    Err(TryLockError::WouldBlock) => Ok(None),
    Err(TryLockError::Error(error)) => Err(problem(error)),
  }
}

pub(crate) fn idle_guard(identity: &Path) -> Result<File, String> {
  lock(&private_directory(identity)?.join("install.lock"))?.ok_or_else(|| BUSY.to_owned())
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
  _lease: File,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ledger {
  signed: Option<String>,
  checked: BTreeMap<String, u64>,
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

impl Cache {
  pub async fn acquire(identity: &Path) -> Result<Self, String> {
    let root = private_directory(identity)?;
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
    // Only this lock holder creates temporary files. Earlier fragments cannot be live.
    for entry in fs::read_dir(&root).map_err(problem)? {
      let entry = entry.map_err(problem)?;
      if entry.file_name().to_string_lossy().starts_with(".partial-")
        && entry.file_type().map_err(problem)?.is_file()
      {
        remove(&entry.path())?;
      }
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

  pub fn refresh(&self, feed: &Feed, key: String, signed: Option<&[u8]>) -> Result<Ledger, String> {
    let mut ledger = self.ledger().unwrap_or_default();
    if let Some(bytes) = signed {
      let catalog = Catalog::verify(bytes, &feed.key, feed.channel())?;
      // Persist the authenticated withdrawal before removing the corresponding files.
      // A missing remote catalog (HTTP 404) cannot revoke a signed offline offer.
      ledger.signed = Some(
        std::str::from_utf8(bytes)
          .map_err(|e| e.to_string())?
          .to_owned(),
      );
      self.save_receipt(&mut ledger, key)?;
      for model in MODELS {
        if catalog.get(model).is_none() {
          self.remove(model)?;
        }
      }
    } else {
      self.save_receipt(&mut ledger, key)?;
    }
    Ok(ledger)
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
    for model in MODELS {
      let path = self.path(model)?;
      if let Some(bytes) = Self::staged_bytes(&path)? {
        if bytes.first() != Some(&0) {
          remove(&path)?;
        }
      }
    }
    Ok(())
  }

  pub fn stage(
    &self,
    feed: &Feed,
    candidate: &Candidate,
    bytes: &[u8],
    automatic: bool,
  ) -> Result<Package, String> {
    // The local retention flag is outside the signed bytes. It never affects verification.
    let verified = candidate.verify(feed, bytes)?;
    self.publish(
      &self.path(&candidate.model)?,
      &[&[u8::from(automatic)], bytes],
    )?;
    Ok(verified)
  }

  pub fn load(&self, feed: &Feed, candidate: &Candidate) -> Result<Option<Package>, String> {
    let path = self.path(&candidate.model)?;
    let Some(bytes) = Self::staged_bytes(&path)? else {
      return Ok(None);
    };
    let Some((0 | 1, bytes)) = bytes.split_first() else {
      return Ok(None);
    };
    if hash(bytes) != candidate.digest {
      // A replacement may still be downloading. Promote it only after full verification.
      return Ok(None);
    }
    candidate.verify(feed, bytes).map(Some)
  }
}

#[cfg(test)]
#[path = "firmware_cache_tests.rs"]
mod tests;

//! One private desktop identity and independently revocable pairings per app data root.
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subtle::ConstantTimeEq;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use tokio_rustls::TlsAcceptor;

#[cfg(windows)]
mod windows;

#[derive(Serialize, Deserialize)]
struct Record {
  cert: Vec<u8>,
  key: Vec<u8>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  paired: Option<[u8; 32]>,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  devices: Vec<Pairing>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Pairing {
  pub id: String,
  digest: [u8; 32],
  pub assignment: Option<String>,
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  first_workbench_pending: bool,
  // Also changes on a round trip to another Workbench between polls.
  pub generation: String,
  #[serde(default)]
  name_revision: u64,
  pub alias: String,
  pub name: String,
  pub selections: BTreeMap<String, String>,
}

impl Pairing {
  pub fn new(digest: [u8; 32], workspace: &str, name: &str) -> Self {
    let name = name.trim();
    Self {
      id: super::nonce(),
      digest,
      assignment: Some(workspace.into()),
      first_workbench_pending: false,
      generation: super::nonce(),
      name_revision: 0,
      alias: String::new(),
      name: if name.is_empty() || name.len() > 256 || name.contains(char::is_control) {
        "Remote".into()
      } else {
        name.into()
      },
      selections: BTreeMap::new(),
    }
  }
  // A CLI inspection is a snapshot. Bind its opaque selector to the saved
  // alias and visible name without rotating the live attachment generation.
  pub fn selector(&self, display_name: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(self.generation.as_bytes());
    hash.update(self.name_revision.to_le_bytes());
    hash.update(self.alias.as_bytes());
    hash.update([0]);
    hash.update(self.label().as_bytes());
    hash.update([0]);
    hash.update(display_name.as_bytes());
    // Keep opaque values distinct from CLI options even when the encoding starts with "--".
    format!("device_{}", URL_SAFE_NO_PAD.encode(hash.finalize()))
  }

  pub fn label(&self) -> &str {
    if self.alias.is_empty() {
      &self.name
    } else {
      &self.alias
    }
  }
}

pub(super) struct Transaction(Arc<File>);
impl Drop for Transaction {
  fn drop(&mut self) {
    let _ = self.0.unlock();
  }
}

fn lock(file: &Arc<File>) -> io::Result<Transaction> {
  file.lock()?;
  Ok(Transaction(file.clone()))
}

// A new catalogue has no stamp. A partial write cannot authorize startup
// or refresh. Read under the same transaction lock in both paths.
fn catalogue_version(mut file: &File) -> io::Result<[u8; 16]> {
  let mut version = [0; 16];
  if file.metadata()?.len() != 0 {
    file.rewind()?;
    file.read_exact(&mut version)?;
  }
  Ok(version)
}

fn load(path: &Path) -> io::Result<Record> {
  #[cfg(unix)]
  {
    let file = OpenOptions::new()
      .read(true)
      .custom_flags(libc::O_NOFOLLOW)
      .open(path)?;
    if file.metadata()?.permissions().mode() & 0o077 != 0 {
      return Err(io::Error::other(
        "Remote Display identity permissions are too broad",
      ));
    }
    Ok(serde_json::from_reader(file)?)
  }
  #[cfg(windows)]
  windows::load(windows::open_file(path, OpenOptions::new().read(true))?)
}

pub(super) struct Identity {
  path: PathBuf,
  record: Record,
  _lease: File,
  catalog: Arc<File>,
  version: [u8; 16],
  pub workspace: String,
}

impl Identity {
  #[cfg(test)]
  pub fn open(root: &Path) -> io::Result<Self> {
    Self::for_workspace(root, "default")
  }

  pub fn for_workspace(root: &Path, workspace: &str) -> io::Result<Self> {
    Self::load_workspace(root, workspace, true).map(|(identity, _)| identity)
  }

  pub fn load_workspace(
    root: &Path,
    workspace: &str,
    migrate: bool,
  ) -> io::Result<(Self, Transaction)> {
    let dir = root.join("remote-display");
    #[cfg(unix)]
    let (path, lease) = {
      fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
      let meta = dir.symlink_metadata()?;
      if !meta.is_dir() || meta.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other(
          "Remote Display requires a private directory",
        ));
      }
      let lease = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("owner"))?;
      (dir.join("identity.json"), lease)
    };
    #[cfg(windows)]
    let (path, lease) = windows::prepare(&dir)?;
    // Exclude older single-owner hosts while allowing sibling Workbenches.
    lease
      .try_lock_shared()
      .map_err(|_| io::Error::other("Remote Display is in use by an older host"))?;
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).read(true).write(true);
    #[cfg(unix)]
    let file = options
      .mode(0o600)
      .custom_flags(libc::O_NOFOLLOW)
      .open(dir.join("catalog"))?;
    #[cfg(windows)]
    let file = windows::open_file(&dir.join("catalog"), &mut options)?;
    let catalog = Arc::new(file);
    let guard = lock(&catalog)?;
    let version = catalogue_version(&catalog)?;
    let mut record = match load(&path) {
      Ok(record) => record,
      Err(error) if migrate && error.kind() == io::ErrorKind::NotFound => {
        let generated = rcgen::generate_simple_self_signed(vec!["plvs.local".into()])
          .map_err(io::Error::other)?;
        let record = Record {
          cert: generated.cert.der().to_vec(),
          key: generated.signing_key.serialize_der(),
          paired: None,
          devices: vec![],
        };
        save(&path, &record)?;
        record
      }
      Err(error) => return Err(error),
    };
    // Present a legacy credential without claiming it for the inspecting
    // Workbench. Inspection alone must leave the original file untouched.
    if let Some(digest) = record.paired.take() {
      let mut pair = Pairing::new(digest, workspace, "Remote");
      let mut key = Sha256::new();
      key.update(b"plvs-legacy-row");
      key.update(&record.cert);
      key.update(digest);
      pair.generation = URL_SAFE_NO_PAD.encode(key.finalize());
      pair.id.clone_from(&pair.generation);
      pair.assignment = None;
      pair.first_workbench_pending = true;
      record.devices.push(pair);
    }
    if migrate {
      if let Some(pair) = record
        .devices
        .iter_mut()
        .find(|p| p.first_workbench_pending)
      {
        pair.assignment = Some(workspace.into());
        pair.generation = super::nonce();
        pair.first_workbench_pending = false;
        save(&path, &record)?;
      }
    }
    Ok((
      Self {
        catalog,
        version,
        workspace: workspace.into(),
        path,
        record,
        _lease: lease,
      },
      guard,
    ))
  }

  pub fn tls(&self) -> io::Result<TlsAcceptor> {
    #[expect(deprecated, reason = "Use the existing PLVS ring provider")]
    let mut config = rustls::ServerConfig::builder_with_provider(Arc::new(
      rustls::crypto::ring::default_provider(),
    ))
    .with_protocol_versions(&[&rustls::version::TLS13])
    .map_err(io::Error::other)?
    .with_no_client_auth()
    .with_single_cert(
      vec![CertificateDer::from(self.record.cert.clone())],
      PrivatePkcs8KeyDer::from(self.record.key.clone()).into(),
    )
    .map_err(io::Error::other)?;
    config.send_tls13_tickets = 0;
    Ok(TlsAcceptor::from(Arc::new(config)))
  }

  pub fn pin(&self) -> [u8; 32] {
    Sha256::digest(&self.record.cert).into()
  }
  // The lock spans authorization and use. The stamp avoids decrypting the
  // record for every frame. Invalidate caches before replacing the file so
  // a crash or a failed replacement can only cause a redundant reload.
  pub fn refresh(&mut self) -> io::Result<Transaction> {
    let guard = lock(&self.catalog)?;
    let version = catalogue_version(&self.catalog)?;
    if self.version != version {
      let record = load(&self.path)?;
      if record.cert != self.record.cert || record.paired != self.record.paired {
        return Err(io::Error::other("Remote Display identity changed"));
      }
      self.record = record;
      self.version = version;
    }
    Ok(guard)
  }

  pub fn devices(&self) -> &[Pairing] {
    &self.record.devices
  }
  pub fn find(&self, digest: &[u8; 32]) -> Option<&Pairing> {
    self
      .devices()
      .iter()
      .find(|item| bool::from(item.digest.ct_eq(digest)))
  }
  pub fn assigned(&self, generation: &str) -> Option<&Pairing> {
    self.devices().iter().find(|item| {
      item.generation == generation && item.assignment.as_ref() == Some(&self.workspace)
    })
  }

  pub fn update(
    &mut self,
    guard: &Transaction,
    change: impl FnOnce(&mut Vec<Pairing>),
  ) -> io::Result<()> {
    assert!(Arc::ptr_eq(&self.catalog, &guard.0));
    let version = *uuid::Uuid::new_v4().as_bytes();
    let mut file = &*self.catalog;
    file.rewind()?;
    file.write_all(&version)?;
    let previous = self.record.devices.clone();
    change(&mut self.record.devices);
    // Persist name changes even when two edits between polls restore the same
    // label. A rename or removal can also renumber another device. Keep live
    // attachments and selectors for unaffected devices intact.
    let before: BTreeMap<_, _> = Self::named_devices(&previous)
      .map(|(item, name)| (&item.id, (item, name)))
      .collect();
    let renamed: Vec<_> = Self::named_devices(self.devices())
      .enumerate()
      .filter_map(|(index, (item, name))| {
        let (old, label) = before.get(&item.id)?;
        (old.alias != item.alias || old.name != item.name || *label != name).then_some(index)
      })
      .collect();
    for index in renamed {
      let item = &mut self.record.devices[index];
      item.name_revision = item.name_revision.wrapping_add(1);
    }
    if let Err(error) = save(&self.path, &self.record) {
      self.record.devices = previous;
      return Err(error);
    }
    self.version = version;
    Ok(())
  }
}

fn save(path: &Path, record: &Record) -> io::Result<()> {
  let mut file = NamedTempFile::new_in(path.parent().unwrap())?;
  #[cfg(unix)]
  {
    file
      .as_file()
      .set_permissions(fs::Permissions::from_mode(0o600))?;
    serde_json::to_writer(&mut file, record)?;
  }
  #[cfg(windows)]
  file.write_all(&windows::protect(record)?)?;
  file.flush()?;
  file.as_file().sync_all()?;
  file.persist(path)?;
  Ok(())
}

#[cfg(test)]
impl Identity {
  pub(super) fn test_cert(&self) -> Vec<u8> {
    self.record.cert.clone()
  }
}

#[cfg(test)]
#[test]
fn legacy_pairing_keeps_pin_secret_and_first_assignment_after_restart() {
  let dir = tempfile::tempdir().unwrap();
  let mut old = Identity::open(dir.path()).unwrap();
  let pin = old.pin();
  old.record.paired = Some([42; 32]);
  save(&old.path, &old.record).unwrap();
  drop(old);
  let primary = Identity::for_workspace(dir.path(), "studio").unwrap();
  assert_eq!(pin, primary.pin());
  let pair = primary.find(&[42; 32]).unwrap();
  assert_eq!(pair.assignment.as_deref(), Some("studio"));
  let id = pair.id.clone();
  drop(primary);
  let other = Identity::for_workspace(dir.path(), "office").unwrap();
  assert_eq!(pin, other.pin());
  assert_eq!(other.devices().len(), 1);
  assert_eq!(other.devices()[0].id, id);
  assert_eq!(other.devices()[0].assignment.as_deref(), Some("studio"));
}

#[test]
fn stopped_legacy_pairing_can_be_renamed_or_revoked_before_first_enable() {
  for forget in [true, false] {
    let dir = tempfile::tempdir().unwrap();
    let mut old = Identity::open(dir.path()).unwrap();
    old.record.paired = Some([42; 32]);
    save(&old.path, &old.record).unwrap();
    let path = old.path.clone();
    drop(old);
    let idle = super::Manager::new(dir.path().to_owned(), "office".into());
    let status = idle.control("status", None).unwrap().unwrap();
    assert!(!status.running && !status.devices[0].assigned);
    assert!(load(&path).unwrap().paired.is_some());
    let edit = serde_json::json!({"session":status.session, "selector":status.devices[0].selector, "alias":"Desk"}).to_string();
    idle
      .control(if forget { "forget" } else { "rename" }, Some(&edit))
      .unwrap();
    assert!(idle.runtime.lock().unwrap().host.is_none());
    let studio = Identity::for_workspace(dir.path(), "studio").unwrap();
    if forget {
      assert!(studio.find(&[42; 32]).is_none());
    } else {
      let pair = studio.find(&[42; 32]).unwrap();
      assert_eq!(pair.label(), "Desk");
      assert_eq!(pair.assignment.as_deref(), Some("studio"));
    }
  }
}

#[test]
fn a_changed_reported_name_invalidates_cli_edits_without_retiring_the_reader() {
  let dir = tempfile::tempdir().unwrap();
  let mut host = Identity::open(dir.path()).unwrap();
  let guard = host.refresh().unwrap();
  let device = Pairing::new([7; 32], "default", "Remote");
  let generation = device.generation.clone();
  host.update(&guard, |pairs| pairs.push(device)).unwrap();
  drop(guard);
  let idle = super::Manager::new(dir.path().to_owned(), "other".into());
  let status = idle.control("status", None).unwrap().unwrap();
  let session = status.session;
  let selector = &status.devices[0].selector;
  assert!(selector.starts_with("device_"));
  let guard = host.refresh().unwrap();
  host
    .update(&guard, |pairs| pairs[0].name = "iPhone".to_owned())
    .unwrap();
  drop(guard);
  let stale = serde_json::json!({"session":session,"selector":selector}).to_string();
  assert!(idle.control("forget", Some(&stale)).is_err());
  assert_eq!(host.assigned(&generation).unwrap().label(), "iPhone");
  let guard = host.refresh().unwrap();
  host
    .update(&guard, |pairs| pairs[0].name = "Remote".into())
    .unwrap();
  drop(guard);
  assert!(idle.control("forget", Some(&stale)).is_err());
  assert_eq!(
    idle.control("status", None).unwrap().unwrap().devices[0].generation,
    generation
  );
}

#[test]
fn renumbered_devices_require_fresh_cli_selectors_without_retiring_readers() {
  for action in ["rename", "forget"] {
    let dir = tempfile::tempdir().unwrap();
    let mut host = Identity::open(dir.path()).unwrap();
    let guard = host.refresh().unwrap();
    host
      .update(&guard, |pairs| {
        pairs.push(Pairing::new([7; 32], "default", "iPad"));
        pairs.push(Pairing::new([8; 32], "default", "iPad"));
      })
      .unwrap();
    drop(guard);
    let idle = super::Manager::new(dir.path().to_owned(), "other".into());
    let before = idle.control("status", None).unwrap().unwrap();
    let second = &before.devices[1];
    assert_eq!(second.name, "iPad 2");
    let stale =
      serde_json::json!({"session":before.session,"selector":second.selector}).to_string();
    let first = serde_json::json!({"session":before.session,"selector":before.devices[0].selector,"alias":"Studio"}).to_string();
    let changed = idle.control(action, Some(&first)).unwrap().unwrap();
    let current = changed.devices.last().unwrap();
    assert_eq!(current.name, "iPad");
    assert_eq!(current.generation, second.generation);
    assert!(idle.control("forget", Some(&stale)).is_err());
    if action == "rename" {
      let reset = serde_json::json!({"session":changed.session,"selector":changed.devices[0].selector,"alias":""}).to_string();
      let restored = idle.control("rename", Some(&reset)).unwrap().unwrap();
      assert_eq!(restored.devices[1].name, second.name);
      assert!(idle.control("forget", Some(&stale)).is_err());
      assert!(idle.control("rename", Some(&first)).is_err());
      assert_eq!(restored.devices[1].generation, second.generation);
    }
    let changed = idle.control("status", None).unwrap().unwrap();
    let current = changed.devices.last().unwrap();
    let fresh =
      serde_json::json!({"session":changed.session,"selector":current.selector,"alias":"Booth"})
        .to_string();
    let saved = idle.control("rename", Some(&fresh)).unwrap().unwrap();
    let renamed = saved.devices.last().unwrap();
    assert_eq!(renamed.name, "Booth");
    assert_eq!(renamed.generation, second.generation);
  }
}

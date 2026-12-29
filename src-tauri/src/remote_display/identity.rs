//! One private desktop identity and one revocable device credential per app data root.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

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
  paired: Option<[u8; 32]>,
}

pub(super) struct Identity {
  path: PathBuf,
  record: Record,
  _lease: File,
}

impl Identity {
  pub fn open(root: &Path) -> io::Result<Self> {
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
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("owner"))?;
      (dir.join("identity.json"), lease)
    };
    #[cfg(windows)]
    let (path, lease) = windows::prepare(&dir)?;
    lease
      .try_lock()
      .map_err(|_| io::Error::other("Remote Display is in use in another Workbench"))?;
    #[cfg(unix)]
    let existing = OpenOptions::new()
      .read(true)
      .custom_flags(libc::O_NOFOLLOW)
      .open(&path);
    #[cfg(windows)]
    let existing = windows::open_file(&path, OpenOptions::new().read(true));
    let record = match existing {
      #[cfg(unix)]
      Ok(file) => {
        if file.metadata()?.permissions().mode() & 0o077 != 0 {
          return Err(io::Error::other(
            "Remote Display identity permissions are too broad",
          ));
        }
        serde_json::from_reader(file)?
      }
      #[cfg(windows)]
      Ok(file) => windows::load(file)?,
      Err(error) if error.kind() == io::ErrorKind::NotFound => {
        let generated = rcgen::generate_simple_self_signed(vec!["plvs.local".into()])
          .map_err(io::Error::other)?;
        let record = Record {
          cert: generated.cert.der().to_vec(),
          key: generated.signing_key.serialize_der(),
          paired: None,
        };
        save(&path, &record)?;
        record
      }
      Err(error) => return Err(error),
    };
    Ok(Self {
      path,
      record,
      _lease: lease,
    })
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
  pub fn paired(&self) -> Option<[u8; 32]> {
    self.record.paired
  }

  pub fn store(&mut self, device: Option<[u8; 32]>) -> io::Result<()> {
    let previous = self.record.paired;
    self.record.paired = device;
    if let Err(error) = save(&self.path, &self.record) {
      self.record.paired = previous;
      return Err(error);
    }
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

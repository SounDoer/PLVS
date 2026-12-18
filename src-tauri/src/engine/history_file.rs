//! Session-local scratch storage. Positions live only as long as their leases.
//! Neither a view nor a read in progress can observe a recycled extent.
use std::{
  collections::BTreeSet,
  fs::File,
  io,
  path::Path,
  sync::{Arc, Mutex, Weak},
};

type Free = Mutex<BTreeSet<(usize, u64)>>;

#[derive(Debug)]
pub(super) struct Lease {
  offset: u64,
  bytes: usize,
  pub(super) capacity: usize,
  free: Weak<Free>,
}

impl Drop for Lease {
  fn drop(&mut self) {
    if let Some(free) = self.free.upgrade() {
      free
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert((self.capacity, self.offset));
    }
  }
}

pub(super) struct Blocks {
  pub(super) file: File,
  free: Arc<Free>,
  pub(super) end: u64,
  limit: u64,
  pub(super) requested: usize,
}

#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;

pub(super) fn write_at(file: &File, mut data: &[u8], mut offset: u64) -> io::Result<()> {
  while !data.is_empty() {
    #[cfg(unix)]
    let n = file.write_at(data, offset)?;
    #[cfg(windows)]
    let n = file.seek_write(data, offset)?;
    if n == 0 {
      return Err(io::ErrorKind::WriteZero.into());
    }
    data = &data[n..];
    offset += n as u64;
  }
  Ok(())
}

pub(super) fn read_at(file: &File, lease: &Lease) -> io::Result<Vec<u8>> {
  read_slice(file, lease, 0, lease.bytes)
}

pub(super) fn read_slice(
  file: &File,
  lease: &Lease,
  start: usize,
  len: usize,
) -> io::Result<Vec<u8>> {
  if start > lease.bytes || len > lease.bytes - start {
    return Err(io::ErrorKind::UnexpectedEof.into());
  }
  let mut bytes = vec![0; len];
  let mut pos = 0;
  while pos < bytes.len() {
    let offset = lease.offset + (start + pos) as u64;
    #[cfg(unix)]
    let n = file.read_at(&mut bytes[pos..], offset)?;
    #[cfg(windows)]
    let n = file.seek_read(&mut bytes[pos..], offset)?;
    if n == 0 {
      return Err(io::ErrorKind::UnexpectedEof.into());
    }
    pos += n;
  }
  Ok(bytes)
}

impl Blocks {
  #[cfg(test)]
  pub(super) fn new() -> Self {
    Self::from_file(tempfile::tempfile().unwrap())
  }

  pub(super) fn create(root: &Path) -> io::Result<Self> {
    let dir = root.join("live-history");
    std::fs::create_dir_all(&dir)?;
    // Anonymous or delete-on-close on all desktop platforms. No discovery,
    // file names in settings, startup scans or reopening another session.
    Ok(Self::from_file(tempfile::tempfile_in(dir)?))
  }

  fn from_file(file: File) -> Self {
    Self {
      file,
      free: Arc::default(),
      end: 0,
      limit: u64::MAX,
      requested: 0,
    }
  }

  pub(super) fn set_growth_limit(&mut self, additional: u64) {
    self.limit = self.end.saturating_add(additional);
  }

  pub(super) fn seal(
    &mut self,
    bytes: &[u8],
    write: impl FnOnce(&File, &[u8], u64) -> io::Result<()>,
  ) -> io::Result<Arc<Lease>> {
    self.requested = bytes.len();
    let slot = {
      let mut free = self.free.lock().unwrap_or_else(|e| e.into_inner());
      let first = free.range((bytes.len(), 0)..).next().copied();
      if let Some(key) = first {
        free.remove(&key);
      }
      first
    };
    let (capacity, offset) = slot.unwrap_or((bytes.len(), self.end));
    let end = offset
      .checked_add(bytes.len() as u64)
      .ok_or(io::ErrorKind::FileTooLarge)?;
    if slot.is_none() && end > self.limit {
      return Err(io::ErrorKind::StorageFull.into());
    }
    if let Err(error) = write(&self.file, bytes, offset) {
      if let Some(key) = slot {
        self
          .free
          .lock()
          .unwrap_or_else(|e| e.into_inner())
          .insert(key);
      } else {
        // An incomplete final extent was never published.
        let _ = self.file.set_len(self.end);
      }
      return Err(error);
    }
    if slot.is_none() {
      self.end = end;
    }
    Ok(Arc::new(Lease {
      offset,
      bytes: bytes.len(),
      capacity,
      free: Arc::downgrade(&self.free),
    }))
  }
}

#[test]
fn live_history_leases_and_failed_writes() {
  let mut blocks = Blocks::new();
  let live = blocks.seal(&[1; 8], write_at).unwrap();
  let frozen = live.clone();
  let reading = frozen.clone();
  drop(live);
  drop(frozen);
  let reader = blocks.file.try_clone().unwrap();
  let next = blocks.seal(&[2; 8], write_at).unwrap();
  assert_ne!(reading.offset, next.offset);
  assert_eq!(read_at(&reader, &reading).unwrap(), [1; 8]);
  let offset = reading.offset;
  drop(reading);
  let failed = blocks.seal(&[3; 8], |file, bytes, pos| {
    assert_eq!(pos, offset);
    write_at(file, &bytes[..3], pos)?;
    Err(io::ErrorKind::WriteZero.into())
  });
  assert!(failed.is_err());
  let recovered = blocks.seal(&[4; 6], write_at).unwrap();
  assert_eq!(recovered.offset, offset);
  assert_eq!(read_at(&reader, &recovered).unwrap(), [4; 6]);
  assert_eq!(read_at(&reader, &next).unwrap(), [2; 8]);
  blocks.file.set_len(next.offset + 1).unwrap();
  assert_eq!(
    read_at(&reader, &next).unwrap_err().kind(),
    io::ErrorKind::UnexpectedEof
  );
}

#[test]
fn disk_pressure_never_reuses_a_pinned_extent() {
  let root = tempfile::tempdir().unwrap();
  let mut file = Blocks::create(root.path()).unwrap();
  file.set_growth_limit(32);
  let frozen = file.seal(&[1; 16], write_at).unwrap();
  let live = file.seal(&[2; 16], write_at).unwrap();
  let reading = frozen.clone();
  drop(frozen);
  assert_eq!(
    file.seal(&[3; 16], write_at).unwrap_err().kind(),
    io::ErrorKind::StorageFull
  );
  drop(live);
  let reused = file.seal(&[4; 16], write_at).unwrap();
  assert_eq!(file.end, 32);
  assert_eq!(read_at(&file.file, &reading).unwrap(), [1; 16]);
  file.set_growth_limit(16);
  let next = file.seal(&[5; 16], write_at).unwrap();
  let reader = file.file.try_clone().unwrap();
  drop(file);
  assert_eq!(read_at(&reader, &reused).unwrap(), [4; 16]);
  assert_eq!(read_at(&reader, &next).unwrap(), [5; 16]);
  drop(reader);
  assert_eq!(
    root.path().join("live-history").read_dir().unwrap().count(),
    0
  );
}

//! Session-local scratch storage. Positions live only as long as their leases.
//! Neither a view nor a read in progress can observe a recycled extent.
use std::{
  collections::{BTreeMap, BTreeSet},
  fs::File,
  io,
  path::Path,
  sync::{Arc, Mutex, Weak},
};

// Round reservations, never payloads. Bound scatter so a fragmented archive
// cannot turn one logical read into an unbounded number of file operations.
const PAGE: usize = 4096;
const MAX_SPANS: usize = 3;

#[derive(Clone, Copy, Debug, Default)]
struct Span {
  offset: u64,
  len: usize,
}

#[derive(Default, Debug)]
struct Free {
  by_offset: BTreeMap<u64, usize>,
  by_size: BTreeSet<(usize, u64)>,
}

impl Free {
  fn remove(&mut self, offset: u64, len: usize) {
    self.by_offset.remove(&offset);
    self.by_size.remove(&(len, offset));
  }

  fn release(
    &mut self,
    Span {
      mut offset,
      mut len,
    }: Span,
  ) {
    if len == 0 {
      return;
    }
    if let Some((&left, &size)) = self.by_offset.range(..offset).next_back() {
      if left + size as u64 == offset {
        self.remove(left, size);
        offset = left;
        len += size;
      }
    }
    let right = offset + len as u64;
    if let Some(&size) = self.by_offset.get(&right) {
      self.remove(right, size);
      len += size;
    }
    self.by_offset.insert(offset, len);
    self.by_size.insert((len, offset));
  }

  // Prefer a single fit. Otherwise use the largest hole first and keep
  // the last span available for a contiguous append.
  fn take(&mut self, needed: usize, target: usize, split: bool) -> Option<Span> {
    let (size, offset) = self
      .by_size
      .range((needed, 0)..)
      .next()
      .or_else(|| if split { self.by_size.last() } else { None })
      .copied()?;
    self.remove(offset, size);
    let len = size.min(target);
    self.release(Span {
      offset: offset + len as u64,
      len: size - len,
    });
    Some(Span { offset, len })
  }
}

#[derive(Debug)]
pub(super) struct Lease {
  spans: [Span; MAX_SPANS],
  bytes: usize,
  pub(super) capacity: usize,
  free: Weak<Mutex<Free>>,
}

impl Drop for Lease {
  fn drop(&mut self) {
    if let Some(free) = self.free.upgrade() {
      let mut free = free.lock().unwrap_or_else(|e| e.into_inner());
      for span in self.spans {
        free.release(span);
      }
    }
  }
}

pub(super) struct Blocks {
  pub(super) file: File,
  free: Arc<Mutex<Free>>,
  pub(super) end: u64,
  limit: u64,
  pub(super) requested: usize,
}

#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;

#[cfg(any(test, not(all(windows, feature = "dev-identity"))))]
pub(super) fn write_at(file: &File, data: &[u8], offset: u64) -> io::Result<()> {
  #[cfg(unix)]
  let write = |chunk: &[u8], pos| file.write_at(chunk, pos);
  #[cfg(windows)]
  let write = |chunk: &[u8], pos| file.seek_write(chunk, pos);
  write_all_at(data, offset, write)
}

pub(super) fn write_all_at(
  mut data: &[u8],
  mut offset: u64,
  mut write: impl FnMut(&[u8], u64) -> io::Result<usize>,
) -> io::Result<()> {
  while !data.is_empty() {
    let n = write(data, offset)?;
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
  let mut skip = start;
  let mut out = bytes.as_mut_slice();
  for span in lease.spans {
    if out.is_empty() {
      break;
    }
    if skip >= span.len {
      skip -= span.len;
      continue;
    }
    let mut offset = span.offset + skip as u64;
    let (mut chunk, rest) = out.split_at_mut(out.len().min(span.len - skip));
    out = rest;
    skip = 0;
    while !chunk.is_empty() {
      #[cfg(unix)]
      let n = file.read_at(chunk, offset)?;
      #[cfg(windows)]
      let n = file.seek_read(chunk, offset)?;
      if n == 0 {
        return Err(io::ErrorKind::UnexpectedEof.into());
      }
      offset += n as u64;
      chunk = &mut chunk[n..];
    }
  }
  if !out.is_empty() {
    return Err(io::ErrorKind::UnexpectedEof.into());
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

  pub(super) fn truncate(&mut self) -> io::Result<()> {
    self.file.set_len(0)?;
    self.free = Arc::default();
    self.end = 0;
    self.requested = 0;
    Ok(())
  }

  pub(super) fn set_growth_limit(&mut self, additional: u64) {
    self.limit = self.end.saturating_add(additional);
  }

  pub(super) fn seal(
    &mut self,
    bytes: &[u8],
    mut write: impl FnMut(&File, &[u8], u64) -> io::Result<()>,
  ) -> io::Result<Arc<Lease>> {
    self.requested = bytes.len();
    let mut lease = Lease {
      spans: [Span::default(); MAX_SPANS],
      bytes: bytes.len(),
      capacity: 0,
      free: Arc::downgrade(&self.free),
    };
    // Tiny partial records keep their exact footprint. If padding would
    // exceed the available growth budget, the payload alone can still fit.
    let target = if bytes.len() < PAGE {
      bytes.len()
    } else {
      bytes
        .len()
        .checked_next_multiple_of(PAGE)
        .ok_or(io::ErrorKind::FileTooLarge)?
    };
    let mut used = 0;
    {
      let mut free = self.free.lock().unwrap_or_else(|e| e.into_inner());
      while lease.capacity < bytes.len() && used < MAX_SPANS {
        let Some(span) = free.take(
          bytes.len() - lease.capacity,
          target - lease.capacity,
          used + 1 < MAX_SPANS,
        ) else {
          break;
        };
        lease.spans[used] = span;
        lease.capacity += span.len;
        used += 1;
      }
    }

    // Failed reservations return only the reused spans via Drop. An append
    // joins the lease only after all writes have succeeded.
    let tail = if lease.capacity < bytes.len() {
      let available = self.limit.saturating_sub(self.end);
      let len = available.min((target - lease.capacity) as u64) as usize;
      if len < bytes.len() - lease.capacity {
        return Err(io::ErrorKind::StorageFull.into());
      }
      Some(Span {
        offset: self.end,
        len,
      })
    } else {
      None
    };

    let mut remaining = bytes;
    for span in &lease.spans[..used] {
      let (chunk, rest) = remaining.split_at(remaining.len().min(span.len));
      write(&self.file, chunk, span.offset)?;
      remaining = rest;
    }
    if let Some(span) = tail {
      if let Err(error) = write(&self.file, remaining, span.offset) {
        let _ = self.file.set_len(self.end);
        return Err(error);
      }
      lease.spans[used] = span;
      lease.capacity += span.len;
      self.end += span.len as u64;
    }
    Ok(Arc::new(lease))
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
  assert_ne!(reading.spans[0].offset, next.spans[0].offset);
  assert_eq!(read_at(&reader, &reading).unwrap(), [1; 8]);
  let offset = reading.spans[0].offset;
  drop(reading);
  let failed = blocks.seal(&[3; 8], |file, bytes, pos| {
    assert_eq!(pos, offset);
    write_at(file, &bytes[..3], pos)?;
    Err(io::ErrorKind::WriteZero.into())
  });
  assert!(failed.is_err());
  let recovered = blocks.seal(&[4; 6], write_at).unwrap();
  assert_eq!(recovered.spans[0].offset, offset);
  assert_eq!(read_at(&reader, &recovered).unwrap(), [4; 6]);
  assert_eq!(read_at(&reader, &next).unwrap(), [2; 8]);
  blocks.file.set_len(next.spans[0].offset + 1).unwrap();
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

#[test]
fn rollover_absorbs_small_changes_without_writing_padding() {
  let mut blocks = Blocks::new();
  let data = vec![7; 464876];
  drop(blocks.seal(&data[..464868], write_at).unwrap());
  let end = blocks.end;
  assert_eq!(blocks.file.metadata().unwrap().len(), 464868);
  blocks.set_growth_limit(0);
  let lease = blocks.seal(&data, write_at).unwrap();
  assert_eq!(blocks.end, end);
  assert_eq!(read_at(&blocks.file, &lease).unwrap(), data);
}

#[test]
fn fragmented_slots_support_partial_reads_rollback_and_coalescing() {
  let mut blocks = Blocks::new();
  let mut slots: Vec<_> = (0..5)
    .map(|i| blocks.seal(&[i; PAGE], write_at).unwrap())
    .collect();
  slots.retain(|slot| slot.spans[0].offset % (2 * PAGE as u64) != 0);
  blocks.set_growth_limit(0);
  let bytes: Vec<u8> = (0..3 * PAGE - 5).map(|i| (i % 251) as u8).collect();
  let mut calls = 0;
  let failure = blocks.seal(&bytes, |file, data, offset| {
    calls += 1;
    if calls == 2 {
      return Err(io::ErrorKind::WriteZero.into());
    }
    write_at(file, data, offset)
  });
  assert_eq!(failure.unwrap_err().kind(), io::ErrorKind::WriteZero);
  let lease = blocks.seal(&bytes, write_at).unwrap();
  assert_eq!(read_at(&blocks.file, &lease).unwrap(), bytes);
  assert_eq!(
    read_slice(&blocks.file, &lease, PAGE - 1, PAGE + 2).unwrap(),
    bytes[PAGE - 1..2 * PAGE + 1]
  );
  assert!(read_slice(&blocks.file, &lease, bytes.len(), 1).is_err());
  assert_eq!(read_at(&blocks.file, &slots[1]).unwrap(), [3; PAGE]);
  drop(lease);
  drop(slots);
  assert_eq!(blocks.free.lock().unwrap().by_offset.len(), 1);
  let first = blocks.seal(&[8; PAGE], write_at).unwrap();
  let rest = blocks.seal(&[9; 4 * PAGE], write_at).unwrap();
  assert_eq!(rest.spans[0].offset, PAGE as u64);
  assert_eq!(read_at(&blocks.file, &first).unwrap(), [8; PAGE]);
}

#[test]
fn exhausted_span_budget_returns_holes_and_rolls_back_partial_appends() {
  let mut blocks = Blocks::new();
  let mut slots: Vec<_> = (0..7)
    .map(|i| blocks.seal(&[i; PAGE], write_at).unwrap())
    .collect();
  slots.retain(|slot| slot.spans[0].offset % (2 * PAGE as u64) != 0);
  let end = blocks.end;
  let data = [7; 4 * PAGE];
  blocks.set_growth_limit(0);
  assert_eq!(
    blocks.seal(&data, write_at).unwrap_err().kind(),
    io::ErrorKind::StorageFull
  );
  blocks.set_growth_limit(2 * PAGE as u64);
  let failure = blocks.seal(&data, |file, chunk, offset| {
    if offset == end {
      write_at(file, &chunk[..10], offset)?;
      return Err(io::ErrorKind::WriteZero.into());
    }
    write_at(file, chunk, offset)
  });
  assert_eq!(failure.unwrap_err().kind(), io::ErrorKind::WriteZero);
  assert_eq!(blocks.file.metadata().unwrap().len(), end);
  assert_eq!(blocks.free.lock().unwrap().by_size.len(), 4);
  let lease = blocks.seal(&data, write_at).unwrap();
  assert_eq!(blocks.end, end + 2 * PAGE as u64);
  assert_eq!(read_at(&blocks.file, &lease).unwrap(), data);
  assert_eq!(read_at(&blocks.file, &slots[0]).unwrap(), [1; PAGE]);
}

#[test]
fn repeated_rollovers_with_changing_record_sizes_reuse_expired_storage() {
  let mut blocks = Blocks::new();
  let data = vec![0; 470000];
  let mut live = std::collections::VecDeque::new();
  let mut payload = 0;
  for i in 0..32000 {
    if live.len() == 1000 {
      let expired: Arc<Lease> = live.pop_front().unwrap();
      payload -= expired.bytes;
    }
    let len = 460000 + (i * 7919) % 10000;
    live.push_back(blocks.seal(&data[..len], |_, _, _| Ok(())).unwrap());
    payload += len;
    if i >= 1000 {
      assert!(blocks.end < payload as u64 * 105 / 100);
    }
  }
}

use crate::ipc::types::SpectrumVisualEntry;
#[cfg(test)]
use serde_json::{json, Value};
use std::{
  collections::VecDeque,
  fs::File,
  io,
  sync::{Arc, Weak},
};

// Short diagnostic window to force rollover during desktop validation.
pub(super) const CAP: usize = 1030;

const BLOCK_ROWS: usize = 16; // Deliberately short for rollover tests.

#[derive(Debug)]
struct Lease {
  offset: u64,
  bytes: usize,
}

pub(super) struct Blocks {
  pub(super) file: File,
  slots: Vec<(u64, usize, Weak<Lease>)>,
  end: u64,
}

#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;

fn write_at(file: &File, mut data: &[u8], mut offset: u64) -> io::Result<()> {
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

fn read_at(file: &File, lease: &Lease) -> io::Result<Vec<u8>> {
  let mut bytes = vec![0; lease.bytes];
  let mut pos = 0;
  while pos < bytes.len() {
    let offset = lease.offset + pos as u64;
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

  pub(super) fn from_file(file: File) -> Self {
    Self {
      file,
      slots: vec![],
      end: 0,
    }
  }

  fn seal(
    &mut self,
    bytes: &[u8],
    write: impl FnOnce(&File, &[u8], u64) -> io::Result<()>,
  ) -> io::Result<Arc<Lease>> {
    let free = self
      .slots
      .iter_mut()
      .filter(|(_, size, weak)| *size >= bytes.len() && weak.strong_count() == 0)
      .min_by_key(|(_, size, _)| *size);
    let offset = free.as_ref().map_or(self.end, |s| s.0);
    write(&self.file, bytes, offset)?;
    let lease = Arc::new(Lease {
      offset,
      bytes: bytes.len(),
    });
    if let Some(slot) = free {
      slot.2 = Arc::downgrade(&lease);
    } else {
      self
        .slots
        .push((offset, bytes.len(), Arc::downgrade(&lease)));
      self.end += bytes.len() as u64;
    }
    Ok(lease)
  }
}

struct Sealed {
  lease: Arc<Lease>,
  peak: Vec<i16>,
}

fn merge_peak(peak: &mut Vec<i16>, values: &[i16]) {
  if peak.len() < values.len() {
    peak.resize(values.len(), i16::MIN);
  }
  for (m, &x) in peak.iter_mut().zip(values) {
    *m = (*m).max(x);
  }
}

#[derive(Default, Clone)]
pub(super) struct Series {
  grid: Vec<f64>,
  pub(super) times: VecDeque<u64>,
  unneeded: Option<u64>,
  sealed: VecDeque<Arc<Sealed>>,
  tail_peak: Vec<i16>,
  pub(super) max_row_bytes: usize,
  skip: usize,
  tail: Vec<u8>,
  count: usize,
}

fn pack(x: f32) -> i16 {
  if !x.is_finite() {
    return i16::MIN;
  }
  // JS Math.round breaks ties towards positive infinity.
  ((f64::from(x) * 100. + 0.5).floor().clamp(-32767., 32767.)) as i16
}

impl Series {
  // Called on visual ticks, even if this series had no row. Idle capture
  // does not advance the grace period. Frozen cuts keep their own leases.
  pub(super) fn keep(&mut self, time: u64, retained: bool, grace: u64, window: u64) -> bool {
    if retained {
      self.unneeded = None;
    } else if time.saturating_sub(*self.unneeded.get_or_insert(time)) >= grace {
      return false;
    }
    self
      .times
      .back()
      .is_some_and(|&last| time.saturating_sub(last) <= window)
  }

  #[cfg(feature = "dev-identity")]
  pub(super) fn bands(&self) -> usize {
    self.grid.len()
  }
  #[cfg(feature = "dev-identity")]
  pub(super) fn sealed_at(&self, index: usize) -> bool {
    (index + self.skip) / BLOCK_ROWS < self.sealed.len()
  }

  #[cfg(test)]
  pub(super) fn append(
    &mut self,
    file: &mut Blocks,
    time: u64,
    grid: &[f64],
    entry: &SpectrumVisualEntry,
  ) -> io::Result<()> {
    self.append_bounded(file, time, grid, entry, CAP)
  }

  pub(super) fn append_bounded(
    &mut self,
    file: &mut Blocks,
    time: u64,
    grid: &[f64],
    entry: &SpectrumVisualEntry,
    capacity: usize,
  ) -> io::Result<()> {
    if grid != self.grid {
      *self = Self {
        grid: grid.to_vec(),
        unneeded: self.unneeded,
        ..Self::default()
      };
    }
    let before = self.tail.len();
    self.tail.push(u8::from(!entry.smooth_db_b.is_empty()));
    for plane in [&entry.smooth_db, &entry.smooth_db_b] {
      if plane.is_empty() {
        continue;
      }
      assert_eq!(plane.len(), grid.len());
      for &v in plane {
        self.tail.extend(pack(v).to_le_bytes());
      }
    }
    let lease = if self.count + 1 == BLOCK_ROWS {
      match file.seal(&self.tail, write_at) {
        Ok(lease) => Some(lease),
        Err(e) => {
          self.tail.truncate(before);
          return Err(e);
        }
      }
    } else {
      None
    };
    // A key may acquire a second plane later. Never underestimate its row width.
    self.max_row_bytes = self.max_row_bytes.max(self.tail.len() - before - 1);
    let samples = self.tail[before + 1..].as_chunks::<2>().0;
    if self.tail_peak.len() < samples.len() {
      self.tail_peak.resize(samples.len(), i16::MIN);
    }
    for (level, &bytes) in self.tail_peak.iter_mut().zip(samples) {
      *level = (*level).max(i16::from_le_bytes(bytes));
    }
    if let Some(lease) = lease {
      self.sealed.push_back(Arc::new(Sealed {
        lease,
        peak: std::mem::take(&mut self.tail_peak),
      }));
      self.tail.clear();
      self.count = 0;
    } else {
      self.count += 1;
    }
    self.times.push_back(time);
    while self.times.len() > capacity {
      self.times.pop_front();
      self.skip += 1;
      if self.skip == BLOCK_ROWS {
        self.sealed.pop_front();
        self.skip = 0;
      }
    }
    Ok(())
  }

  // The reader holds immutable leases for sealed blocks. Copy only the partial tail
  // when freezing row bytes. Keep the test model's timestamp index independent.
  pub(super) fn range(&self, reader: &File, start: usize, end: usize) -> io::Result<Vec<Vec<i16>>> {
    if start > end || end > self.times.len() {
      return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut rows = Vec::with_capacity(end - start);
    let mut cursor = start + self.skip;
    let limit = end + self.skip;
    while cursor < limit {
      let block = cursor / BLOCK_ROWS;
      let owned;
      let mut bytes = if let Some(sealed) = self.sealed.get(block) {
        owned = read_at(reader, &sealed.lease)?;
        owned.as_slice()
      } else {
        self.tail.as_slice()
      };
      let mut position = block * BLOCK_ROWS;
      while position < limit && position < (block + 1) * BLOCK_ROWS {
        let Some((&secondary @ 0..=1, rest)) = bytes.split_first() else {
          return Err(io::ErrorKind::InvalidData.into());
        };
        let width = (1 + secondary as usize) * self.grid.len() * 2;
        let Some((row, rest)) = rest.split_at_checked(width) else {
          return Err(io::ErrorKind::InvalidData.into());
        };
        if position >= cursor {
          rows.push(
            row
              .as_chunks::<2>()
              .0
              .iter()
              .copied()
              .map(i16::from_le_bytes)
              .collect(),
          );
        }
        bytes = rest;
        position += 1;
      }
      cursor = position;
    }
    Ok(rows)
  }

  // Hold starts at the retained edge. The first and last partial blocks
  // must exclude expired rows and measurements after the selected time.
  pub(super) fn peak_through(&self, reader: &File, end: usize) -> io::Result<Vec<i16>> {
    if end > self.times.len() {
      return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut peak = Vec::new();
    let mut cursor = 0;
    while cursor < end {
      let position = cursor + self.skip;
      let count = (end - cursor).min(BLOCK_ROWS - position % BLOCK_ROWS);
      if count == BLOCK_ROWS {
        merge_peak(&mut peak, &self.sealed[position / BLOCK_ROWS].peak);
      } else {
        for row in self.range(reader, cursor, cursor + count)? {
          merge_peak(&mut peak, &row);
        }
      }
      cursor += count;
    }
    Ok(peak)
  }

  // Full scan is an oracle for correctness, never a proposed cursor read path.
  #[cfg(test)]
  pub(super) fn snapshot(&self, file: &Blocks, targets: &[u64]) -> Value {
    let reader = file.file.try_clone().unwrap();
    let rows = self.range(&reader, 0, self.times.len()).unwrap();
    assert_eq!(rows.len(), self.times.len());
    let queries: Vec<_> = targets
      .iter()
      .map(|&target| {
        let after = self.times.partition_point(|&x| x <= target);
        let prefix = after as i64 - 1;
        let nearest = if after == self.times.len()
          || (after > 0 && target - self.times[after - 1] < self.times[after] - target)
        {
          after - 1
        } else {
          self.times.partition_point(|&x| x <= self.times[after]) - 1
        };
        let point = self.range(&reader, nearest, nearest + 1).unwrap();
        assert_eq!(point[0], rows[nearest]);
        let mut max = vec![i16::MIN; rows[0].len()];
        for row in &rows[..=nearest] {
          for (m, &x) in max.iter_mut().zip(row) {
            *m = (*m).max(x);
          }
        }
        assert_eq!(self.peak_through(&reader, nearest + 1).unwrap(), max);
        json!({"prefix":prefix,"nearest":nearest,"max":max})
      })
      .collect();
    json!({"times":self.times,"rows":rows,"grid":self.grid,"queries":queries})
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
fn live_history_frozen_readers_survive_rollover_and_release() {
  let mut file = Blocks::new();
  let mut live = Series::default();
  let append = |series: &mut Series, file: &mut Blocks, t: u64| {
    let entry = SpectrumVisualEntry {
      smooth_db: vec![-((t % 127) as f32)],
      smooth_db_b: vec![],
    };
    series.append(file, t, &[100.], &entry).unwrap();
  };
  let check = |view: &Series, reader: &File, first: usize, end: usize| {
    let rows = view.range(reader, first, end).unwrap();
    assert_eq!(rows.len(), end - first);
    for (i, row) in rows.iter().enumerate() {
      assert_eq!(row, &[-((view.times[first + i] % 127) as i16) * 100]);
    }
  };
  let mut clock = 0;
  let mut advance = |live: &mut Series, file: &mut Blocks, count: usize| {
    for _ in 0..count {
      append(live, file, clock);
      clock += 1;
    }
  };
  advance(&mut live, &mut file, CAP + 7);
  let frozen = live.clone();
  let reader = file.file.try_clone().unwrap();
  advance(&mut live, &mut file, CAP / 2);
  let other = live.clone();
  let second = file.file.try_clone().unwrap();
  std::thread::scope(|scope| {
    scope.spawn(|| {
      for i in (0..CAP).rev().step_by(7) {
        check(&frozen, &reader, i, (i + 31).min(CAP));
      }
    });
    scope.spawn(|| {
      for i in (0..CAP).step_by(13) {
        check(&other, &second, i, i + 1);
      }
    });
    advance(&mut live, &mut file, CAP * 2);
  });
  check(&frozen, &reader, 0, CAP);
  check(&other, &second, 0, CAP);
  drop(frozen);
  let end = file.end;
  advance(&mut live, &mut file, CAP * 2);
  assert_eq!(end, file.end);
  check(&other, &second, 0, CAP);
  drop(other);
  advance(&mut live, &mut file, CAP * 2);
  assert_eq!(end, file.end);
  check(&live, &reader, 0, CAP);
}

#[test]
fn peak_ignores_expired_and_future_rows() {
  let mut file = Blocks::new();
  let mut live = Series::default();
  for i in 0..CAP + 3 {
    let level = match i {
      0 => 0.,
      5 => -6.,
      101 => -2.,
      _ => -40.,
    };
    let entry = SpectrumVisualEntry {
      smooth_db: vec![level],
      smooth_db_b: vec![],
    };
    live.append(&mut file, i as u64, &[100.], &entry).unwrap();
  }
  assert_eq!(live.peak_through(&file.file, 2).unwrap(), [-4000]);
  assert_eq!(live.peak_through(&file.file, 98).unwrap(), [-600]);
  assert_eq!(live.peak_through(&file.file, 99).unwrap(), [-200]);
}

#[test]
fn live_history_retention_uses_measurement_time_and_cancels_pending_eviction() {
  let mut series = Series::default();
  series.times.push_back(100);
  let frozen = series.clone();
  assert!(series.keep(200, false, 3000, 60_000));
  assert!(series.keep(3199, false, 3000, 60_000));
  assert!(series.keep(3200, true, 3000, 60_000));
  assert!(series.keep(4000, false, 3000, 60_000));
  assert!(!series.keep(7000, false, 3000, 60_000));
  assert_eq!(frozen.unneeded, None);
  assert_eq!(frozen.times[0], 100);
  assert!(series.keep(60_100, true, 3000, 60_000));
  assert!(!series.keep(60_101, true, 3000, 60_000));
}

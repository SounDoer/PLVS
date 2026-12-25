#[cfg(not(all(windows, feature = "dev-identity")))]
use super::history_file::write_at;
pub(super) use super::history_file::Blocks;
use super::history_file::{read_at, Lease};
#[cfg(all(windows, feature = "dev-identity"))]
use super::history_writes::write_spectrum as write_at;
use crate::ipc::types::SpectrumVisualEntry;
#[cfg(test)]
use serde_json::{json, Value};
use std::{borrow::Cow, collections::VecDeque, fs::File, io, sync::Arc};

// Short diagnostic window to force rollover during desktop validation.
#[cfg(test)]
pub(super) const CAP: usize = 1030;

// Exercise faster rollover in unit tests.
const BLOCK_ROWS: usize = if cfg!(test) { 16 } else { 256 };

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
  pub(super) sequences: VecDeque<u64>,
  parked: Option<Arc<Lease>>,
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

// A completed disk write has no effect on the published index until
// every key in the measurement has successfully prepared its row.
pub(super) struct Prepared {
  row: Vec<u8>,
  samples: Vec<i16>,
  restored: Option<Vec<u8>>,
  lease: Option<Arc<Lease>>,
}

impl Series {
  #[cfg(all(windows, feature = "dev-identity"))]
  pub(super) fn buffer_bytes(&self) -> usize {
    let peaks = self.sealed.iter().map(|s| s.peak.capacity()).sum::<usize>();
    (self.times.capacity() + self.sequences.capacity()) * size_of::<u64>()
      + self.grid.capacity() * size_of::<f64>()
      + (peaks + self.tail_peak.capacity()) * size_of::<i16>()
      + self.tail.capacity()
  }

  // Retired requests have the same measurement window as active requests.
  pub(super) fn keep(&mut self, time: u64, window: u64) -> bool {
    self.expire_before(time.saturating_sub(window));
    !self.times.is_empty()
  }

  // Spill the partial block once, on the writer thread. It stays immutable
  // while a frozen cut or an in-flight page holds its lease.
  pub(super) fn park(&mut self, file: &mut Blocks) -> io::Result<()> {
    if self.tail.is_empty() {
      self.tail = Vec::new();
      return Ok(());
    }
    self.parked = Some(file.seal(&self.tail, write_at)?);
    self.tail = Vec::new();
    Ok(())
  }

  pub(super) fn centers(&self) -> &[f64] {
    &self.grid
  }

  pub(super) fn bands(&self) -> usize {
    self.grid.len()
  }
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

  #[cfg(test)]
  pub(super) fn append_bounded(
    &mut self,
    file: &mut Blocks,
    time: u64,
    grid: &[f64],
    entry: &SpectrumVisualEntry,
    capacity: usize,
  ) -> io::Result<()> {
    let prepared = self.prepare(file, grid, entry)?;
    self.commit(time, time, grid, prepared, capacity);
    Ok(())
  }

  pub(super) fn prepare(
    &self,
    file: &mut Blocks,
    grid: &[f64],
    entry: &SpectrumVisualEntry,
  ) -> io::Result<Prepared> {
    if grid.is_empty()
      || entry.smooth_db.len() != grid.len()
      || (!entry.smooth_db_b.is_empty() && entry.smooth_db_b.len() != grid.len())
    {
      return Err(io::ErrorKind::InvalidData.into());
    }
    let samples: Vec<_> = entry
      .smooth_db
      .iter()
      .chain(&entry.smooth_db_b)
      .copied()
      .map(pack)
      .collect();
    let row = super::history_spectrum::encode(&samples, !entry.smooth_db_b.is_empty());
    let restored = if self.grid == grid {
      self
        .parked
        .as_ref()
        .map(|lease| read_at(&file.file, lease))
        .transpose()?
    } else {
      None
    };
    let lease = if self.count + 1 == BLOCK_ROWS && self.grid == grid {
      let previous = restored.as_ref().unwrap_or(&self.tail);
      let mut block = Vec::with_capacity(previous.len() + row.len());
      block.extend_from_slice(previous);
      block.extend_from_slice(&row);
      Some(file.seal(&block, write_at)?)
    } else {
      None
    };
    Ok(Prepared {
      row,
      samples,
      lease,
      restored,
    })
  }

  pub(super) fn commit(
    &mut self,
    sequence: u64,
    time: u64,
    grid: &[f64],
    Prepared {
      row,
      samples,
      lease,
      restored,
    }: Prepared,
    capacity: usize,
  ) {
    if grid != self.grid {
      *self = Self {
        grid: grid.to_vec(),
        ..Self::default()
      };
    }
    self.parked = None;
    if let Some(restored) = restored {
      self.tail = restored;
    }
    // A key may acquire a second plane later. Never underestimate its row width.
    // Reader budgets and Hold always use the full decoded row.
    self.max_row_bytes = self.max_row_bytes.max(samples.len() * 2);
    merge_peak(&mut self.tail_peak, &samples);
    if let Some(lease) = lease {
      self.sealed.push_back(Arc::new(Sealed {
        lease,
        peak: std::mem::take(&mut self.tail_peak),
      }));
      self.tail.clear();
      self.count = 0;
    } else {
      self.tail.extend_from_slice(&row);
      self.count += 1;
    }
    self.sequences.push_back(sequence);
    self.times.push_back(time);
    self.trim(capacity);
  }

  pub(super) fn expire_before(&mut self, first: u64) {
    if self.times.front().is_some_and(|&t| t < first) {
      self.trim(self.times.len() - self.times.partition_point(|&t| t < first));
    }
  }

  pub(super) fn trim(&mut self, capacity: usize) {
    while self.times.len() > capacity {
      self.times.pop_front();
      self.sequences.pop_front();
      self.skip += 1;
      if self.skip == BLOCK_ROWS {
        self.sealed.pop_front();
        self.skip = 0;
      }
    }
  }

  pub(super) fn oldest_recyclable(&self, bytes: usize) -> Option<u64> {
    if let Some(i) = self
      .sealed
      .iter()
      .position(|block| Arc::strong_count(block) == 1 && block.lease.capacity >= bytes)
    {
      return Some(self.times[(i + 1) * BLOCK_ROWS - self.skip - 1]);
    }
    let lease = self.parked.as_ref()?;
    (Arc::strong_count(lease) == 1 && lease.capacity >= bytes)
      .then(|| self.times.back().copied())
      .flatten()
  }

  pub(super) fn columns(&self, reader: &File, stamps: &[u64]) -> io::Result<Vec<Option<Vec<i16>>>> {
    // Stamps arrive in order. Read each touched block once, skipping
    // unused rows by their encoded lengths instead of unpacking every bin.
    let mut result: Vec<Option<Vec<i16>>> = Vec::with_capacity(stamps.len());
    let mut data = Cow::Borrowed([].as_slice());
    let mut block = None;
    let mut next = 0;
    let mut offset = 0;
    for (i, stamp) in stamps.iter().enumerate() {
      if i > 0 && *stamp == stamps[i - 1] {
        result.push(result[i - 1].clone());
        continue;
      }
      let index = self.times.partition_point(|time| time < stamp);
      if self.times.get(index) != Some(stamp) {
        result.push(None);
        continue;
      }
      let pos = index + self.skip;
      let wanted = pos / BLOCK_ROWS;
      if block != Some(wanted) || pos < next {
        data = self.block_bytes(reader, wanted)?;
        block = Some(wanted);
        next = wanted * BLOCK_ROWS;
        offset = 0;
      }
      let mut bytes = &data[offset..];
      while next < pos {
        super::history_spectrum::take(&mut bytes, self.grid.len(), false)?;
        next += 1;
      }
      let mut row = super::history_spectrum::take(&mut bytes, self.grid.len(), true)?
        .ok_or(io::ErrorKind::InvalidData)?;
      row.truncate(self.grid.len());
      result.push(Some(row));
      next += 1;
      offset = data.len() - bytes.len();
    }
    Ok(result)
  }

  fn block_bytes(&self, reader: &File, block: usize) -> io::Result<Cow<'_, [u8]>> {
    let lease = self
      .sealed
      .get(block)
      .map(|s| &s.lease)
      .or(self.parked.as_ref());
    match lease {
      Some(lease) => Ok(Cow::Owned(read_at(reader, lease)?)),
      None => Ok(Cow::Borrowed(&self.tail)),
    }
  }

  // The reader holds immutable leases for sealed blocks. Copy only the partial tail
  // when freezing row bytes. Keep the test model's timestamp index independent.
  pub(super) fn range(&self, reader: &File, start: usize, end: usize) -> io::Result<Vec<Vec<i16>>> {
    if start > end || end > self.times.len() {
      return Err(io::ErrorKind::InvalidInput.into());
    }
    self.physical_rows(reader, start + self.skip, end + self.skip)
  }

  fn physical_rows(
    &self,
    reader: &File,
    mut cursor: usize,
    limit: usize,
  ) -> io::Result<Vec<Vec<i16>>> {
    let mut rows = Vec::with_capacity(limit - cursor);
    while cursor < limit {
      let block = cursor / BLOCK_ROWS;
      let data = self.block_bytes(reader, block)?;
      let mut bytes = data.as_ref();
      let mut position = block * BLOCK_ROWS;
      while position < limit && position < (block + 1) * BLOCK_ROWS {
        if let Some(row) =
          super::history_spectrum::take(&mut bytes, self.grid.len(), position >= cursor)?
        {
          rows.push(row);
        }
        position += 1;
      }
      cursor = position;
    }
    Ok(rows)
  }

  // Hold starts at the retained edge. The first and last partial blocks
  // must exclude expired rows and measurements after the selected time.
  #[cfg(test)]
  pub(super) fn peak_through(&self, reader: &File, end: usize) -> io::Result<Vec<i16>> {
    self.peak_range(reader, 0, end)
  }

  pub(super) fn peak_range(&self, reader: &File, start: usize, end: usize) -> io::Result<Vec<i16>> {
    if end > self.times.len() {
      return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut peak = Vec::new();
    let mut cursor = start;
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
fn inactive_history_expires_by_measurement_time_and_resumes_after_compaction() {
  let mut file = Blocks::new();
  let mut series = Series::default();
  for i in 0..(BLOCK_ROWS * 3 + 2) {
    let row = SpectrumVisualEntry {
      smooth_db: vec![if i == 1 { -1. } else { -40. }],
      smooth_db_b: vec![-10.],
    };
    series
      .append(&mut file, i as u64 * 4000, &[100.], &row)
      .unwrap();
    series.park(&mut file).unwrap();
    assert_eq!(series.tail.capacity(), 0);
  }
  let frozen = series.clone();
  let end = *series.times.back().unwrap();
  assert!(series.keep(end + 60000, 60000));
  assert_eq!(series.times.len(), 1);
  assert!(!series.keep(end + 60001, 60000));
  assert_eq!(
    frozen.peak_through(&file.file, frozen.times.len()).unwrap(),
    [-100, -1000]
  );
  let rows = frozen.range(&file.file, 0, frozen.times.len()).unwrap();
  assert_eq!(rows[1], [-100, -1000]);
  assert_eq!(rows.last().unwrap(), &[-4000, -1000]);
}

#[test]
fn mixed_width_spectrum_rows_keep_hold_and_seek_across_a_parked_block() {
  let mut file = Blocks::new();
  let mut series = Series::default();
  let grid = vec![100.; 911];
  let mut reference = Vec::new();
  for i in 0..BLOCK_ROWS + 3 {
    let mut row = SpectrumVisualEntry {
      smooth_db: vec![-20.; grid.len()],
      smooth_db_b: vec![],
    };
    let mut expected = vec![-2000; grid.len()];
    if i == 1 {
      // Large alternating changes force a raw row among compressed rows.
      for j in (0..grid.len()).step_by(2) {
        row.smooth_db[j] = f32::NEG_INFINITY;
        expected[j] = i16::MIN;
      }
    }
    if i % 3 == 0 {
      row.smooth_db_b = vec![-42.25; grid.len()];
      expected.extend(vec![-4225; grid.len()]);
    }
    if i == BLOCK_ROWS - 1 {
      row.smooth_db[910] = -0.5;
      expected[910] = -50;
    }
    series
      .append(&mut file, i as u64 * 40, &grid, &row)
      .unwrap();
    reference.push(expected);
    if i == 3 || i == BLOCK_ROWS {
      series.park(&mut file).unwrap();
      assert_eq!(series.range(&file.file, 1, i + 1).unwrap(), reference[1..]);
    }
  }
  assert_eq!(series.max_row_bytes, 911 * 4);
  assert_eq!(
    series.range(&file.file, 0, reference.len()).unwrap(),
    reference
  );
  assert_eq!(
    series.peak_through(&file.file, BLOCK_ROWS).unwrap()[910],
    -50
  );
  assert_eq!(
    series
      .peak_range(&file.file, BLOCK_ROWS, reference.len())
      .unwrap()[910],
    -2000
  );
  assert_eq!(
    series.columns(&file.file, &[40, 41, 120]).unwrap(),
    [
      Some(reference[1].clone()),
      None,
      Some(reference[3][..911].to_vec())
    ]
  );
}

#[test]
fn a_failed_spill_preserves_the_published_tail() {
  let mut file = Blocks::new();
  let mut series = Series::default();
  let entry = SpectrumVisualEntry {
    smooth_db: vec![-12.],
    smooth_db_b: vec![],
  };
  series.append(&mut file, 0, &[100.], &entry).unwrap();
  file.set_growth_limit(0);
  assert!(series.park(&mut file).is_err());
  assert_eq!(series.range(&file.file, 0, 1).unwrap(), vec![vec![-1200]]);
}

#[test]
fn sparse_columns_skip_expired_rows_and_do_not_copy_the_secondary_plane() {
  let mut file = Blocks::new();
  let mut series = Series::default();
  for i in 0..64 {
    series
      .append_bounded(
        &mut file,
        i * 40,
        &[100.],
        &SpectrumVisualEntry {
          smooth_db: vec![-(i as f32)],
          smooth_db_b: vec![-1.],
        },
        43,
      )
      .unwrap();
  }
  assert_eq!(
    series
      .columns(&file.file, &[0, 840, 880, 900, 2520])
      .unwrap(),
    vec![
      None,
      Some(vec![-2100]),
      Some(vec![-2200]),
      None,
      Some(vec![-6300])
    ]
  );
}

#[test]
fn sparse_columns_decode_only_the_requested_rows_even_with_repeated_times() {
  let mut file = Blocks::new();
  let mut series = Series::default();
  let grid = vec![100.; 911];
  for i in 0..3 {
    let entry = SpectrumVisualEntry {
      smooth_db: vec![-10. - i as f32; grid.len()],
      smooth_db_b: vec![-40.; grid.len()],
    };
    series.append(&mut file, i * 40, &grid, &entry).unwrap();
  }
  // Damage only the middle payload, leaving the row lengths intact.
  let mut bytes = series.tail.as_slice();
  super::history_spectrum::take(&mut bytes, grid.len(), false).unwrap();
  let second = series.tail.len() - bytes.len();
  series.tail[second + 4] ^= 1;
  assert!(series.columns(&file.file, &[40]).is_err());
  assert_eq!(
    series.columns(&file.file, &[0, 20, 20, 80, 80]).unwrap(),
    [
      Some(vec![-1000; 911]),
      None,
      None,
      Some(vec![-1200; 911]),
      Some(vec![-1200; 911])
    ]
  );
}

#[test]
fn sparse_series_hold_starts_at_the_time_boundary() {
  let mut series = Series::default();
  let mut file = Blocks::new();
  for (t, db) in [(0, -1.), (800, -14.), (1200, -20.)] {
    series
      .append_bounded(
        &mut file,
        t,
        &[100.],
        &SpectrumVisualEntry {
          smooth_db: vec![db],
          smooth_db_b: vec![],
        },
        10,
      )
      .unwrap();
  }
  assert_eq!(series.peak_range(&file.file, 1, 3).unwrap(), vec![-1400]);
  assert!(series.keep(1200, 400));
  assert_eq!(series.times.len(), 2);
  assert_eq!(series.peak_through(&file.file, 2).unwrap(), vec![-1400]);
}

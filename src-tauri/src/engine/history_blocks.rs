pub(super) use super::history_file::Blocks;
use super::history_file::{read_at, write_at, Lease};
use crate::ipc::types::SpectrumVisualEntry;
#[cfg(test)]
use serde_json::{json, Value};
use std::{collections::VecDeque, fs::File, io, sync::Arc};

// Short diagnostic window to force rollover during desktop validation.
#[cfg(test)]
pub(super) const CAP: usize = 1030;

// Each block carries one decay checkpoint. Exercise faster rollover in unit tests.
const BLOCK_ROWS: usize = if cfg!(test) { 16 } else { 256 };

// Same hold and drag curve as peakDecay.js. Preserve both timers and levels
// across expiry. Only the writer advances this state, never the audio callback.
#[derive(Default, Clone)]
pub(super) struct Decay {
  pub time: u64,
  pub levels: Vec<f64>,
  pub until: Vec<f64>,
}

impl Decay {
  fn advance(&mut self, time: u64, samples: impl ExactSizeIterator<Item = i16>) {
    fn travel(ms: f64) -> f64 {
      if ms <= 0. {
        0.
      } else if ms >= 10000. {
        ms - 500. * std::f64::consts::LN_2
      } else {
        500. * (ms / 500.).cosh().ln()
      }
    }
    self.levels.resize(samples.len(), f64::NEG_INFINITY);
    self.until.resize(samples.len(), 0.);
    for ((level, until), code) in self.levels.iter_mut().zip(&mut self.until).zip(samples) {
      let live = if code == i16::MIN {
        f64::NEG_INFINITY
      } else {
        f64::from(f32::from(code) / 100.)
      };
      if live < *level && time > self.time && time as f64 > *until {
        *level -= 0.018 * (travel(time as f64 - *until) - travel(self.time as f64 - *until));
      }
      if live >= *level {
        *level = live;
        *until = time as f64 + 1000.;
      }
    }
    self.time = time;
  }
}

struct Sealed {
  lease: Arc<Lease>,
  initial: Decay,
  stamps: Vec<u64>,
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
  initial: Decay,
  decay: Decay,
  stamps: Vec<u64>,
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
  lease: Option<Arc<Lease>>,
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
    self.expire_before(time.saturating_sub(window));
    !self.times.is_empty()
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
    self.commit(time, grid, prepared, capacity);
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
    let mut row = Vec::with_capacity(1 + 2 * (entry.smooth_db.len() + entry.smooth_db_b.len()));
    row.push(u8::from(!entry.smooth_db_b.is_empty()));
    for &v in entry.smooth_db.iter().chain(&entry.smooth_db_b) {
      row.extend(pack(v).to_le_bytes());
    }
    let lease = if self.count + 1 == BLOCK_ROWS && self.grid == grid {
      let mut block = Vec::with_capacity(self.tail.len() + row.len());
      block.extend_from_slice(&self.tail);
      block.extend_from_slice(&row);
      Some(file.seal(&block, write_at)?)
    } else {
      None
    };
    Ok(Prepared { row, lease })
  }

  pub(super) fn commit(
    &mut self,
    time: u64,
    grid: &[f64],
    Prepared { row, lease }: Prepared,
    capacity: usize,
  ) {
    if grid != self.grid {
      *self = Self {
        grid: grid.to_vec(),
        unneeded: self.unneeded,
        ..Self::default()
      };
    }
    // A key may acquire a second plane later. Never underestimate its row width.
    self.max_row_bytes = self.max_row_bytes.max(row.len() - 1);
    let samples = row[1..].as_chunks::<2>().0;
    if self.count == 0 {
      self.initial = self.decay.clone();
    }
    self.stamps.push(time);
    self
      .decay
      .advance(time, samples.iter().copied().map(i16::from_le_bytes));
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
        stamps: std::mem::take(&mut self.stamps),
        initial: std::mem::take(&mut self.initial),
      }));
      self.tail.clear();
      self.count = 0;
    } else {
      self.tail.extend_from_slice(&row);
      self.count += 1;
    }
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
      self.skip += 1;
      if self.skip == BLOCK_ROWS {
        self.sealed.pop_front();
        self.skip = 0;
      }
    }
  }

  pub(super) fn oldest_recyclable(&self, bytes: usize) -> Option<u64> {
    let i = self
      .sealed
      .iter()
      .position(|block| Arc::strong_count(block) == 1 && block.lease.capacity >= bytes)?;
    Some(self.times[(i + 1) * BLOCK_ROWS - self.skip - 1])
  }

  pub(super) fn columns(&self, reader: &File, stamps: &[u64]) -> io::Result<Vec<Option<Vec<i16>>>> {
    let mut cached = Vec::new();
    let mut first = 0;
    let mut result = Vec::with_capacity(stamps.len());
    for stamp in stamps {
      let index = self.times.partition_point(|time| time < stamp);
      if self.times.get(index) != Some(stamp) {
        result.push(None);
        continue;
      }
      let pos = index + self.skip;
      if pos < first || pos >= first + cached.len() {
        first = pos / BLOCK_ROWS * BLOCK_ROWS;
        cached = self.physical_rows(
          reader,
          first,
          (first + BLOCK_ROWS).min(self.times.len() + self.skip),
        )?;
      }
      result.push(Some(cached[pos - first][..self.grid.len()].to_vec()));
    }
    Ok(result)
  }

  // The reader holds immutable leases for sealed blocks. Copy only the partial tail
  // when freezing row bytes. Keep the test model's timestamp index independent.
  pub(super) fn range(&self, reader: &File, start: usize, end: usize) -> io::Result<Vec<Vec<i16>>> {
    if start > end || end > self.times.len() {
      return Err(io::ErrorKind::InvalidInput.into());
    }
    self.physical_rows(reader, start + self.skip, end + self.skip)
  }

  // Only the leading partial block needs replay, even for a late page.
  pub(super) fn decay_before(&self, reader: &File, start: usize) -> io::Result<Decay> {
    if start == self.times.len() {
      return Ok(self.decay.clone());
    }
    let end = self.skip + start;
    let block = end / BLOCK_ROWS;
    let (state, times) = self
      .sealed
      .get(block)
      .map_or((&self.initial, &self.stamps), |s| (&s.initial, &s.stamps));
    let mut state = state.clone();
    for (row, &time) in self
      .physical_rows(reader, block * BLOCK_ROWS, end)?
      .into_iter()
      .zip(times)
    {
      state.advance(time, row.into_iter());
    }
    Ok(state)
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

#[test]
fn decay_preserves_partial_first_block_and_secondary_deadlines() {
  let mut file = Blocks::new();
  let mut live = Series::default();
  for i in 0..=2 * BLOCK_ROWS {
    let entry = SpectrumVisualEntry {
      smooth_db: vec![if i == 0 { -5. } else { -90. }],
      smooth_db_b: vec![if i == 0 { -15. } else { -40. }],
    };
    live
      .append_bounded(
        &mut file,
        i as u64 * 40,
        &[100.],
        &entry,
        2 * BLOCK_ROWS - 1,
      )
      .unwrap();
  }
  let state = live.decay_before(&file.file, 0).unwrap();
  assert_eq!(state.time, 40);
  assert_eq!(state.levels, [-5., -15.]);
  assert_eq!(state.until, [1000., 1000.]);
  let state = live.decay_before(&file.file, 25).unwrap();
  assert_eq!(state.time, 1040);
  let drop = 9.0 * 0.08_f64.cosh().ln();
  assert!((state.levels[0] + 5. + drop).abs() < 1e-10);
  assert!((state.levels[1] + 15. + drop).abs() < 1e-10);
  assert_eq!(
    live
      .decay_before(&file.file, live.times.len())
      .unwrap()
      .time,
    2 * BLOCK_ROWS as u64 * 40
  );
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
  assert!(series.keep(1200, true, 0, 400));
  assert_eq!(series.times.len(), 2);
  assert_eq!(series.peak_through(&file.file, 2).unwrap(), vec![-1400]);
}

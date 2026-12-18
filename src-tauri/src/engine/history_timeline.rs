//! Completed meter observations in arrival order. A segment becomes immutable
//! after publication. Readers share its lease, never the writer's file cursor.
use super::history_file::{read_at, write_at, Blocks, Lease};
use crate::ipc::{
  types::{AudioFramePayload, MeterHistoryEntry, VisualHistEntry, WaveformBlockBatch},
  wire::{FrameWire, WireSection, FRAME_WIRE_VERSION},
};
use std::{collections::VecDeque, fs::File, io, sync::Arc};

// The meter restarts its local clock at Start. One session offset applies
// to every stream and every subscriber, even when a UI misses a frame.
#[derive(Default)]
pub(super) struct SessionClock {
  end: Option<f64>,
  floor: Option<u64>,
  offset: u64,
}

impl SessionClock {
  pub fn resume(&mut self) {
    self.floor = self.end.map(|end| end.ceil() as u64 + 1);
    self.offset = self.floor.unwrap_or(0);
  }

  pub fn advance(&mut self, stamp: u64, blocks: &[WaveformBlockBatch]) -> u64 {
    if let (Some(floor), Some(batch)) = (self.floor, blocks.first()) {
      // The first PCM packet can predate the new meter epoch.
      self.offset = floor + (-batch.start_ms).max(0.).ceil() as u64;
      self.floor = None;
    }
    let mut end = (stamp + self.offset) as f64;
    for b in blocks {
      let count = b.pairs.len() / (2 * usize::from(b.channels.max(1)));
      end = end.max(self.offset as f64 + b.start_ms + b.block_ms * count as f64);
    }
    self.end = Some(end.max(self.end.unwrap_or(0.)));
    self.offset
  }
}

pub(super) struct Observation {
  pub time: u64,
  peaks: Vec<f64>,
  rms: Vec<f64>,
  momentary: f64,
  short_term: f64,
  meter: Option<MeterHistoryEntry>,
  pub visual: Option<VisualHistEntry>,
  waveform: Vec<WaveformBlockBatch>,
}

impl Observation {
  // Account for variable arrays before reserving queue space. The queue's
  // fixed number of slots separately limits per-frame structs.
  pub fn bytes(f: &AudioFramePayload) -> usize {
    let mut bytes = 8 * (f.peak_db.len() + f.rms_db.len());
    if let Some(m) = &f.loudness_hist_tick {
      bytes += 8
        * (m.rms_db.len() + m.true_peak_max_by_channel.len() + m.sample_peak_max_by_channel.len())
        + 4 * (m.waveform_min.len() + m.waveform_max.len() + m.waveform_sub_pairs.len())
        + m.loudness_layout.len()
        + m
          .auto_channel_roles
          .iter()
          .flatten()
          .map(String::len)
          .sum::<usize>();
    }
    for batch in &f.waveform_blocks {
      bytes += batch.pairs.len() * 4;
    }
    if let Some(v) = &f.visual_hist_tick {
      bytes += v.spatial_bands.len()
        + 4
          * (v.waveform_min.len()
            + v.waveform_max.len()
            + v.waveform_sub_pairs.len()
            + v.dominant_frequency_hz.len()
            + v.spectral_centroid_hz.len()
            + v.tonality.len());
      for (k, s) in &v.spectrum_by_key {
        bytes += k.len() + 4 * (s.smooth_db.len() + s.smooth_db_b.len());
      }
      for (k, s) in &v.stereo_map_by_key {
        bytes += k.len() + 4 * (s.pl.len() + s.pr.len() + s.c.len());
      }
      for (k, s) in &v.vectorscope_by_key {
        bytes += k.len() + 4 * s.pairs.len();
      }
    }
    bytes
  }

  pub fn capture(f: &AudioFramePayload, offset: u64) -> Self {
    let mut row = Self {
      time: f.timestamp_ms + offset,
      peaks: f.peak_db.clone(),
      rms: f.rms_db.clone(),
      momentary: f.lufs_momentary,
      short_term: f.lufs_short_term,
      meter: f.loudness_hist_tick.clone(),
      visual: f.visual_hist_tick.clone(),
      waveform: f.waveform_blocks.clone(),
    };
    if let Some(v) = &mut row.visual {
      v.timestamp_ms += offset;
    }
    if let Some(m) = &mut row.meter {
      m.timestamp_ms += offset;
    }
    for b in &mut row.waveform {
      b.start_ms += offset as f64;
    }
    row
  }

  // Spectrum has its own packed track in the same file. A second copy here
  // would also force each time-series request to read every frequency bin.
  pub fn encode(&self) -> Vec<u8> {
    use serde_json::json;
    let mut wire = FrameWire::new();
    let visual = self.visual.as_ref().map(|v| {
      let mut stereo = serde_json::Map::new();
      let mut vectors = serde_json::Map::new();
      for (key, s) in &v.stereo_map_by_key {
        stereo.insert(
          key.clone(),
          json!({
            "pl": wire.push(WireSection::F32(&s.pl)),
            "pr": wire.push(WireSection::F32(&s.pr)),
            "c": wire.push(WireSection::F32(&s.c)),
          }),
        );
      }
      for (key, s) in &v.vectorscope_by_key {
        vectors.insert(
          key.clone(),
          json!({
            "pairs": wire.push(WireSection::F32(&s.pairs)),
            "correlation": s.correlation,
            "sideToMidDb": s.side_to_mid_db,
            "midEnergy": s.mid_energy,
            "sideEnergy": s.side_energy,
          }),
        );
      }
      json!({
        "timestampMs": v.timestamp_ms,
        "spatialBands": wire.push(WireSection::U8(&v.spatial_bands)),
        "waveformMin": v.waveform_min,
        "waveformMax": v.waveform_max,
        "waveformSubPairs": wire.push(WireSection::F32(&v.waveform_sub_pairs)),
        "dominantFrequencyHz": v.dominant_frequency_hz,
        "spectralCentroidHz": v.spectral_centroid_hz,
        "tonality": v.tonality,
        "correlation": v.correlation,
        "sideToMidDb": v.side_to_mid_db,
        "stereoMapByKey": stereo,
        "vectorscopeByKey": vectors,
      })
    });
    let waveform = self
      .waveform
      .iter()
      .map(|b| {
        json!({
          "startMs": b.start_ms,
          "blockMs": b.block_ms,
          "channels": b.channels,
          "pairs": wire.push(WireSection::F32(&b.pairs)),
        })
      })
      .collect::<Vec<_>>();
    let meta = json!({
      "wireVersion": FRAME_WIRE_VERSION,
      "timestampMs": self.time,
      "peakDb": self.peaks,
      "rmsDb": self.rms,
      "lufsMomentary": self.momentary,
      "lufsShortTerm": self.short_term,
      "loudnessHistTick": self.meter,
      "visualHistTick": visual,
      "waveformBlocks": waveform,
    });
    wire.encode(&meta.to_string())
  }
}

type PageRows = Vec<(u64, Vec<u8>)>;

const SEGMENT_ROWS: usize = 64;
const SEGMENT_BYTES: usize = 512 * 1024;
const PAGE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy)]
struct Row {
  time: u64,
  sequence: u64,
  end: usize,
}
struct Segment {
  rows: Vec<Row>,
  data: Arc<Lease>,
}

#[derive(Clone, Default)]
pub(super) struct Timeline {
  sealed: VecDeque<Arc<Segment>>,
  rows: Vec<Row>,
  tail: Vec<u8>,
  first: u64,
}

impl Timeline {
  pub fn prepare(&self, file: &mut Blocks, bytes: &[u8]) -> io::Result<Option<Arc<Lease>>> {
    if self.rows.len() + 1 < SEGMENT_ROWS && self.tail.len() + bytes.len() < SEGMENT_BYTES {
      return Ok(None);
    }
    let mut block = Vec::with_capacity(self.tail.len() + bytes.len());
    block.extend_from_slice(&self.tail);
    block.extend_from_slice(bytes);
    file.seal(&block, write_at).map(Some)
  }

  pub fn commit(&mut self, time: u64, sequence: u64, bytes: &[u8], lease: Option<Arc<Lease>>) {
    self.rows.push(Row {
      time,
      sequence,
      end: self.tail.len() + bytes.len(),
    });
    if let Some(data) = lease {
      self.sealed.push_back(Arc::new(Segment {
        rows: std::mem::take(&mut self.rows),
        data,
      }));
      self.tail.clear();
    } else {
      self.tail.extend_from_slice(bytes);
    }
  }

  pub fn expire_before(&mut self, first: u64) {
    self.first = self.first.max(first);
    while self
      .sealed
      .front()
      .is_some_and(|s| s.rows.last().is_some_and(|r| r.time < self.first))
    {
      self.sealed.pop_front();
    }
  }

  pub fn oldest_recyclable(&self, bytes: usize) -> Option<u64> {
    self
      .sealed
      .iter()
      .find(|s| Arc::strong_count(s) == 1 && s.data.capacity >= bytes)?
      .rows
      .last()
      .map(|r| r.time)
  }

  // The continuation is a sequence, not a timestamp: several completed
  // observations may have the same clock time, including after resampling.
  pub fn page(
    &self,
    file: &File,
    start: u64,
    end: u64,
    after: u64,
  ) -> io::Result<(PageRows, bool)> {
    if start > end {
      return Err(io::ErrorKind::InvalidInput.into());
    }
    let start = start.max(self.first);
    let mut result = Vec::new();
    let mut total = 0;
    let first = self.sealed.partition_point(|s| {
      s.rows
        .last()
        .is_some_and(|r| r.time < start || r.sequence <= after)
    });
    for seg in self
      .sealed
      .iter()
      .skip(first)
      .map(Some)
      .chain(std::iter::once(None))
    {
      let rows = seg.map_or(self.rows.as_slice(), |s| s.rows.as_slice());
      let from = rows.partition_point(|r| r.time < start || r.sequence <= after);
      let until = rows.partition_point(|r| r.time <= end);
      if from < until {
        let owned;
        let data = if let Some(s) = seg {
          owned = read_at(file, &s.data)?;
          &owned
        } else {
          &self.tail
        };
        for i in from..until {
          let begin = if i == 0 { 0 } else { rows[i - 1].end };
          let bytes = &data[begin..rows[i].end];
          if total + bytes.len() > PAGE_BYTES && !result.is_empty() {
            return Ok((result, true));
          }
          result.push((rows[i].sequence, bytes.to_vec()));
          total += bytes.len();
        }
      }
      if until < rows.len() {
        break;
      }
    }
    Ok((result, false))
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn restart_respects_fractional_pcm_end_and_negative_lead_in() {
    let mut clock = SessionClock::default();
    let mut batch = WaveformBlockBatch {
      start_ms: 88.5,
      block_ms: 5.,
      channels: 1,
      pairs: vec![0.; 6],
    };
    assert_eq!(clock.advance(100, &[batch.clone()]), 0);
    clock.resume();
    assert_eq!(clock.advance(0, &[]), 105);
    batch.start_ms = -3.75;
    assert_eq!(clock.advance(10, &[batch.clone()]), 109);
    assert_eq!(clock.advance(30, &[batch]), 109);
    clock.resume();
    assert_eq!(clock.advance(1, &[]), 140);
  }

  #[test]
  fn sealed_and_tail_reads_keep_ties_gaps_and_frozen_ranges() {
    let mut live = Timeline::default();
    let mut blocks = Blocks::new();
    for i in 1..=155u64 {
      if i == 76 {
        continue;
      }
      let bytes = [i as u8; 4];
      let lease = live.prepare(&mut blocks, &bytes).unwrap();
      live.commit(i / 2, i, &bytes, lease);
    }
    let frozen = live.clone();
    live.expire_before(70);
    let (rows, more) = frozen.page(&blocks.file, 32, 70, 64).unwrap();
    assert!(!more);
    assert_eq!(
      rows,
      (65..=141)
        .filter(|i| *i != 76)
        .map(|i| (i, vec![i as u8; 4]))
        .collect::<Vec<_>>()
    );
    assert_eq!(
      live.page(&blocks.file, 0, 70, 0).unwrap().0,
      [(140, vec![140; 4]), (141, vec![141; 4])]
    );
    assert!(live.oldest_recyclable(1).is_none());
  }
}

//! Completed meter observations in arrival order. A segment becomes immutable
//! after publication. Readers share its lease, never the writer's file cursor.
#[cfg(not(all(windows, feature = "dev-identity")))]
use super::history_file::write_at;
use super::history_file::{read_at, Blocks, Lease};
use super::history_waveform::Encoding;
#[cfg(all(windows, feature = "dev-identity"))]
use super::history_writes::{seal_timeline, Layout};
use crate::ipc::{
  types::{AudioFramePayload, MeterHistoryEntry, VisualHistEntry, WaveformBlockBatch},
  wire::{FrameWire, WireSection, FRAME_WIRE_VERSION},
};
use std::{collections::VecDeque, fs::File, io, sync::Arc};

// The meter restarts its local clock at Start. One session offset applies
// to every stream and every subscriber, even when a UI misses a frame.
#[derive(Default)]
pub(crate) struct SessionClock {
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
  roles: Option<Vec<String>>,
  layout: String,
  layout_known: bool,
  grid_id: u64,
  peaks: Vec<f64>,
  rms: Vec<f64>,
  momentary: f64,
  short_term: f64,
  meter: Option<MeterHistoryEntry>,
  pub visual: Option<VisualHistEntry>,
  pub waveform: Vec<WaveformBlockBatch>,
}

impl Observation {
  // Account for variable arrays before reserving queue space. The queue's
  // fixed number of slots separately limits per-frame structs.
  pub fn bytes(f: &AudioFramePayload) -> usize {
    let mut bytes = 8 * (f.peak_db.len() + f.rms_db.len());
    bytes += f.loudness_layout.len()
      + f
        .auto_channel_roles
        .iter()
        .flatten()
        .map(|s| std::mem::size_of::<String>() + s.len())
        .sum::<usize>();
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
      roles: f.auto_channel_roles.clone(),
      layout: f.loudness_layout.clone(),
      layout_known: f.loudness_layout_known,
      grid_id: f.band_grid_id,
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
  fn encode_frame(&self) -> (Vec<u8>, usize) {
    use serde_json::json;
    let mut stereo_bytes = 0;
    let mut packed = Vec::new();
    let mut wire = FrameWire::new();
    let visual = self.visual.as_ref().map(|v| {
      let mut stereo = serde_json::Map::new();
      let mut vectors = serde_json::Map::new();
      for (key, s) in &v.stereo_map_by_key {
        if let Some(bytes) = super::history_stereo::pack(s) {
          stereo_bytes += bytes.len();
          packed.push((key, bytes));
          continue;
        }
        stereo_bytes += 4 * (s.pl.len() + s.pr.len() + s.c.len());
        stereo.insert(
          key.clone(),
          json!({
            "pl": wire.push(WireSection::F32(&s.pl)),
            "pr": wire.push(WireSection::F32(&s.pr)),
            "c": wire.push(WireSection::F32(&s.c)),
          }),
        );
      }
      for (key, bytes) in &packed {
        stereo.insert(
          (*key).clone(),
          json!({
            "packedV1": wire.push(WireSection::U8(bytes)),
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
      "autoChannelRoles": self.roles,
      "loudnessLayout": self.layout,
      "loudnessLayoutKnown": self.layout_known,
      "bandGridId": self.grid_id,
      "peakDb": self.peaks,
      "rmsDb": self.rms,
      "lufsMomentary": self.momentary,
      "lufsShortTerm": self.short_term,
      "loudnessHistTick": self.meter,
      "visualHistTick": visual,
      "waveformBlocks": waveform,
    });
    let json = meta.to_string();
    let header = super::history_header::compact(json.as_bytes());
    (wire.encode_with_header(&header), stereo_bytes)
  }

  // Compact the final F32 sections before acquiring the view lock. Their
  // wire descriptors still describe the original, fully expanded frame.
  pub(super) fn encode(&self) -> Encoded {
    let (mut bytes, _stereo) = self.encode_frame();
    let start = bytes.len()
      - self
        .waveform
        .iter()
        .map(|b| b.pairs.len() * 4)
        .sum::<usize>();
    let mut offset = start;
    let mut packets = Vec::with_capacity(self.waveform.len());
    let mut rewriting = false;
    for batch in &self.waveform {
      let channels = usize::from(batch.channels);
      let pairs = &batch.pairs;
      let valid = channels > 0 && !pairs.is_empty() && batch.block_ms > 0.;
      let encoding = if valid {
        Encoding::plan(pairs, channels)
      } else {
        None
      };
      if valid {
        packets.push(Packet {
          start: batch.start_ms,
          period: batch.block_ms,
          channels: batch.channels,
          count: pairs.len() / (2 * channels),
          offset,
          encoding,
        });
      }
      if let Some(format) = encoding {
        if !rewriting {
          bytes.truncate(offset);
          rewriting = true;
        }
        format.write(pairs, channels, &mut bytes);
        offset = bytes.len();
      } else {
        if rewriting {
          for value in pairs {
            bytes.extend(value.to_le_bytes());
          }
        }
        offset += pairs.len() * 4;
      }
    }
    Encoded {
      #[cfg(all(windows, feature = "dev-identity"))]
      layout: Layout::new(self, bytes.len(), _stereo, bytes.len() - start),
      bytes,
      packets,
    }
  }
}

pub(super) struct Encoded {
  pub bytes: Vec<u8>,
  pub packets: Vec<Packet>,
  #[cfg(all(windows, feature = "dev-identity"))]
  pub layout: Layout,
}

type PageRows = Vec<(u64, Vec<u8>)>;

const SEGMENT_ROWS: usize = 64;
const SEGMENT_BYTES: usize = 512 * 1024;
pub(super) const PAGE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy)]
struct Row {
  time: u64,
  sequence: u64,
  end: usize,
}
// Packet coordinates refer to the same frozen binary record as the timeline.
// Archived chart edges can read a few extrema without decoding a full meter frame.
#[derive(Clone, Copy)]
pub(super) struct Packet {
  encoding: Option<Encoding>,
  start: f64,
  period: f64,
  channels: u16,
  count: usize,
  offset: usize,
}
impl Packet {
  fn end(self) -> f64 {
    self.start + self.period * self.count as f64
  }
}
struct Segment {
  packets: Vec<Packet>,
  rows: Vec<Row>,
  data: Arc<Lease>,
}

#[derive(Clone, Default)]
pub(super) struct Timeline {
  #[cfg(all(windows, feature = "dev-identity"))]
  layouts: Vec<Layout>,
  pub processed_sequence: u64,
  pub contiguous_from: u64,
  latest: u64,
  visible_first: u64,
  packets: Vec<Packet>,
  sealed: VecDeque<Arc<Segment>>,
  rows: Vec<Row>,
  tail: Vec<u8>,
  first: u64,
}

impl Timeline {
  #[cfg(all(windows, feature = "dev-identity"))]
  pub(super) fn stage_layout(&mut self, layout: Layout) {
    // A failed append may have staged a row without committing it.
    self.layouts.truncate(self.rows.len());
    self.layouts.push(layout);
  }

  #[cfg(all(windows, feature = "dev-identity"))]
  pub(super) fn buffer_bytes(&self) -> usize {
    let index = |rows: &Vec<Row>, packets: &Vec<Packet>| {
      rows.capacity() * size_of::<Row>() + packets.capacity() * size_of::<Packet>()
    };
    self.tail.capacity()
      + self.layouts.capacity() * size_of::<Layout>()
      + index(&self.rows, &self.packets)
      + self
        .sealed
        .iter()
        .map(|s| index(&s.rows, &s.packets))
        .sum::<usize>()
  }

  pub fn prepare(&self, file: &mut Blocks, bytes: &[u8]) -> io::Result<Option<Arc<Lease>>> {
    if self.rows.len() + 1 < SEGMENT_ROWS && self.tail.len() + bytes.len() < SEGMENT_BYTES {
      return Ok(None);
    }
    let mut block = Vec::with_capacity(self.tail.len() + bytes.len());
    block.extend_from_slice(&self.tail);
    block.extend_from_slice(bytes);
    #[cfg(all(windows, feature = "dev-identity"))]
    let result = seal_timeline(file, &block, &self.layouts);
    #[cfg(not(all(windows, feature = "dev-identity")))]
    let result = file.seal(&block, write_at);
    result.map(Some)
  }

  pub fn commit(
    &mut self,
    time: u64,
    sequence: u64,
    bytes: &[u8],
    lease: Option<Arc<Lease>>,
    packets: &[Packet],
  ) {
    // Processed progress also advances over losses. Only committed rows can
    // establish whether a reader may reuse its local Snapshot index.
    let previous = self.rows.last().or_else(|| self.sealed.back()?.rows.last());
    if previous.is_none_or(|row| row.sequence + 1 != sequence) {
      self.contiguous_from = sequence;
    }
    self.latest = time;
    self.processed_sequence = sequence;
    let base = self.tail.len();
    self.packets.extend(packets.iter().map(|p| Packet {
      offset: base + p.offset,
      ..*p
    }));
    self.rows.push(Row {
      time,
      sequence,
      end: self.tail.len() + bytes.len(),
    });
    if let Some(data) = lease {
      self.sealed.push_back(Arc::new(Segment {
        rows: std::mem::take(&mut self.rows),
        packets: std::mem::take(&mut self.packets),
        data,
      }));
      self.tail.clear();
      #[cfg(all(windows, feature = "dev-identity"))]
      self.layouts.clear();
    } else {
      self.tail.extend_from_slice(bytes);
    }
  }

  pub fn waveform(
    &self,
    file: &File,
    channels: u16,
    start: f64,
    end: f64,
  ) -> io::Result<Option<Vec<f32>>> {
    const EPS: f64 = 1e-6;
    let stride = 2 * usize::from(channels);
    let mut result = Vec::new();
    let mut cursor = start;
    let first = self.sealed.partition_point(|s| {
      s.rows.last().is_some_and(|r| (r.time as f64) < start - EPS)
        && s.packets.last().is_none_or(|p| p.end() <= start + EPS)
    });
    for seg in self
      .sealed
      .iter()
      .skip(first)
      .map(Some)
      .chain(std::iter::once(None))
    {
      let packets = seg.map_or(self.packets.as_slice(), |s| s.packets.as_slice());
      let from = packets.partition_point(|p| p.end() <= cursor + EPS);
      for p in &packets[from..] {
        if p.start > cursor + EPS || p.channels != channels {
          return Ok(None);
        }
        let pos = ((cursor - p.start) / p.period).round() as usize;
        if pos >= p.count {
          continue;
        }
        let count = (p.count - pos).min(((end - cursor) / p.period).round() as usize);
        if count == 0 || count > 64 || result.len() + count * stride > 64 * stride {
          return Ok(None);
        }
        let span = pos..pos + count;
        let range = match p.encoding {
          Some(format) => format.range(channels.into(), p.count, span.clone()),
          None => pos * stride * 4..(pos + count) * stride * 4,
        };
        let offset = p.offset + range.start;
        let len = range.len();
        let owned;
        let bytes = if let Some(s) = seg {
          owned = super::history_file::read_slice(file, &s.data, offset, len)?;
          &owned[..]
        } else {
          &self.tail[offset..offset + len]
        };
        if let Some(format) = p.encoding {
          format.decode(channels.into(), p.count, span, bytes, |v| {
            result.push(f32::from_bits(v))
          })?;
        } else {
          result.extend(
            bytes
              .as_chunks::<4>()
              .0
              .iter()
              .copied()
              .map(f32::from_le_bytes),
          );
        }
        cursor = p.start + (pos + count) as f64 * p.period;
        if (cursor - end).abs() <= EPS {
          return Ok(Some(result));
        }
      }
    }
    Ok(None)
  }

  // A frozen display may need the partial block crossing its left edge.
  // Never let the slowest key extend retention for unrelated streams.
  pub fn retain_window(&mut self, window_ms: u64) {
    const OVERLAP_MS: u64 = 1024 * 100;
    self.visible_first = self
      .visible_first
      .max(self.latest.saturating_sub(window_ms));
    self.expire_before(self.visible_first.saturating_sub(OVERLAP_MS));
  }

  pub fn selection_bounds(&self) -> Option<(f64, f64)> {
    let (_, first, last) = self.visible_bounds()?;
    let tail = self
      .packets
      .last()
      .or_else(|| self.sealed.back()?.packets.last());
    let start = self
      .packets
      .first()
      .filter(|_| self.sealed.is_empty())
      .or_else(|| self.sealed.front()?.packets.first());
    Some((
      start.map_or(first as f64, |p| {
        p.start.min(first as f64).max(self.visible_start() as f64)
      }),
      tail.map_or(last as f64, |p| p.end().max(last as f64)),
    ))
  }

  pub fn visible_bounds(&self) -> Option<(u64, u64, u64)> {
    let start = self.visible_start();
    let first = self
      .sealed
      .partition_point(|block| block.rows.last().is_some_and(|row| row.time < start));
    let rows = self
      .sealed
      .get(first)
      .map_or(self.rows.as_slice(), |segment| segment.rows.as_slice());
    let row = rows.get(rows.partition_point(|row| row.time < start))?;
    Some((row.sequence, row.time, self.latest))
  }

  pub fn visible_start(&self) -> u64 {
    self.visible_first.max(self.first)
  }

  pub fn floor(&self) -> u64 {
    self.first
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
    self.bounded_page(file, start, end, after, u64::MAX, usize::MAX)
  }

  // Restore only the requested sequence range. A repair can be a single
  // missed frame, even when the cut holds many minutes of compressed rows.
  pub(super) fn bounded_page(
    &self,
    file: &File,
    start: u64,
    end: u64,
    after: u64,
    through: u64,
    limit: usize,
  ) -> io::Result<(PageRows, bool)> {
    if start > end || limit == 0 {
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
      let until = rows.partition_point(|r| r.time <= end && r.sequence <= through);
      if from < until {
        if result.len() == limit {
          return Ok((result, true));
        }
        let owned;
        let data = if let Some(s) = seg {
          owned = read_at(file, &s.data)?;
          &owned
        } else {
          &self.tail
        };
        let packets = seg.map_or(self.packets.as_slice(), |s| s.packets.as_slice());
        let stop = until.min(from.saturating_add(limit - result.len()));
        for i in from..stop {
          let begin = if i == 0 { 0 } else { rows[i - 1].end };
          // Bound the page by what a reader receives, even for very small disk rows.
          let end = rows[i].end;
          let first_packet = packets.partition_point(|p| p.offset < begin);
          let last_packet = packets.partition_point(|p| p.offset < end);
          let bytes = restore_frame(data, begin, end, &packets[first_packet..last_packet])?;
          if total + bytes.len() > PAGE_BYTES && !result.is_empty() {
            return Ok((result, true));
          }
          total += bytes.len();
          result.push((rows[i].sequence, bytes));
        }
        if stop < until {
          return Ok((result, true));
        }
      }
      if until < rows.len() {
        break;
      }
    }
    Ok((result, false))
  }
}

// Restore only the header and the prefix before the first packed section.
// The rest can mix verbatim and packed packets across callback gaps.
fn restore_frame(data: &[u8], begin: usize, end: usize, packets: &[Packet]) -> io::Result<Vec<u8>> {
  let mut packed = packets
    .iter()
    .filter_map(|p| p.encoding.map(|f| (p, f)))
    .peekable();
  let mut cursor = packed.peek().map_or(end, |(p, _)| p.offset);
  let mut frame = super::history_header::restore(&data[begin..cursor])?.into_owned();
  for (p, format) in packed {
    let channels = usize::from(p.channels);
    let next = p.offset + format.stored_len(channels, p.count);
    if p.offset < cursor || next > end {
      return Err(io::ErrorKind::InvalidData.into());
    }
    frame.extend_from_slice(&data[cursor..p.offset]);
    frame.reserve(p.count * channels * 8);
    format.decode(
      channels,
      p.count,
      0..p.count,
      &data[p.offset..next],
      |word| frame.extend(word.to_le_bytes()),
    )?;
    cursor = next;
  }
  frame.extend_from_slice(&data[cursor..end]);
  Ok(frame)
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn compressed_history_paginates_by_expanded_wire_bytes() {
    let mut file = Blocks::new();
    let mut timeline = Timeline::default();
    let json = format!(r#"{{"labels":"{}"}}"#, "x".repeat(PAGE_BYTES / 8));
    let wire = FrameWire::new();
    let row = wire.encode_with_header(&super::super::history_header::compact(json.as_bytes()));
    assert!(row.len() < PAGE_BYTES / 8);
    for sequence in 1..=8 {
      let lease = timeline.prepare(&mut file, &row).unwrap();
      timeline.commit(40, sequence, &row, lease, &[]);
    }
    let (page, more) = timeline.page(&file.file, 40, 40, 0).unwrap();
    assert!(more);
    assert_eq!(page.len(), 7);
    let (last, more) = timeline.page(&file.file, 40, 40, 7).unwrap();
    assert!(!more);
    assert_eq!(last, [(8, wire.encode(&json))]);
  }

  fn waveform_row(time: u64, waveform: Vec<WaveformBlockBatch>) -> Observation {
    Observation {
      time,
      roles: None,
      layout: String::new(),
      layout_known: false,
      grid_id: 0,
      peaks: vec![],
      rms: vec![],
      momentary: 0.,
      short_term: 0.,
      meter: None,
      visual: None,
      waveform,
    }
  }

  #[test]
  fn silence_cannot_expand_past_the_page_budget_or_skip_the_next_row() {
    let mut file = Blocks::new();
    let mut timeline = Timeline::default();
    let encoded = waveform_row(
      40,
      vec![WaveformBlockBatch {
        start_ms: 0.,
        block_ms: 1.,
        channels: 8,
        pairs: vec![0.; PAGE_BYTES / 8 / 4],
      }],
    )
    .encode();
    assert!(encoded.bytes.len() < 1024);
    for sequence in 1..=8 {
      let lease = timeline.prepare(&mut file, &encoded.bytes).unwrap();
      timeline.commit(40, sequence, &encoded.bytes, lease, &encoded.packets);
    }
    let (page, more) = timeline.page(&file.file, 40, 40, 0).unwrap();
    assert!(more);
    assert_eq!(page.len(), 7);
    let (last, more) = timeline.page(&file.file, 40, 40, 7).unwrap();
    assert!(!more);
    assert_eq!(last.len(), 1);
    assert_eq!(last[0].0, 8);
    assert_eq!(last[0].1, page[0].1);
    assert!(last[0].1.len() > PAGE_BYTES / 8);
  }

  #[test]
  fn archived_waveform_reads_preserve_packet_boundaries_and_gaps() {
    let mut file = Blocks::new();
    let mut live = Timeline::default();
    for i in 0..=SEGMENT_ROWS {
      let time = (i * 40) as u64;
      let row = waveform_row(
        time,
        vec![WaveformBlockBatch {
          start_ms: time as f64,
          block_ms: 20.,
          channels: 1,
          pairs: vec![-0.25, 0.25, -0.75, 0.5],
        }],
      );
      let encoded = row.encode();
      let lease = live.prepare(&mut file, &encoded.bytes).unwrap();
      live.commit(time, time + 1, &encoded.bytes, lease, &encoded.packets);
    }
    let at = (SEGMENT_ROWS * 40) as f64;
    assert_eq!(
      live.waveform(&file.file, 1, at - 20., at + 20.).unwrap(),
      Some(vec![-0.75, 0.5, -0.25, 0.25])
    );
    assert_eq!(
      live.waveform(&file.file, 2, at - 20., at + 20.).unwrap(),
      None
    );
    assert_eq!(live.waveform(&file.file, 1, at, at + 60.).unwrap(), None);
  }
  #[test]
  fn frozen_pages_and_edges_restore_mixed_packets_after_expiry() {
    let mut file = Blocks::new();
    let mut timeline = Timeline::default();
    let mut expected = Vec::new();
    for i in 0..=SEGMENT_ROWS {
      let t = (i * 32) as u64;
      let batch = |delay: u64, pairs| WaveformBlockBatch {
        start_ms: (t + delay) as f64,
        block_ms: 1.,
        channels: 2,
        pairs,
      };
      let row = waveform_row(
        t,
        vec![
          batch(0, vec![0.; 12]),
          batch(3, vec![-1., f32::from_bits(1), -0., 1.]),
          batch(4, [-0.25, f32::from_bits(0x3f00_0001), 0., 0.].repeat(7)),
          batch(31, vec![-0.5, 0.5, 0., 0.]),
        ],
      );
      let raw = row.encode_frame().0;
      expected.push((
        t + 1,
        super::super::history_header::restore(&raw)
          .unwrap()
          .into_owned(),
      ));
      let data = row.encode();
      assert!(data.bytes.len() < raw.len());
      assert!(data.packets[0].encoding.is_some() && data.packets[1].encoding.is_none());
      let lease = timeline.prepare(&mut file, &data.bytes).unwrap();
      timeline.commit(t, t + 1, &data.bytes, lease, &data.packets);
    }
    let frozen = timeline.clone();
    let boundary = (SEGMENT_ROWS * 32) as f64;
    // Expire the sealed segment, retaining the final live row for the
    // corruption check. The frozen reader must still see both sides.
    timeline.expire_before(boundary as u64);
    assert_eq!(
      timeline.page(&file.file, 0, u64::MAX, 0).unwrap().0,
      expected[SEGMENT_ROWS..]
    );
    assert_eq!(
      frozen.page(&file.file, 0, u64::MAX, 0).unwrap(),
      (expected, false)
    );
    for start in [0., (SEGMENT_ROWS * 32) as f64] {
      let values = frozen
        .waveform(&file.file, 2, start + 2., start + 6.)
        .unwrap()
        .unwrap();
      let expected = [
        0.,
        0.,
        0.,
        0.,
        -1.,
        f32::from_bits(1),
        -0.,
        1.,
        -0.25,
        f32::from_bits(0x3f00_0001),
        0.,
        0.,
        -0.25,
        f32::from_bits(0x3f00_0001),
        0.,
        0.,
      ];
      assert!(values
        .iter()
        .map(|v| v.to_bits())
        .eq(expected.map(f32::to_bits)));
      assert!(frozen
        .waveform(&file.file, 2, start + 10., start + 12.)
        .unwrap()
        .is_none());
    }
    assert_eq!(
      frozen
        .waveform(&file.file, 2, boundary - 1., boundary + 1.)
        .unwrap()
        .unwrap(),
      [-0.5, 0.5, 0., 0., 0., 0., 0., 0.]
    );
    let offset = timeline.packets[2].offset;
    timeline.tail[offset] ^= 1;
    // A short repair must not expand the damaged next observation.
    let mut damaged = frozen.clone();
    damaged.tail[offset] ^= 1;
    let last_sealed = boundary as u64 - 32 + 1;
    let (one, more) = damaged
      .bounded_page(&file.file, 0, u64::MAX, last_sealed - 1, u64::MAX, 1)
      .unwrap();
    assert_eq!(one[0].0, last_sealed);
    assert_eq!(one.len(), 1);
    assert!(more);
    assert_eq!(
      damaged
        .bounded_page(&file.file, 0, u64::MAX, last_sealed - 1, last_sealed, 256)
        .unwrap(),
      (one, false)
    );
    assert!(timeline
      .page(&file.file, boundary as u64, u64::MAX, 0)
      .is_err());
    assert!(timeline
      .waveform(&file.file, 2, boundary + 4., boundary + 11.)
      .is_err());
  }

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
      live.commit(i / 2, i, &bytes, lease, &[]);
    }
    let frozen = live.clone();
    live.expire_before(70);
    let (part, more) = frozen
      .bounded_page(&blocks.file, 32, 70, 64, 78, 10)
      .unwrap();
    assert!(more);
    assert_eq!(part.len(), 10);
    assert_eq!(part.last().unwrap().0, 74);
    let (next, more) = frozen
      .bounded_page(&blocks.file, 32, 70, 74, 78, 3)
      .unwrap();
    assert!(!more);
    assert_eq!(next.iter().map(|r| r.0).collect::<Vec<_>>(), [75, 77, 78]);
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

#[test]
fn slow_panels_cannot_pin_expired_history_or_expose_overlap_to_new_subscribers() {
  let mut timeline = Timeline::default();
  timeline.commit(9_000_000, 1, &[0], None, &[]);
  timeline.retain_window(1_800_000);
  assert_eq!(timeline.visible_start(), 7_200_000);
  assert_eq!(timeline.floor(), 7_097_600);
  timeline.retain_window(3_600_000);
  assert_eq!(timeline.visible_start(), 7_200_000);
}

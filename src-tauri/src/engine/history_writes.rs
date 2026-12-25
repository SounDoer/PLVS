//! Process-lifetime Windows dev counters for Live history file payloads.
//! Runs on the history writer, never on the capture callback.
use super::history_file::{write_all_at, Blocks, Lease};
use super::history_timeline::Observation;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::{fs::File, io, os::windows::fs::FileExt};

static WAVEFORM: AtomicU64 = AtomicU64::new(0);
static STEREO_MAP: AtomicU64 = AtomicU64::new(0);
static VECTORSCOPE: AtomicU64 = AtomicU64::new(0);
static OTHER: AtomicU64 = AtomicU64::new(0);
static SPECTRUM: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryWrites {
  timeline_bytes: u64,
  spectrum_bytes: u64,
  waveform_bytes: u64,
  stereo_map_bytes: u64,
  vectorscope_bytes: u64,
  other_bytes: u64,
}

pub(crate) fn snapshot() -> HistoryWrites {
  let waveform_bytes = WAVEFORM.load(Relaxed);
  let stereo_map_bytes = STEREO_MAP.load(Relaxed);
  let vectorscope_bytes = VECTORSCOPE.load(Relaxed);
  let other_bytes = OTHER.load(Relaxed);
  HistoryWrites {
    timeline_bytes: waveform_bytes + stereo_map_bytes + vectorscope_bytes + other_bytes,
    waveform_bytes,
    stereo_map_bytes,
    vectorscope_bytes,
    other_bytes,
    spectrum_bytes: SPECTRUM.load(Relaxed),
  }
}

fn counted_write(
  counter: &AtomicU64,
  data: &[u8],
  offset: u64,
  mut write: impl FnMut(&[u8], u64) -> io::Result<usize>,
) -> io::Result<()> {
  write_all_at(data, offset, |chunk, pos| {
    // A later failure or truncation cannot undo an earlier successful write.
    let n = write(chunk, pos)?;
    counter.fetch_add(n as u64, Relaxed);
    Ok(n)
  })
}

// Observation::encode appends aligned raw or packed Stereo Map rows and
// Vectorscope, then spatial U8 data aligned to F32, then raw or packed waveform pairs.
// Keep only the lengths for the current unsealed segment.
#[derive(Clone, Default, Debug, PartialEq)]
pub(super) struct Layout {
  other_header: usize,
  pub(super) stereo: usize,
  vectors: usize,
  spatial: usize,
  wave: usize,
}

impl Layout {
  pub(super) fn new(row: &Observation, bytes: usize, stereo: usize, waveform: usize) -> Self {
    let mut sizes = Self {
      stereo,
      ..Self::default()
    };
    if let Some(v) = &row.visual {
      for scope in v.vectorscope_by_key.values() {
        sizes.vectors += 4 * scope.pairs.len();
      }
      sizes.spatial = v.spatial_bands.len().next_multiple_of(4);
      sizes.wave = 4 * v.waveform_sub_pairs.len();
    }
    sizes.wave += waveform;
    sizes.other_header = bytes - sizes.stereo - sizes.vectors - sizes.spatial - sizes.wave;
    sizes
  }
}

#[derive(Default, Debug, PartialEq)]
struct Totals {
  waveform: u64,
  stereo_map: u64,
  vectorscope: u64,
  other: u64,
}

fn prefix(rows: &[Layout], mut remaining: usize) -> Totals {
  let mut totals = Totals::default();
  for row in rows {
    let mut take = |n: usize| {
      let written = n.min(remaining);
      remaining -= written;
      written as u64
    };
    totals.other += take(row.other_header);
    totals.stereo_map += take(row.stereo);
    totals.vectorscope += take(row.vectors);
    totals.other += take(row.spatial);
    totals.waveform += take(row.wave);
    if remaining == 0 {
      break;
    }
  }
  // Some unit fixtures seal raw bytes without an Observation.
  totals.other += remaining as u64;
  totals
}

pub(super) fn seal_timeline(
  file: &mut Blocks,
  block: &[u8],
  rows: &[Layout],
) -> io::Result<std::sync::Arc<Lease>> {
  // Blocks writes spans in payload order even when recycling scattered space.
  let mut accepted = 0;
  let result = file.seal(block, |file, data, offset| {
    write_all_at(data, offset, |chunk, pos| {
      let n = file.seek_write(chunk, pos)?;
      accepted += n;
      Ok(n)
    })
  });
  let totals = prefix(rows, accepted);
  WAVEFORM.fetch_add(totals.waveform, Relaxed);
  STEREO_MAP.fetch_add(totals.stereo_map, Relaxed);
  VECTORSCOPE.fetch_add(totals.vectorscope, Relaxed);
  OTHER.fetch_add(totals.other, Relaxed);
  result
}

pub(super) fn write_spectrum(file: &File, data: &[u8], offset: u64) -> io::Result<()> {
  counted_write(&SPECTRUM, data, offset, |chunk, pos| {
    file.seek_write(chunk, pos)
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::engine::history_file::{read_at, Blocks};

  #[test]
  fn encoded_sections_match_partial_writes_across_rows() {
    use crate::engine::MeterPipeline;
    use crate::ipc::types::{StereoMapVisualEntry, VectorscopeVisualEntry, WaveformBlockBatch};
    let mut frame = MeterPipeline::new(48000, 2)
      .push_pcm_f32_with_requests(
        &vec![0.; 9600],
        &Default::default(),
        None,
        false,
        Default::default(),
      )
      .unwrap();
    let tick = frame.visual_hist_tick.as_mut().unwrap();
    tick.stereo_map_by_key.insert(
      "pair".into(),
      StereoMapVisualEntry {
        pl: vec![1.],
        pr: vec![2.],
        c: vec![f32::INFINITY],
      },
    );
    tick.vectorscope_by_key.insert(
      "pair".into(),
      VectorscopeVisualEntry {
        pairs: vec![4., 5.],
        ..Default::default()
      },
    );
    tick.spatial_bands = vec![6, 7, 8];
    frame.waveform_blocks = vec![WaveformBlockBatch {
      start_ms: 0.,
      block_ms: 1.,
      channels: 1,
      pairs: vec![9., 10.],
    }];
    // Force a verbatim pair among the packed batches.
    frame.waveform_blocks.push(WaveformBlockBatch {
      start_ms: 1.,
      block_ms: 1.,
      channels: 1,
      pairs: vec![f32::from_bits(1), 10.],
    });
    // A fully silent batch occupies only its checksum on disk.
    frame.waveform_blocks.push(WaveformBlockBatch {
      start_ms: 2.,
      block_ms: 1.,
      channels: 1,
      pairs: vec![0.; 20],
    });
    let row = Observation::capture(&frame, 0);
    let encoded = row.encode();
    let data = encoded.bytes;
    let layout = encoded.layout;
    let header = layout.other_header;
    let mut tail = [1_f32, 2., f32::INFINITY, 4., 5.]
      .into_iter()
      .flat_map(f32::to_le_bytes)
      .collect::<Vec<_>>();
    tail.extend([6, 7, 8, 0]);
    // 9 and 10 share the exponent and 20 trailing zeros. Their
    // remaining nibbles, including a positive sign, are 2 and 4.
    tail.push(0x42);
    tail.extend(crc32fast::hash(&[0x42]).to_le_bytes());
    tail.extend(
      [f32::from_bits(1), 10.]
        .into_iter()
        .flat_map(f32::to_le_bytes),
    );
    tail.extend(crc32fast::hash(&[]).to_le_bytes());
    assert_eq!(&data[header..], tail);
    let rows = [layout.clone(), layout];
    assert_eq!(
      prefix(&rows, header + 7),
      Totals {
        other: header as u64,
        stereo_map: 7,
        ..Default::default()
      }
    );
    assert_eq!(
      prefix(&rows, header + 15),
      Totals {
        other: header as u64,
        stereo_map: 12,
        vectorscope: 3,
        waveform: 0
      }
    );
    assert_eq!(
      prefix(&rows, data.len() * 2 - 3),
      Totals {
        other: 2 * (header as u64 + 4),
        stereo_map: 24,
        vectorscope: 16,
        waveform: 31
      }
    );
    assert_eq!(prefix(&rows, 0), Totals::default());
  }

  #[test]
  fn timeline_and_spectrum_publish_separate_write_totals() {
    use crate::engine::{history_blocks::Series, history_timeline::Timeline};
    use crate::ipc::types::SpectrumVisualEntry;

    let mut file = Blocks::new();
    let mut timeline = Timeline::default();
    let mut series = Series::default();
    let entry = SpectrumVisualEntry {
      smooth_db: vec![-10.],
      smooth_db_b: vec![],
    };
    let before = snapshot();
    for frame in 1..=65 {
      let time = frame * 40;
      let data = [0; 8];
      if frame == 64 {
        file.set_growth_limit(0);
        timeline.stage_layout(Layout {
          other_header: 8,
          ..Default::default()
        });
        assert!(timeline.prepare(&mut file, &data).is_err());
        file.set_growth_limit(65536);
      }
      timeline.stage_layout(Layout {
        wave: 4,
        stereo: 4,
        ..Default::default()
      });
      let lease = timeline.prepare(&mut file, &data).unwrap();
      timeline.commit(time, frame, &data, lease, &[]);
      series.append(&mut file, time, &[100.], &entry).unwrap();
    }
    series.park(&mut file).unwrap();
    let after = snapshot();
    // Other tests may also write to the process-wide counters.
    assert!(after.timeline_bytes - before.timeline_bytes >= 64 * 8);
    assert!(after.waveform_bytes - before.waveform_bytes >= 64 * 4);
    assert!(after.stereo_map_bytes - before.stereo_map_bytes >= 64 * 4);
    assert_eq!(
      after.timeline_bytes,
      after.waveform_bytes + after.stereo_map_bytes + after.vectorscope_bytes + after.other_bytes
    );
    assert!(after.spectrum_bytes - before.spectrum_bytes >= 65 * 3);
  }

  #[test]
  fn counts_only_the_successful_prefix_on_failure() {
    let bytes = AtomicU64::new(0);
    let err = counted_write(&bytes, b"abcd", 10, |chunk, pos| {
      if pos == 10 {
        return Ok(2);
      }
      assert_eq!((chunk, pos), (&b"cd"[..], 12));
      Err(io::ErrorKind::StorageFull.into())
    })
    .unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::StorageFull);
    let zero = counted_write(&bytes, b"x", 0, |_, _| Ok(0)).unwrap_err();
    assert_eq!(zero.kind(), io::ErrorKind::WriteZero);
    assert_eq!(bytes.load(Relaxed), 2);
  }

  #[test]
  fn counts_rewrites_excluding_padding_reads_and_truncation() {
    let bytes = AtomicU64::new(0);
    let mut blocks = Blocks::new();
    let write = |file: &File, data: &[u8], offset| {
      counted_write(&bytes, data, offset, |chunk, pos| {
        file.seek_write(chunk, pos)
      })
    };
    let payload = [1; 4097];
    drop(blocks.seal(&payload, write).unwrap());
    let end = blocks.end;
    assert!(end > payload.len() as u64);
    blocks.set_growth_limit(0);
    let lease = blocks.seal(&payload, write).unwrap();
    assert_eq!(blocks.end, end);
    assert_eq!(read_at(&blocks.file, &lease).unwrap(), payload);
    drop(lease);
    blocks.truncate().unwrap();
    assert_eq!(bytes.load(Relaxed), 8194);
  }
}

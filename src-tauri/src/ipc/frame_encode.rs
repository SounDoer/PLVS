//! Turns an [`AudioFramePayload`] into one binary message (`https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/notes/perf/protocol.md` §7 step 3).
//!
//! Spectrum's and Stereo Map's band rows leave the JSON side here. Everything else -- the scalars,
//! Vectorscope, the band grid -- still serializes exactly as before, because the envelope carries
//! JSON and binary side by side and there is no reason to move them all in one commit.
//!
//! Both panels' rows travel as `f32`. Stereo Map's energies are `f32` in the pipeline already;
//! Spectrum's dB are narrowed from the DSP's `f64` at the payload boundary, which
//! [`crate::ipc::types::SpectrumFrameResult`] explains and a pairing test pins.
//!
//! A live visual history tick repeats the frame's live Spectrum and Stereo Map rows; those reuse
//! the live sections instead of crossing twice (wire version 2, see `super::wire`).
//!
//! The mirror below has to name every field [`AudioFramePayload`] serializes. A field added there
//! and forgotten here would silently stop reaching the UI, so
//! `tests::the_envelope_names_every_field_the_payload_serializes` compares the two key sets.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use super::types::{
  AudioFramePayload, MeterHistoryEntry, VectorscopeFrameResult, VectorscopeVisualEntry,
  VisualHistEntry,
};
use super::wire::{BinRef, FrameWire, WireSection, FRAME_WIRE_VERSION};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct WireSpectrumFrameResult {
  smooth_db: BinRef,
  peak_db: BinRef,
  smooth_db_b: BinRef,
  peak_db_b: BinRef,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireSpectrumVisualEntry {
  smooth_db: BinRef,
  smooth_db_b: BinRef,
}

/// Stereo Map's three primitive rows. They are already `f32` in the pipeline, so unlike Spectrum
/// there is no width question here at all.
#[derive(Clone, Copy, Serialize)]
struct WireStereoMapRows {
  pl: BinRef,
  pr: BinRef,
  c: BinRef,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireVisualHistEntry<'a> {
  timestamp_ms: u64,
  waveform_min: &'a [f32],
  waveform_max: &'a [f32],
  #[serde(skip_serializing_if = "Option::is_none")]
  waveform_sub_pairs: Option<BinRef>,
  #[serde(skip_serializing_if = "Option::is_none")]
  spatial_bands: Option<BinRef>,
  dominant_frequency_hz: &'a [f32],
  spectral_centroid_hz: &'a [f32],
  tonality: &'a [f32],
  correlation: f64,
  side_to_mid_db: f64,
  spectrum_by_key: BTreeMap<&'a str, WireSpectrumVisualEntry>,
  vectorscope_by_key: &'a HashMap<String, VectorscopeVisualEntry>,
  stereo_map_by_key: BTreeMap<&'a str, WireStereoMapRows>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireWaveformBlockBatch {
  start_ms: f64,
  block_ms: f64,
  channels: u16,
  pairs: BinRef,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireFrame<'a> {
  /// Checked by `src/ipc/frameWire.js` before it reads a single section.
  wire_version: u32,
  peak_db: &'a [f64],
  rms_db: &'a [f64],
  true_peak_max_dbtp: f64,
  true_peak_max_by_channel: &'a [f64],
  sample_peak_max_by_channel: &'a [f64],
  lufs_momentary: f64,
  lufs_short_term: f64,
  lufs_m_max: f64,
  lufs_st_max: f64,
  integrated: f64,
  precision_limited: u8,
  lra: f64,
  true_peak_l: f64,
  true_peak_r: f64,
  sample_l_db: f64,
  sample_r_db: f64,
  correlation: f64,
  side_to_mid_db: f64,
  vectorscope_pair_x: u16,
  vectorscope_pair_y: u16,
  spectrum_results_by_key: BTreeMap<&'a str, WireSpectrumFrameResult>,
  vectorscope_results_by_key: &'a HashMap<String, VectorscopeFrameResult>,
  stereo_map_results_by_key: BTreeMap<&'a str, WireStereoMapRows>,
  loudness_layout: &'a str,
  loudness_layout_known: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  auto_channel_roles: &'a Option<Vec<String>>,
  timestamp_ms: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  history_offset_ms: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  history_sequence: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  history_generation: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  ack_requested: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  history_skipped: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  history_projected: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  history_floor_ms: Option<u64>,
  band_grid_id: u64,
  #[serde(skip_serializing_if = "<[f64]>::is_empty")]
  band_grid_centers_hz: &'a [f64],
  seq: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  live_boundary: Option<crate::engine::live_session::Boundary>,
  #[serde(skip_serializing_if = "Option::is_none")]
  reader_version: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  loudness_hist_tick: &'a Option<MeterHistoryEntry>,
  #[serde(skip_serializing_if = "Option::is_none")]
  visual_hist_tick: Option<WireVisualHistEntry<'a>>,
  #[serde(skip_serializing_if = "Vec::is_empty")]
  waveform_blocks: Vec<WireWaveformBlockBatch>,
  dialogue_integrated: f64,
  dialogue_percent: f64,
  dialogue_lra: f64,
  dialogue_active_now: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  dialogue_detection_error: &'a Option<String>,
  #[serde(skip_serializing_if = "<[MeterHistoryEntry]>::is_empty")]
  loudness_hist_batch: &'a [MeterHistoryEntry],
  #[serde(skip_serializing_if = "Vec::is_empty")]
  visual_hist_batch: Vec<WireVisualHistEntry<'a>>,
}

/// The live rows a visual history tick may repeat. A live tick's Spectrum and Stereo Map rows are
/// clones of the same frame's live rows (`engine::meter_pipeline`), so offering them lets those
/// bytes cross once; [`FrameWire::push_or_reuse`] still checks every bit. File Mode batch entries
/// describe other media times and are never offered live rows, so they always keep sections of
/// their own even when silence makes them bit-identical.
struct LiveRows<'a> {
  spectrum: BTreeMap<&'a str, WireSpectrumFrameResult>,
  stereo_map: BTreeMap<&'a str, WireStereoMapRows>,
}

fn wire_visual_entry<'a>(
  entry: &'a VisualHistEntry,
  live: Option<&LiveRows<'_>>,
  wire: &mut FrameWire<'a>,
) -> WireVisualHistEntry<'a> {
  let mut spectrum_by_key = BTreeMap::new();
  for (key, sample) in &entry.spectrum_by_key {
    let live_result = live.and_then(|live| live.spectrum.get(key.as_str()));
    spectrum_by_key.insert(
      key.as_str(),
      WireSpectrumVisualEntry {
        smooth_db: wire.push_or_reuse(
          WireSection::F32(&sample.smooth_db),
          live_result.map(|result| result.smooth_db),
        ),
        smooth_db_b: wire.push_or_reuse(
          WireSection::F32(&sample.smooth_db_b),
          live_result.map(|result| result.smooth_db_b),
        ),
      },
    );
  }
  let mut stereo_map_by_key = BTreeMap::new();
  for (key, sample) in &entry.stereo_map_by_key {
    let live_rows = live.and_then(|live| live.stereo_map.get(key.as_str()));
    stereo_map_by_key.insert(
      key.as_str(),
      WireStereoMapRows {
        pl: wire.push_or_reuse(WireSection::F32(&sample.pl), live_rows.map(|rows| rows.pl)),
        pr: wire.push_or_reuse(WireSection::F32(&sample.pr), live_rows.map(|rows| rows.pr)),
        c: wire.push_or_reuse(WireSection::F32(&sample.c), live_rows.map(|rows| rows.c)),
      },
    );
  }
  WireVisualHistEntry {
    timestamp_ms: entry.timestamp_ms,
    waveform_min: &entry.waveform_min,
    waveform_max: &entry.waveform_max,
    waveform_sub_pairs: (!entry.waveform_sub_pairs.is_empty())
      .then(|| wire.push(WireSection::F32(&entry.waveform_sub_pairs))),
    spatial_bands: (!entry.spatial_bands.is_empty())
      .then(|| wire.push(WireSection::U8(&entry.spatial_bands))),
    dominant_frequency_hz: &entry.dominant_frequency_hz,
    spectral_centroid_hz: &entry.spectral_centroid_hz,
    tonality: &entry.tonality,
    correlation: entry.correlation,
    side_to_mid_db: entry.side_to_mid_db,
    spectrum_by_key,
    vectorscope_by_key: &entry.vectorscope_by_key,
    stereo_map_by_key,
  }
}

/// Encodes one frame. Fails only if the envelope itself cannot be serialized, which would mean a
/// non-finite value reached a field `serde_json` refuses -- not something a caller can recover from.
pub fn encode_audio_frame(frame: &AudioFramePayload) -> Result<Vec<u8>, serde_json::Error> {
  encode_live_frame(frame, None, None, frame.seq, false, None, false)
}

pub(crate) fn encode_live_frame(
  frame: &AudioFramePayload,
  history: Option<crate::engine::live_history::Progress>,
  live_boundary: Option<crate::engine::live_session::Boundary>,
  seq: u64,
  eager_ack: bool,
  reader_version: Option<u64>,
  projected: bool,
) -> Result<Vec<u8>, serde_json::Error> {
  let mut wire = FrameWire::new();

  let mut spectrum_results_by_key = BTreeMap::new();
  for (key, result) in &frame.spectrum_results_by_key {
    spectrum_results_by_key.insert(
      key.as_str(),
      WireSpectrumFrameResult {
        smooth_db: wire.push(WireSection::F32(&result.smooth_db)),
        peak_db: wire.push(WireSection::F32(&result.peak_db)),
        smooth_db_b: wire.push(WireSection::F32(&result.smooth_db_b)),
        peak_db_b: wire.push(WireSection::F32(&result.peak_db_b)),
      },
    );
  }

  let mut stereo_map_results_by_key = BTreeMap::new();
  for (key, result) in &frame.stereo_map_results_by_key {
    stereo_map_results_by_key.insert(
      key.as_str(),
      WireStereoMapRows {
        pl: wire.push(WireSection::F32(&result.pl)),
        pr: wire.push(WireSection::F32(&result.pr)),
        c: wire.push(WireSection::F32(&result.c)),
      },
    );
  }

  let live = LiveRows {
    spectrum: spectrum_results_by_key.clone(),
    stereo_map: stereo_map_results_by_key.clone(),
  };
  let visual_hist_tick = frame
    .visual_hist_tick
    .as_ref()
    .map(|entry| wire_visual_entry(entry, Some(&live), &mut wire));
  let visual_hist_batch = frame
    .visual_hist_batch
    .iter()
    .map(|entry| wire_visual_entry(entry, None, &mut wire))
    .collect();

  let envelope = WireFrame {
    wire_version: FRAME_WIRE_VERSION,
    peak_db: &frame.peak_db,
    rms_db: &frame.rms_db,
    true_peak_max_dbtp: frame.true_peak_max_dbtp,
    true_peak_max_by_channel: &frame.true_peak_max_by_channel,
    sample_peak_max_by_channel: &frame.sample_peak_max_by_channel,
    lufs_momentary: frame.lufs_momentary,
    lufs_short_term: frame.lufs_short_term,
    lufs_m_max: frame.lufs_m_max,
    lufs_st_max: frame.lufs_st_max,
    integrated: frame.integrated,
    precision_limited: frame.precision_limited,
    lra: frame.lra,
    true_peak_l: frame.true_peak_l,
    true_peak_r: frame.true_peak_r,
    sample_l_db: frame.sample_l_db,
    sample_r_db: frame.sample_r_db,
    correlation: frame.correlation,
    side_to_mid_db: frame.side_to_mid_db,
    vectorscope_pair_x: frame.vectorscope_pair_x,
    vectorscope_pair_y: frame.vectorscope_pair_y,
    spectrum_results_by_key,
    vectorscope_results_by_key: &frame.vectorscope_results_by_key,
    stereo_map_results_by_key,
    loudness_layout: &frame.loudness_layout,
    loudness_layout_known: frame.loudness_layout_known,
    auto_channel_roles: &frame.auto_channel_roles,
    timestamp_ms: frame.timestamp_ms,
    history_offset_ms: history.map(|h| h.offset),
    history_skipped: history.filter(|h| h.skipped).map(|_| true),
    history_projected: projected.then_some(true),
    history_floor_ms: history.map(|h| h.floor).filter(|&t| t > 0),
    band_grid_id: frame.band_grid_id,
    band_grid_centers_hz: &frame.band_grid_centers_hz,
    seq,
    history_sequence: history.and_then(|h| h.sequence),
    history_generation: history.and_then(|h| h.generation),
    ack_requested: eager_ack.then_some(true),
    live_boundary,
    reader_version,
    loudness_hist_tick: &frame.loudness_hist_tick,
    visual_hist_tick,
    waveform_blocks: frame
      .waveform_blocks
      .iter()
      .map(|batch| WireWaveformBlockBatch {
        start_ms: batch.start_ms,
        block_ms: batch.block_ms,
        channels: batch.channels,
        pairs: wire.push(WireSection::F32(&batch.pairs)),
      })
      .collect(),
    dialogue_integrated: frame.dialogue_integrated,
    dialogue_percent: frame.dialogue_percent,
    dialogue_lra: frame.dialogue_lra,
    dialogue_active_now: frame.dialogue_active_now,
    dialogue_detection_error: &frame.dialogue_detection_error,
    loudness_hist_batch: &frame.loudness_hist_batch,
    visual_hist_batch,
  };

  Ok(wire.encode(&serde_json::to_string(&envelope)?))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::ipc::types::{
    SpectrumFrameResult, SpectrumVisualEntry, StereoMapFrameResult, StereoMapVisualEntry,
  };
  use serde_json::Value;

  fn frame_with_spectrum() -> AudioFramePayload {
    let mut frame = AudioFramePayload {
      peak_db: vec![-6.0, -6.5],
      rms_db: vec![-18.0, -18.5],
      true_peak_max_dbtp: -5.5,
      true_peak_max_by_channel: vec![-5.5, -6.0],
      sample_peak_max_by_channel: vec![-6.0, -7.0],
      lufs_momentary: -22.0,
      lufs_short_term: -22.5,
      lufs_m_max: -19.5,
      lufs_st_max: -20.0,
      integrated: -23.0,
      precision_limited: 0,
      lra: 7.5,
      true_peak_l: -6.0,
      true_peak_r: -6.25,
      sample_l_db: -6.5,
      sample_r_db: -6.75,
      correlation: 0.5,
      side_to_mid_db: -11.0,
      vectorscope_pair_x: 0,
      vectorscope_pair_y: 1,
      spectrum_results_by_key: HashMap::new(),
      vectorscope_results_by_key: HashMap::new(),
      stereo_map_results_by_key: HashMap::new(),
      loudness_layout: "stereo".to_string(),
      loudness_layout_known: true,
      auto_channel_roles: Some(vec!["L".into(), "R".into()]),
      timestamp_ms: 1_000,
      band_grid_id: 3,
      band_grid_centers_hz: vec![20.0, 40.0],
      seq: 9,
      loudness_hist_tick: None,
      waveform_blocks: Vec::new(),
      visual_hist_tick: None,
      dialogue_integrated: -24.0,
      dialogue_percent: 40.0,
      dialogue_lra: 5.0,
      dialogue_active_now: true,
      dialogue_detection_error: None,
      loudness_hist_batch: Vec::new(),
      visual_hist_batch: Vec::new(),
    };
    // Powers of two only: a fixture of round decimals would assert float representation instead of
    // the layout under test.
    frame.spectrum_results_by_key.insert(
      "spectrum:a".to_string(),
      SpectrumFrameResult {
        smooth_db: vec![-0.25, -0.5],
        peak_db: vec![-0.125],
        smooth_db_b: Vec::new(),
        peak_db_b: Vec::new(),
      },
    );
    frame
  }

  fn envelope_of(message: &[u8]) -> Value {
    let json_len = u32::from_le_bytes(message[0..4].try_into().unwrap()) as usize;
    serde_json::from_slice(&message[4..4 + json_len]).unwrap()
  }

  #[test]
  fn spectrum_rows_leave_the_envelope_as_descriptors() {
    let frame = frame_with_spectrum();
    let message = encode_audio_frame(&frame).unwrap();
    let envelope = envelope_of(&message);
    let result = &envelope["spectrumResultsByKey"]["spectrum:a"];

    assert_eq!(result["smoothDb"]["dtype"], "f32");
    assert_eq!(result["smoothDb"]["len"], 2);
    assert_eq!(result["peakDb"]["len"], 1);
    // An absent secondary row is a zero-length section, not a missing field: the frontend reads
    // `.length` either way, and a uniform shape keeps the decoder from special-casing views.
    assert_eq!(result["peakDbB"]["len"], 0);
  }

  #[test]
  fn every_row_gets_its_own_section_index() {
    let frame = frame_with_spectrum();
    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let result = &envelope["spectrumResultsByKey"]["spectrum:a"];

    let mut bins = vec![
      result["smoothDb"]["$bin"].as_u64().unwrap(),
      result["peakDb"]["$bin"].as_u64().unwrap(),
      result["smoothDbB"]["$bin"].as_u64().unwrap(),
      result["peakDbB"]["$bin"].as_u64().unwrap(),
    ];
    bins.sort_unstable();

    assert_eq!(bins, vec![0, 1, 2, 3]);
  }

  #[test]
  fn row_values_reach_the_tail_unchanged() {
    let frame = frame_with_spectrum();
    let message = encode_audio_frame(&frame).unwrap();
    let envelope = envelope_of(&message);
    let smooth = &envelope["spectrumResultsByKey"]["spectrum:a"]["smoothDb"];

    // Section 0 starts at the first eight-byte boundary after the envelope, and this fixture puts
    // `smoothDb` there.
    assert_eq!(smooth["$bin"], 0);
    let json_len = u32::from_le_bytes(message[0..4].try_into().unwrap()) as usize;
    let start = (4 + json_len).div_ceil(8) * 8;
    let first = f32::from_le_bytes(message[start..start + 4].try_into().unwrap());
    let second = f32::from_le_bytes(message[start + 4..start + 8].try_into().unwrap());

    assert_eq!(first, -0.25);
    assert_eq!(second, -0.5);
  }

  #[test]
  fn visual_ticks_and_batches_both_move_their_rows_off_the_json_side() {
    let mut frame = frame_with_spectrum();
    let mut entry = VisualHistEntry {
      waveform_sub_pairs: vec![-0.5, 0.5],
      timestamp_ms: 40,
      waveform_min: vec![-0.5],
      waveform_max: vec![0.5],
      spatial_bands: vec![1, 127, 255],
      dominant_frequency_hz: vec![440.0],
      spectral_centroid_hz: vec![1000.0],
      tonality: vec![0.5],
      correlation: 0.25,
      side_to_mid_db: -12.0,
      spectrum_by_key: HashMap::new(),
      vectorscope_by_key: HashMap::new(),
      stereo_map_by_key: HashMap::new(),
    };
    entry.spectrum_by_key.insert(
      "spectrum:a".to_string(),
      SpectrumVisualEntry {
        smooth_db: vec![-0.75, -0.875],
        smooth_db_b: Vec::new(),
      },
    );
    frame.visual_hist_tick = Some(entry.clone());
    entry.waveform_sub_pairs.clear();
    frame.visual_hist_batch = vec![entry];

    let message = encode_audio_frame(&frame).unwrap();
    let envelope = envelope_of(&message);
    assert_eq!(envelope["visualHistTick"]["spatialBands"]["dtype"], "u8");
    assert_eq!(envelope["visualHistBatch"][0]["spatialBands"]["len"], 3);
    assert!(message.ends_with(&[1, 127, 255]));
    assert_eq!(
      envelope["visualHistTick"]["waveformSubPairs"]["dtype"],
      "f32"
    );
    assert_eq!(envelope["visualHistTick"]["waveformSubPairs"]["len"], 2);
    assert!(envelope["visualHistBatch"][0]
      .get("waveformSubPairs")
      .is_none());

    assert_eq!(
      envelope["visualHistTick"]["spectrumByKey"]["spectrum:a"]["smoothDb"]["len"],
      2
    );
    assert_eq!(
      envelope["visualHistBatch"][0]["spectrumByKey"]["spectrum:a"]["smoothDb"]["len"],
      2
    );
    // The tick and the batch entry carry the same values but must not share a section.
    assert_ne!(
      envelope["visualHistTick"]["spectrumByKey"]["spectrum:a"]["smoothDb"]["$bin"],
      envelope["visualHistBatch"][0]["spectrumByKey"]["spectrum:a"]["smoothDb"]["$bin"]
    );
  }

  #[test]
  fn stereo_map_rows_leave_the_envelope_as_f32_descriptors() {
    let mut frame = frame_with_spectrum();
    frame.stereo_map_results_by_key.insert(
      "stereoMap:a".to_string(),
      StereoMapFrameResult {
        pl: vec![0.25, 0.5],
        pr: vec![0.125],
        c: Vec::new(),
      },
    );

    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let rows = &envelope["stereoMapResultsByKey"]["stereoMap:a"];

    // Stereo Map's primitives are already f32 in the pipeline, so unlike Spectrum they cross at
    // their native width with no precision question attached.
    assert_eq!(rows["pl"]["dtype"], "f32");
    assert_eq!(rows["pl"]["len"], 2);
    assert_eq!(rows["pr"]["len"], 1);
    assert_eq!(rows["c"]["len"], 0);
  }

  #[test]
  fn spectrum_and_stereo_map_rows_never_share_a_section() {
    let mut frame = frame_with_spectrum();
    frame.stereo_map_results_by_key.insert(
      "stereoMap:a".to_string(),
      StereoMapFrameResult {
        pl: vec![0.25],
        pr: vec![0.5],
        c: vec![0.75],
      },
    );

    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let spectrum = &envelope["spectrumResultsByKey"]["spectrum:a"];
    let stereo = &envelope["stereoMapResultsByKey"]["stereoMap:a"];

    let mut bins: Vec<u64> = ["smoothDb", "peakDb", "smoothDbB", "peakDbB"]
      .iter()
      .map(|field| spectrum[field]["$bin"].as_u64().unwrap())
      .chain(
        ["pl", "pr", "c"]
          .iter()
          .map(|field| stereo[field]["$bin"].as_u64().unwrap()),
      )
      .collect();
    bins.sort_unstable();
    bins.dedup();

    assert_eq!(bins, (0..7).collect::<Vec<u64>>());
  }

  fn tick_repeating_live_rows(frame: &AudioFramePayload) -> VisualHistEntry {
    let live_spectrum = &frame.spectrum_results_by_key["spectrum:a"];
    let live_stereo = &frame.stereo_map_results_by_key["stereoMap:a"];
    let mut entry = VisualHistEntry {
      waveform_sub_pairs: Vec::new(),
      timestamp_ms: 40,
      waveform_min: vec![-0.5],
      waveform_max: vec![0.5],
      spatial_bands: Vec::new(),
      dominant_frequency_hz: vec![440.0],
      spectral_centroid_hz: vec![1000.0],
      tonality: vec![0.5],
      correlation: 0.25,
      side_to_mid_db: -12.0,
      spectrum_by_key: HashMap::new(),
      vectorscope_by_key: HashMap::new(),
      stereo_map_by_key: HashMap::new(),
    };
    entry.spectrum_by_key.insert(
      "spectrum:a".to_string(),
      SpectrumVisualEntry {
        smooth_db: live_spectrum.smooth_db.clone(),
        smooth_db_b: live_spectrum.smooth_db_b.clone(),
      },
    );
    entry.stereo_map_by_key.insert(
      "stereoMap:a".to_string(),
      StereoMapVisualEntry {
        pl: live_stereo.pl.clone(),
        pr: live_stereo.pr.clone(),
        c: live_stereo.c.clone(),
      },
    );
    entry
  }

  fn frame_with_live_stereo_map() -> AudioFramePayload {
    let mut frame = frame_with_spectrum();
    frame.stereo_map_results_by_key.insert(
      "stereoMap:a".to_string(),
      StereoMapFrameResult {
        pl: vec![0.25, 0.5],
        pr: vec![0.125, 0.25],
        c: vec![0.0625, -0.125],
      },
    );
    frame
  }

  #[test]
  fn a_live_tick_reuses_the_live_sections_it_repeats() {
    let mut frame = frame_with_live_stereo_map();
    let without_tick = encode_audio_frame(&frame).unwrap();
    frame.visual_hist_tick = Some(tick_repeating_live_rows(&frame));

    let message = encode_audio_frame(&frame).unwrap();
    let envelope = envelope_of(&message);
    let live_spectrum = &envelope["spectrumResultsByKey"]["spectrum:a"];
    let live_stereo = &envelope["stereoMapResultsByKey"]["stereoMap:a"];
    let tick = &envelope["visualHistTick"];

    for field in ["smoothDb", "smoothDbB"] {
      assert_eq!(
        tick["spectrumByKey"]["spectrum:a"][field],
        live_spectrum[field]
      );
    }
    for field in ["pl", "pr", "c"] {
      assert_eq!(
        tick["stereoMapByKey"]["stereoMap:a"][field],
        live_stereo[field]
      );
    }
    // Only the envelope grew: no section bytes were added for the repeated rows.
    let json_len = |m: &[u8]| u32::from_le_bytes(m[0..4].try_into().unwrap()) as usize;
    let tail = |m: &[u8]| m.len() - (4 + json_len(m)).div_ceil(8) * 8;
    assert_eq!(tail(&message), tail(&without_tick));
  }

  #[test]
  fn a_tick_row_that_differs_from_live_keeps_its_own_section() {
    let mut frame = frame_with_live_stereo_map();
    let mut entry = tick_repeating_live_rows(&frame);
    entry
      .spectrum_by_key
      .get_mut("spectrum:a")
      .unwrap()
      .smooth_db[1] = -0.75;
    entry.stereo_map_by_key.get_mut("stereoMap:a").unwrap().c[0] = -0.0625;
    frame.visual_hist_tick = Some(entry);

    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let live_spectrum = &envelope["spectrumResultsByKey"]["spectrum:a"];
    let live_stereo = &envelope["stereoMapResultsByKey"]["stereoMap:a"];
    let tick = &envelope["visualHistTick"];

    assert_ne!(
      tick["spectrumByKey"]["spectrum:a"]["smoothDb"]["$bin"],
      live_spectrum["smoothDb"]["$bin"]
    );
    assert_ne!(
      tick["stereoMapByKey"]["stereoMap:a"]["c"]["$bin"],
      live_stereo["c"]["$bin"]
    );
    // The rows that still match keep sharing.
    assert_eq!(
      tick["stereoMapByKey"]["stereoMap:a"]["pl"],
      live_stereo["pl"]
    );
  }

  #[test]
  fn a_file_mode_batch_row_never_shares_a_live_section() {
    let mut frame = frame_with_live_stereo_map();
    frame.visual_hist_batch = vec![tick_repeating_live_rows(&frame)];

    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let live_spectrum = &envelope["spectrumResultsByKey"]["spectrum:a"];
    let live_stereo = &envelope["stereoMapResultsByKey"]["stereoMap:a"];
    let batch = &envelope["visualHistBatch"][0];

    assert_ne!(
      batch["spectrumByKey"]["spectrum:a"]["smoothDb"]["$bin"],
      live_spectrum["smoothDb"]["$bin"]
    );
    for field in ["pl", "pr", "c"] {
      assert_ne!(
        batch["stereoMapByKey"]["stereoMap:a"][field]["$bin"],
        live_stereo[field]["$bin"]
      );
    }
  }

  #[test]
  fn a_tick_row_is_never_matched_against_another_keys_live_row() {
    let mut frame = frame_with_live_stereo_map();
    let mut entry = tick_repeating_live_rows(&frame);
    let sample = entry.spectrum_by_key.remove("spectrum:a").unwrap();
    entry
      .spectrum_by_key
      .insert("spectrum:b".to_string(), sample);
    frame.visual_hist_tick = Some(entry);

    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());

    assert_ne!(
      envelope["visualHistTick"]["spectrumByKey"]["spectrum:b"]["smoothDb"]["$bin"],
      envelope["spectrumResultsByKey"]["spectrum:a"]["smoothDb"]["$bin"]
    );
  }

  #[test]
  fn stereo_map_visual_rows_move_too() {
    let mut frame = frame_with_spectrum();
    let mut entry = VisualHistEntry {
      waveform_sub_pairs: Vec::new(),
      timestamp_ms: 40,
      waveform_min: vec![-0.5],
      waveform_max: vec![0.5],
      spatial_bands: Vec::new(),
      dominant_frequency_hz: vec![440.0],
      spectral_centroid_hz: vec![1000.0],
      tonality: vec![0.5],
      correlation: 0.25,
      side_to_mid_db: -12.0,
      spectrum_by_key: HashMap::new(),
      vectorscope_by_key: HashMap::new(),
      stereo_map_by_key: HashMap::new(),
    };
    entry.stereo_map_by_key.insert(
      "stereoMap:a".to_string(),
      StereoMapVisualEntry {
        pl: vec![0.25, 0.5],
        pr: vec![0.125, 0.25],
        c: vec![0.0625, 0.125],
      },
    );
    frame.visual_hist_tick = Some(entry);

    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let rows = &envelope["visualHistTick"]["stereoMapByKey"]["stereoMap:a"];

    assert_eq!(rows["pl"]["dtype"], "f32");
    assert_eq!(rows["pl"]["len"], 2);
    assert_eq!(rows["c"]["len"], 2);
  }

  #[test]
  fn a_final_one_sample_over_reaches_the_wire_and_file_location() {
    let mut pipeline = crate::engine::MeterPipeline::new_for_file(48000, 2);
    let requests = crate::ipc::types::AnalysisRequests::default();
    let quiet = vec![0.0; 9600];
    for tick in 1..=10 {
      pipeline.push_pcm_f32_with_requests_at_media_time(
        &quiet,
        &requests,
        None,
        false,
        Default::default(),
        tick * 100,
      );
    }
    // The final frame is the only nonzero sample, beyond the last complete block.
    pipeline.expire_frame_throttle();
    let frame = pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &[-1.25, 0.0],
        &requests,
        None,
        false,
        Default::default(),
        1000,
      )
      .expect("last PCM frame");
    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());
    let expected = 20.0 * 1.25_f64.log10();
    // Exact Float32 amplitude. Only double precision log and JSON roundoff remain.
    let peaks = &envelope["samplePeakMaxByChannel"];
    assert!((peaks[0].as_f64().unwrap() - expected).abs() < 1e-10);
    assert!(peaks[1].is_null());
    let summary = pipeline.summary_metrics();
    let peak = summary.maxima_locations.unwrap().sample_peak_max.unwrap();
    assert_eq!(peak.channel_index, 0);
    assert_eq!(peak.location.frame_position, 48000.0);
    assert_eq!(peak.location.time_seconds, 1.0);
    assert!((summary.sample_peak_max_db - expected).abs() < 1e-10);
  }

  #[test]
  fn the_scalar_half_is_untouched() {
    let frame = frame_with_spectrum();
    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());

    assert_eq!(envelope["seq"], 9);
    assert_eq!(envelope["lufsMomentary"], -22.0);
    assert_eq!(envelope["loudnessLayout"], "stereo");
    assert_eq!(
      envelope["bandGridCentersHz"],
      serde_json::json!([20.0, 40.0])
    );
    assert_eq!(envelope["wireVersion"], FRAME_WIRE_VERSION);
  }

  /// One 958-band dB row as the DSP computes it, before the payload narrows it to `f32`. Kept in
  /// `f64` so the measurement below can still price the wire this round started from.
  fn production_db_row_f64() -> Vec<f64> {
    (0..958)
      .map(|i| -78.0 + (i as f64 * 0.037).sin() * 31.0 + (i as f64 * 0.31).sin() * 6.0)
      .collect()
  }

  /// Production-width frame: 958 bands, one Spectrum key in combined view (two live rows plus one
  /// visual row) and one Stereo Map key (three live rows plus three visual rows).
  fn production_width_frame() -> AudioFramePayload {
    let bands = 958;
    let db_row: Vec<f32> = production_db_row_f64().iter().map(|v| *v as f32).collect();
    let energy_row: Vec<f32> = (0..bands)
      .map(|i| {
        let decades = -9.0 + (i as f64 / bands as f64) * 8.0 + (i as f64 * 0.037).sin() * 1.5;
        (10_f64.powf(decades) * (1.0 + (i as f64 * 0.31).sin() * 0.4)) as f32
      })
      .collect();

    let mut frame = frame_with_spectrum();
    frame.band_grid_centers_hz = Vec::new();
    frame.spectrum_results_by_key.clear();
    frame.spectrum_results_by_key.insert(
      "spectrum:sm0:sp2:v0".to_string(),
      SpectrumFrameResult {
        smooth_db: db_row.clone(),
        peak_db: db_row.clone(),
        smooth_db_b: Vec::new(),
        peak_db_b: Vec::new(),
      },
    );
    frame.stereo_map_results_by_key.insert(
      "stereoMap:pair:0:1:sp2:sm0".to_string(),
      StereoMapFrameResult {
        pl: energy_row.clone(),
        pr: energy_row.clone(),
        c: energy_row.clone(),
      },
    );

    let mut entry = VisualHistEntry {
      waveform_sub_pairs: Vec::new(),
      timestamp_ms: 40,
      waveform_min: vec![-0.5, -0.5],
      waveform_max: vec![0.5, 0.5],
      spatial_bands: Vec::new(),
      dominant_frequency_hz: vec![440.0, 440.0],
      spectral_centroid_hz: vec![1000.0, 1000.0],
      tonality: vec![0.5, 0.5],
      correlation: 0.25,
      side_to_mid_db: -12.0,
      spectrum_by_key: HashMap::new(),
      vectorscope_by_key: HashMap::new(),
      stereo_map_by_key: HashMap::new(),
    };
    entry.spectrum_by_key.insert(
      "spectrum:sm0:sp2:v0".to_string(),
      SpectrumVisualEntry {
        smooth_db: db_row,
        smooth_db_b: Vec::new(),
      },
    );
    entry.stereo_map_by_key.insert(
      "stereoMap:pair:0:1:sp2:sm0".to_string(),
      StereoMapVisualEntry {
        pl: energy_row.clone(),
        pr: energy_row.clone(),
        c: energy_row,
      },
    );
    frame.visual_hist_tick = Some(entry);
    frame
  }

  /// What the round is for. The old wire is `serde_json` over the whole payload; the new one is the
  /// envelope plus sections. Printed with `cargo test -- --nocapture` so the numbers can be read
  /// off rather than re-derived, and asserted loosely so it fails only on a real regression.
  #[test]
  fn a_production_width_frame_is_far_smaller_than_its_json() {
    let frame = production_width_frame();
    let json_bytes = serde_json::to_vec(&frame).unwrap().len();
    let message = encode_audio_frame(&frame).unwrap();
    let envelope_bytes = u32::from_le_bytes(message[0..4].try_into().unwrap()) as usize;

    // Per-row sizes in the three forms this round has passed through. The f64 JSON row is what the
    // wire carried before any of it landed; the payload itself now holds f32, so that figure has to
    // be priced from the pre-narrowing row rather than read off the frame.
    let spectrum_row_f64_json = serde_json::to_vec(&production_db_row_f64()).unwrap().len();
    let spectrum_row_f32_json = serde_json::to_vec(
      &frame
        .spectrum_results_by_key
        .values()
        .next()
        .unwrap()
        .smooth_db,
    )
    .unwrap()
    .len();
    // Settles P-6 in the design doc: `stereo-map.md` implied ~18.8 KiB for an f32 row, which is
    // f64's width. `serde_json` writes an f32 through ryu's f32 form, which is shorter.
    let stereo_row_f32_json =
      serde_json::to_vec(&frame.stereo_map_results_by_key.values().next().unwrap().pl)
        .unwrap()
        .len();

    println!(
      "production frame: json {json_bytes} B -> message {} B (envelope {envelope_bytes} B,        sections {} B), {:.1}% of the JSON of the same payload. One 958-band row: spectrum        {spectrum_row_f64_json} B as f64 JSON, {spectrum_row_f32_json} B as f32 JSON, 3832 B as an        f32 section; stereo map {stereo_row_f32_json} B as f32 JSON, 3832 B as a section.",
      message.len(),
      message.len() - envelope_bytes - 4,
      100.0 * message.len() as f64 / json_bytes as f64
    );

    assert!(
      message.len() * 2 < json_bytes,
      "the binary frame should be less than half the JSON one: {} vs {json_bytes}",
      message.len()
    );

    // P-3: what the encoder costs Rust, printed rather than asserted -- a timing that gates CI is a
    // flake waiting to happen, and this one is only meaningful under `cargo test --release`.
    let runs = 200;
    let started = std::time::Instant::now();
    for _ in 0..runs {
      std::hint::black_box(serde_json::to_vec(&frame).unwrap());
    }
    let json_us = started.elapsed().as_secs_f64() * 1e6 / runs as f64;
    let started = std::time::Instant::now();
    for _ in 0..runs {
      std::hint::black_box(encode_audio_frame(&frame).unwrap());
    }
    let wire_us = started.elapsed().as_secs_f64() * 1e6 / runs as f64;
    // Label the profile: the debug numbers are an order of magnitude off and would be read as the
    // real ones by anyone who ran the suite the ordinary way.
    let profile = if cfg!(debug_assertions) {
      "debug -- not the shipping cost, rerun with --release"
    } else {
      "release"
    };
    println!(
      "encode cost per frame ({profile}): serde_json {json_us:.1} us -> wire {wire_us:.1} us        ({:.0}% of the original)",
      100.0 * wire_us / json_us
    );
  }

  #[test]
  fn waveform_delivery_keeps_the_same_pcm_payload_at_different_frame_rates() {
    // Two seconds of stereo at 48 kHz. Measure incremental wire bytes on existing frames.
    for hz in [10, 25, 50] {
      let mut frame = frame_with_spectrum();
      let baseline = encode_audio_frame(&frame).unwrap().len();
      let mut blocks = 0;
      let mut bytes = 0;
      let block_ms = 256_000.0 / 48_000.0;
      for tick in 1..=2 * hz {
        let end = tick * 48_000 / (hz * 256);
        frame.waveform_blocks = vec![crate::ipc::types::WaveformBlockBatch {
          start_ms: blocks as f64 * block_ms,
          block_ms,
          channels: 2,
          pairs: vec![0.25; (end - blocks) * 4],
        }];
        let encoded = encode_audio_frame(&frame).unwrap();
        bytes += encoded.len() - baseline;
        let envelope = envelope_of(&encoded);
        assert!(envelope.get("visualHistTick").is_none());
        blocks += envelope["waveformBlocks"][0]["pairs"]["len"]
          .as_u64()
          .unwrap() as usize
          / 4;
      }
      assert_eq!(blocks, 375);
      println!("{hz} Hz: {bytes} extra wire bytes in 2 s for {blocks} stereo blocks");
    }
  }

  /// A field added to `AudioFramePayload` and forgotten in `WireFrame` would simply stop reaching
  /// the UI, with nothing failing. Comparing the two key sets is what makes that loud.
  #[test]
  fn the_envelope_names_every_field_the_payload_serializes() {
    let mut frame = frame_with_spectrum();
    frame
      .waveform_blocks
      .push(crate::ipc::types::WaveformBlockBatch {
        start_ms: 0.25,
        block_ms: 5.0,
        channels: 1,
        pairs: vec![-0.25, 0.75],
      });
    let json_side = serde_json::to_value(&frame).unwrap();
    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());

    assert_eq!(envelope["waveformBlocks"][0]["startMs"], 0.25);
    assert_eq!(envelope["waveformBlocks"][0]["pairs"]["dtype"], "f32");
    assert_eq!(envelope["waveformBlocks"][0]["pairs"]["len"], 2);

    let mut expected: Vec<&String> = json_side.as_object().unwrap().keys().collect();
    let wire_version = "wireVersion".to_string();
    expected.push(&wire_version);
    expected.sort();

    let mut actual: Vec<&String> = envelope.as_object().unwrap().keys().collect();
    actual.sort();

    assert_eq!(actual, expected);
  }

  /// Same drift risk one level down.
  #[test]
  fn the_visual_entry_names_every_field_its_payload_serializes() {
    let mut frame = frame_with_spectrum();
    frame.visual_hist_tick = Some(VisualHistEntry {
      waveform_sub_pairs: Vec::new(),
      timestamp_ms: 40,
      waveform_min: vec![-0.5],
      waveform_max: vec![0.5],
      spatial_bands: Vec::new(),
      dominant_frequency_hz: vec![440.0],
      spectral_centroid_hz: vec![1000.0],
      tonality: vec![0.5],
      correlation: 0.25,
      side_to_mid_db: -12.0,
      spectrum_by_key: HashMap::new(),
      vectorscope_by_key: HashMap::new(),
      stereo_map_by_key: HashMap::new(),
    });

    let json_side = serde_json::to_value(frame.visual_hist_tick.as_ref().unwrap()).unwrap();
    let envelope = envelope_of(&encode_audio_frame(&frame).unwrap());

    let mut expected: Vec<&String> = json_side.as_object().unwrap().keys().collect();
    expected.sort();
    let mut actual: Vec<&String> = envelope["visualHistTick"]
      .as_object()
      .unwrap()
      .keys()
      .collect();
    actual.sort();

    assert_eq!(actual, expected);
  }
}

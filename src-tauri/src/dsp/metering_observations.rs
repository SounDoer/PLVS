//! Test-only bridge for the generated signals in scripts/metering.
//! The independent expectations and verdicts live in the report runner.
mod analysis;
mod display;

use super::ebu_conformance::{file_metrics, live_blocks};
use super::peak::RmsWindow;
use super::{LoudnessMeter, Meter, PcmContext, VectorscopeMeter};
use crate::engine::MeterPipeline;
use crate::ipc::types::AnalysisRequests;
use serde_json::json;
use std::f64::consts::TAU;

const RATE: u32 = 48_000;

fn stereo(frames: u32, hz: f64, gain: f64, offset: f64) -> Vec<f32> {
  (0..frames)
    .flat_map(|n| {
      let phase = TAU * hz * f64::from(n) / f64::from(RATE);
      [
        (phase.sin() * gain) as f32,
        ((phase + offset).sin() * gain) as f32,
      ]
    })
    .collect()
}

fn correlation(offset: f64) -> f64 {
  // 126 periods cover whole cycles both at full rate and at the scope's 6-frame stride.
  let pcm = stereo(4032, 1500.0, 0.5, offset);
  let mut scope = VectorscopeMeter::new();
  scope.push_pcm(&PcmContext {
    interleaved: &pcm,
    channels: 2,
    now_sec: 4032.0 / f64::from(RATE),
    loudness_weights: None,
    dialogue_channel_roles: None,
    vectorscope_pair: (0, 1),
    spectrum_channel: Default::default(),
    spectrum_view: Default::default(),
    dialogue_gating: false,
    dialogue_vad_engine: Default::default(),
  });
  scope.metrics().correlation
}

#[test]
#[ignore = "writes numeric observations for npm run verify:metering -- --suite core"]
fn write_generated_observations() {
  let path = std::env::var_os("PLVS_METERING_OUTPUT").expect("missing PLVS_METERING_OUTPUT");
  let tone = stereo(RATE, 1000.0, 10_f64.powf(-23.0 / 20.0), 0.0);
  let file = file_metrics(RATE, 2, &tone);
  let live = live_blocks(RATE, 2, &tone);
  assert_eq!(live.len(), 10);
  let mut rms = RmsWindow::new(RATE, 2, 400);
  rms.push_interleaved(&tone, 2);
  let mono: Vec<_> = tone.iter().step_by(2).copied().collect();
  let mono_file = file_metrics(RATE, 1, &mono);
  let mut explicit = super::summary_meter::SummaryMeter::new_with_layout(RATE, 1, "mono").unwrap();
  explicit.push_interleaved(&mono);
  let explicit_i = explicit.finish().integrated_lufs;
  assert!(explicit_i.is_finite());
  let mut mono_live = LoudnessMeter::new(RATE.into());
  mono_live.enable_live_statistics();
  let mono_last = mono_live.push_interleaved_multichannel(&mono, 1).unwrap();
  let mut weighted_live = LoudnessMeter::new(RATE.into());
  weighted_live.enable_live_statistics();
  let weighted = weighted_live
    .push_interleaved_weighted(&mono, 1, &[1.0])
    .unwrap();
  let values = json!({
    "mono/summary-layout": { "integratedLufs": explicit_i },
    "mono": {
      "fileIntegrated": mono_file.integrated_lufs,
      "liveIntegrated": mono_last.integrated,
      "liveWeightedIntegrated": weighted.integrated,
      "sameStereoPeakDelta": mono_file.sample_peak_max_db - file.sample_peak_max_db,
      "sameStereoTruePeakDelta": mono_file.true_peak_max_dbtp - file.true_peak_max_dbtp,
    },
    "tone": {
      "fileIntegrated": file.integrated_lufs,
      "liveIntegrated": live.last().unwrap().1.integrated,
      "samplePeak": file.sample_peak_max_db,
      "rmsLeft": rms.db_per_channel()[0],
    },
    "phase": {
      "inPhase": correlation(0.0),
      "quadrature": correlation(TAU / 4.0),
      "opposed": correlation(TAU / 2.0),
    }
  });
  std::fs::write(path, values.to_string()).expect("write generated observations");
}

// Both paths receive identical decoded samples. Preserve native File timestamps, including
// checkpoints delivered together by the worker, so missing or shifted blocks remain visible.
fn replay(bytes: &[u8]) -> serde_json::Value {
  let mut live = LoudnessMeter::new(RATE.into());
  live.enable_live_statistics();
  let mut file = MeterPipeline::new_for_file(RATE, 2);
  let requests = AnalysisRequests::default();
  let mut blocks = Vec::new();
  let mut history = Vec::new();
  let mut m_max = f64::NEG_INFINITY;
  let mut s_max = f64::NEG_INFINITY;
  let stride = RATE as usize / 10 * 2 * size_of::<f32>();
  assert!(!bytes.is_empty() && bytes.len().is_multiple_of(stride));
  for (index, chunk) in bytes.chunks_exact(stride).enumerate() {
    let pcm: Vec<_> = chunk
      .as_chunks::<4>()
      .0
      .iter()
      .copied()
      .map(f32::from_le_bytes)
      .collect();
    let ms = (index as u64 + 1) * 100;
    if let Some(b) = live.push_interleaved(&pcm) {
      m_max = m_max.max(b.momentary_max);
      s_max = s_max.max(b.short_term_max);
      blocks.push(json!([ms, b.momentary, b.short_term, m_max, s_max]));
    }
    if let Some(frame) = file.push_pcm_f32_with_requests_at_media_time(
      &pcm,
      &requests,
      None,
      false,
      Default::default(),
      ms,
    ) {
      history.extend(frame.loudness_hist_batch);
    }
  }
  if let Some(frame) = file.flush_file_batch(&requests) {
    history.extend(frame.loudness_hist_batch);
  }
  let checkpoints: Vec<_> = history
    .iter()
    .map(|b| {
      json!([
        b.timestamp_ms,
        b.lufs_momentary,
        b.lufs_short_term,
        b.lufs_m_max,
        b.lufs_st_max
      ])
    })
    .collect();
  json!({"live":blocks,"file":checkpoints})
}

#[test]
#[ignore = "requires the four temporal EBU WAVs via npm run verify:metering -- --suite timing"]
fn write_timing_observations() {
  let path = std::path::PathBuf::from(
    std::env::var_os("PLVS_METERING_OUTPUT").expect("missing PLVS_METERING_OUTPUT"),
  );
  let mut results = serde_json::Map::new();
  for case in ["9", "11", "12", "14"] {
    let bytes =
      std::fs::read(path.with_file_name(format!("{case}.f32"))).expect("decoded EBU samples");
    results.insert(case.into(), replay(&bytes));
  }
  std::fs::write(path, serde_json::to_vec(&results).unwrap()).expect("write replay observations");
}

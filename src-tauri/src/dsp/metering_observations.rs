//! Test-only bridge for the generated signals in scripts/metering.
//! The independent expectations and verdicts live in the report runner.
use super::ebu_conformance::{file_metrics, live_blocks};
use super::peak::RmsWindow;
use super::{Meter, PcmContext, VectorscopeMeter};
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
  let values = json!({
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

//! Repeatable CPU-side comparison. No device, application state or captured audio is needed.
use super::{
  channel_layouts::roles_for_layout,
  speech::{MultichannelSpeechDetector, VadEngineKind},
};
use crate::{engine::MeterPipeline, ipc::types::AnalysisRequests};
use std::time::Instant;

#[test]
#[ignore = "manual optimized build benchmark, run with --ignored --nocapture"]
fn live_block_cost() {
  for layout in ["stereo", "5.1", "7.1", "9.1.6"] {
    let roles = roles_for_layout(layout).unwrap();
    let channels = roles.len() as u16;
    for rate in [44100, 48000, 96000, 192000] {
      let kind = VadEngineKind::FireRed;
      let mut detector =
        MultichannelSpeechDetector::new(rate as f64, kind, channels, Some(roles)).unwrap();
      let pcm: Vec<_> = (0..rate as usize / 10 * roles.len())
        .map(|i| (i as f32 * 0.0123).sin() * 0.2)
        .collect();
      let mut meter = MeterPipeline::new(rate, channels);
      let requests = AnalysisRequests {
        spectral_waveform: true,
        ..Default::default()
      };
      let mut vad = Vec::new();
      let mut dsp = Vec::new();
      let mut votes = 0u64;
      for n in 0..44 {
        let begin = Instant::now();
        detector.push_interleaved(&pcm, channels);
        votes = (votes << 1) | u64::from(detector.take_block_decision().unwrap());
        if n >= 4 {
          vad.push(begin.elapsed().as_micros());
        }
        for chunk in pcm.chunks_exact(pcm.len() / 10) {
          let begin = Instant::now();
          std::hint::black_box(
            meter.push_pcm_f32_with_requests(chunk, &requests, None, false, kind),
          );
          if n >= 4 {
            dsp.push(begin.elapsed().as_micros());
          }
        }
      }
      vad.sort_unstable();
      dsp.sort_unstable();
      println!("cost {layout} {rate} {votes:x} vad100_us p50={} p95={} max={} meter10_us p50={} p95={} max={}",vad[19],vad[37],vad[39],dsp[199],dsp[379],dsp[399]);
    }
  }
}

//! Replay generated Float32 PCM through the production pipeline and wire encoder.
use crate::dsp::{
  dialogue::DialogueIntegrator, gating::IntegratedAccumulator,
  shared_spectral_engine::SpectralDspTime,
};
use crate::engine::MeterPipeline;
use crate::ipc::{frame_encode::encode_audio_frame, types::AnalysisRequests};
use serde::Deserialize;
use serde_json::json;
use std::fs;

#[derive(Deserialize)]
struct Replay {
  rate: u32,
  channels: u16,
  chunks: Vec<usize>,
  requests: AnalysisRequests,
}

fn dialogue(live: bool) -> serde_json::Value {
  let mut meter = DialogueIntegrator::new();
  let mut programme = IntegratedAccumulator::new();
  if live {
    meter.enable_live();
  }
  for (level, selected) in [(-28.0, true), (-23.0, false), (-18.0, true)] {
    let block = [10_f64.powf((level + 0.691) / 10.0), 0.0];
    for _ in 0..30 {
      programme.push(block);
      meter.push_block(block, selected);
    }
  }
  json!({
    "integratedLufs": programme.value(),
    "dialogueIntegrated": meter.integrated(),
    "dialoguePercent": meter.percent(),
    "dialogueLra": meter.lra()
  })
}

#[test]
#[ignore = "requires generated PCM from npm run verify:metering -- --suite analysis"]
fn write_analysis_frames() {
  let output = std::path::PathBuf::from(std::env::var_os("PLVS_METERING_OUTPUT").unwrap());
  let cases: Vec<Replay> =
    serde_json::from_slice(&fs::read(output.with_file_name("inputs.json")).unwrap()).unwrap();
  assert!(!cases.is_empty());
  for (index, case) in cases.into_iter().enumerate() {
    let bytes = fs::read(output.with_file_name(format!("{index}.f32"))).unwrap();
    let channels = usize::from(case.channels);
    assert_eq!(
      bytes.len(),
      case.chunks.iter().sum::<usize>() * channels * 4
    );
    let pcm: Vec<_> = bytes
      .as_chunks::<4>()
      .0
      .iter()
      .copied()
      .map(f32::from_le_bytes)
      .collect();
    let mut meter = MeterPipeline::new(case.rate, case.channels);
    let mut end = 0;
    for (i, frames) in case.chunks.iter().enumerate() {
      let start = end;
      end += frames * channels;
      meter.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(
        (end / channels) as f64 / f64::from(case.rate),
      ));
      meter.expire_frame_throttle();
      let frame = meter
        .push_pcm_f32_with_requests(
          &pcm[start..end],
          &case.requests,
          None,
          false,
          Default::default(),
        )
        .expect("analysis checkpoint");
      if i == 0 || i + 1 == case.chunks.len() {
        let name = if i + 1 == case.chunks.len() {
          "last"
        } else {
          "first"
        };
        fs::write(
          output.with_file_name(format!("{index}.{name}")),
          encode_audio_frame(&frame).unwrap(),
        )
        .unwrap();
      }
    }
  }
  let result = json!({
    "calibrationDb": crate::dsp::spectrum_bank::CAL_OFFSET_DB,
    "live": dialogue(true),
    "file": dialogue(false)
  });
  fs::write(output, serde_json::to_vec(&result).unwrap()).unwrap();
}

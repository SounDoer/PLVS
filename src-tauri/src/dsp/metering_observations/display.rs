//! Keep the Live and decoded File paths independent up to the wire.
use crate::dsp::shared_spectral_engine::SpectralDspTime;
use crate::engine::MeterPipeline;
use crate::file_analysis::session::{analyze_file_core, file_config};
use crate::ipc::frame_encode::encode_audio_frame;
use serde_json::json;
use std::fs;
use std::time::{Duration, Instant};

#[test]
#[ignore = "requires generated WAVs from npm run verify:metering -- --suite display"]
fn write_display_frames() {
  let output = std::path::PathBuf::from(std::env::var_os("PLVS_METERING_OUTPUT").unwrap());
  let config = file_config(
    serde_json::from_slice(&fs::read(output.with_file_name("settings.json")).unwrap()).unwrap(),
  )
  .unwrap();
  let mut runs = serde_json::Map::new();
  for name in ["pulses", "sweep", "levels"] {
    let path = output.with_file_name(format!("{name}.wav"));
    // The fixture writer always uses a canonical 44-byte float WAV header.
    let wav = fs::read(&path).unwrap();
    assert_eq!(&wav[36..40], b"data");
    let pcm = &wav[44..];
    assert_eq!(pcm.len() % 8, 0);
    let mut meter = MeterPipeline::new(48_000, 2);
    let start = Instant::now();
    let mut samples = 0;
    let mut live = Vec::new();
    for chunk in pcm.chunks(4800 * 8) {
      let values: Vec<_> = chunk
        .as_chunks::<4>()
        .0
        .iter()
        .copied()
        .map(f32::from_le_bytes)
        .collect();
      samples += values.len() / 2;
      let seconds = samples as f64 / 48_000.0;
      meter.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(seconds));
      meter.expire_frame_throttle();
      let frame = meter
        .push_pcm_arrived_at(
          &values,
          &config.requests,
          None,
          false,
          Default::default(),
          start + Duration::from_secs_f64(seconds),
        )
        .expect("live checkpoint");
      fs::write(
        output.with_file_name(format!("{name}.live.{}", live.len())),
        encode_audio_frame(&frame).unwrap(),
      )
      .unwrap();
      live.push(json!({"samples":samples,"integrated":frame.integrated,"peak":frame.true_peak_max_dbtp,"shortTerm":frame.lufs_short_term}));
    }
    let mut count = 0;
    let (decoded, summary) = analyze_file_core(
      path.to_str().unwrap(),
      None,
      &config,
      |frame| {
        fs::write(
          output.with_file_name(format!("{name}.file.{count}")),
          encode_audio_frame(&frame).unwrap(),
        )
        .unwrap();
        count += 1;
        Ok(())
      },
      |_| {},
      || false,
    )
    .unwrap()
    .expect("completed File analysis");
    assert!(count > 0);
    runs.insert(
      name.into(),
      json!({"live":live,"fileFrames":count,"decoded":decoded,"summary":summary}),
    );
  }
  fs::write(output, serde_json::to_vec(&runs).unwrap()).unwrap();
}

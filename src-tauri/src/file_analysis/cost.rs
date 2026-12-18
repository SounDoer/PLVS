//! Manual end-to-end File Mode timing. Run the ignored test on the same input and compare
//! the full summary and decoded length across builds before comparing wall times.
use super::session::{analyze_file_core, WorkerConfig};
use crate::dsp::{
  channel_layouts::{roles_for_layout, ChannelSelection},
  speech::VadEngineKind,
};
use std::time::Instant;

#[test]
#[ignore = "requires PLVS_COST_FILE and PLVS_COST_LAYOUT plus the FFmpeg sidecars"]
fn file_analysis_cost() {
  let path = std::env::var("PLVS_COST_FILE").unwrap();
  let layout = std::env::var("PLVS_COST_LAYOUT").unwrap();
  let roles = roles_for_layout(&layout).unwrap();
  for (mode, engine) in [
    ("off", None),
    ("firered", Some(VadEngineKind::FireRed)),
    ("silero", Some(VadEngineKind::Silero)),
  ] {
    let config = WorkerConfig {
      requests: Default::default(),
      channel_selection: Some(ChannelSelection::from_roles(roles.to_vec()).unwrap()),
      dialogue_gating: engine.is_some(),
      dialogue_vad_engine: engine.unwrap_or_default(),
      fixed_fixture_cadence: false,
    };
    let mut checkpoints = 0;
    let start = Instant::now();
    let (frames, summary) = analyze_file_core(
      &path,
      None,
      &config,
      |_| {
        checkpoints += 1;
        Ok(())
      },
      |_| {},
      || false,
    )
    .unwrap()
    .unwrap();
    let elapsed_us = start.elapsed().as_micros();
    assert_eq!(summary.channels as usize, roles.len());
    assert!(frames > 0 && checkpoints > 0 && summary.integrated_lufs.is_finite());
    assert!(summary.dialogue_detection_error.is_none());
    println!(
      "file_cost {}",
      serde_json::json!({
        "mode":mode,"frames":frames,"checkpoints":checkpoints,"elapsedUs":elapsed_us,"summary":summary
      })
    );
  }
}

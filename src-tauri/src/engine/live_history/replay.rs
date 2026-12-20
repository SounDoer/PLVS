//! Exercise the actual writer and both binary page encoders without an app or device.
//! scripts/live-session-replay.mjs decodes the same pages with the frontend.
use super::*;
use crate::engine::MeterPipeline;
use crate::ipc::types::VectorscopeVisualEntry;
use std::path::Path;

fn fixture() -> Writer {
  let file = Blocks::new();
  Writer {
    availability: Arc::default(),
    reader: Arc::new(file.file.try_clone().unwrap()),
    file,
    grid: vec![100., 200.],
    app: Arc::new(Mutex::new(Notice {
      app: None,
      status: Status::Ready,
    })),
    cache: std::env::temp_dir(),
    next_space_check: Instant::now() + std::time::Duration::from_secs(3600),
    status: Status::Ready,
    constrained: false,
    retention: Arc::new(Mutex::new(Retention { window_ms: 60000 })),
    subscribers: Arc::default(),
    views: Arc::new(Mutex::new(new_views())),
    lost: 0,
    count: 0,
  }
}

fn export(name: &str, bytes: Vec<u8>) {
  if let Some(dir) = std::env::var_os("PLVS_SESSION_TRACE") {
    use std::io::Write;
    File::create_new(Path::new(&dir).join(name))
      .unwrap()
      .write_all(&bytes)
      .unwrap();
  }
}

#[test]
fn production_reader_replay() {
  let mut writer = fixture();
  let mut pipeline = MeterPipeline::new(48000, 2);
  let mut frame = pipeline
    .push_pcm_f32_with_requests(
      &vec![0.; 9600],
      &Default::default(),
      None,
      false,
      Default::default(),
    )
    .unwrap();
  frame.auto_channel_roles = Some(vec!["L".to_owned(), "R".to_owned()]);
  frame.waveform_blocks.clear();
  frame.loudness_hist_tick = None;
  let mut clock = SessionClock::default();
  let mut cursor = Cursor::default();
  for seq in 1..=160 {
    cursor.sequence = seq;
    if seq == 103 {
      writer.gap(seq, seq);
      continue;
    }
    if seq == 81 {
      clock.resume();
    }
    // Tie across the first reader's handover, then restart the device clock.
    frame.timestamp_ms = if seq == 65 {
      63 * 40
    } else {
      ((seq - 1) % 80) * 40
    };
    let offset = clock.advance(frame.timestamp_ms, &[]);
    let level = if seq == 75 { -1. } else { -32. };
    frame.peak_db = vec![level, -48.];
    let tick = frame.visual_hist_tick.as_mut().unwrap();
    tick.timestamp_ms = frame.timestamp_ms;
    tick.spectrum_by_key = HashMap::from([(
      "lr".into(),
      SpectrumVisualEntry {
        smooth_db: vec![level as f32, -40.],
        smooth_db_b: vec![-60., -64.],
      },
    )]);
    let pair = if seq <= 80 { "0:1" } else { "1:0" };
    tick.vectorscope_by_key = HashMap::from([(
      pair.into(),
      VectorscopeVisualEntry {
        pairs: vec![seq as f32, -0.25],
        ..Default::default()
      },
    )]);
    assert!(writer.append(cursor, &Observation::capture(&frame, offset)));
    if seq == 64 {
      let views = writer.views.lock().unwrap();
      let cut = views.live.as_ref().unwrap();
      let (rows, more) = cut.timeline.page(&cut.file, 0, 10000, 0).unwrap();
      assert_eq!(rows.len(), 64);
      export("early", encode_range(&rows, views.generation, cut, more));
    }
  }
  assert_eq!(writer.lost, 1);
  let (cut, epoch) = {
    let views = writer.views.lock().unwrap();
    (views.live.clone().unwrap(), views.generation)
  };
  for (name, after) in [("late", 0), ("catchup", 64)] {
    let (rows, more) = cut.timeline.page(&cut.file, 0, 10000, after).unwrap();
    assert_eq!(rows.len() as u64, 159 - after);
    assert!(!more);
    export(name, encode_range(&rows, epoch, &cut, more));
  }
  export(
    "spectrum",
    encode_page(
      &cut,
      5600,
      None,
      &HashMap::new(),
      &HashSet::from(["lr".to_owned()]),
    )
    .unwrap(),
  );
  writer.gap(161, 163);
  let trailing = writer.views.lock().unwrap().live.clone().unwrap();
  assert_eq!(cut.timeline.processed_sequence, 160);
  assert_eq!(trailing.timeline.processed_sequence, 163);
  export("trailing", encode_range(&[], epoch, &trailing, false));
  writer.reset(1);
  let views = writer.views.lock().unwrap();
  assert_ne!(views.generation, epoch);
  assert!(views.live.is_none());
  // A delayed completion can still own a valid old cut after Clear.
  assert_eq!(cut.sequence, 160);
}

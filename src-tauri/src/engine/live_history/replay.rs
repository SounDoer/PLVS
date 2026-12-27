//! Exercise the actual writer and both binary page encoders without an app or device.
//! scripts/live-session-replay.mjs decodes the same pages with the frontend.
use super::*;
use crate::engine::live_session::{delivery::Delivery, Boundary};
use crate::engine::{live_session::LiveSession, MeterPipeline};
use crate::ipc::types::VectorscopeVisualEntry;
use std::path::Path;
use std::sync::mpsc::{channel, Receiver};
use tauri::ipc::InvokeResponseBody;

fn fixture() -> Writer {
  let file = Blocks::new();
  Writer {
    sample_rate: 48000,
    availability: Arc::default(),
    reader: Arc::new(file.file.try_clone().unwrap()),
    archive_pin: Arc::default(),
    retiring: None,
    file,
    grid: vec![100., 200.],
    app: Arc::new(Mutex::new(Notice {
      generation: 0,
      detach_after: None,
      app: None,
      status: Status::Ready,
    })),
    cache: std::env::temp_dir(),
    next_space_check: Instant::now() + std::time::Duration::from_secs(3600),
    status: Status::Ready,
    constrained: false,
    retention: Arc::new(Mutex::new(Retention {
      configured: true,
      window_ms: 60000,
    })),
    subscribers: Arc::default(),
    views: Arc::new(Mutex::new(new_views())),
    lost: 0,
    count: 0,
  }
}

#[cfg(all(windows, feature = "dev-identity"))]
#[test]
fn dev_history_breakdown_tracks_the_real_writer() {
  use crate::ipc::types::{StereoMapVisualEntry, WaveformBlockBatch};
  let mut writer = fixture();
  let mut frame = MeterPipeline::new(48000, 2)
    .push_pcm_f32_with_requests(
      &[0.1; 9600],
      &Default::default(),
      None,
      false,
      Default::default(),
    )
    .unwrap();
  frame.waveform_blocks = vec![WaveformBlockBatch {
    start_ms: 0.,
    block_ms: 40.,
    channels: 2,
    pairs: vec![-0.1, 0.1, -0.2, 0.2],
  }];
  let visual = frame.visual_hist_tick.as_mut().unwrap();
  visual.stereo_map_by_key.insert(
    "pair".into(),
    StereoMapVisualEntry {
      pl: vec![0.; 2],
      pr: vec![0.; 2],
      c: vec![0.; 2],
    },
  );
  visual.vectorscope_by_key.insert(
    "pair".into(),
    VectorscopeVisualEntry {
      pairs: vec![0.; 2],
      ..Default::default()
    },
  );
  visual.spectrum_by_key.insert(
    "pair".into(),
    SpectrumVisualEntry {
      smooth_db: vec![-10.; 2],
      smooth_db_b: vec![],
    },
  );
  let counters = || serde_json::to_value(crate::engine::history_writes::snapshot()).unwrap();
  let before = counters();
  let mut timeline = 0;
  for sequence in 1..=64 {
    let row = Observation::capture(&frame, sequence * 40);
    let encoded = row.encode();
    assert_eq!(encoded.layout.stereo, 16);
    timeline += encoded.bytes.len() as u64;
    assert!(writer.append(
      Cursor {
        generation: 0,
        sequence
      },
      &row
    ));
  }
  let after = counters();
  let delta = |key: &str| after[key].as_u64().unwrap() - before[key].as_u64().unwrap();
  // Concurrent tests can only increase the process-wide counters.
  for (key, expected) in [
    ("waveformBytes", 64 * 16),
    ("stereoMapBytes", 64 * 16),
    ("vectorscopeBytes", 64 * 8),
    ("otherBytes", timeline - 64 * 40),
    ("spectrumBytes", 64 * 5),
    ("timelineBytes", timeline),
  ] {
    assert!(delta(key) >= expected, "{key}");
  }
  assert_eq!(
    delta("timelineBytes"),
    delta("waveformBytes")
      + delta("stereoMapBytes")
      + delta("vectorscopeBytes")
      + delta("otherBytes")
  );
}

#[test]
fn clear_releases_the_archive_after_the_last_read_and_restarts_at_zero() {
  use crate::engine::history_file::{read_at, write_at};
  let cache = tempfile::tempdir().unwrap();
  let mut writer = fixture();
  writer.cache = cache.path().to_owned();
  (writer.file, writer.reader) = open_archive(&writer.cache).unwrap();
  let old = writer.file.seal(&[1; 8192], write_at).unwrap();
  let files = || {
    cache
      .path()
      .join("live-history")
      .read_dir()
      .unwrap()
      .count()
  };
  let baseline = files();
  let cut = writer.published(&mut writer.views.lock().unwrap()).clone();
  let reader = Arc::downgrade(&cut.file);
  let session = Session::new(writer.cache.clone());
  *session.views.lock().unwrap() = writer.views.clone();
  assert_eq!(session.file_bytes(), Some(8192));
  {
    let _busy = writer.views.lock().unwrap();
    assert_eq!(session.file_bytes(), None);
  }
  writer.reset(2);
  assert_eq!(session.file_bytes(), None);
  assert!(writer.views.lock().unwrap().live.is_none());
  assert_eq!(writer.file.end, 0);
  assert_eq!(writer.reader.metadata().unwrap().len(), 0);
  let new = writer.file.seal(&[2; 4096], write_at).unwrap();
  assert_eq!(read_at(&cut.file, &old).unwrap(), [1; 8192]);
  drop(cut);
  assert!(reader.upgrade().is_none());
  assert_eq!(files(), baseline);
  assert_eq!(read_at(&writer.reader, &new).unwrap(), [2; 4096]);
  writer.reset(3);
  assert_eq!(writer.reader.metadata().unwrap().len(), 0);
  assert_eq!(files(), baseline);
  drop(writer);
  assert_eq!(files(), 0);
}

#[test]
fn clear_with_unavailable_cache_only_truncates_after_readers_leave() {
  use crate::engine::history_file::{read_at, write_at};
  let invalid = tempfile::NamedTempFile::new().unwrap();
  let mut writer = fixture();
  writer.cache = invalid.path().to_owned();
  let old = writer.file.seal(&[1; 8192], write_at).unwrap();
  let cut = writer.published(&mut writer.views.lock().unwrap()).clone();
  let reader = writer.reader.clone();
  let (mut input, worker) = history_handoff::start(2, 1024, writer);
  input.clear();
  input
    .flush()
    .recv_timeout(std::time::Duration::from_secs(3))
    .unwrap();
  assert_eq!(read_at(&cut.file, &old).unwrap(), [1; 8192]);
  drop(cut);
  let deadline = Instant::now() + std::time::Duration::from_secs(3);
  while reader.metadata().unwrap().len() != 0 {
    assert!(
      Instant::now() < deadline,
      "idle writer did not release the retired archive"
    );
    std::thread::sleep(std::time::Duration::from_millis(10));
  }
  drop(input);
  let mut writer = worker.join().unwrap();
  assert_eq!(writer.file.end, 0);
  let new = writer.file.seal(&[2; 4096], write_at).unwrap();
  assert!(!writer.maintenance_pending());
  assert_eq!(read_at(&writer.reader, &new).unwrap(), [2; 4096]);
}

#[test]
fn repeated_clear_waits_for_old_reads_but_not_new_gap_cuts() {
  use crate::engine::history_file::{read_at, write_at};
  let invalid = tempfile::NamedTempFile::new().unwrap();
  let mut writer = fixture();
  writer.cache = invalid.path().to_owned();
  let old = writer.file.seal(&[1; 8192], write_at).unwrap();
  let cut = writer.published(&mut writer.views.lock().unwrap()).clone();
  writer.reset(2);
  writer.reset(3);
  writer.gap(1, 1);
  let frame = MeterPipeline::new(48000, 2)
    .push_pcm_f32_with_requests(
      &[0.1; 9600],
      &Default::default(),
      None,
      false,
      Default::default(),
    )
    .unwrap();
  let row = Observation::capture(&frame, 0);
  let at = Cursor {
    generation: 3,
    sequence: 2,
  };
  assert!(!writer.append(at, &row));
  assert_eq!(read_at(&cut.file, &old).unwrap(), [1; 8192]);
  drop(cut);
  assert!(writer.append(at, &row));
  assert_eq!(
    writer.views.lock().unwrap().live.as_ref().unwrap().sequence,
    2
  );
  assert!(!writer.maintenance_pending());
}

#[test]
fn stop_keeps_retirement_pending_until_the_last_queued_clear_is_visible() {
  let mut writer = fixture();
  let generation = writer.views.lock().unwrap().generation;
  writer.app.lock().unwrap().suspend(generation + 2);
  writer.reset(generation + 1);
  assert_eq!(
    writer.app.lock().unwrap().detach_after,
    Some(generation + 2)
  );
  writer.reset(generation + 2);
  assert_eq!(writer.views.lock().unwrap().generation, generation + 2);
  assert_eq!(writer.app.lock().unwrap().detach_after, None);
}

#[test]
fn stopped_history_uses_the_producer_even_before_a_publication() {
  let writer = fixture();
  let availability = writer.availability.clone();
  let app = writer.app.clone();
  let generation = writer.views.lock().unwrap().generation;
  let (input, worker) = history_handoff::start(2, 1024, writer);
  let mut capture = Capture {
    stop: Default::default(),
    generation,
    input,
    availability,
    app,
    recording: Arc::new(true.into()),
  };
  capture.clear();
  let expected = capture.generation;
  assert_ne!(generation, expected);
  let mut carry = MeterPipeline::new(44100, 2).into_live_session_carry(44100);
  assert!(carry.stopped_history().is_none());
  let session = Session::new(std::env::temp_dir());
  capture.stop = session.stop.clone();
  carry.history = Some(capture.suspend(44100));
  let reload = session.reload_history().unwrap();
  assert_eq!(reload["generation"], expected);
  assert_eq!(reload["sampleRate"], 44100);
  assert_eq!(
    serde_json::to_value(carry.stopped_history()).unwrap(),
    serde_json::json!({"generation":expected,"sampleRate":44100})
  );
  drop(carry);
  worker.join().unwrap();
  let tail = session.stop.lock().unwrap().clone().unwrap();
  tail.wait().unwrap();
  tail.wait().unwrap();
  assert_eq!(session.reload_history().unwrap(), reload);
  *session.views.lock().unwrap() = Arc::new(Mutex::new(new_views()));
  assert!(session.reload_history().unwrap()["sampleRate"].is_null());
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

// All three readers use production registration, delivery and credit.
struct Probe {
  reader_id: u64,
  wire: Receiver<Vec<u8>>,
}

impl Probe {
  fn attach(
    session: &LiveSession,
    history: &Session,
    desktop: bool,
    requests: Option<crate::ipc::types::AnalysisRequests>,
  ) -> Self {
    let (sender, wire) = channel();
    let state = session
      .attach_reader(
        "probe",
        history,
        requests,
        desktop.then(|| (10, Arc::default())),
        move |body| {
          if let InvokeResponseBody::Raw(bytes) = body {
            sender.send(bytes).map_err(|e| e.to_string())?;
          }
          Ok(())
        },
      )
      .unwrap();
    Self {
      reader_id: state.reader_id,
      wire,
    }
  }

  fn ack(&self, session: &LiveSession, seq: u64) {
    session
      .readers
      .ack("probe", self.reader_id, 10, seq, None)
      .unwrap();
  }

  fn finish(self, session: &LiveSession) {
    session.readers.detach("probe", self.reader_id);
    assert!(self.wire.try_recv().is_err());
  }
}

#[test]
fn reloading_desktop_retires_old_credit_replays_grid_and_keeps_the_stream() {
  let session = LiveSession::default();
  let history = Session::new(std::env::temp_dir());
  let boundary = session.control.lock().unwrap().open(10, false);
  let old = Probe::attach(&session, &history, true, None);
  let mut delivery = Delivery::new(session.requests.clone());
  let mut frame = MeterPipeline::new(48000, 2)
    .push_pcm_f32_with_requests(
      &[0.1; 9600],
      &Default::default(),
      None,
      false,
      Default::default(),
    )
    .unwrap();
  frame.band_grid_centers_hz = vec![100., 200.];
  let publish = |delivery: &mut Delivery, f, at| {
    let plan = session.requests.lock().unwrap().plan.clone();
    delivery.publish(f, Default::default(), at, &plan)
  };
  assert_eq!(publish(&mut delivery, frame.clone(), boundary), Some(true));
  old
    .wire
    .recv_timeout(std::time::Duration::from_secs(2))
    .unwrap();
  assert!(session
    .attach_reader("probe", &history, None, Some((9, Arc::default())), |_| Ok(
      ()
    ))
    .is_err());
  let committed = session
    .control
    .lock()
    .unwrap()
    .reset(
      10,
      1,
      crate::audio::capture::MeterResetKind::History,
      1,
      |_| Ok(0),
    )
    .unwrap();
  let new = Probe::attach(&session, &history, true, None);
  assert_ne!(old.reader_id, new.reader_id);
  assert!(session
    .readers
    .ack("probe", old.reader_id, 10, 1, None)
    .is_err());
  assert_eq!(delivery.desktop_messages(10), 0);
  frame.band_grid_centers_hz.clear();
  assert_eq!(publish(&mut delivery, frame, committed), Some(true));
  let bytes = new
    .wire
    .recv_timeout(std::time::Duration::from_secs(2))
    .unwrap();
  let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
  let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + len]).unwrap();
  assert_eq!(meta["seq"], 1);
  assert_eq!(meta["liveBoundary"]["afterMessages"], 0);
  assert!(!meta["bandGridCentersHz"].is_null());
  assert_eq!(session.readers.desktop_inflight(), 1);
  new.ack(&session, 1);
  assert_eq!(session.readers.desktop_inflight(), 0);
  old.finish(&session);
  new.finish(&session);
}

struct Trio {
  session: LiveSession,
  boundary: Boundary,
  delivery: Delivery,
  readers: [Probe; 3],
  stalled: usize,
}

impl Trio {
  fn new(stalled: usize, frame: &AudioFramePayload, history: &Session) -> Self {
    let session = LiveSession::default();
    let boundary = session.control.lock().unwrap().open(10, false);
    let delivery = Delivery::new(session.requests.clone());
    let readers = std::array::from_fn(|i| Probe::attach(&session, history, i == 0, None));
    let mut trio = Self {
      session,
      boundary,
      delivery,
      readers,
      stalled,
    };
    for _ in 0..56 {
      trio.offer(
        frame,
        Progress {
          sequence: Some(0),
          ..Default::default()
        },
      );
    }
    trio
  }

  fn offer(&mut self, frame: &AudioFramePayload, progress: Progress) {
    let number = progress.sequence.unwrap();
    let plan = self.session.requests.lock().unwrap().plan.clone();
    let accepted = self
      .delivery
      .publish(frame.clone(), progress, self.boundary, &plan);
    let skipped = (65..=80).contains(&number);
    assert_eq!(accepted, Some(self.stalled != 0 || !skipped));
    let mut reference = None;
    for (i, probe) in self.readers.iter().enumerate() {
      if i == self.stalled && skipped {
        assert!(probe.wire.try_recv().is_err());
        if number == 80 {
          probe.ack(&self.session, 120);
        }
        continue;
      }
      let bytes = probe
        .wire
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
      let length = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
      let header: serde_json::Value = serde_json::from_slice(&bytes[4..4 + length]).unwrap();
      assert_eq!(header["historySequence"], number);
      assert_eq!(header["precisionLimited"], frame.precision_limited);
      let values = [
        "timestampMs",
        "integrated",
        "peakDb",
        "samplePeakMaxByChannel",
        "truePeakMaxByChannel",
        "liveBoundary",
      ]
      .map(|key| header[key].clone());
      assert_eq!(reference.get_or_insert_with(|| values.clone()), &values);
      assert_eq!(
        header["historySkipped"].as_bool().unwrap_or(false),
        number == 103
      );
      let seq = header["seq"].as_u64().unwrap();
      if i != self.stalled || number > 80 {
        probe.ack(&self.session, seq);
      }
      if number == 75 && self.stalled == 0 && i == 1 {
        export("healthy", bytes);
        continue;
      }
      if number == 81 && i == self.stalled {
        assert_eq!(seq, 121);
        export(["desktop", "observer", "third"][i], bytes);
      }
    }
  }

  fn finish(self) {
    drop(self.delivery);
    for probe in self.readers {
      probe.finish(&self.session);
    }
  }
}

#[test]
fn production_reader_replay() {
  let writer = fixture();
  let views = writer.views.clone();
  let availability = writer.availability.clone();
  let app = writer.app.clone();
  let (input, worker) = history_handoff::start(256, 2 * 1024 * 1024, writer);
  let mut capture = Capture {
    stop: Default::default(),
    generation: views.lock().unwrap().generation,
    input,
    availability,
    app,
    recording: Arc::new(true.into()),
  };
  let published = |sequence| {
    let deadline = Instant::now() + std::time::Duration::from_secs(5);
    loop {
      let guard = views.lock().unwrap();
      if let Some(cut) = &guard.live {
        if cut.sequence == sequence {
          return (cut.clone(), guard.generation);
        }
      }
      drop(guard);
      assert!(Instant::now() < deadline, "writer never reached {sequence}");
      std::thread::sleep(std::time::Duration::from_millis(1));
    }
  };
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
  let meter = frame.loudness_hist_tick.take().unwrap();
  let history = Session::new(std::env::temp_dir());
  *history.views.lock().unwrap() = views.clone();
  let mut trios = [0, 1, 2].map(|i| Trio::new(i, &frame, &history));
  let mut clock = SessionClock::default();
  for seq in 1..=160 {
    if seq == 81 {
      clock.resume();
    }
    // Tie across the first reader's handover, then restart the device clock.
    frame.timestamp_ms = if seq == 65 {
      63 * 40
    } else {
      ((seq - 1) % 80) * 40
    };
    // An impulse on the left alone must survive both catch-up and the
    // repair of a stalled reader, without moving the restarted clock.
    frame.waveform_blocks.clear();
    if matches!(seq, 75 | 90) {
      frame
        .waveform_blocks
        .push(crate::ipc::types::WaveformBlockBatch {
          start_ms: frame.timestamp_ms as f64 - 16.,
          block_ms: 256000. / 48000.,
          channels: 2,
          pairs: vec![0., 0., 0., 0., -0.125, 0.875, 0., 0., -0.25, 0.25, 0., 0.],
        });
    }
    let offset = clock.advance(frame.timestamp_ms, &frame.waveform_blocks);
    let level = if seq == 75 { -1. } else { -32. };
    frame.peak_db = vec![level, -48.];
    // A stalled reader misses the first flag and resumes with a different one.
    frame.precision_limited = match seq {
      75 => 1,
      81 => 2,
      _ => 0,
    };
    frame.loudness_hist_tick = matches!(seq, 75 | 81 | 90).then(|| {
      let mut row = meter.clone();
      row.timestamp_ms = frame.timestamp_ms;
      row.precision_limited = frame.precision_limited;
      row
    });
    let tick = frame.visual_hist_tick.as_mut().unwrap();
    tick.timestamp_ms = frame.timestamp_ms;
    tick.spectrum_by_key = HashMap::from([(
      "lr".into(),
      SpectrumVisualEntry {
        smooth_db: vec![level as f32, -40.],
        smooth_db_b: vec![-60., -64.],
      },
    )]);
    // Recovery must match the frontend's original Float32 history path.
    tick.stereo_map_by_key.insert(
      "pair".into(),
      crate::ipc::types::StereoMapVisualEntry {
        pl: vec![1., 1e-5],
        pr: vec![1., 0.],
        c: vec![((seq % 9) as f32 - 4.) / 4., 0.],
      },
    );
    let pair = if seq <= 80 { "0:1" } else { "1:0" };
    tick.vectorscope_by_key = HashMap::from([(
      pair.into(),
      VectorscopeVisualEntry {
        pairs: vec![seq as f32, -0.25],
        ..Default::default()
      },
    )]);
    if seq == 103 {
      // The actual history queue rejects an oversized row. Both displays still see it.
      tick
        .vectorscope_by_key
        .get_mut(pair)
        .unwrap()
        .pairs
        .resize(550_000, 0.);
    }
    let progress = capture.offer(&frame, offset);
    assert_eq!(progress.skipped, seq == 103);
    for trio in &mut trios {
      trio.offer(&frame, progress);
    }
    if seq == 64 {
      let (cut, epoch) = published(seq);
      let (rows, more) = cut.timeline.page(&cut.file, 0, 10000, 0).unwrap();
      assert_eq!(rows.len(), 64);
      let mut v = views.lock().unwrap();
      let stamp = v.snapshot().stamp;
      v.select(stamp, Some(160.), 60_000).unwrap();
      export("early", encode_range(&rows, epoch, &cut, more));
    }
  }
  for trio in trios {
    trio.finish();
  }
  let (cut, epoch) = published(160);
  let frozen = {
    let mut v = views.lock().unwrap();
    let state = v.snapshot();
    let token = state.position.unwrap().token;
    let pinned = v.selected(token).unwrap();
    assert_eq!(pinned.sequence, 64);
    let moved = v.select(state.stamp, Some(80.), 60_000).unwrap();
    assert_eq!(moved.position.unwrap().token, token);
    v.select(moved.stamp, None, 60_000).unwrap();
    assert!(v.selected(token).is_err());
    pinned
  };
  let interval = Some((0, 10000));
  assert_eq!(
    recovery::page(&frozen, epoch, 0, 65, interval, &HashSet::new()).unwrap(),
    recovery::page(&cut, epoch, 0, 65, interval, &HashSet::new()).unwrap()
  );
  export(
    "gap",
    recovery::page(&cut, epoch, 64, 81, None, &HashSet::from(["lr".to_owned()])).unwrap(),
  );
  export(
    "rejected",
    recovery::page(&cut, epoch, 102, 105, None, &HashSet::new()).unwrap(),
  );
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
  for _ in 161..=163 {
    assert!(!capture.input.offer(3 * 1024 * 1024, || unreachable!()));
  }
  drop(capture);
  let mut writer = worker.join().unwrap();
  assert_eq!(writer.lost, 4);
  let trailing = writer.views.lock().unwrap().live.clone().unwrap();
  assert_eq!(cut.timeline.processed_sequence, 160);
  assert_eq!(trailing.timeline.processed_sequence, 163);
  export("trailing", encode_range(&[], epoch, &trailing, false));
  writer.reset(epoch + 1);
  assert_eq!(writer.app.lock().unwrap().generation, epoch + 1);
  let views = writer.views.lock().unwrap();
  assert_ne!(views.generation, epoch);
  assert!(views.live.is_none());
  // A delayed completion can still own a valid old cut after Clear.
  assert_eq!(cut.sequence, 160);
}

// Run one case per process to measure CPU and resident memory independently.
// A synthetic 48 kHz signal drives real DSP, delivery and a rolling disk archive.
#[test]
#[ignore = "manual multi-reader cost and retention comparison"]
fn reader_cost() {
  use crate::ipc::types::{AnalysisRequests, VectorscopeAnalysisRequest};
  use std::time::Duration;
  let mode = std::env::var("PLVS_READER_CASE").unwrap_or_else(|_| "single".into());
  assert!(matches!(
    mode.as_str(),
    "single" | "same" | "different" | "stalled"
  ));
  let request = |x: u16| {
    let y = 1 - x;
    AnalysisRequests {
      vectorscope: vec![VectorscopeAnalysisRequest {
        x,
        y,
        key: format!("vectorscope:pair:{x}:{y}"),
      }],
      ..Default::default()
    }
  };
  let session = LiveSession::default();
  session
    .requests
    .lock()
    .unwrap()
    .desktop(request(0))
    .unwrap();
  let boundary = session.control.lock().unwrap().open(10, false);
  let mut delivery = Delivery::new(session.requests.clone());
  let mut writer = fixture();
  writer.grid = crate::dsp::spectrum_band_centers(48000.);
  let views = writer.views.clone();
  let history = Session::new(std::env::temp_dir());
  *history.views.lock().unwrap() = views.clone();
  let mut probes = vec![Probe::attach(&session, &history, true, None)];
  if mode != "single" {
    probes.push(Probe::attach(
      &session,
      &history,
      false,
      Some(request(u16::from(mode == "different"))),
    ));
    probes.push(Probe::attach(&session, &history, false, None));
  }
  let plan = session.requests.lock().unwrap().plan.clone();
  assert_eq!(
    plan.union.vectorscope.len(),
    if mode == "different" { 2 } else { 1 }
  );
  let availability = writer.availability.clone();
  let app = writer.app.clone();
  let (input, worker) = history_handoff::start(256, 16 * 1024 * 1024, writer);
  let mut capture = Capture {
    stop: Default::default(),
    generation: views.lock().unwrap().generation,
    input,
    availability,
    app,
    recording: Arc::new(true.into()),
  };
  let mut pipeline = MeterPipeline::new(48000, 2);
  let pcm: Vec<f32> = (0..1920)
    .flat_map(|i| [(i as f32 * 0.13).sin() * 0.2, (i as f32 * 0.07).cos() * 0.1])
    .collect();
  let mut wire_bytes = [0usize; 3];
  let mut frames = [0u64; 3];
  let mut sizes = Vec::new();
  let mut token = None;
  let start = Instant::now();
  for seq in 1..=6000 {
    pipeline.expire_frame_throttle();
    let mut frame = pipeline
      .push_pcm_arrived_at(
        &pcm,
        &plan.union,
        None,
        false,
        Default::default(),
        start + Duration::from_millis(seq * 40),
      )
      .unwrap();
    // Live frame emission uses wall time. Replay at fixed PCM boundaries.
    frame.timestamp_ms = seq * 40;
    frame.visual_hist_tick.as_mut().unwrap().timestamp_ms = seq * 40;
    let progress = capture.offer(&frame, 0);
    assert!(!progress.skipped);
    assert_eq!(
      delivery.publish(frame, progress, boundary, &plan),
      Some(true)
    );
    for (i, probe) in probes.iter().enumerate() {
      if i == 1 && mode == "stalled" && seq > 120 {
        continue;
      }
      let bytes = probe.wire.recv_timeout(Duration::from_secs(3)).unwrap();
      wire_bytes[i] += bytes.len();
      frames[i] += 1;
      if i != 1 || mode != "stalled" {
        probe.ack(&session, seq);
      }
    }
    if seq % 1500 == 0 {
      capture
        .input
        .flush()
        .recv_timeout(Duration::from_secs(3))
        .unwrap();
      let mut state = views.lock().unwrap();
      let live = state.live.as_ref().unwrap();
      assert_eq!(live.sequence, seq);
      sizes.push(live.file.metadata().unwrap().len());
      let stamp = state.snapshot().stamp;
      let selected = state
        .select(stamp, Some(1000.), 60_000)
        .unwrap()
        .position
        .unwrap();
      assert_eq!(*token.get_or_insert(selected.token), selected.token);
      let cut = state.selected(selected.token).unwrap();
      assert_eq!(cut.sequence, 1500);
      let mut after = 0;
      loop {
        let (page, more) = cut.timeline.page(&cut.file, 0, 60000, after).unwrap();
        for (sequence, _) in page {
          after += 1;
          assert_eq!(sequence, after);
        }
        if !more {
          break;
        }
      }
      assert_eq!(after, 1500);
      if seq == 6000 {
        let mut seeks = Vec::new();
        for i in 0..100 {
          let target = 40 + (i * 3571) % 59000;
          let now = Instant::now();
          let (page, _) = cut
            .timeline
            .page(&cut.file, target, target + 960, 0)
            .unwrap();
          assert!(!page.is_empty());
          seeks.push(now.elapsed().as_micros());
        }
        seeks.sort_unstable();
        println!(
          "timeline_page_us p50={} p95={} max={}",
          seeks[49], seeks[94], seeks[99]
        );
      }
    }
  }
  drop(capture);
  worker.join().unwrap();
  drop(delivery);
  for (i, probe) in probes.into_iter().enumerate() {
    probe.finish(&session);
    assert_eq!(
      frames[i],
      if i == 1 && mode == "stalled" {
        120
      } else {
        6000
      }
    );
  }
  println!(
    "mode={mode} keys={} frames={frames:?} wire={wire_bytes:?} file={sizes:?}",
    plan.union.vectorscope.len()
  );
}

#[test]
fn archive_and_peak_survive_no_readers_and_late_join_in_snapshot() {
  use crate::ipc::types::AnalysisRequests;
  use std::time::Duration;
  let session = LiveSession::default();
  let history = Session::new(std::env::temp_dir());
  let writer = fixture();
  let views = writer.views.clone();
  *history.views.lock().unwrap() = views.clone();
  let availability = writer.availability.clone();
  let app = writer.app.clone();
  let (input, worker) = history_handoff::start(64, 2 * 1024 * 1024, writer);
  let mut capture = Capture {
    stop: Default::default(),
    generation: views.lock().unwrap().generation,
    input,
    availability,
    app,
    recording: Arc::new(true.into()),
  };
  session
    .requests
    .lock()
    .unwrap()
    .desktop(AnalysisRequests {
      spectral_waveform: true,
      ..Default::default()
    })
    .unwrap();
  let boundary = session
    .control
    .lock()
    .unwrap()
    .open_input(10, false, 48000, 2, None, false);
  let mut delivery = Delivery::new(session.requests.clone());
  let mut pipeline = MeterPipeline::new(48000, 2);
  let mut clock = SessionClock::default();
  let mut publish = |n: u64| {
    let plan = session.requests.lock().unwrap().plan.clone();
    assert!(plan.union.spectral_waveform);
    pipeline.expire_frame_throttle();
    let mut f = pipeline
      .push_pcm_f32_with_requests(
        &[if n == 3 { 0.75 } else { 0.125 }; 3840],
        &plan.union,
        None,
        false,
        Default::default(),
      )
      .unwrap();
    f.timestamp_ms = n * 40;
    f.visual_hist_tick.as_mut().unwrap().timestamp_ms = f.timestamp_ms;
    let offset = clock.advance(f.timestamp_ms, &f.waveform_blocks);
    let progress = capture.offer(&f, offset);
    assert_eq!(progress.sequence, Some(n));
    assert!(!progress.skipped);
    assert_eq!(delivery.publish(f, progress, boundary, &plan), None);
    capture
      .input
      .flush()
      .recv_timeout(Duration::from_secs(2))
      .unwrap();
  };
  let early = Probe::attach(&session, &history, false, None);
  publish(1);
  early.wire.recv_timeout(Duration::from_secs(2)).unwrap();
  early.finish(&session);

  for n in 2..=5 {
    publish(n);
  }
  let frozen = {
    let mut v = views.lock().unwrap();
    let stamp = v.snapshot().stamp;
    v.select(stamp, Some(120.), 60_000).unwrap()
  };
  let (tx, rx) = channel();
  let join = session
    .attach_reader("late", &history, None, None, move |m| {
      tx.send(m).map_err(|e| e.to_string())
    })
    .unwrap();
  assert_eq!(join.history.snapshot, frozen);
  assert_eq!(
    serde_json::to_value(frozen).unwrap()["position"]["sequence"],
    5
  );
  publish(6);
  let InvokeResponseBody::Raw(bytes) = rx.recv_timeout(Duration::from_secs(2)).unwrap() else {
    panic!()
  };
  let length = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
  let header: serde_json::Value = serde_json::from_slice(&bytes[4..4 + length]).unwrap();
  assert_eq!(header["historySequence"], 6);
  assert_eq!(header["seq"], 1);
  let peak = header["samplePeakMaxByChannel"][0].as_f64().unwrap();
  assert!((peak - 20. * 0.75_f64.log10()).abs() < 1e-4, "{peak}");
  session.readers.detach("late", join.reader_id);
  assert_eq!(history.reader_position().unwrap().snapshot, frozen);
  assert_eq!(views.lock().unwrap().live.as_ref().unwrap().sequence, 6);
  drop(capture);
  worker.join().unwrap();
}

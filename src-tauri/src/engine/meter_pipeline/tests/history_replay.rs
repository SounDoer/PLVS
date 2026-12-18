//! Test-only reference model. File writes run synchronously in the replay driver.
//! Never call this driver from capture. scripts/live-history-replay.mjs supplies the JS oracle.
use super::*;
use crate::audio::cpal_backend::{frame_inflight_exceeds, MAX_FRAMES_INFLIGHT};
use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumVisualEntry};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::fs::File;
use std::io::{self, Write};

use crate::engine::history_blocks::{Blocks, Series, CAP};
mod clients;
mod worker;

const WINDOW: u64 = 60_000;

#[derive(Default)]
struct Session {
  offset: u64,
  last: Option<u64>,
  channels: usize,
  anchors: VecDeque<u64>,
  keys: BTreeMap<String, Series>,
}

impl Session {
  fn resume(&mut self) {
    self.offset = self
      .last
      .into_iter()
      .chain(self.anchors.back().copied())
      .max()
      .map_or(0, |t| t + 1);
  }

  fn ingest(&mut self, file: &mut Blocks, tick: &Tick) -> io::Result<()> {
    let time = tick.time + self.offset;
    if tick.anchor && self.anchors.back().is_none_or(|last| time >= *last) {
      self.anchors.push_back(time);
      if self.anchors.len() > CAP {
        self.anchors.pop_front();
      }
    }
    if self.last.is_some_and(|last| time < last) {
      return Ok(());
    }
    self.last = Some(time);
    if self.channels != tick.channels {
      self.channels = tick.channels;
      self.keys.clear();
    }
    for (key, entry) in &tick.rows {
      if entry.smooth_db.is_empty() || tick.grid.is_empty() {
        continue;
      }
      let series = self.keys.entry(key.clone()).or_default();
      series.append(file, time, &tick.grid, entry)?;
    }
    self.keys.retain(|key, series| {
      if tick.retained.contains(key) {
        series.unneeded = None;
      } else if time - *series.unneeded.get_or_insert(time) >= 3000 {
        return false;
      }
      time - series.times[series.times.len() - 1] <= WINDOW
    });
    Ok(())
  }

  fn snapshot(&self, file: &Blocks, targets: &[u64]) -> Value {
    let keys: BTreeMap<_, _> = self
      .keys
      .iter()
      .map(|(k, s)| (k, s.snapshot(file, targets)))
      .collect();
    json!({"anchors":self.anchors,"keys":keys,"targets":targets})
  }
}

#[derive(Clone, serde::Serialize)]
struct Tick {
  time: u64,
  channels: usize,
  anchor: bool,
  retained: Vec<String>,
  grid: Vec<f64>,
  rows: BTreeMap<String, SpectrumVisualEntry>,
}

fn small(time: u64) -> Tick {
  Tick {
    time,
    channels: 2,
    anchor: true,
    retained: vec!["a".into(), "b".into()],
    grid: vec![100., 200.],
    rows: BTreeMap::from([(
      "a".into(),
      SpectrumVisualEntry {
        smooth_db: vec![-0.125, -12.5],
        smooth_db_b: vec![-50., -10.],
      },
    )]),
  }
}

#[test]
fn live_history_reference_replay() {
  // Produce an optional trace in a private directory provided by the paired Node runner.
  let mut out: Box<dyn Write> = match std::env::var_os("PLVS_REPLAY_TRACE") {
    Some(path) => Box::new(io::BufWriter::new(File::create_new(path).unwrap())),
    None => Box::new(io::sink()),
  };
  let mut session = Session::default();
  let mut file = Blocks::new();
  macro_rules! tick {
    ($t:expr) => {{
      let row = $t;
      session.ingest(&mut file,&row).unwrap();
      writeln!(out,"{}",json!({"tick":row})).unwrap();
    }}
  }
  macro_rules! check {
    ($targets:expr) => {{
      writeln!(out, "{}", session.snapshot(&file, &$targets)).unwrap();
    }};
  }

  // Feed actual DSP output. Override the clock and force emission for deterministic replay.
  let mut pipeline = MeterPipeline::new(48_000, 2);
  let requests = AnalysisRequests {
    spatial_frequency: false,
    spectral_waveform: false,
    vectorscope: vec![],
    stereo_map: vec![],
    spectrum: vec![
      spectrum_request("a", SpectrumAnalysisChannel::Pair { x: 0, y: 1 }, "lr"),
      spectrum_request("b", SpectrumAnalysisChannel::Single { ch: 0 }, "combined"),
    ],
  };
  let (mut producer, writer) = worker::record(150, 8 * 1024 * 1024);
  let mut sent = 0;
  let mut acked = 0;
  let mut skipped = 0;
  let mut delivered = Session::default();
  let mut delivered_file = Blocks::new();
  for i in 0..150 {
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(100));
    pipeline.last_visual_emit = instant_ago(Duration::from_millis(100));
    let frame = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(1920, i * 1920),
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .unwrap();
    let tick = Tick {
      time: 40 * i,
      anchor: i % 5 == 0,
      channels: 2,
      retained: vec!["a".into(), "b".into()],
      grid: pipeline.band_grid.clone(),
      rows: frame
        .visual_hist_tick
        .unwrap()
        .spectrum_by_key
        .into_iter()
        .collect(),
    };
    if i == 140 {
      acked = sent;
    }
    assert!(producer.offer(tick.payload_bytes(), || tick.clone()));
    let send = !frame_inflight_exceeds(sent, acked, MAX_FRAMES_INFLIGHT);
    session.ingest(&mut file, &tick).unwrap();
    if send {
      delivered.ingest(&mut delivered_file, &tick).unwrap();
      sent += 1;
    } else {
      skipped += 1;
    }
    writeln!(out, "{}", json!({"tick":tick,"send":send})).unwrap();
  }
  assert_eq!((sent, skipped), (130, 20));
  for key in ["a", "b"] {
    assert_eq!(
      session.keys[key].times.len() - delivered.keys[key].times.len(),
      20
    );
    assert_eq!(session.keys[key].times.back(), Some(&5960));
  }
  let targets = [0, 4780, 4800, 5200, 5600, 5960];
  drop(producer);
  let recorded = writer.join().unwrap();
  assert!(recorded.gaps.is_empty());
  assert_eq!(
    recorded.session.snapshot(&recorded.file, &targets),
    session.snapshot(&file, &targets)
  );
  check!(targets);
  writeln!(
    out,
    "{}",
    json!({"delivered":delivered.snapshot(&delivered_file,&targets)})
  )
  .unwrap();

  session = Session::default();
  writeln!(out, "{}", json!({"clear":true})).unwrap();
  for i in 0..1040 {
    let mut row = small(i * 40);
    row.rows.get_mut("a").unwrap().smooth_db[1] = -((i % 71) as f32) * 0.125;
    tick!(row);
    if i == 1024 {
      check!([0, 20, 40919, 40960]);
    }
  }
  check!([0, 400, 40960, 41560]);
  session.resume();
  writeln!(out, "{}", json!({"resume":true})).unwrap();
  tick!(small(0));
  let mut duplicate = small(0);
  duplicate.rows.get_mut("a").unwrap().smooth_db[0] = -9.;
  tick!(duplicate);
  tick!(small(40));
  tick!(small(20));
  check!([41560, 41561, 41581, 41601]);
  let mut changed = small(80);
  changed.grid[1] = 250.;
  tick!(changed);
  check!([41641]);
  let mut missing = small(100);
  missing.rows.clear();
  tick!(missing);
  check!([41661]);
  for time in [200, 3199, 3200] {
    let mut row = small(time);
    row.rows.clear();
    row.retained.clear();
    tick!(row);
    check!([41561 + time]);
  }
  tick!(small(4000));
  let mut mono = small(4010);
  mono.channels = 1;
  mono.rows.clear();
  tick!(mono);
  check!([45571]);
  tick!(small(5000));
  for time in [65000, 65001] {
    let mut row = small(time);
    row.rows.clear();
    tick!(row);
    check!([41561 + time]);
  }
  assert!(session.keys.is_empty());
  out.flush().unwrap();
}

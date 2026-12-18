//! Opt-in desktop comparison. Keep the ordinary JS intake as an independent oracle.
//! A single ordered writer persists all observation families in the same private file.
use super::{
  history_blocks::{Blocks, Series},
  history_handoff::{self, Cursor, Producer, Sink},
  history_timeline::{Observation, SessionClock, Timeline},
};
use crate::ipc::types::{AudioFramePayload, SpectrumVisualEntry};
use std::{
  collections::{HashMap, HashSet},
  fs::File,
  sync::{Arc, Mutex},
  time::Instant,
};

type Rows = HashMap<String, SpectrumVisualEntry>;
type Index = HashMap<String, Series>;

#[derive(Clone)]
struct Cut {
  timeline: Timeline,
  file: Arc<File>,
  keys: Index,
  sequence: u64,
}

#[derive(Default)]
struct Views {
  live: Option<Arc<Cut>>,
  released: HashMap<String, u32>,
  frozen: HashMap<String, (u32, Arc<Cut>)>,
}

impl Views {
  fn freeze(&mut self, owner: &str, token: u32) -> Result<Arc<Cut>, String> {
    if self.released.get(owner).is_some_and(|&last| last >= token) {
      return Err("released history selection".into());
    }
    if let Some((id, cut)) = self.frozen.get(owner) {
      if *id == token {
        return Ok(cut.clone());
      }
      if *id > token {
        return Err("superseded history selection".into());
      }
    }
    let cut = self.live.clone().ok_or("no history")?;
    self.frozen.insert(owner.to_owned(), (token, cut.clone()));
    Ok(cut)
  }
  fn release(&mut self, owner: &str, token: u32) {
    let last = self.released.entry(owner.to_owned()).or_default();
    *last = (*last).max(token);
    if self.frozen.get(owner).is_some_and(|(id, _)| *id <= token) {
      self.frozen.remove(owner);
    }
  }
}

pub(crate) struct Probe {
  cache: std::path::PathBuf,
  views: Mutex<Arc<Mutex<Views>>>,
  retention: Arc<Mutex<Option<Retention>>>,
}

struct Retention {
  keys: HashSet<String>,
  grace_ms: u64,
  window_ms: u64,
}

// Retention belongs to the union of open panels, even if the current
// channel layout or Dock suppresses computation of some keys.
#[tauri::command]
pub(crate) fn history_probe_retention(
  probe: tauri::State<'_, Probe>,
  keys: HashSet<String>,
  grace_ms: u64,
  window_ms: u64,
) -> Result<(), String> {
  *probe.retention.lock().map_err(|_| "history unavailable")? = Some(Retention {
    keys,
    grace_ms,
    window_ms,
  });
  Ok(())
}

struct Writer {
  file: Blocks,
  reader: Arc<File>,
  grid: Vec<f64>,
  app: Arc<Mutex<Option<tauri::AppHandle>>>,
  cache: std::path::PathBuf,
  next_space_check: Instant,
  status: Status,
  retry: Option<Instant>,
  constrained: bool,
  retention: Arc<Mutex<Option<Retention>>>,
  views: Arc<Mutex<Views>>,
  capacity: Option<usize>,
  lost: u64,
  count: u64,
}

pub(crate) struct Capture {
  input: Producer<Observation>,
  clock: SessionClock,
  // A stopped session lives in AppState. Release the reverse reference
  // to the app on Stop so the carry cannot keep the runtime alive.
  app: Arc<Mutex<Option<tauri::AppHandle>>>,
}

impl Probe {
  pub(crate) fn new(cache: std::path::PathBuf) -> Self {
    Self {
      cache,
      views: Default::default(),
      retention: Default::default(),
    }
  }

  pub(crate) fn detach(&self, label: &str) {
    if let Ok(views) = self.views.lock() {
      if let Ok(mut state) = views.lock() {
        state.frozen.remove(label);
        state.released.remove(label);
      }
    }
  }

  pub(crate) fn start(&self, app: &tauri::AppHandle, sample_rate: u32) -> Option<Capture> {
    use tauri::Emitter;
    let result = self.open(app, sample_rate);
    let _ = app.emit(
      "live-history-status",
      if result.is_some() {
        Status::Ready
      } else {
        Status::Failed
      },
    );
    result
  }

  fn open(&self, app: &tauri::AppHandle, sample_rate: u32) -> Option<Capture> {
    let file = Blocks::create(&self.cache).ok()?;
    let reader = Arc::new(file.file.try_clone().ok()?);
    let views = Arc::new(Mutex::new(Views::default()));
    *self.views.lock().ok()? = views.clone();
    let events = Arc::new(Mutex::new(Some(app.clone())));
    let writer = Writer {
      file,
      reader,
      grid: crate::dsp::spectrum_band_centers(sample_rate as f64),
      app: events.clone(),
      status: Status::Ready,
      retry: None,
      constrained: false,
      cache: self.cache.clone(),
      next_space_check: Instant::now(),
      retention: self.retention.clone(),
      views,
      capacity: std::env::var("PLVS_HISTORY_ROWS")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|n| *n > 0),
      lost: 0,
      count: 0,
    };
    let (producer, _worker) = history_handoff::start(64, 2 * 1024 * 1024, writer);
    Some(Capture {
      input: producer,
      clock: SessionClock::default(),
      app: events,
    })
  }
}

impl Capture {
  pub(crate) fn suspend(self) -> Self {
    self.app.lock().unwrap_or_else(|e| e.into_inner()).take();
    self.input.flush();
    self
  }
  pub(crate) fn resume(mut self, app: &tauri::AppHandle) -> Self {
    *self.app.lock().unwrap_or_else(|e| e.into_inner()) = Some(app.clone());
    self.clock.resume();
    self
  }
  pub(crate) fn offer(&mut self, frame: &AudioFramePayload) -> u64 {
    let offset = self
      .clock
      .advance(frame.timestamp_ms, &frame.waveform_blocks);
    self.input.offer(Observation::bytes(frame), || {
      Observation::capture(frame, offset)
    });
    offset
  }
  pub(crate) fn clear(&mut self) {
    self.clock = SessionClock::default();
    self.input.clear();
  }
}

struct Measurement<'a> {
  sequence: u64,
  clock: u64,
  encoded: &'a [u8],
}

fn append_measurement(
  file: &mut Blocks,
  live: &mut Cut,
  measurement: &Measurement,
  grid: &[f64],
  time: u64,
  rows: &Rows,
  capacity: usize,
) -> std::io::Result<()> {
  let block = live.timeline.prepare(file, measurement.encoded)?;
  let index = &mut live.keys;
  let empty = Series::default();
  let mut staged = Vec::with_capacity(rows.len());
  for (key, row) in rows {
    if row.smooth_db.is_empty() {
      continue;
    }
    let prepared = index.get(key).unwrap_or(&empty).prepare(file, grid, row)?;
    staged.push((key, prepared));
  }
  live.timeline.commit(
    measurement.clock,
    measurement.sequence,
    measurement.encoded,
    block,
  );
  for (key, row) in staged {
    index
      .entry(key.clone())
      .or_default()
      .commit(time, grid, row, capacity);
  }
  Ok(())
}

#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
enum Status {
  Ready,
  Shortened,
  Paused,
  Failed,
}

impl Writer {
  fn notify(&mut self, status: Status) {
    use tauri::Emitter;
    if self.status != status {
      self.status = status;
      let app = self.app.lock().ok().and_then(|app| app.clone());
      if let Some(app) = app {
        let _ = app.emit("live-history-status", status);
      }
    }
  }
}

// Drop a common prefix only if the corresponding space is actually
// recyclable. Frozen readers can outlive the entire live window.
fn record(
  file: &mut Blocks,
  live: &mut Cut,
  grid: &[f64],
  time: u64,
  rows: &Rows,
  capacity: usize,
  measurement: &Measurement,
) -> Status {
  let mut status = Status::Ready;
  loop {
    match append_measurement(file, live, measurement, grid, time, rows, capacity) {
      Ok(()) => return status,
      Err(e) if e.kind() == std::io::ErrorKind::StorageFull => {
        let Some(through) = live
          .keys
          .values()
          .filter_map(|s| s.oldest_recyclable(file.requested))
          .chain(live.timeline.oldest_recyclable(file.requested))
          .min()
        else {
          return Status::Paused;
        };
        live.timeline.expire_before(through.saturating_add(1));
        for series in live.keys.values_mut() {
          series.trim(series.times.len() - series.times.partition_point(|&t| t <= through));
        }
        status = Status::Shortened;
      }
      Err(_) => return Status::Failed,
    }
  }
}

impl Sink<Observation> for Writer {
  fn reset(&mut self, _: u64) {
    self.retry = None;
    self.notify(Status::Ready);
    if let Ok(mut state) = self.views.lock() {
      *state = Views::default();
    }
  }
  fn append(&mut self, at: Cursor, observation: Observation) -> bool {
    let now = Instant::now();
    if self.retry.is_some_and(|at| now < at) {
      return false;
    }
    if now >= self.next_space_check {
      // Keep a reserve for the rest of the system. Reclaimed slots are
      // still usable without extending the file.
      let available = fs4::available_space(&self.cache).unwrap_or_default();
      let allowance = available.saturating_sub(256 * 1024 * 1024);
      self.constrained = allowance == 0;
      self.file.set_growth_limit(allowance);
      self.next_space_check = now + std::time::Duration::from_secs(1);
    }
    let encoded = observation.encode();
    let empty = Rows::new();
    let time = observation
      .visual
      .as_ref()
      .map_or(observation.time, |v| v.timestamp_ms);
    let rows = observation
      .visual
      .as_ref()
      .map_or(&empty, |v| &v.spectrum_by_key);
    let Ok(mut state) = self.views.lock() else {
      return false;
    };
    let published = state.live.get_or_insert_with(|| {
      Arc::new(Cut {
        timeline: Timeline::default(),
        file: self.reader.clone(),
        keys: Index::new(),
        sequence: 0,
      })
    });
    // Usually there is a single owner. Only the first append after a
    // freeze copies the live index. Sealed payloads remain shared.
    let live = Arc::make_mut(published);
    let Ok(guard) = self.retention.lock() else {
      return false;
    };
    let Some(policy) = guard.as_ref() else {
      return false;
    };
    let capacity = self
      .capacity
      .unwrap_or(usize::MAX)
      .min(policy.window_ms.div_ceil(40) as usize);
    if capacity == 0 {
      live.keys.clear();
      live.timeline = Timeline::default();
      live.sequence = at.sequence;
      drop(guard);
      drop(state);
      self.retry = None;
      self.notify(Status::Ready);
      return true;
    }
    live.keys.retain(|key, series| {
      series.keep(
        time,
        policy.keys.contains(key),
        policy.grace_ms,
        policy.window_ms,
      )
    });
    live
      .timeline
      .expire_before(observation.time.saturating_sub(policy.window_ms));
    let status = record(
      &mut self.file,
      live,
      &self.grid,
      time,
      rows,
      capacity,
      &Measurement {
        sequence: at.sequence,
        clock: observation.time,
        encoded: &encoded,
      },
    );
    drop(guard);
    live.sequence = at.sequence;
    drop(state);
    let accepted = matches!(status, Status::Ready | Status::Shortened);
    if accepted {
      self.count += 1;
      self.retry = None;
    } else {
      self.retry = Some(now + std::time::Duration::from_secs(1));
    }
    self.notify(
      if status == Status::Ready && self.constrained && self.status != Status::Ready {
        Status::Shortened
      } else {
        status
      },
    );
    accepted
  }
  fn gap(&mut self, first: u64, last: u64) {
    self.lost += last - first + 1;
  }
  fn flushed(&mut self) {
    eprintln!(
      "HISTORY_WRITER rows={} lost={} bytes={} keys={}",
      self.count,
      self.lost,
      self.reader.metadata().map_or(0, |m| m.len()),
      self
        .views
        .lock()
        .ok()
        .and_then(|v| v.live.as_ref().map(|c| c.keys.len()))
        .unwrap_or(0)
    );
  }
}

#[tauri::command]
pub(crate) async fn live_history_range(
  window: tauri::WebviewWindow,
  token: u32,
  start: u64,
  end: u64,
  after: u64,
) -> Result<tauri::ipc::Response, String> {
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  use tauri::Manager;
  let views = window
    .try_state::<Probe>()
    .ok_or("history unavailable")?
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let owner = window.label().to_owned();
  tauri::async_runtime::spawn_blocking(move || {
    let cut = views
      .lock()
      .map_err(|_| "history unavailable")?
      .freeze(&owner, token)?;
    let (rows, more) = cut
      .timeline
      .page(&cut.file, start, end, after)
      .map_err(|e| e.to_string())?;
    let mut wire = FrameWire::new();
    let frames = rows
      .iter()
      .map(|(sequence, data)| {
        serde_json::json!({
          "sequence": sequence,
          "bytes": wire.push(WireSection::U8(data)),
        })
      })
      .collect::<Vec<_>>();
    let meta = serde_json::json!({
      "wireVersion": FRAME_WIRE_VERSION,
      "sequence": cut.sequence,
      "frames": frames,
      "more": more,
    });
    Ok(tauri::ipc::Response::new(wire.encode(&meta.to_string())))
  })
  .await
  .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
struct Sample {
  key: String,
  time: u64,
  values: Vec<i16>,
  peak: Vec<i16>,
  bands: usize,
  from_file: bool,
}

#[tauri::command]
pub(crate) async fn history_probe(
  window: tauri::WebviewWindow,
  token: u32,
  time: Option<u64>,
  through: Option<f64>,
  report: Option<String>,
  page: Option<bool>,
  viewport: Option<[f64; 2]>,
) -> Result<tauri::ipc::InvokeResponseBody, String> {
  use tauri::Manager;
  let probe = window.try_state::<Probe>().ok_or("probe disabled")?;
  if let Some(line) = report {
    if line.len() <= 512 {
      eprintln!("HISTORY_VIEW {}", line.escape_default());
    }
    return Ok(tauri::ipc::InvokeResponseBody::Json("null".into()));
  }
  let views = probe.views.lock().map_err(|_| "probe unavailable")?.clone();
  let owner = window.label().to_owned();
  tauri::async_runtime::spawn_blocking(move ||{
    let Some(stamp)=time else {
      views.lock().map_err(|_|"history unavailable")?.release(&owner,token);
      return Ok(tauri::ipc::InvokeResponseBody::Json("null".into()));
    };
    let cut=views.lock().map_err(|_|"history unavailable")?.freeze(&owner,token)?;
    let started=Instant::now();
    if page == Some(true) {
      let bounds=viewport.filter(|_|std::env::var_os("PLVS_HISTORY_VIEWPORT").as_deref()==Some(std::ffi::OsStr::new("1")));
      return encode_page(&cut,stamp,bounds).map(tauri::ipc::InvokeResponseBody::Raw);
    }
    let mut samples=vec![];
    for (key,series) in &cut.keys {
      let stop=series.times.partition_point(|t|*t<=stamp);
      if stop==0 || series.times[stop-1]!=stamp {continue;}
      let mut rows=series.range(&cut.file,stop-1,stop).map_err(|e|e.to_string())?;
      let prefix=series.times.partition_point(|t|*t as f64<=through.unwrap_or(stamp as f64));
      let peak=series.peak_through(&cut.file,prefix).map_err(|e|e.to_string())?;
      samples.push(Sample{key:key.clone(),time:stamp,values:rows.remove(0),peak,bands:series.bands(),from_file:series.sealed_at(stop-1)});
    }
    Ok(tauri::ipc::InvokeResponseBody::Json(serde_json::json!({"samples":samples,"sequence":cut.sequence,"readUs":started.elapsed().as_micros()}).to_string()))
  }).await.map_err(|e|e.to_string())?
}

// Reuse live frame transport. Rows and prefix peaks stay in packed centi-dB.
fn encode_page(cut: &Cut, stamp: u64, viewport: Option<[f64; 2]>) -> Result<Vec<u8>, String> {
  let started = Instant::now();
  let mut pages = vec![];
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  let mut data = vec![];
  let width: usize = cut.keys.values().map(|s| s.max_row_bytes).sum();
  // Experimental per-view payload budget, independent of retention duration.
  let limit = (8 * 1024 * 1024 / width.max(1)).clamp(1, 2048);
  for (key, series) in &cut.keys {
    let times = &series.times;
    let (start, end) = page_bounds(times, stamp, viewport, limit);
    let rows = series
      .range(&cut.file, start, end)
      .map_err(|e| e.to_string())?;
    let before = series
      .peak_through(&cut.file, start)
      .map_err(|e| e.to_string())?;
    let decay = series
      .decay_before(&cut.file, start)
      .map_err(|e| e.to_string())?;
    data.push((key, series, start, end, rows, before, decay));
  }
  let mut wire = FrameWire::new();
  for (key, series, start, end, rows, before, decay) in &data {
    let times = &series.times;
    let (start, end) = (*start, *end);
    let levels = wire.push(WireSection::F64(&decay.levels));
    let until = wire.push(WireSection::F64(&decay.until));
    let prefix = wire.push(WireSection::I16(before));
    let descriptors = rows
      .iter()
      .map(|row| wire.push(WireSection::I16(row)))
      .collect::<Vec<_>>();
    pages.push(serde_json::json!({
      "key": key, "bands": series.bands(), "rows": descriptors, "before": prefix,
      "decay": {"time":decay.time,"levels":levels,"until":until},
      "times": times.range(start..end).copied().collect::<Vec<_>>(),
      "previous": start.checked_sub(1).map(|i| times[i]), "next": times.get(end),
      "sealed": (start..end).take_while(|&i| series.sealed_at(i)).count()
    }));
  }
  let metadata = serde_json::json!({"wireVersion":FRAME_WIRE_VERSION,"pages":pages,"sequence":cut.sequence,"readUs":started.elapsed().as_micros(),"viewport":viewport});
  Ok(wire.encode(&metadata.to_string()))
}

fn page_bounds(
  times: &std::collections::VecDeque<u64>,
  stamp: u64,
  viewport: Option<[f64; 2]>,
  limit: usize,
) -> (usize, usize) {
  let center = times.partition_point(|t| *t < stamp);
  let mut count = 128.min(limit);
  if let Some([left, right]) = viewport.filter(|[a, b]| *a <= stamp as f64 && stamp as f64 <= *b) {
    // Include adjacent ticks so nearest-row and prefix selection agree at both edges.
    let start = times
      .partition_point(|t| (*t as f64) < left)
      .saturating_sub(1);
    let end = (times.partition_point(|t| (*t as f64) <= right) + 1).min(times.len());
    if end - start <= limit {
      return (start, end);
    }
    count = limit;
  }
  let end = (center + count / 2).max(count).min(times.len());
  (end.saturating_sub(count), end)
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn pressure_is_atomic_across_keys_and_preserves_frozen_rows() {
    let mut file = Blocks::new();
    let mut live = Cut {
      timeline: Timeline::default(),
      file: Arc::new(file.file.try_clone().unwrap()),
      keys: Index::new(),
      sequence: 0,
    };
    let rows = Rows::from_iter(["a", "b"].map(|key| {
      (
        key.into(),
        SpectrumVisualEntry {
          smooth_db: vec![-3.],
          smooth_db_b: vec![],
        },
      )
    }));
    let grid = &[100.];
    for time in 0..31 {
      assert_eq!(
        record(
          &mut file,
          &mut live,
          grid,
          time,
          &rows,
          64,
          &Measurement {
            clock: time,
            sequence: time + 1,
            encoded: &[1]
          }
        ),
        Status::Ready
      );
    }
    let frozen = live.clone();
    // Only the first of the two sealed blocks fits.
    file.set_growth_limit(48);
    assert_eq!(
      record(
        &mut file,
        &mut live,
        grid,
        31,
        &rows,
        64,
        &Measurement {
          clock: 31,
          sequence: 31 + 1,
          encoded: &[1]
        }
      ),
      Status::Paused
    );
    assert!(live.keys.values().all(|s| s.times.len() == 31));
    assert!(frozen
      .keys
      .values()
      .all(|s| s.range(&frozen.file, 0, 31).unwrap() == vec![vec![-300]; 31]));
    drop(frozen);
    assert_eq!(
      record(
        &mut file,
        &mut live,
        grid,
        32,
        &rows,
        64,
        &Measurement {
          clock: 32,
          sequence: 32 + 1,
          encoded: &[1]
        }
      ),
      Status::Shortened
    );
    assert!(live.keys.values().all(|s| s.times.len() == 16
      && s.times[0] == 16
      && s.times[15] == 32
      && s.range(&live.file, 0, 16).unwrap() == vec![vec![-300]; 16]));
    file.set_growth_limit(1024);
    for time in 33..65 {
      assert_eq!(
        record(
          &mut file,
          &mut live,
          grid,
          time,
          &rows,
          64,
          &Measurement {
            clock: time,
            sequence: time + 1,
            encoded: &[1]
          }
        ),
        Status::Ready
      );
    }
    assert!(live
      .keys
      .values()
      .all(|s| s.times.len() == 48 && !s.times.contains(&31)));
  }

  #[test]
  fn independent_views_share_a_cut_and_release_without_invalidating_reads() {
    let mut views = Views {
      live: Some(Arc::new(Cut {
        timeline: Timeline::default(),
        file: Arc::new(tempfile::tempfile().unwrap()),
        keys: Index::new(),
        sequence: 1,
      })),
      ..Default::default()
    };
    let first = views.freeze("one", 1).unwrap();
    let other = views.freeze("two", 1).unwrap();
    assert!(Arc::ptr_eq(&first, &other));
    Arc::make_mut(views.live.as_mut().unwrap()).sequence += 1;
    let later = views.freeze("one", 2).unwrap();
    assert_eq!(later.sequence, 2);
    assert_eq!(views.freeze("two", 1).unwrap().sequence, 1);
    views.release("one", 1);
    assert!(views.freeze("one", 1).is_err());
    views.release("two", 1);
    views.release("two", 1);
    assert_eq!(first.sequence, 1);
    assert_eq!(views.frozen.len(), 1);
    views.release("one", 2);
    assert!(views.frozen.is_empty());
    assert!(views.freeze("one", 2).is_err());
    views.release("three", 3);
    assert!(views.freeze("three", 3).is_err());
    assert!(views.freeze("three", 4).is_ok());
  }

  #[test]
  fn packed_minute_uses_observed_plane_counts_and_retains_prefix_after_rollover() {
    let mut file = Blocks::new();
    let grid = vec![100.; 911];
    let mut keys = Index::new();
    let mut entry = SpectrumVisualEntry {
      smooth_db: vec![-20.; 911],
      smooth_db_b: vec![],
    };
    for i in 0..3200u64 {
      entry.smooth_db.fill(if i == 0 {
        -1.
      } else if i == 1000 {
        -5.
      } else {
        -20.
      });
      entry.smooth_db_b.clear();
      keys
        .entry("combined".into())
        .or_default()
        .append_bounded(&mut file, i * 40, &grid, &entry, 3000)
        .unwrap();
      entry.smooth_db_b.resize(911, -30.);
      keys
        .entry("ms".into())
        .or_default()
        .append_bounded(&mut file, i * 40, &grid, &entry, 3000)
        .unwrap();
    }
    let cut = Cut {
      timeline: Timeline::default(),
      file: Arc::new(file.file.try_clone().unwrap()),
      keys,
      sequence: 3200,
    };
    assert_eq!(cut.keys["ms"].times.len(), 3000);
    let bytes = encode_page(&cut, 126000, Some([67960., 127960.])).unwrap();
    let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + len]).unwrap();
    let mut offset = (len + 4).next_multiple_of(8);
    for page in meta["pages"].as_array().unwrap() {
      assert_eq!(page["times"].as_array().unwrap().len(), 1502);
      assert_eq!(page["times"][0], 67920);
      assert_eq!(page["decay"]["time"], 67880);
      offset = offset.next_multiple_of(8);
      for field in ["levels", "until"] {
        let count = page["decay"][field]["len"].as_u64().unwrap() as usize;
        assert_eq!(count, page["before"]["len"].as_u64().unwrap() as usize);
        offset += 8 * count;
      }
      assert_eq!(
        i16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap()),
        -500
      );
      offset += page["before"]["len"].as_u64().unwrap() as usize * 2 * 1503;
    }
    assert_eq!(offset, bytes.len());
    assert!(bytes.len() < 9 * 1024 * 1024);
  }

  #[test]
  fn viewport_covers_edges_and_bounds_wide_or_offscreen_requests() {
    let times = (0..5000).map(|i| i * 40).collect();
    assert_eq!(page_bounds(&times, 4000, None, 512), (36, 164));
    assert_eq!(
      page_bounds(&times, 4000, Some([2000., 8000.]), 512),
      (49, 202)
    );
    assert_eq!(
      page_bounds(&times, 40000, Some([0., 199000.]), 512),
      (744, 1256)
    );
    assert_eq!(page_bounds(&times, 4000, Some([0., 100.]), 512), (36, 164));
    assert_eq!(page_bounds(&times, 0, Some([-100., 0.]), 512), (0, 2));
    assert_eq!(
      page_bounds(&times, 200000, Some([199980., 200001.]), 512),
      (4999, 5000)
    );
  }
}

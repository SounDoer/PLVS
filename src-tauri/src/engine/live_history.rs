//! Live measurement storage shared by independently frozen desktop views.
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
  retained: RetainedRows,
  generation: u64,
  live: Option<Arc<Cut>>,
  released: HashMap<String, u32>,
  frozen: HashMap<String, (u32, Arc<Cut>)>,
}

impl Views {
  // A stopped measurement has no future append to enforce a shorter range.
  fn shorten(&mut self, window_ms: u64) {
    let Some(cut) = self.live.as_mut() else {
      return;
    };
    let live = Arc::make_mut(cut);
    for series in live.keys.values_mut() {
      series.trim(window_ms.div_ceil(40) as usize);
    }
    live
      .timeline
      .expire_before(self.retained.earliest(window_ms));
  }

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

pub(crate) struct Session {
  cache: std::path::PathBuf,
  views: Mutex<Arc<Mutex<Views>>>,
  retention: Arc<Mutex<Retention>>,
  subscribers: Subscribers,
}

type Subscribers = Arc<Mutex<HashMap<String, tauri::ipc::Channel<u64>>>>;
static NEXT_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
fn new_views() -> Views {
  Views {
    generation: NEXT_SESSION.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
    ..Views::default()
  }
}

#[derive(Default)]
struct Retention {
  clients: HashMap<String, HashSet<String>>,
  grace_ms: u64,
  window_ms: u64,
}

// Retention belongs to the union of open panels, even if the current
// channel layout or Dock suppresses computation of some keys.
#[tauri::command]
pub(crate) fn set_history_retention(
  window: tauri::WebviewWindow,
  session: tauri::State<'_, Session>,
  keys: HashSet<String>,
  grace_ms: u64,
  window_ms: u64,
) -> Result<(), String> {
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let mut state = views.lock().map_err(|_| "history unavailable")?;
  let mut retention = session
    .retention
    .lock()
    .map_err(|_| "history unavailable")?;
  retention.clients.insert(window.label().to_owned(), keys);
  retention.grace_ms = grace_ms;
  if window_ms < retention.window_ms {
    state.shorten(window_ms);
  }
  retention.window_ms = window_ms;
  Ok(())
}

// Register before the initial catch-up. Readers request pages independently
// and coalesce notifications while busy. The writer never waits for a UI reply.
#[tauri::command]
pub(crate) fn follow_history(
  window: tauri::WebviewWindow,
  session: tauri::State<'_, Session>,
  updates: tauri::ipc::Channel<u64>,
) -> Result<(), String> {
  let mut clients = session
    .subscribers
    .lock()
    .map_err(|_| "history unavailable")?;
  clients.insert(window.label().to_owned(), updates);
  Ok(())
}

#[tauri::command]
pub(crate) fn unfollow_history(
  window: tauri::WebviewWindow,
  session: tauri::State<'_, Session>,
  id: u32,
) -> Result<(), String> {
  let mut clients = session
    .subscribers
    .lock()
    .map_err(|_| "history unavailable")?;
  if clients
    .get(window.label())
    .is_some_and(|client| client.id() == id)
  {
    clients.remove(window.label());
  }
  Ok(())
}

// The renderer counts samples. A visual stream can run below its nominal
// cadence. Keep the block crossing its first retained row readable for Hold.
#[derive(Default)]
struct Boundaries {
  blocks: std::collections::VecDeque<u64>,
  last: u64,
  used: usize,
}

impl Boundaries {
  fn push(&mut self, time: u64) {
    if self.used == 0 {
      self.blocks.push_back(time);
    }
    self.used = (self.used + 1) % 1024;
    self.last = time;
  }

  fn first(&mut self, capacity: usize) -> Option<u64> {
    let tail = if self.used == 0 { 1024 } else { self.used };
    let count = 1 + capacity.saturating_sub(tail).div_ceil(1024);
    while self.blocks.len() > count {
      self.blocks.pop_front();
    }
    self.blocks.front().copied()
  }
}

#[derive(Default)]
struct RetainedRows {
  latest: u64,
  meter: Boundaries,
  stereo: HashMap<String, Boundaries>,
  vectors: HashMap<String, Boundaries>,
}

impl RetainedRows {
  fn observe(&mut self, row: &Observation) {
    self.latest = row.time;
    if row.meter.is_some() {
      self.meter.push(row.time);
    }
    if let Some(v) = &row.visual {
      for key in v.stereo_map_by_key.keys() {
        self.stereo.entry(key.clone()).or_default().push(row.time);
      }
      for key in v.vectorscope_by_key.keys() {
        self.vectors.entry(key.clone()).or_default().push(row.time);
      }
    }
  }

  fn earliest(&mut self, window_ms: u64) -> u64 {
    let cutoff = self.latest.saturating_sub(window_ms);
    let mut first = cutoff.min(
      self
        .meter
        .first(window_ms.div_ceil(100) as usize)
        .unwrap_or(cutoff),
    );
    for streams in [&mut self.stereo, &mut self.vectors] {
      streams.retain(|_, stream| {
        if stream.last < cutoff {
          return false;
        }
        if let Some(time) = stream.first(window_ms.div_ceil(40) as usize) {
          first = first.min(time);
        }
        true
      });
    }
    first
  }
}

// The meter worker must never wait on disk. Return known gaps and the last
// pressure eviction boundary on the existing frame channel.
#[derive(Default)]
struct Availability {
  paused: std::sync::atomic::AtomicBool,
  floor: std::sync::atomic::AtomicU64,
}

#[derive(Clone, Copy)]
pub(crate) struct Progress {
  pub offset: u64,
  pub skipped: bool,
  pub floor: u64,
}

struct Writer {
  availability: Arc<Availability>,
  file: Blocks,
  reader: Arc<File>,
  grid: Vec<f64>,
  app: Arc<Mutex<Option<tauri::AppHandle>>>,
  cache: std::path::PathBuf,
  next_space_check: Instant,
  status: Status,
  retry: Option<Instant>,
  constrained: bool,
  retention: Arc<Mutex<Retention>>,
  subscribers: Subscribers,
  views: Arc<Mutex<Views>>,
  lost: u64,
  count: u64,
}

pub(crate) struct Capture {
  availability: Arc<Availability>,
  input: Producer<Observation>,
  clock: SessionClock,
  // A stopped session lives in AppState. Release the reverse reference
  // to the app on Stop so the carry cannot keep the runtime alive.
  app: Arc<Mutex<Option<tauri::AppHandle>>>,
}

impl Session {
  pub(crate) fn new(cache: std::path::PathBuf) -> Self {
    Self {
      cache,
      views: Default::default(),
      retention: Default::default(),
      subscribers: Default::default(),
    }
  }

  pub(crate) fn detach(&self, label: &str) {
    if let Ok(mut clients) = self.subscribers.lock() {
      clients.remove(label);
    }
    if let Ok(mut retention) = self.retention.lock() {
      retention.clients.remove(label);
    }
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
    // Retire the old generation even when cache creation fails.
    let views = Arc::new(Mutex::new(new_views()));
    *self.views.lock().ok()? = views.clone();
    let file = Blocks::create(&self.cache).ok()?;
    let reader = Arc::new(file.file.try_clone().ok()?);
    let events = Arc::new(Mutex::new(Some(app.clone())));
    let availability = Arc::new(Availability::default());
    let writer = Writer {
      availability: availability.clone(),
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
      subscribers: self.subscribers.clone(),
      views,
      lost: 0,
      count: 0,
    };
    let (producer, _worker) = history_handoff::start(64, 2 * 1024 * 1024, writer);
    Some(Capture {
      availability,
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
  pub(crate) fn offer(&mut self, frame: &AudioFramePayload) -> Progress {
    let offset = self
      .clock
      .advance(frame.timestamp_ms, &frame.waveform_blocks);
    let queued = self.input.offer(Observation::bytes(frame), || {
      Observation::capture(frame, offset)
    });
    use std::sync::atomic::Ordering;
    Progress {
      offset,
      skipped: !queued || self.availability.paused.load(Ordering::Relaxed),
      floor: self.availability.floor.load(Ordering::Relaxed),
    }
  }
  pub(crate) fn clear(&mut self) {
    self.clock = SessionClock::default();
    self
      .availability
      .floor
      .store(0, std::sync::atomic::Ordering::Relaxed);
    self.input.clear();
  }
}

struct Measurement<'a> {
  sequence: u64,
  clock: u64,
  encoded: &'a [u8],
  waveform: &'a [crate::ipc::types::WaveformBlockBatch],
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
    measurement.waveform,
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
    self
      .availability
      .floor
      .store(0, std::sync::atomic::Ordering::Relaxed);
    self
      .availability
      .paused
      .store(false, std::sync::atomic::Ordering::Relaxed);
    self.retry = None;
    self.notify(Status::Ready);
    if let Ok(mut state) = self.views.lock() {
      *state = new_views();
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
    let Views { live, retained, .. } = &mut *state;
    let published = live.get_or_insert_with(|| {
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
    let policy = &*guard;
    let capacity = policy.window_ms.div_ceil(40) as usize;
    if capacity == 0 {
      *retained = RetainedRows::default();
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
        policy.clients.values().any(|keys| keys.contains(key)),
        policy.grace_ms,
        policy.window_ms,
      )
    });
    retained.observe(&observation);
    live
      .timeline
      .expire_before(retained.earliest(policy.window_ms));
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
        waveform: &observation.waveform,
      },
    );
    if matches!(status, Status::Shortened | Status::Paused) {
      self
        .availability
        .floor
        .store(live.timeline.floor(), std::sync::atomic::Ordering::Relaxed);
    }
    drop(guard);
    live.sequence = at.sequence;
    drop(state);
    let accepted = matches!(status, Status::Ready | Status::Shortened);
    self
      .availability
      .paused
      .store(!accepted, std::sync::atomic::Ordering::Relaxed);
    if accepted {
      if let Ok(mut clients) = self.subscribers.lock() {
        clients.retain(|_, ch| ch.send(at.sequence).is_ok());
      }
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
    if self.status == Status::Ready {
      self.notify(Status::Failed);
    }
  }
  fn flushed(&mut self) {
    log::debug!(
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
  token: Option<u32>,
  generation: Option<u64>,
  meters: Option<bool>,
  start: u64,
  end: u64,
  after: u64,
) -> Result<tauri::ipc::Response, String> {
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  use tauri::Manager;
  let views = window
    .try_state::<Session>()
    .ok_or("history unavailable")?
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let owner = window.label().to_owned();
  tauri::async_runtime::spawn_blocking(move || {
    let (cut, epoch) = {
      let mut state = views.lock().map_err(|_| "history unavailable")?;
      let selected = match token {
        Some(token) => state.freeze(&owner, token)?,
        None => {
          let Some(cut) = state.live.clone() else {
            let meta = serde_json::json!({
              "wireVersion": FRAME_WIRE_VERSION, "generation": state.generation,
              "sequence": 0, "more": false, "frames": []
            });
            return Ok(tauri::ipc::Response::new(
              FrameWire::new().encode(&meta.to_string()),
            ));
          };
          cut
        }
      };
      (selected, state.generation)
    };
    let after = if generation.is_some_and(|id| id != epoch) {
      0
    } else {
      after
    };
    let (rows, more) = cut
      .timeline
      .page(&cut.file, start, end, after)
      .map_err(|e| e.to_string())?;
    // The meter projection shares observation storage. It does not transfer
    // waveform, vector or stereo sections while scrolling numerical readouts.
    if meters == Some(true) {
      let mut values = Vec::new();
      for (_, data) in &rows {
        let size = data.get(..4).ok_or("short meter record")?;
        let len = u32::from_le_bytes(size.try_into().unwrap()) as usize;
        let mut header: serde_json::Value =
          serde_json::from_slice(data.get(4..4 + len).ok_or("bad meter record")?)
            .map_err(|e| e.to_string())?;
        let fields = header.as_object_mut().ok_or("invalid meter header")?;
        fields.remove("visualHistTick");
        fields.remove("waveformBlocks");
        values.push(header);
      }
      let body = serde_json::json!({"frames":values,"after":rows.last().map(|r|r.0),"more":more});
      return Ok(tauri::ipc::Response::new(body.to_string()));
    }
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
      "generation":epoch,
      "frames": frames,
      "more": more,
    });
    Ok(tauri::ipc::Response::new(wire.encode(&meta.to_string())))
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn spectrum_page(
  window: tauri::WebviewWindow,
  token: u32,
  time: Option<u64>,
  viewport: Option<[f64; 2]>,
) -> Result<tauri::ipc::Response, String> {
  use tauri::Manager;
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let owner = window.label().to_owned();
  tauri::async_runtime::spawn_blocking(move || {
    let Some(stamp) = time else {
      views
        .lock()
        .map_err(|_| "history unavailable")?
        .release(&owner, token);
      return Ok(tauri::ipc::Response::new(Vec::<u8>::new()));
    };
    let cut = views
      .lock()
      .map_err(|_| "history unavailable")?
      .freeze(&owner, token)?;
    encode_page(&cut, stamp, viewport).map(tauri::ipc::Response::new)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn waveform_columns(
  window: tauri::WebviewWindow,
  token: Option<u32>,
  channels: u16,
  times: Vec<[f64; 2]>,
) -> Result<tauri::ipc::Response, String> {
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  use tauri::Manager;
  if channels == 0
    || channels > 128
    || times.len() > 2048
    || times.len() * usize::from(channels) > 16384
    || times
      .iter()
      .any(|[a, b]| !a.is_finite() || !b.is_finite() || a >= b)
  {
    return Err("invalid column selection".into());
  }
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let owner = window.label().to_owned();
  tauri::async_runtime::spawn_blocking(move || {
    let cut = {
      let mut views = views.lock().map_err(|_| "history unavailable")?;
      match token {
        Some(id) => views.freeze(&owner, id)?,
        None => views.live.clone().ok_or("no history")?,
      }
    };
    let rows = times
      .into_iter()
      .map(|[start, end]| cut.timeline.waveform(&cut.file, channels, start, end))
      .collect::<std::io::Result<Vec<_>>>()
      .map_err(|e| e.to_string())?;
    let mut wire = FrameWire::new();
    let values = rows
      .iter()
      .map(|row| row.as_ref().map(|v| wire.push(WireSection::F32(v))))
      .collect::<Vec<_>>();
    let meta = serde_json::json!({"wireVersion":FRAME_WIRE_VERSION,"values":values});
    Ok(tauri::ipc::Response::new(wire.encode(&meta.to_string())))
  })
  .await
  .map_err(|e| e.to_string())?
}

// A wide spectrogram needs one row per sampled column. Group requests by
// disk block so sparse reads never scan the measurements between columns.
#[tauri::command]
pub(crate) async fn spectrum_columns(
  window: tauri::WebviewWindow,
  token: Option<u32>,
  key: String,
  times: Vec<u64>,
) -> Result<tauri::ipc::Response, String> {
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  use tauri::Manager;
  if times.len() > 2048 || !times.is_sorted() {
    return Err("invalid column selection".into());
  }
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let owner = window.label().to_owned();
  tauri::async_runtime::spawn_blocking(move || {
    let cut = {
      let mut views = views.lock().map_err(|_| "history unavailable")?;
      match token {
        Some(id) => views.freeze(&owner, id)?,
        None => views.live.clone().ok_or("no history")?,
      }
    };
    let series = cut.keys.get(&key).ok_or("missing spectrum")?;
    let rows = series
      .columns(&cut.file, &times)
      .map_err(|e| e.to_string())?;
    let mut wire = FrameWire::new();
    let values = rows
      .iter()
      .map(|row| row.as_ref().map(|v| wire.push(WireSection::I16(v))))
      .collect::<Vec<_>>();
    let meta = serde_json::json!({"wireVersion":FRAME_WIRE_VERSION,"values":values});
    Ok(tauri::ipc::Response::new(wire.encode(&meta.to_string())))
  })
  .await
  .map_err(|e| e.to_string())?
}

// Reuse live frame transport. Rows and prefix peaks stay in packed centi-dB.
fn encode_page(cut: &Cut, stamp: u64, viewport: Option<[f64; 2]>) -> Result<Vec<u8>, String> {
  let started = Instant::now();
  let mut pages = vec![];
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  let mut data = vec![];
  let width: usize = cut.keys.values().map(|s| s.max_row_bytes).sum();
  // Per-view payload budget, independent of retention duration.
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
  fn retention_keeps_the_partial_leading_block_at_non_nominal_cadence() {
    let mut stream = Boundaries::default();
    for i in 0..2049 {
      stream.push(i * 55);
    }
    assert_eq!(stream.first(2048), Some(0));
    assert_eq!(stream.first(1025), Some(1024 * 55));
    assert_eq!(stream.first(1), Some(2048 * 55));
    assert_eq!(stream.first(4096), Some(2048 * 55));
  }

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
            waveform: &[],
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
          waveform: &[],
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
          waveform: &[],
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
            waveform: &[],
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
  fn shrinking_while_stopped_only_changes_future_cuts() {
    let mut file = Blocks::new();
    let mut series = Series::default();
    let entry = SpectrumVisualEntry {
      smooth_db: vec![-10.],
      smooth_db_b: vec![],
    };
    for time in [0, 40, 80] {
      series
        .append_bounded(&mut file, time, &[100.], &entry, 3)
        .unwrap();
    }
    let mut views = Views {
      live: Some(Arc::new(Cut {
        timeline: Timeline::default(),
        file: Arc::new(file.file.try_clone().unwrap()),
        keys: Index::from([("key".into(), series)]),
        sequence: 3,
      })),
      ..Default::default()
    };
    let before = views.freeze("one", 1).unwrap();
    views.shorten(40);
    assert_eq!(before.keys["key"].times.len(), 3);
    assert_eq!(views.freeze("two", 1).unwrap().keys["key"].times.len(), 1);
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

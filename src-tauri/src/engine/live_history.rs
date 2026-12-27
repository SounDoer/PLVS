//! Live measurement storage shared by the Workbench and its attached readers.
//! A single ordered writer persists all observation families in the same private file.
use super::{
  history_blocks::{Blocks, Series},
  history_handoff::{self, Cursor, Producer, Sink},
  history_timeline::{Observation, Timeline},
};
use crate::ipc::types::{AudioFramePayload, SpectrumVisualEntry};
use std::{
  collections::{HashMap, HashSet},
  fs::File,
  sync::{Arc, Mutex},
  time::Instant,
};

pub(crate) use super::history_timeline::SessionClock;
mod readers;
pub(crate) mod recovery;
pub(crate) mod selection;
pub(crate) use readers::{ReaderHistory, ReaderPosition};
type Rows = HashMap<String, SpectrumVisualEntry>;
type Index = HashMap<String, Series>;

#[derive(Clone)]
struct Cut {
  sample_rate: u32,
  grid: Arc<[f64]>,
  timeline: Timeline,
  file: Arc<File>,
  _archive_pin: Arc<()>,
  keys: Index,
  sequence: u64,
}

#[derive(Default)]
struct Views {
  availability: Arc<Availability>,
  generation: u64,
  live: Option<Arc<Cut>>,
  revision: u64,
  selection: Option<selection::Selection>,
}

impl Views {
  // A stopped measurement has no future append to enforce a shorter range.
  fn shorten(&mut self, window_ms: u64) {
    if window_ms == 0 {
      self.revision += 1;
      self.selection = None;
      self.live = None;
      return;
    }
    let Some(cut) = self.live.as_mut() else {
      return;
    };
    let live = Arc::make_mut(cut);
    live.timeline.retain_window(window_ms);
    live.keys.retain(|_, series| {
      series.trim(window_ms.div_ceil(40) as usize);
      series.expire_before(live.timeline.visible_start());
      !series.times.is_empty()
    });
  }
}

// Stop and a reloaded document can inspect the same unpublished tail.
// Keep the producer metadata after the first reader observes completion.
struct StoppedArchive {
  generation: u64,
  sample_rate: u32,
  completion: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
}

impl StoppedArchive {
  fn wait(&self) -> Result<(), String> {
    let start = Instant::now();
    let mut pending = self.completion.lock().map_err(|_| "history unavailable")?;
    if let Some(rx) = pending.as_ref() {
      rx.recv_timeout(std::time::Duration::from_millis(900).saturating_sub(start.elapsed()))
        .map_err(|_| "history publication unavailable")?;
      *pending = None;
    }
    Ok(())
  }
}

type StopBarrier = Arc<Mutex<Option<Arc<StoppedArchive>>>>;

pub(crate) struct Session {
  stop: StopBarrier,
  cache: std::path::PathBuf,
  views: Mutex<Arc<Mutex<Views>>>,
  retention: Arc<Mutex<Retention>>,
  recording: Arc<std::sync::atomic::AtomicBool>,
  subscribers: Subscribers,
}

struct Follower {
  updates: tauri::ipc::Channel<u64>,
  outstanding: bool,
}

type FollowerKey = (String, Option<u64>);
type Subscribers = Arc<Mutex<HashMap<FollowerKey, Follower>>>;

fn acknowledge_wakeup(subscribers: &Subscribers, key: &FollowerKey, id: u32) {
  if let Ok(mut clients) = subscribers.lock() {
    if let Some(client) = clients.get_mut(key).filter(|c| c.updates.id() == id) {
      client.outstanding = false;
    }
  }
}

fn notify_readers(subscribers: &Subscribers, sequence: u64) {
  let mut pending = Vec::new();
  if let Ok(mut clients) = subscribers.lock() {
    for (key, client) in clients.iter_mut() {
      if !client.outstanding {
        client.outstanding = true;
        pending.push((key.clone(), client.updates.clone()));
      }
    }
  }
  for (key, updates) in pending {
    if updates.send(sequence).is_err() {
      remove_follower(subscribers, &key, updates.id());
    }
  }
}

fn remove_follower(subscribers: &Subscribers, key: &FollowerKey, id: u32) {
  if let Ok(mut clients) = subscribers.lock() {
    if clients
      .get(key)
      .is_some_and(|client| client.updates.id() == id)
    {
      clients.remove(key);
    }
  }
}
static NEXT_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
fn new_views() -> Views {
  Views {
    generation: NEXT_SESSION.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
    ..Views::default()
  }
}

#[derive(Default)]
struct Retention {
  configured: bool,
  window_ms: u64,
}

// Workbench policy is independent of any reader's current analysis demand.
#[tauri::command]
pub(crate) fn set_history_retention(
  app: tauri::AppHandle,
  session: tauri::State<'_, Session>,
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
  let turning_off = window_ms == 0 && retention.window_ms > 0;
  if window_ms < retention.window_ms {
    state.shorten(window_ms);
  }
  retention.configured = true;
  retention.window_ms = window_ms;
  session
    .recording
    .store(window_ms != 0, std::sync::atomic::Ordering::Relaxed);
  if turning_off {
    let snapshot = state.snapshot();
    drop(retention);
    drop(state);
    snapshot.broadcast(&app);
  }
  Ok(())
}

#[tauri::command]
pub(crate) fn defer_live_clear(
  state: tauri::State<'_, crate::state::AppState>,
) -> Result<(), String> {
  let _transition = state.begin_transition()?;
  state
    .live
    .control
    .lock()
    .map_err(|_| "Live state unavailable")?
    .defer_clear()
}

#[tauri::command]
pub(crate) fn clear_stopped_history(
  app: tauri::AppHandle,
  state: tauri::State<'_, crate::state::AppState>,
) -> Result<(), String> {
  let _transition = state.begin_transition()?;
  clear_paused_live(&app, &state, false)
}

// Both callers hold the source transition guard. A deferred reset must
// retire carry, selection and pages together before exposing an attachment.
pub(crate) fn clear_paused_live(
  app: &tauri::AppHandle,
  state: &crate::state::AppState,
  only_deferred: bool,
) -> Result<(), String> {
  use tauri::{Emitter, Manager};
  let session = app.try_state::<Session>();
  if let Some(snapshot) = reset_paused_live(state, session.as_deref(), only_deferred)? {
    snapshot.broadcast(app);
    let _ = app.emit("live-history-status", Status::Ready);
  }
  Ok(())
}

fn reset_paused_live(
  state: &crate::state::AppState,
  session: Option<&Session>,
  only_deferred: bool,
) -> Result<Option<selection::SnapshotState>, String> {
  if only_deferred
    && !state
      .live
      .control
      .lock()
      .map_err(|_| "Live state unavailable")?
      .deferred_clear()
  {
    return Ok(None);
  }
  let source = state.source.lock().map_err(|_| "source unavailable")?;
  if matches!(*source, crate::state::EngineSource::Live { .. }) {
    return Err("Live capture already restarted".into());
  }
  state
    .live
    .carry
    .lock()
    .map_err(|_| "session unavailable")?
    .take();
  let mut control = state
    .live
    .control
    .lock()
    .map_err(|_| "Live state unavailable")?;
  let snapshot = if let Some(session) = session {
    let initial = new_views();
    let snapshot = initial.snapshot();
    *session.views.lock().map_err(|_| "history unavailable")? = Arc::new(Mutex::new(initial));
    notify_readers(&session.subscribers, 0);
    Some(snapshot)
  } else {
    None
  };
  control.clear_stopped();
  Ok(snapshot)
}

// Register before the initial catch-up. Readers request pages independently
// and coalesce notifications while busy. The writer never waits for a UI reply.
#[tauri::command]
pub(crate) fn follow_history(
  window: tauri::WebviewWindow,
  session: tauri::State<'_, Session>,
  updates: tauri::ipc::Channel<u64>,
  reader_id: Option<u64>,
  state: tauri::State<'_, crate::state::AppState>,
) -> Result<(), String> {
  let register = || {
    session
      .subscribers
      .lock()
      .map_err(|_| "history unavailable")?
      .insert(
        (window.label().into(), reader_id),
        Follower {
          updates,
          outstanding: false,
        },
      );
    Ok(())
  };
  match reader_id {
    Some(id) => state
      .live
      .readers
      .history(window.label(), id, |_| register()),
    None => register(),
  }
}

#[tauri::command]
pub(crate) fn unfollow_history(
  window: tauri::WebviewWindow,
  session: tauri::State<'_, Session>,
  id: u32,
  reader_id: Option<u64>,
) -> Result<(), String> {
  remove_follower(
    &session.subscribers,
    &(window.label().into(), reader_id),
    id,
  );
  Ok(())
}

// The meter worker must never wait on disk. Return known gaps and the last
// pressure eviction boundary on the existing frame channel.
#[derive(Default)]
struct Availability {
  // The meter commits Clear before the history writer reaches its marker.
  requested_generation: std::sync::atomic::AtomicU64,
  floor: std::sync::atomic::AtomicU64,
}

#[derive(Clone, Copy, Default)]
pub(crate) struct Progress {
  pub generation: Option<u64>,
  pub sequence: Option<u64>,
  pub offset: u64,
  pub skipped: bool,
  pub floor: u64,
}

struct Writer {
  sample_rate: u32,
  availability: Arc<Availability>,
  file: Blocks,
  reader: Arc<File>,
  archive_pin: Arc<()>,
  retiring: Option<std::sync::Weak<()>>,
  grid: Vec<f64>,
  app: Arc<Mutex<Notice>>,
  cache: std::path::PathBuf,
  next_space_check: Instant,
  status: Status,
  constrained: bool,
  retention: Arc<Mutex<Retention>>,
  subscribers: Subscribers,
  views: Arc<Mutex<Views>>,
  lost: u64,
  count: u64,
}

pub(crate) struct Capture {
  stop: StopBarrier,
  pub(super) generation: u64,
  recording: Arc<std::sync::atomic::AtomicBool>,
  availability: Arc<Availability>,
  input: Producer<Observation>,
  // A paused carry must release the app once any queued Clear is published.
  app: Arc<Mutex<Notice>>,
}

impl Session {
  // Clone only the file handle. Never hold a publication lock across metadata I/O.
  #[cfg(any(test, feature = "dev-identity"))]
  pub(crate) fn file_bytes(&self) -> Option<u64> {
    let file = {
      let views = self.views.try_lock().ok()?;
      let state = views.try_lock().ok()?;
      state.live.as_ref()?.file.clone()
    };
    Some(file.metadata().ok()?.len())
  }

  // Do not wait for publication or pin a Cut across an append. A pin would
  // force the writer to copy the index that we are trying to measure.
  #[cfg(all(windows, feature = "dev-identity"))]
  pub(crate) fn buffer_bytes(&self) -> Option<(usize, usize)> {
    let views = self.views.try_lock().ok()?;
    let state = views.try_lock().ok()?;
    Some(match &state.live {
      None => (0, 0),
      Some(cut) => (
        cut.timeline.buffer_bytes(),
        cut.keys.values().map(Series::buffer_bytes).sum(),
      ),
    })
  }

  pub(crate) fn reload_history(&self) -> Result<serde_json::Value, String> {
    let views = self
      .views
      .lock()
      .map_err(|_| "history unavailable")?
      .clone();
    let state = views.lock().map_err(|_| "history unavailable")?;
    let stopped = self.stop.lock().map_err(|_| "history unavailable")?;
    // A subsequent Clear or new capture owns a strictly newer generation.
    let tail = stopped
      .as_ref()
      .filter(|tail| tail.generation >= state.generation);
    let policy = self.retention.lock().map_err(|_| "history unavailable")?;
    Ok(serde_json::json!({
       "retentionSec": policy.configured.then_some(policy.window_ms / 1000),
       "generation": tail.map_or(state.generation, |t| t.generation),
       "sampleRate": tail.map(|t| t.sample_rate).or_else(|| state.live.as_ref().map(|cut| cut.sample_rate))
    }))
  }

  pub(crate) fn new(cache: std::path::PathBuf) -> Self {
    Self {
      cache,
      stop: Default::default(),
      views: Default::default(),
      retention: Default::default(),
      recording: Default::default(),
      subscribers: Default::default(),
    }
  }

  pub(crate) fn detach(&self, label: &str) {
    if let Ok(mut clients) = self.subscribers.lock() {
      clients.retain(|(owner, _), _| owner != label);
    }
  }

  // Allocate the writer before processing PCM. Dropping the unpublished
  // replacement leaves both the shared Snapshot and reload on the old archive.
  pub(crate) fn prepare<'a>(
    &'a self,
    app: Option<&'a tauri::AppHandle>,
    sample_rate: u32,
  ) -> impl FnOnce() -> Option<Capture> + 'a {
    use tauri::Emitter;
    let initial = new_views();
    let generation = initial.generation;
    let snapshot = initial.snapshot();
    let views = Arc::new(Mutex::new(initial));
    let result = self.open(app, sample_rate, views.clone(), generation);
    move || {
      // Retire the old generation even when cache creation fails.
      *self.views.lock().ok()? = views;
      if let Some(app) = app {
        snapshot.broadcast(app);
        let _ = app.emit(
          "live-history-status",
          if result.is_some() {
            Status::Ready
          } else {
            Status::Failed
          },
        );
      }
      notify_readers(&self.subscribers, 0);
      result
    }
  }

  fn open(
    &self,
    app: Option<&tauri::AppHandle>,
    sample_rate: u32,
    views: Arc<Mutex<Views>>,
    generation: u64,
  ) -> Option<Capture> {
    let (file, reader) = open_archive(&self.cache).ok()?;
    let events = Arc::new(Mutex::new(Notice {
      generation,
      detach_after: None,
      app: app.cloned(),
      status: Status::Ready,
    }));
    let availability = views.lock().ok()?.availability.clone();
    let writer = Writer {
      sample_rate,
      availability: availability.clone(),
      file,
      reader,
      archive_pin: Arc::default(),
      retiring: None,
      grid: crate::dsp::spectrum_band_centers(sample_rate as f64),
      app: events.clone(),
      status: Status::Ready,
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
      stop: self.stop.clone(),
      generation,
      recording: self.recording.clone(),
      availability,
      input: producer,
      app: events,
    })
  }
}

impl Capture {
  pub(crate) fn sequence(&self) -> u64 {
    self.input.sequence()
  }

  pub(crate) fn suspend(self, sample_rate: u32) -> Self {
    self
      .app
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .suspend(self.generation);
    // Only the review reader waits for disk publication. Neither the meter
    // nor the capture callback waits for the writer at Stop.
    *self.stop.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(StoppedArchive {
      generation: self.generation,
      sample_rate,
      completion: Mutex::new(Some(self.input.flush())),
    }));
    self
  }
  pub(crate) fn resume(self, app: &tauri::AppHandle) -> Self {
    {
      let mut notice = self.app.lock().unwrap_or_else(|e| e.into_inner());
      notice.detach_after = None;
      notice.app = Some(app.clone());
      notice.publish();
    }
    self
  }
  pub(crate) fn offer(&mut self, frame: &AudioFramePayload, offset: u64) -> Progress {
    // Off still delivers every Live frame. Avoid copying observations into the
    // writer queue or waiting for the retention lock on the meter worker.
    if !self.recording.load(std::sync::atomic::Ordering::Relaxed) {
      return Progress {
        generation: None,
        sequence: None,
        offset,
        skipped: true,
        floor: 0,
      };
    }
    let queued = self.input.offer(Observation::bytes(frame), || {
      Observation::capture(frame, offset)
    });
    use std::sync::atomic::Ordering;
    Progress {
      generation: Some(self.generation),
      sequence: Some(self.input.sequence()),
      offset,
      skipped: !queued,
      floor: self.availability.floor.load(Ordering::Relaxed),
    }
  }
  pub(crate) fn clear(&mut self) {
    self
      .availability
      .floor
      .store(0, std::sync::atomic::Ordering::Relaxed);
    self.generation = self
      .input
      .clear_to(NEXT_SESSION.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    self
      .availability
      .requested_generation
      .store(self.generation, std::sync::atomic::Ordering::Release);
  }
}

struct Measurement<'a> {
  sequence: u64,
  clock: u64,
  encoded: &'a [u8],
  packets: &'a [super::history_timeline::Packet],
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
  // Use a short idle interval to avoid cycling partial blocks on the
  // ordinary non-visual frames between ticks. Never discard an idle row.
  for (key, series) in &mut live.keys {
    if !rows.contains_key(key)
      && series
        .times
        .back()
        .is_some_and(|&last| time.saturating_sub(last) >= 3000)
    {
      series.park(file)?;
    }
  }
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
    measurement.packets,
  );
  for (key, row) in staged {
    index
      .entry(key.clone())
      .or_default()
      .commit(measurement.sequence, time, grid, row, capacity);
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

struct Notice {
  generation: u64,
  detach_after: Option<u64>,
  app: Option<tauri::AppHandle>,
  status: Status,
}

impl Notice {
  fn suspend(&mut self, generation: u64) {
    // The writer can lag Stop. Keep the emitter only through the pending
    // reset so readers attaching in between also receive the retirement.
    if self.generation == generation {
      self.app = None;
    } else {
      self.detach_after = Some(generation);
    }
  }

  fn reset(&mut self, generation: u64) -> Option<tauri::AppHandle> {
    self.generation = generation;
    if self.detach_after == Some(generation) {
      self.detach_after = None;
      self.app.take()
    } else {
      self.app.clone()
    }
  }

  fn publish(&self) {
    if self.detach_after.is_some() {
      return;
    }
    use tauri::Emitter;
    if let Some(app) = &self.app {
      let _ = app.emit("live-history-status", self.status);
    }
  }
}

fn open_archive(cache: &std::path::Path) -> std::io::Result<(Blocks, Arc<File>)> {
  let file = Blocks::create(cache)?;
  let reader = Arc::new(file.file.try_clone()?);
  Ok((file, reader))
}

impl Writer {
  fn published<'a>(&self, state: &'a mut Views) -> &'a mut Arc<Cut> {
    state.live.get_or_insert_with(|| {
      Arc::new(Cut {
        sample_rate: self.sample_rate,
        grid: self.grid.clone().into(),
        timeline: Timeline::default(),
        file: self.reader.clone(),
        _archive_pin: self.archive_pin.clone(),
        keys: Index::new(),
        sequence: 0,
      })
    })
  }

  fn notify(&mut self, status: Status) {
    if self.status != status {
      self.status = status;
      if let Ok(mut notice) = self.app.lock() {
        notice.status = status;
        notice.publish();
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
        live.keys.retain(|_, series| {
          series.expire_before(through.saturating_add(1));
          !series.times.is_empty()
        });
        status = Status::Shortened;
      }
      Err(_) => return Status::Failed,
    }
  }
}

impl Sink<Observation> for Writer {
  fn reset(&mut self, generation: u64) {
    self
      .availability
      .floor
      .store(0, std::sync::atomic::Ordering::Relaxed);
    self.notify(Status::Ready);
    let initial = Views {
      availability: self.availability.clone(),
      generation,
      ..Default::default()
    };
    let snapshot = initial.snapshot();
    // Retire the old allocator before dropping its indexes. In-flight cuts
    // keep their own file handle until the last read finishes.
    if self.file.end != 0 {
      match open_archive(&self.cache) {
        Ok(pair) => {
          (self.file, self.reader) = pair;
          self.archive_pin = Arc::default();
          self.retiring = None;
        }
        Err(error) => log::warn!("Could not replace Live history file on Clear: {error}"),
      }
    }
    let retired = self
      .views
      .lock()
      .ok()
      .map(|mut state| std::mem::replace(&mut *state, initial));
    drop(retired);
    // Gap-only cuts can appear before the next write. Track just the old
    // generation, retaining its pin across repeated Clears until it drains.
    if self.file.end != 0 && self.retiring.is_none() {
      self.retiring = Some(Arc::downgrade(&std::mem::take(&mut self.archive_pin)));
      self.maintenance_pending();
    }
    self.next_space_check = Instant::now();
    self.constrained = false;
    let app = self
      .app
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .reset(generation);
    if let Some(app) = app {
      snapshot.broadcast(&app);
    }
    notify_readers(&self.subscribers, 0);
  }
  fn waiting_for_readers(&self) -> bool {
    self.retiring.is_some()
  }
  fn maintenance_pending(&mut self) -> bool {
    let Some(pin) = &self.retiring else {
      return false;
    };
    if pin.upgrade().is_some() {
      return true;
    }
    self.retiring = None;
    if let Err(error) = self.file.truncate() {
      log::warn!("Could not truncate Live history file on Clear: {error}");
    }
    false
  }
  fn append(&mut self, at: Cursor, observation: &Observation) -> bool {
    // Keep this observation in the bounded handoff until it is safe to
    // truncate. Never truncate after admitting a new generation's data.
    if self.maintenance_pending() {
      self.notify(Status::Paused);
      return false;
    }
    let now = Instant::now();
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
    let Ok(guard) = self.retention.lock() else {
      return false;
    };
    let policy = &*guard;
    let capacity = policy.window_ms.div_ceil(40) as usize;
    if capacity == 0 {
      drop(guard);
      drop(state);
      self.notify(Status::Ready);
      return true;
    }
    let published = self.published(&mut state);
    // Usually there is a single owner. Only the first append after a
    // freeze copies the live index. Sealed payloads remain shared.
    let live = Arc::make_mut(published);
    #[cfg(all(windows, feature = "dev-identity"))]
    live.timeline.stage_layout(encoded.layout);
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
        encoded: &encoded.bytes,
        packets: &encoded.packets,
      },
    );
    let accepted = matches!(status, Status::Ready | Status::Shortened);
    if accepted {
      live
        .keys
        .retain(|_, series| series.keep(time, policy.window_ms));
      live.timeline.retain_window(policy.window_ms);
      live.sequence = at.sequence;
    }
    if accepted || status == Status::Paused {
      self
        .availability
        .floor
        .store(live.timeline.floor(), std::sync::atomic::Ordering::Relaxed);
    }
    drop(guard);
    drop(state);
    if accepted {
      notify_readers(&self.subscribers, at.sequence);
      self.count += 1;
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
    // A Stop can flush a final rejection without a later accepted row. Advance
    // processed progress independently while preserving every frozen boundary.
    if let Ok(mut state) = self.views.lock() {
      let cut = Arc::make_mut(self.published(&mut state));
      cut.timeline.processed_sequence = last;
    }
    notify_readers(&self.subscribers, last);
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
#[allow(clippy::too_many_arguments)]
pub(crate) async fn live_history_range(
  window: tauri::WebviewWindow,
  reader_id: Option<u64>,
  token: Option<u64>,
  generation: Option<u64>,
  meters: Option<bool>,
  start: u64,
  end: u64,
  after: u64,
  wakeup: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
  use crate::ipc::wire::{FrameWire, FRAME_WIRE_VERSION};
  use tauri::Manager;
  let permit = readers::permit(&window, reader_id)?;
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  // Re-arm before taking the cut. A racing publication is either in this
  // page or covered by the next (single) outstanding wakeup.
  if let Some(id) = wakeup {
    acknowledge_wakeup(
      &session.subscribers,
      &(window.label().into(), reader_id),
      id,
    );
  }
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  readers::read(permit, move || {
    let (cut, epoch) = {
      let state = views.lock().map_err(|_| "history unavailable")?;
      let selected = match token {
        Some(token) => state.selected(token)?,
        None => {
          let Some(cut) = state.live.clone() else {
            let meta = serde_json::json!({
              "wireVersion": FRAME_WIRE_VERSION, "generation": state.generation,
              "sequence": 0, "processedSequence": 0, "bounds": null, "more": false, "frames": []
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
    let start = if token.is_none() {
      start.max(cut.timeline.visible_start())
    } else {
      start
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
    Ok(tauri::ipc::Response::new(encode_range(
      &rows, epoch, &cut, more,
    )))
  })
  .await
}

fn encode_range(rows: &[(u64, Vec<u8>)], epoch: u64, cut: &Cut, more: bool) -> Vec<u8> {
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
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
    "processedSequence": cut.timeline.processed_sequence,
    "bounds": cut.timeline.visible_bounds().map(|(first, start, end)| serde_json::json!({
      "firstSequence": first, "startMs": start, "endMs": end,
    })),
    "generation":epoch,
    "frames": frames,
    "more": more,
  });
  wire.encode(&meta.to_string())
}

#[tauri::command]
pub(crate) async fn spectrum_page(
  window: tauri::WebviewWindow,
  reader_id: Option<u64>,
  token: u64,
  time: u64,
  viewport: Option<[f64; 2]>,
  first_by_key: Option<HashMap<String, u64>>,
  keys: HashSet<String>,
) -> Result<tauri::ipc::Response, String> {
  use tauri::Manager;
  let permit = readers::permit(&window, reader_id)?;
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  readers::read(permit, move || {
    let cut = views
      .lock()
      .map_err(|_| "history unavailable")?
      .selected(token)?;
    encode_page(
      &cut,
      time,
      viewport,
      &first_by_key.unwrap_or_default(),
      &keys,
    )
    .map(tauri::ipc::Response::new)
  })
  .await
}

#[tauri::command]
pub(crate) async fn waveform_columns(
  window: tauri::WebviewWindow,
  reader_id: Option<u64>,
  token: Option<u64>,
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
  let permit = readers::permit(&window, reader_id)?;
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  readers::read(permit, move || {
    let cut = {
      let views = views.lock().map_err(|_| "history unavailable")?;
      match token {
        Some(id) => views.selected(id)?,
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
}

// A wide spectrogram needs one row per sampled column. Group requests by
// disk block so sparse reads never scan the measurements between columns.
#[tauri::command]
pub(crate) async fn spectrum_columns(
  window: tauri::WebviewWindow,
  reader_id: Option<u64>,
  additional_reader_ids: Option<Vec<u64>>,
  token: Option<u64>,
  key: String,
  times: Vec<u64>,
) -> Result<tauri::ipc::Response, String> {
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  use tauri::Manager;
  if times.len() > 2048 || !times.is_sorted() {
    return Err("invalid column selection".into());
  }
  let permit = readers::permit(&window, reader_id)?;
  let mut additional = Vec::new();
  for id in additional_reader_ids.unwrap_or_default() {
    if let Some(p) = readers::permit(&window, Some(id))? {
      additional.push(p);
    }
  }
  let session = window.try_state::<Session>().ok_or("history unavailable")?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  readers::read_group(permit, additional, move || {
    let cut = {
      let views = views.lock().map_err(|_| "history unavailable")?;
      match token {
        Some(id) => views.selected(id)?,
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
}

// Reuse live frame transport. Rows and prefix peaks stay in packed centi-dB.
fn encode_page(
  cut: &Cut,
  stamp: u64,
  viewport: Option<[f64; 2]>,
  first_by_key: &HashMap<String, u64>,
  requested: &HashSet<String>,
) -> Result<Vec<u8>, String> {
  let started = Instant::now();
  let mut pages = vec![];
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  let mut data = vec![];
  let selected = requested
    .iter()
    .filter_map(|key| cut.keys.get_key_value(key));
  let width: usize = selected.clone().map(|(_, s)| s.max_row_bytes).sum();
  // Per-view payload budget, independent of retention duration.
  let limit = (8 * 1024 * 1024 / width.max(1)).clamp(1, 2048);
  for (key, series) in selected {
    let times = &series.times;
    // A queued frame can advance the renderer's retained edge before
    // publication. Hold and the displayed rows must share that edge.
    let first = first_by_key
      .get(key)
      .map_or(0, |t| times.partition_point(|v| v < t));
    let (start, end) = page_bounds(times, stamp, viewport, limit);
    let (start, end) = (start.max(first), end.max(first));
    let rows = series
      .range(&cut.file, start, end)
      .map_err(|e| e.to_string())?;
    let before = series
      .peak_range(&cut.file, first, start)
      .map_err(|e| e.to_string())?;
    data.push((key, series, first, start, end, rows, before));
  }
  let mut wire = FrameWire::new();
  for (key, series, first, start, end, rows, before) in &data {
    let times = &series.times;
    let (start, end) = (*start, *end);
    let prefix = wire.push(WireSection::I16(before));
    let descriptors = rows
      .iter()
      .map(|row| wire.push(WireSection::I16(row)))
      .collect::<Vec<_>>();
    pages.push(serde_json::json!({
      "key": key, "bands": series.bands(), "rows": descriptors, "before": prefix,
      "times": times.range(start..end).copied().collect::<Vec<_>>(),
      "previous": (start > *first).then(|| times[start-1]), "next": times.get(end),
      "sealed": (start..end).take_while(|&i| series.sealed_at(i)).count()
    }));
  }
  let metadata = serde_json::json!({
    "wireVersion":FRAME_WIRE_VERSION, "pages":pages,
    "sequence":cut.sequence, "processedSequence":cut.timeline.processed_sequence,
    "bandCentersHz": data.first().map(|(_,series,..)| series.centers()),
    "readUs":started.elapsed().as_micros(), "viewport":viewport
  });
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
mod replay;

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn unpublished_replacement_preserves_the_shared_archive_until_measurement() {
    let session = Session::new(std::env::temp_dir());
    let original = session.prepare(None, 48000)().unwrap().suspend(48000);
    let old = session.views.lock().unwrap().clone();
    let before = session.reload_history().unwrap();
    drop(session.prepare(None, 44100));
    assert!(Arc::ptr_eq(&old, &session.views.lock().unwrap()));
    assert_eq!(session.reload_history().unwrap(), before);
    let publish = session.prepare(None, 44100);
    assert_eq!(session.reload_history().unwrap(), before);
    let replacement = publish().unwrap();
    assert_ne!(original.generation, replacement.generation);
    assert_eq!(
      session.reload_history().unwrap()["generation"],
      replacement.generation
    );
  }

  #[test]
  fn reload_settles_a_file_rule_change_once_before_returning_stopped_history() {
    let state = crate::state::AppState::default();
    let session = Session::new(std::env::temp_dir());
    let old = session.views.lock().unwrap().clone();
    let control = &state.live.control;
    control.lock().unwrap().open(7, false);
    assert!(control.lock().unwrap().defer_clear().is_err());
    control.lock().unwrap().close(7);
    let before = control.lock().unwrap().inspect();
    assert!(reset_paused_live(&state, Some(&session), true)
      .unwrap()
      .is_none());
    assert!(Arc::ptr_eq(&old, &session.views.lock().unwrap()));
    control.lock().unwrap().defer_clear().unwrap();
    let retired = reset_paused_live(&state, Some(&session), true)
      .unwrap()
      .unwrap();
    assert_eq!(
      retired,
      session.views.lock().unwrap().lock().unwrap().snapshot()
    );
    assert_ne!(retired.stamp, old.lock().unwrap().snapshot().stamp);
    assert!(retired.position.is_none());
    assert!(!Arc::ptr_eq(&old, &session.views.lock().unwrap()));
    assert!(reset_paused_live(&state, Some(&session), true)
      .unwrap()
      .is_none());
    assert_eq!(
      control.lock().unwrap().inspect().measurement_id,
      before.measurement_id + 1
    );
  }

  #[test]
  fn stalled_followers_hold_only_one_wakeup_and_old_ids_cannot_rearm() {
    let clients = Subscribers::default();
    let (tx, rx) = std::sync::mpsc::channel();
    let updates = tauri::ipc::Channel::new(move |_| {
      tx.send(()).unwrap();
      Ok(())
    });
    let id = updates.id();
    clients.lock().unwrap().insert(
      ("main".into(), None),
      Follower {
        updates,
        outstanding: false,
      },
    );
    for n in 0..10000 {
      notify_readers(&clients, n);
    }
    acknowledge_wakeup(&clients, &("main".into(), None), id.wrapping_add(1));
    notify_readers(&clients, 10000);
    assert_eq!(rx.try_iter().count(), 1);
    acknowledge_wakeup(&clients, &("main".into(), None), id);
    notify_readers(&clients, 10001);
    assert_eq!(rx.try_iter().count(), 1);
  }

  #[test]
  fn pressure_is_atomic_across_keys_and_preserves_frozen_rows() {
    let mut file = Blocks::new();
    let mut live = Cut {
      sample_rate: 48000,
      grid: Arc::default(),
      timeline: Timeline::default(),
      file: Arc::new(file.file.try_clone().unwrap()),
      _archive_pin: Arc::default(),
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
            packets: &[],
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
          packets: &[],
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
          packets: &[],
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
            packets: &[],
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
        sample_rate: 48000,
        grid: Arc::default(),
        timeline: Timeline::default(),
        file: Arc::new(file.file.try_clone().unwrap()),
        _archive_pin: Arc::default(),
        keys: Index::from([("key".into(), series)]),
        sequence: 3,
      })),
      ..Default::default()
    };
    let before = views.live.clone().unwrap();
    views.shorten(40);
    assert_eq!(before.keys["key"].times.len(), 3);
    assert_eq!(views.live.as_ref().unwrap().keys["key"].times.len(), 1);
    views.shorten(0);
    assert!(views.live.is_none());
    assert_eq!(before.keys["key"].times.len(), 3);
  }

  #[cfg(all(windows, feature = "dev-identity"))]
  #[test]
  fn dev_memory_observes_only_published_buffers_without_waiting_for_a_busy_writer() {
    let session = Session::new(Default::default());
    let views = session.views.lock().unwrap().clone();
    let mut file = Blocks::new();
    let mut timeline = Timeline::default();
    let mut series = Series::default();
    let entry = SpectrumVisualEntry {
      smooth_db: vec![-10.],
      smooth_db_b: vec![],
    };
    for frame in 1..=64 {
      let time = frame * 40;
      let data = [0; 8];
      let lease = timeline.prepare(&mut file, &data).unwrap();
      timeline.commit(time, frame, &data, lease, &[]);
      series.append(&mut file, time, &[100.], &entry).unwrap();
    }
    let cut = Arc::new(Cut {
      sample_rate: 48000,
      grid: Arc::default(),
      timeline,
      file: Arc::new(file.file.try_clone().unwrap()),
      _archive_pin: Arc::default(),
      keys: Index::from([("key".into(), series)]),
      sequence: 64,
    });
    {
      let mut writer = views.lock().unwrap();
      writer.live = Some(cut.clone());
      assert_eq!(session.buffer_bytes(), None);
    }
    let (timeline, spectrum) = session.buffer_bytes().unwrap();
    assert!(timeline >= 64 * 3 * 8);
    assert!(spectrum >= 64 * 2 * 8);
    assert_eq!(Arc::strong_count(&cut), 2);
    views.lock().unwrap().shorten(0);
    assert_eq!(session.buffer_bytes(), Some((0, 0)));
    assert_eq!(Arc::strong_count(&cut), 1);
  }

  #[test]
  fn short_lived_keys_expire_and_do_not_inflate_an_unrelated_page() {
    let mut file = Blocks::new();
    let mut cut = Cut {
      sample_rate: 48000,
      grid: Arc::default(),
      timeline: Timeline::default(),
      file: Arc::new(file.file.try_clone().unwrap()),
      _archive_pin: Arc::default(),
      keys: Index::new(),
      sequence: 0,
    };
    let entry = SpectrumVisualEntry {
      smooth_db: vec![-12., -14.],
      smooth_db_b: vec![],
    };
    for i in 1..=600 {
      let time = i * 100;
      let key = format!("k{i}");
      let status = record(
        &mut file,
        &mut cut,
        &[100., 200.],
        time,
        &Rows::from([(key, entry.clone())]),
        100,
        &Measurement {
          sequence: i,
          clock: time,
          encoded: &[0],
          packets: &[],
        },
      );
      assert_eq!(status, Status::Ready);
      cut.keys.retain(|_, series| series.keep(time, 10000));
      assert!(cut.keys.len() <= 101);
      cut.sequence = i;
    }
    let selected = HashSet::from(["k510".to_owned()]);
    let page = encode_page(&cut, 51000, None, &HashMap::new(), &selected).unwrap();
    let len = u32::from_le_bytes(page[..4].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&page[4..4 + len]).unwrap();
    assert_eq!(meta["pages"].as_array().unwrap().len(), 1);
    assert_eq!(meta["pages"][0]["key"], "k510");
    assert_eq!(meta["pages"][0]["times"][0], 51000);
    assert!(page.len() < 1024);
    assert!(!cut.keys.contains_key("k499"));
    assert!(cut.keys.contains_key("k500"));
    assert_eq!(
      cut.keys["k510"].range(&cut.file, 0, 1).unwrap(),
      vec![vec![-1200, -1400]]
    );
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
      sample_rate: 48000,
      grid: Arc::default(),
      timeline: Timeline::default(),
      file: Arc::new(file.file.try_clone().unwrap()),
      _archive_pin: Arc::default(),
      keys,
      sequence: 3200,
    };
    assert_eq!(cut.keys["ms"].times.len(), 3000);
    let bytes = encode_page(
      &cut,
      126000,
      Some([67960., 127960.]),
      &HashMap::new(),
      &cut.keys.keys().cloned().collect(),
    )
    .unwrap();
    let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + len]).unwrap();
    let mut offset = (len + 4).next_multiple_of(8);
    for page in meta["pages"].as_array().unwrap() {
      assert_eq!(page["times"].as_array().unwrap().len(), 1502);
      assert_eq!(page["times"][0], 67920);
      assert!(page.get("decay").is_none());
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

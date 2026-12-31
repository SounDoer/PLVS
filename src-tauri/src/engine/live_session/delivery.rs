//! One meter producer. Every attachment owns its own queue and cumulative credit.
//! No encoder, transport call or wait for a reader runs on the meter worker.
use super::demand::{self, Plan, Registry};
use super::{Boundary, StreamProgress};
use crate::ipc::types::AnalysisRequests;
use crate::{
  audio::cpal_backend::{frame_inflight_exceeds, MAX_FRAMES_INFLIGHT},
  engine::{history_timeline::Observation, live_history::Progress},
  ipc::{frame_encode::encode_live_frame, types::AudioFramePayload},
  state::UiFrameDiagnosticsCounters,
};
use std::{
  collections::VecDeque,
  sync::{
    atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
    mpsc::{sync_channel, SyncSender},
    Arc, Mutex,
  },
  thread,
};
use tauri::ipc::InvokeResponseBody;

// Budget the variable data before enqueue, including the copy retained by a stalled
// WebView. A frame over half the budget could strand the six-frame ack heartbeat.
const BYTE_LIMIT: usize = 64 * 1024 * 1024;
const LOSS_LIMIT: u64 = 120;

fn reservation(f: &AudioFramePayload) -> usize {
  debug_assert!(f.visual_hist_batch.is_empty() && f.loudness_hist_batch.is_empty());
  // Scalar envelope and section descriptors, plus room for JSON decimal numbers
  // and escaping. Live Spectrum and Stereo Map arrays travel as packed f32.
  let mut bytes = 8192
    + 8
      * (Observation::bytes(f)
        + f.dialogue_detection_error.as_ref().map_or(0, String::len)
        + 8
          * (f.true_peak_max_by_channel.len()
            + f.sample_peak_max_by_channel.len()
            + f.band_grid_centers_hz.len()));
  for (key, row) in &f.spectrum_results_by_key {
    bytes += 512
      + 6 * key.len()
      + 4 * (row.smooth_db.len() + row.smooth_db_b.len() + row.peak_db.len() + row.peak_db_b.len());
  }
  for (key, row) in &f.stereo_map_results_by_key {
    bytes += 512 + 6 * key.len() + 4 * (row.pl.len() + row.pr.len() + row.c.len());
  }
  for (key, row) in &f.vectorscope_results_by_key {
    bytes += 512 + 6 * (key.len() + row.path.len());
  }
  if let Some(v) = &f.visual_hist_tick {
    bytes +=
      512 * (v.spectrum_by_key.len() + v.stereo_map_by_key.len() + v.vectorscope_by_key.len());
  }
  bytes
}

// Sequence numbers are stream-local. Storage stays charged to the registration
// from enqueue through acknowledgement, even across a capture restart.
#[derive(Default)]
struct Backlog {
  bytes: AtomicUsize,
  frames: AtomicUsize,
  losses: AtomicUsize,
}

struct Queued {
  backlog: Arc<Backlog>,
  bytes: usize,
}

impl Backlog {
  // The meter is the only producer. The worker can only reduce these counts.
  fn reserve(self: &Arc<Self>, bytes: usize) -> Option<Queued> {
    if bytes == 0 {
      if self.losses.load(Ordering::Relaxed) >= LOSS_LIMIT as usize {
        return None;
      }
      self.losses.fetch_add(1, Ordering::Relaxed);
    } else {
      if self.frames.load(Ordering::Relaxed) >= MAX_FRAMES_INFLIGHT as usize
        || self.bytes.load(Ordering::Relaxed) + bytes > BYTE_LIMIT
      {
        return None;
      }
      self.frames.fetch_add(1, Ordering::Relaxed);
      self.bytes.fetch_add(bytes, Ordering::Relaxed);
    }
    Some(Queued {
      backlog: self.clone(),
      bytes,
    })
  }
}

impl Drop for Queued {
  fn drop(&mut self) {
    if self.bytes == 0 {
      self.backlog.losses.fetch_sub(1, Ordering::Relaxed);
    } else {
      self.backlog.bytes.fetch_sub(self.bytes, Ordering::Relaxed);
      self.backlog.frames.fetch_sub(1, Ordering::Relaxed);
    }
  }
}

enum Message {
  Changed,
  Frame {
    seq: u64,
    frame: Arc<AudioFramePayload>,
    _queued: Queued,
    projection: Option<Arc<AnalysisRequests>>,
    version: Option<u64>,
    history: Progress,
    boundary: Boundary,
    eager_ack: bool,
    bytes: usize,
  },
  Loss {
    seq: u64,
    chunks: u64,
    _queued: Queued,
    boundary: Boundary,
  },
}

struct Encoded {
  body: InvokeResponseBody,
  frame: Option<u64>,
  loss: Option<u64>,
  charge: Option<Queued>,
}

impl Encoded {
  fn issue(&self, progress: &StreamProgress) {
    if let Some(seq) = self.frame {
      progress.issued(seq);
    }
    if let Some(seq) = self.loss {
      progress.losses_sent.store(seq, Ordering::Release);
    }
  }
}

impl Message {
  fn stream(&self) -> Option<u32> {
    match self {
      Self::Frame { boundary, .. } | Self::Loss { boundary, .. } => boundary.stream_id,
      Self::Changed => None,
    }
  }

  fn encode(self) -> Result<Encoded, String> {
    match self {
      Self::Changed => Ok(Encoded {
        body: InvokeResponseBody::Json(r#"{"readerStateChanged":true}"#.into()),
        frame: None,
        loss: None,
        charge: None,
      }),
      Self::Frame {
        seq,
        mut frame,
        projection,
        version,
        history,
        boundary,
        eager_ack,
        bytes,
        _queued,
      } => {
        let projected = projection.is_some() && frame.visual_hist_tick.is_some();
        if let Some(r) = projection {
          demand::project(Arc::make_mut(&mut frame), &r);
        }
        let body = encode_live_frame(
          &frame,
          Some(history),
          Some(boundary),
          seq,
          eager_ack,
          version,
          projected,
        )
        .map_err(|e| e.to_string())?;
        if body.len() > bytes {
          return Err("Live frame exceeded its reserved wire size".into());
        }
        Ok(Encoded {
          body: InvokeResponseBody::Raw(body),
          frame: Some(seq),
          loss: None,
          charge: Some(_queued),
        })
      }
      Self::Loss {
        seq,
        chunks,
        boundary,
        _queued,
      } => {
        let marker =
          serde_json::json!({"droppedChunks":chunks,"lossSeq":seq,"liveBoundary":boundary});
        Ok(Encoded {
          body: InvokeResponseBody::Json(marker.to_string()),
          frame: None,
          loss: Some(seq),
          charge: Some(_queued),
        })
      }
    }
  }
}

struct Subscription {
  display: u64,
  outgoing: SyncSender<Message>,
  progress: Arc<StreamProgress>,
  frames: u64,
  losses: u64,
  pending_loss: Option<(u64, u64)>,
  backlog: Arc<Backlog>,
  charged: VecDeque<(u64, usize)>,
  bytes: usize,
  skipped: u64,
  boundary: Option<Boundary>,
}

impl Subscription {
  fn new(display: u64, outgoing: SyncSender<Message>, progress: Arc<StreamProgress>) -> Self {
    Self {
      display,
      outgoing,
      progress,
      frames: 0,
      losses: 0,
      pending_loss: None,
      backlog: Arc::default(),
      charged: VecDeque::with_capacity(MAX_FRAMES_INFLIGHT as usize),
      bytes: 0,
      skipped: 0,
      boundary: None,
    }
  }

  // A reset lies at the same measurement position for every reader, but the
  // number of ordered messages preceding it depends on that reader's stalls.
  fn ordered(&mut self, mut current: Boundary) -> Boundary {
    if let Some(last) = self.boundary {
      if last.reset_version == current.reset_version {
        current.after_messages = last.after_messages;
        return current;
      }
    }
    current.after_messages = self.frames + self.losses;
    self
      .progress
      .reset_after
      .store(current.after_messages, Ordering::Relaxed);
    self
      .progress
      .reset_version
      .store(current.reset_version, Ordering::Release);
    self.boundary = Some(current);
    current
  }

  fn report(&mut self, chunks: u64, boundary: Boundary) {
    // At most one coalesced count. Clear retires the old measurement, while
    // peak-only resets leave its loss warning intact.
    let previous = self
      .pending_loss
      .filter(|(id, _)| *id == boundary.measurement_id)
      .map_or(0, |(_, count)| count);
    let chunks = previous.saturating_add(chunks);
    self.pending_loss = None;
    if chunks == 0 {
      return;
    }
    self.pending_loss = Some((boundary.measurement_id, chunks));
    let boundary = self.ordered(boundary);
    let seq = self.losses + 1;
    if self.losses - self.progress.losses_acked.load(Ordering::Acquire) < LOSS_LIMIT
      && self.enqueue(0, |charge| Message::Loss {
        seq,
        chunks,
        boundary,
        _queued: charge,
      })
    {
      self.losses = seq;
      self
        .progress
        .queued
        .store(self.frames + self.losses, Ordering::Release);
      self.pending_loss = None;
    }
  }

  fn enqueue(&self, bytes: usize, build: impl FnOnce(Queued) -> Message) -> bool {
    let Some(charge) = self.backlog.reserve(bytes) else {
      return false;
    };
    self.outgoing.try_send(build(charge)).is_ok()
  }

  fn frame(
    &mut self,
    frame: &Arc<AudioFramePayload>,
    history: Progress,
    boundary: Boundary,
    bytes: usize,
    plan: &Plan,
  ) -> bool {
    if self.pending_loss.is_some() {
      self.report(0, boundary);
    }
    let boundary = self.ordered(boundary);
    let ack = self.progress.acknowledged.load(Ordering::Acquire);
    while self.charged.front().is_some_and(|(seq, _)| *seq <= ack) {
      self.bytes -= self.charged.pop_front().unwrap().1;
    }
    let seq = self.frames + 1;
    if frame_inflight_exceeds(self.frames, ack, MAX_FRAMES_INFLIGHT)
      || bytes > BYTE_LIMIT / 2
      || self.bytes + bytes > BYTE_LIMIT
      || !self.enqueue(bytes, |charge| Message::Frame {
        _queued: charge,
        seq,
        frame: frame.clone(),
        history,
        boundary,
        bytes,
        projection: plan.projection(self.display),
        version: plan.routes.get(&self.display).map(|(v, _)| *v),
        eager_ack: self.bytes + bytes >= BYTE_LIMIT / 2,
      })
    {
      self.skipped += 1;
      return false;
    }
    self.frames = seq;
    self
      .progress
      .queued
      .store(self.frames + self.losses, Ordering::Release);
    self.charged.push_back((seq, bytes));
    self.bytes += bytes;
    true
  }
}

// A registration spans capture opens. Only the meter worker ever touches
// producer state. IPC callers take a copy of the current stream's credit
// handle and never hold it across a transport call.
pub(super) struct Port {
  pub(super) desktop_stream: Option<u32>,
  producer: Mutex<Subscription>,
  current: Mutex<Arc<StreamProgress>>,
  outstanding: Mutex<VecDeque<(u32, u64, Queued)>>,
  grid_stream: AtomicU32,
  stream: AtomicU32,
  notified: AtomicBool,
  wake_queued: AtomicBool,
  wake: SyncSender<Message>,
}

impl Port {
  pub(super) fn start(
    id: u64,
    desktop: Option<(u32, Arc<UiFrameDiagnosticsCounters>)>,
    send: impl Fn(InvokeResponseBody) -> Result<(), String> + Send + 'static,
    failed: impl FnOnce() + Send + 'static,
  ) -> Result<Arc<Self>, String> {
    // Reserve a slot for a coalesced control notification even at full credit.
    let (tx, rx) = sync_channel((MAX_FRAMES_INFLIGHT + LOSS_LIMIT + 1) as usize);
    let initial = StreamProgress::new(0);
    let port = Arc::new(Self {
      desktop_stream: desktop.as_ref().map(|(id, _)| *id),
      wake: tx.clone(),
      notified: Default::default(),
      wake_queued: Default::default(),
      stream: Default::default(),
      producer: Mutex::new(Subscription::new(id, tx, initial.clone())),
      current: Mutex::new(initial),
      outstanding: Default::default(),
      grid_stream: Default::default(),
    });
    let target = Arc::downgrade(&port);
    thread::Builder::new()
      .name("live-reader".into())
      .spawn(move || {
        let run = || -> Result<(), String> {
          while let Ok(message) = rx.recv() {
            let stream = message.stream();
            let Some(port) = target.upgrade() else { break };
            if stream.is_none() {
              port.wake_queued.store(false, Ordering::Release);
            }
            if stream.is_some_and(|id| id != port.stream.load(Ordering::Acquire)) {
              continue;
            }
            drop(port);
            let mut encoded = message.encode()?;
            let Some(port) = target.upgrade() else { break };
            if let Some(id) = stream {
              let progress = port.progress();
              if progress.id != id || id != port.stream.load(Ordering::Acquire) {
                continue;
              }
              let mut outstanding = port.outstanding.lock().unwrap_or_else(|e| e.into_inner());
              encoded.issue(&progress);
              if let Some(charge) = encoded.charge.take() {
                outstanding.push_back((id, encoded.frame.or(encoded.loss).unwrap(), charge));
              }
            }
            drop(port);
            send(encoded.body)?;
            if let (Some(seq), Some((_, diagnostics)), Some(port)) =
              (encoded.frame, &desktop, target.upgrade())
            {
              diagnostics.record_sent(seq, port.progress().acknowledged.load(Ordering::Relaxed));
            }
          }
          Ok(())
        };
        if let Err(error) = run() {
          failed();
          log::warn!("Live reader disconnected: {error}");
        }
      })
      .map_err(|e| e.to_string())?;
    Ok(port)
  }

  pub(super) fn observe(&self, stream: Option<u32>) {
    self.stream.store(stream.unwrap_or(0), Ordering::Release);
    self.notified.store(false, Ordering::Release);
  }

  pub(super) fn changed(&self, stream: Option<u32>) {
    self.stream.store(stream.unwrap_or(0), Ordering::Release);
    if !self.notified.swap(true, Ordering::AcqRel) && !self.wake_queued.swap(true, Ordering::AcqRel)
    {
      let _ = self.wake.try_send(Message::Changed);
    }
  }

  pub(super) fn progress(&self) -> Arc<StreamProgress> {
    self
      .current
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .clone()
  }

  pub(super) fn acknowledge(&self, stream: u32, seq: u64, loss: Option<u64>) {
    let number = loss.unwrap_or(seq);
    let mut outstanding = self.outstanding.lock().unwrap_or_else(|e| e.into_inner());
    let same = |id: u32, charge: &Queued| id == stream && (charge.bytes == 0) == loss.is_some();
    // An old stream may return its own issued credit, never a future
    // reservation or the same sequence number on a replacement stream.
    if !outstanding
      .iter()
      .any(|(id, n, q)| same(*id, q) && *n == number)
    {
      return;
    }
    outstanding.retain(|(id, n, q)| !same(*id, q) || *n > number);
    let p = self.progress();
    if let Some(loss) = loss {
      p.acknowledge_loss(stream, loss);
    } else {
      p.acknowledge(stream, seq);
    }
  }

  fn offer(&self, boundary: Boundary, publish: impl FnOnce(&mut Subscription)) {
    let Some(stream) = boundary.stream_id else {
      return;
    };
    if self.desktop_stream.is_some_and(|id| id != stream) {
      return;
    }
    let mut sub = self.producer.lock().unwrap_or_else(|e| e.into_inner());
    if sub.progress.id != stream {
      let fresh = StreamProgress::new(stream);
      *self.current.lock().unwrap_or_else(|e| e.into_inner()) = fresh.clone();
      let backlog = sub.backlog.clone();
      *sub = Subscription::new(sub.display, sub.outgoing.clone(), fresh);
      sub.backlog = backlog;
    }
    publish(&mut sub);
  }
}

#[derive(Default)]
pub(crate) struct Delivery {
  registry: Arc<Mutex<Registry>>,
  grid: Vec<f64>,
  grid_id: u64,
}

impl Delivery {
  pub(crate) fn new(registry: Arc<Mutex<Registry>>) -> Self {
    Self {
      registry,
      ..Default::default()
    }
  }

  pub fn desktop_messages(&self, stream: u32) -> u64 {
    let plan = self
      .registry
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .plan
      .clone();
    plan
      .routes
      .values()
      .filter_map(|(_, port)| port.upgrade())
      .find(|port| port.desktop_stream == Some(stream))
      .map_or(0, |port| port.progress().queued.load(Ordering::Acquire))
  }

  pub fn losses(&mut self, chunks: u64, boundary: Boundary) {
    let plan = self
      .registry
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .plan
      .clone();
    for port in plan.routes.values().filter_map(|(_, port)| port.upgrade()) {
      port.offer(boundary, |reader| reader.report(chunks, boundary));
    }
  }

  // None means there was no Desktop sink. Measurement continues even with no sinks.
  pub fn publish(
    &mut self,
    mut frame: AudioFramePayload,
    history: Progress,
    boundary: Boundary,
    plan: &Plan,
  ) -> Option<bool> {
    if !frame.band_grid_centers_hz.is_empty() {
      self.grid.clone_from(&frame.band_grid_centers_hz);
      self.grid_id = frame.band_grid_id;
    } else if self.grid_id == frame.band_grid_id
      && plan
        .routes
        .values()
        .filter_map(|(_, port)| port.upgrade())
        .any(|p| Some(p.grid_stream.load(Ordering::Relaxed)) != boundary.stream_id)
    {
      frame.band_grid_centers_hz.clone_from(&self.grid);
    }
    let bytes = reservation(&frame);
    let frame = Arc::new(frame);
    let mut desktop = None;
    for port in plan.routes.values().filter_map(|(_, port)| port.upgrade()) {
      port.offer(boundary, |reader| {
        let accepted = reader.frame(&frame, history, boundary, bytes, plan);
        if port.desktop_stream.is_some() {
          desktop = Some(accepted);
        }
        if accepted && !frame.band_grid_centers_hz.is_empty() {
          port
            .grid_stream
            .store(reader.progress.id, Ordering::Relaxed);
        }
      });
    }
    desktop
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn frame() -> AudioFramePayload {
    crate::engine::MeterPipeline::new(48000, 2)
      .push_pcm_f32_with_requests(
        &[0.; 9600],
        &Default::default(),
        None,
        false,
        Default::default(),
      )
      .unwrap()
  }

  #[test]
  fn pending_bytes_and_reserved_wakeup_survive_an_unconsumed_stream_change() {
    let (started, blocked) = sync_channel(1);
    let (release, go) = sync_channel(1);
    let port = Port::start(
      1,
      None,
      move |_| {
        started.try_send(()).ok();
        go.recv().map_err(|e| e.to_string())
      },
      || {},
    )
    .unwrap();
    port.changed(Some(10));
    blocked
      .recv_timeout(std::time::Duration::from_secs(2))
      .unwrap();
    let f = Arc::new(frame());
    for (stream, expected) in [(10, true), (11, true), (12, false)] {
      let boundary = Boundary {
        stream_id: Some(stream),
        ..Default::default()
      };
      port.observe(Some(stream));
      port.changed(Some(stream));
      port.offer(boundary, |r| {
        assert_eq!(
          r.frame(
            &f,
            Progress::default(),
            boundary,
            BYTE_LIMIT / 2,
            &Plan::default()
          ),
          expected
        )
      });
    }
    drop(port);
    release.send(()).unwrap();
  }

  #[test]
  fn sent_credit_survives_restart_until_the_original_stream_acknowledges() {
    let (sent, received) = sync_channel(4);
    let port = Port::start(
      1,
      None,
      move |_| sent.send(()).map_err(|e| e.to_string()),
      || {},
    )
    .unwrap();
    let f = Arc::new(frame());
    let send = |stream, expected| {
      let boundary = Boundary {
        stream_id: Some(stream),
        ..Default::default()
      };
      port.observe(Some(stream));
      port.offer(boundary, |r| {
        assert_eq!(
          r.frame(
            &f,
            Progress::default(),
            boundary,
            BYTE_LIMIT / 2,
            &Plan::default()
          ),
          expected
        );
      });
      if expected {
        received
          .recv_timeout(std::time::Duration::from_secs(2))
          .unwrap();
      }
    };
    send(10, true);
    send(11, true);
    port.acknowledge(10, 2, None);
    port.acknowledge(11, 0, Some(1));
    send(12, false);
    port.acknowledge(10, 1, None);
    send(12, true);
    port.acknowledge(10, 1, None);
    send(12, false);
    port.acknowledge(11, 1, None);
    send(12, true);
  }

  #[test]
  fn blocked_desktop_does_not_hold_back_external_frames() {
    block_one_reader(true);
  }

  #[test]
  fn blocked_external_does_not_hold_back_desktop_frames() {
    block_one_reader(false);
  }

  fn block_one_reader(block_desktop: bool) {
    use crate::engine::{live_history::Session, live_session::LiveSession};
    use std::time::Duration;
    let live = LiveSession::default();
    let history = Session::new(std::env::temp_dir());
    let boundary = live.control.lock().unwrap().open(10, false);
    let attach = |desktop: bool| {
      // With a rendezvous channel a reader cannot complete a send until
      // its consumer is ready. Both registrations belong to one Workbench.
      let (tx, rx) = sync_channel(0);
      let state = live
        .attach_reader(
          "main",
          &history,
          None,
          desktop.then(|| (10, Arc::default())),
          move |m| tx.send(m).map_err(|e| e.to_string()),
        )
        .unwrap();
      (state.reader_id, rx)
    };
    let (slow, stalled) = attach(block_desktop);
    let (fast, ready) = attach(!block_desktop);
    let mut delivery = Delivery::new(live.requests.clone());
    let plan = live.requests.lock().unwrap().plan.clone();
    let frame = frame();
    let wait = Duration::from_secs(3);
    for seq in 1..=MAX_FRAMES_INFLIGHT + 2 {
      assert_eq!(
        delivery.publish(frame.clone(), Progress::default(), boundary, &plan),
        Some(!block_desktop || seq <= MAX_FRAMES_INFLIGHT)
      );
      ready.recv_timeout(wait).unwrap();
      live.readers.ack("main", fast, 10, seq, None).unwrap();
    }
    // Returning credit must restore the stalled route without a new registration.
    for seq in 1..=MAX_FRAMES_INFLIGHT {
      stalled.recv_timeout(wait).unwrap();
      live.readers.ack("main", slow, 10, seq, None).unwrap();
    }
    assert_eq!(
      delivery.publish(frame, Progress::default(), boundary, &plan),
      Some(true)
    );
    ready.recv_timeout(wait).unwrap();
    stalled.recv_timeout(wait).unwrap();
    live.readers.detach_window("main");
  }

  #[test]
  fn desktop_send_failure_retires_only_that_reader_until_rejoin() {
    use crate::engine::{live_history::Session, live_session::LiveSession};
    use std::time::{Duration, Instant};
    let live = LiveSession::default();
    let history = Session::new(std::env::temp_dir());
    let boundary = live.control.lock().unwrap().open(10, false);
    let mut delivery = Delivery::new(live.requests.clone());
    let first = live
      .attach_reader("main", &history, None, Some((10, Arc::default())), |_| {
        Err("retired".into())
      })
      .unwrap();
    let plan = live.requests.lock().unwrap().plan.clone();
    assert_eq!(
      delivery.publish(frame(), Progress::default(), boundary, &plan),
      Some(true)
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    while live
      .readers
      .ack("main", first.reader_id, 10, 0, None)
      .is_ok()
    {
      assert!(Instant::now() < deadline);
      thread::yield_now();
    }
    let (tx, rx) = sync_channel(2);
    let joined = live
      .attach_reader("main", &history, None, None, move |m| {
        tx.send(m).map_err(|e| e.to_string())
      })
      .unwrap();
    let plan = live.requests.lock().unwrap().plan.clone();
    let f = frame();
    assert_eq!(
      delivery.publish(f.clone(), Progress::default(), boundary, &plan),
      None
    );
    assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok());
    let (tx, desktop) = sync_channel(1);
    live
      .attach_reader(
        "main",
        &history,
        None,
        Some((10, Arc::default())),
        move |m| tx.send(m).map_err(|e| e.to_string()),
      )
      .unwrap();
    let plan = live.requests.lock().unwrap().plan.clone();
    assert_eq!(
      delivery.publish(f, Progress::default(), boundary, &plan),
      Some(true)
    );
    assert!(desktop.recv_timeout(Duration::from_secs(2)).is_ok());
    assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok());
    live.readers.detach("main", joined.reader_id);
    drop(delivery);
  }

  #[test]
  fn byte_pressure_releases_only_issued_credit_and_losses_have_a_separate_limit() {
    let progress = StreamProgress::new(1);
    let (tx, incoming) = sync_channel(240);
    let frame = Arc::new(frame());
    let boundary = Boundary::default();
    let reader = &mut Subscription::new(0, tx, progress.clone());
    let send = |r: &mut Subscription| {
      r.frame(
        &frame,
        Progress::default(),
        boundary,
        BYTE_LIMIT / 2,
        &Plan::default(),
      )
    };
    assert!(send(reader));
    assert!(send(reader));
    progress.acknowledge(1, 2);
    assert!(!send(reader));
    assert_eq!(reader.bytes, BYTE_LIMIT);
    assert!(matches!(
      incoming.try_recv(),
      Ok(Message::Frame {
        seq: 1,
        eager_ack: true,
        ..
      })
    ));
    progress.issued(1);
    progress.acknowledge(1, 1);
    assert!(send(reader));
    assert_eq!(reader.skipped, 1);
    for _ in 0..=LOSS_LIMIT {
      reader.report(3, boundary);
    }
    assert_eq!(reader.frames + reader.losses, 3 + LOSS_LIMIT);
    // The worker must dequeue a loss before the client can return its credit.
    assert!(matches!(
      incoming.try_recv(),
      Ok(Message::Frame { seq: 2, .. })
    ));
    assert!(matches!(
      incoming.try_recv(),
      Ok(Message::Frame { seq: 3, .. })
    ));
    assert!(matches!(
      incoming.try_recv(),
      Ok(Message::Loss { seq: 1, .. })
    ));
    progress.losses_sent.store(1, Ordering::Release);
    progress.acknowledge_loss(2, 1);
    progress.acknowledge_loss(1, 2);
    reader.report(3, boundary);
    assert_eq!(reader.frames + reader.losses, 3 + LOSS_LIMIT);
    assert_eq!(reader.pending_loss, Some((0, 6)));
    progress.acknowledge_loss(1, 1);
    reader.report(3, boundary);
    assert_eq!(reader.pending_loss, None);
    assert_eq!(reader.frames + reader.losses, 4 + LOSS_LIMIT);
    assert_eq!(progress.acknowledged.load(Ordering::Relaxed), 1);
  }

  #[test]
  fn changing_demand_does_not_replace_a_reader_or_relabel_queued_frames() {
    let registry = Arc::new(Mutex::new(Registry::default()));
    let peer = demand::Lease::new(&registry).unwrap();
    let (outgoing, incoming) = sync_channel(2);
    let mut reader = Subscription::new(peer.id, outgoing, StreamProgress::new(1));
    let f = Arc::new(frame());
    let send = |r: &mut Subscription, plan: &Plan| {
      r.frame(
        &f,
        Progress::default(),
        Boundary::default(),
        reservation(&f),
        plan,
      )
    };
    registry
      .lock()
      .unwrap()
      .desktop(AnalysisRequests {
        spectral_waveform: true,
        ..Default::default()
      })
      .unwrap();
    let handle = peer.configuration();
    let extra = AnalysisRequests {
      spatial_frequency: true,
      ..Default::default()
    };
    assert_eq!(handle.replace(0, Some(extra)), Ok(1));
    let plan = registry.lock().unwrap().plan.clone();
    assert!(plan.union.spatial_frequency);
    assert!(plan.projection(0).is_some());
    assert!(send(&mut reader, &plan));
    assert_eq!(handle.replace(1, None), Ok(2));
    let next = registry.lock().unwrap().plan.clone();
    assert!(!next.union.spatial_frequency);
    assert!(send(&mut reader, &next));
    let first = incoming.try_recv().unwrap();
    assert!(matches!(
      &first,
      Message::Frame {
        seq: 1, projection: Some(r), ..
      } if r.spatial_frequency && !r.spectral_waveform
    ));
    let InvokeResponseBody::Raw(bytes) = first.encode().unwrap().body else {
      panic!()
    };
    let size = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + size]).unwrap();
    assert_eq!(meta["historyProjected"], true);
    assert!(matches!(
      incoming.try_recv(),
      Ok(Message::Frame {
        seq: 2,
        projection: None,
        ..
      })
    ));
    drop(peer);
    assert!(handle
      .replace(2, Some(AnalysisRequests::default()))
      .is_err());
  }

  #[test]
  fn rejoining_readers_get_grid_and_local_reset_position_without_inheriting_credit() {
    use crate::engine::{live_history::Session, live_session::LiveSession};
    let session = LiveSession::default();
    let history = Session::new(std::env::temp_dir());
    let mut delivery = Delivery::default();
    let mut f = frame();
    f.band_grid_id = 48;
    f.band_grid_centers_hz = vec![100., 200.];
    let first = session.control.lock().unwrap().open(1, false);
    // No Desktop and no other consumers yet.
    assert_eq!(
      delivery.publish(f.clone(), Progress::default(), first, &Plan::default()),
      None
    );
    f.band_grid_centers_hz.clear();
    let mut retired = 0;
    for version in 3..60 {
      let (tx, rx) = sync_channel(1);
      let id = session
        .attach_reader("probe", &history, None, None, move |message| {
          tx.send(message).map_err(|e| e.to_string())
        })
        .unwrap()
        .reader_id;
      session.readers.detach("probe", retired);
      assert!(session.readers.ack("probe", retired, 1, 1, None).is_err());
      let reset = Boundary {
        reset_version: version,
        after_messages: 77,
        ..first
      };
      let plan = session.requests.lock().unwrap().plan.clone();
      assert_eq!(plan.routes.len(), 1);
      assert_eq!(
        delivery.publish(f.clone(), Progress::default(), reset, &plan),
        None
      );
      let InvokeResponseBody::Raw(bytes) =
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap()
      else {
        panic!()
      };
      let size = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
      let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + size]).unwrap();
      assert_eq!(meta["seq"], 1);
      assert_eq!(meta["liveBoundary"]["afterMessages"], 0);
      assert_eq!(meta["bandGridCentersHz"], serde_json::json!([100., 200.]));
      let port = plan.routes[&id].1.upgrade().unwrap();
      assert_eq!(port.progress().acknowledged.load(Ordering::Relaxed), 0);
      drop(port);
      session.readers.detach("probe", id);
      assert!(plan.routes[&id].1.upgrade().is_none());
      retired = id;
    }
    assert_eq!(delivery.desktop_messages(10), 0);
  }
}

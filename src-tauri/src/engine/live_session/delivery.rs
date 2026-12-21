//! One meter producer. Every attachment owns its own queue and cumulative credit.
//! No encoder, transport call or wait for a reader runs on the meter worker.
use super::demand::{self, Plan, Registry};
use super::{Boundary, LiveOutput, StreamProgress};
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
    mpsc::{sync_channel, Receiver, SyncSender},
    Arc, Mutex,
  },
  thread::{self, JoinHandle},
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

// Credit is stream-local. Queue storage belongs to the registration and can
// still contain the previous stream when a slow transport sees a restart.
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
    _queued: Option<Queued>,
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
    _queued: Option<Queued>,
    boundary: Boundary,
  },
}

struct Encoded {
  body: InvokeResponseBody,
  frame: Option<u64>,
  loss: Option<u64>,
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
        ..
      } => {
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
        )
        .map_err(|e| e.to_string())?;
        if body.len() > bytes {
          return Err("Live frame exceeded its reserved wire size".into());
        }
        Ok(Encoded {
          body: InvokeResponseBody::Raw(body),
          frame: Some(seq),
          loss: None,
        })
      }
      Self::Loss {
        seq,
        chunks,
        boundary,
        ..
      } => {
        let marker =
          serde_json::json!({"droppedChunks":chunks,"lossSeq":seq,"liveBoundary":boundary});
        Ok(Encoded {
          body: InvokeResponseBody::Json(marker.to_string()),
          frame: None,
          loss: Some(seq),
        })
      }
    }
  }
}

struct DesktopReader {
  incoming: Receiver<Message>,
  progress: Arc<StreamProgress>,
}

impl DesktopReader {
  // Keep the worker available for a channel replacement even if the old
  // WebView has gone away. Never hold the replacement lock during a send.
  pub(crate) fn serve(
    self,
    output: &LiveOutput,
    diagnostics: &UiFrameDiagnosticsCounters,
    resumed: bool,
  ) -> Result<(), String> {
    let send = |message: Encoded| -> Result<(), String> {
      let (channel, revision) = {
        let target = self
          .progress
          .replacement
          .lock()
          .map_err(|_| "delivery unavailable")?;
        message.issue(&self.progress);
        if self.progress.disconnected.load(Ordering::Acquire) {
          return Ok(());
        }
        (
          target.as_ref().unwrap_or(&output.main).clone(),
          self.progress.revision.load(Ordering::Relaxed),
        )
      };
      if let Err(error) = channel.send(message.body) {
        let _guard = self
          .progress
          .replacement
          .lock()
          .map_err(|_| "delivery unavailable")?;
        if revision == self.progress.revision.load(Ordering::Relaxed) {
          self.progress.disconnected.store(true, Ordering::Release);
          log::warn!("Desktop delivery suspended until rejoin: {error}");
        }
      } else if let Some(seq) = message.frame {
        diagnostics.record_sent(seq, self.progress.acknowledged.load(Ordering::Relaxed));
      }
      Ok(())
    };
    if !resumed {
      send(Encoded {
        body: InvokeResponseBody::Json(r#"{"sessionRestarted":true}"#.into()),
        frame: None,
        loss: None,
      })?;
    }
    while let Ok(message) = self.incoming.recv() {
      send(message.encode()?)?;
    }
    Ok(())
  }
}

struct Subscription {
  display: u64,
  outgoing: SyncSender<Message>,
  progress: Arc<StreamProgress>,
  frames: u64,
  losses: u64,
  pending_loss: Option<(u64, u64)>,
  backlog: Option<Arc<Backlog>>,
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
      backlog: None,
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

  fn enqueue(&self, bytes: usize, build: impl FnOnce(Option<Queued>) -> Message) -> bool {
    let charge = match &self.backlog {
      Some(backlog) => match backlog.reserve(bytes) {
        Some(charge) => Some(charge),
        None => return false,
      },
      None => None,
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
  producer: Mutex<Subscription>,
  current: Mutex<Arc<StreamProgress>>,
  grid_stream: AtomicU32,
  stream: AtomicU32,
  notified: AtomicBool,
  wake_queued: AtomicBool,
  wake: SyncSender<Message>,
}

impl Port {
  pub(super) fn start(
    id: u64,
    send: impl Fn(InvokeResponseBody) -> Result<(), String> + Send + 'static,
    failed: impl FnOnce() + Send + 'static,
  ) -> Result<Arc<Self>, String> {
    // Reserve a slot for a coalesced control notification even at full credit.
    let (tx, rx) = sync_channel((MAX_FRAMES_INFLIGHT + LOSS_LIMIT + 1) as usize);
    let initial = StreamProgress::new(0);
    let port = Arc::new(Self {
      wake: tx.clone(),
      notified: Default::default(),
      wake_queued: Default::default(),
      stream: Default::default(),
      producer: Mutex::new(Subscription::new(id, tx, initial.clone())),
      current: Mutex::new(initial),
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
            let encoded = message.encode()?;
            let Some(port) = target.upgrade() else { break };
            if let Some(id) = stream {
              let progress = port.progress();
              if progress.id != id || id != port.stream.load(Ordering::Acquire) {
                continue;
              }
              encoded.issue(&progress);
            }
            drop(port);
            send(encoded.body)?;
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

  fn offer(&self, boundary: Boundary, publish: impl FnOnce(&mut Subscription)) {
    let Some(stream) = boundary.stream_id else {
      return;
    };
    let mut sub = self.producer.lock().unwrap_or_else(|e| e.into_inner());
    if sub.progress.id != stream {
      let fresh = StreamProgress::new(stream);
      *self.current.lock().unwrap_or_else(|e| e.into_inner()) = fresh.clone();
      let backlog = sub.backlog.take().unwrap_or_default();
      *sub = Subscription::new(sub.display, sub.outgoing.clone(), fresh);
      sub.backlog = Some(backlog);
    }
    publish(&mut sub);
  }
}

#[derive(Default)]
pub(crate) struct Delivery {
  desktop: Option<Subscription>,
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

  pub fn desktop(
    registry: Arc<Mutex<Registry>>,
    output: Arc<LiveOutput>,
    diagnostics: Arc<UiFrameDiagnosticsCounters>,
    resumed: bool,
  ) -> std::io::Result<(Self, JoinHandle<Result<(), String>>)> {
    output.progress.measured.store(resumed, Ordering::Release);
    let mut delivery = Self::new(registry);
    let reader = delivery.subscribe(output.progress.clone());
    let worker = thread::Builder::new()
      .name("live-desktop".into())
      .spawn(move || reader.serve(&output, &diagnostics, resumed))?;
    Ok((delivery, worker))
  }

  fn subscribe(&mut self, progress: Arc<StreamProgress>) -> DesktopReader {
    let (outgoing, incoming) = sync_channel((MAX_FRAMES_INFLIGHT + LOSS_LIMIT) as usize);
    self.desktop = Some(Subscription::new(0, outgoing, progress.clone()));
    DesktopReader { incoming, progress }
  }

  pub fn desktop_messages(&self) -> u64 {
    self.desktop.as_ref().map_or(0, |r| r.frames + r.losses)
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
    if let Some(reader) = &mut self.desktop {
      if !reader.progress.disconnected.load(Ordering::Acquire) {
        reader.report(chunks, boundary);
      }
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
    let desktop = self
      .desktop
      .as_mut()
      .filter(|r| !r.progress.disconnected.load(Ordering::Acquire));
    let resend = desktop
      .as_ref()
      .is_some_and(|r| r.progress.resend_grid.swap(false, Ordering::AcqRel));
    if !frame.band_grid_centers_hz.is_empty() {
      self.grid.clone_from(&frame.band_grid_centers_hz);
      self.grid_id = frame.band_grid_id;
    } else if self.grid_id == frame.band_grid_id
      && (resend
        || desktop.as_ref().is_some_and(|r| r.frames == 0)
        || plan
          .routes
          .values()
          .filter_map(|(_, port)| port.upgrade())
          .any(|p| Some(p.grid_stream.load(Ordering::Relaxed)) != boundary.stream_id))
    {
      frame.band_grid_centers_hz.clone_from(&self.grid);
    }
    let bytes = reservation(&frame);
    let frame = Arc::new(frame);
    let desktop = desktop.map(|reader| {
      let accepted = reader.frame(&frame, history, boundary, bytes, plan);
      if resend && (!accepted || frame.band_grid_centers_hz.is_empty()) {
        reader.progress.resend_grid.store(true, Ordering::Release);
      }
      accepted
    });
    for port in plan.routes.values().filter_map(|(_, port)| port.upgrade()) {
      port.offer(boundary, |reader| {
        if reader.frame(&frame, history, boundary, bytes, plan)
          && !frame.band_grid_centers_hz.is_empty()
        {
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
  fn desktop_send_failure_suspends_only_that_channel_until_rejoin() {
    use crate::engine::{live_history::Session, live_session::LiveSession};
    use std::time::{Duration, Instant};
    let live = LiveSession::default();
    let history = Session::new(std::env::temp_dir());
    let boundary = live.control.lock().unwrap().open(10, false);
    let progress = live.begin_delivery(10).unwrap();
    let output = Arc::new(LiveOutput {
      defer_history: false,
      control: live.control.clone(),
      progress: progress.clone(),
      main: tauri::ipc::Channel::new(|_| Err(std::io::Error::other("retired").into())),
    });
    let (mut delivery, worker) =
      Delivery::desktop(live.requests.clone(), output, Arc::default(), false).unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    while !progress.disconnected.load(Ordering::Acquire) {
      assert!(Instant::now() < deadline);
      thread::yield_now();
    }
    let (tx, rx) = sync_channel(2);
    let joined = live
      .attach_reader("main", &history, None, move |m| {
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
    let next = tauri::ipc::Channel::new(move |m| {
      tx.send(m).unwrap();
      Ok(())
    });
    assert_eq!(live.rejoin(10, next).unwrap().2, boundary);
    assert_eq!(
      delivery.publish(f, Progress::default(), boundary, &plan),
      Some(true)
    );
    assert!(desktop.recv_timeout(Duration::from_secs(2)).is_ok());
    assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok());
    live.readers.detach("main", joined.reader_id);
    drop(delivery);
    worker.join().unwrap().unwrap();
  }

  #[test]
  fn byte_pressure_releases_only_issued_credit_and_losses_have_a_separate_limit() {
    let mut delivery = Delivery::default();
    let session = super::super::LiveSession::default();
    let progress = session.begin_delivery(1).unwrap();
    let desktop = delivery.subscribe(progress.clone());
    let frame = Arc::new(frame());
    let boundary = Boundary::default();
    let reader = delivery.desktop.as_mut().unwrap();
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
      desktop.incoming.try_recv(),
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
      delivery.losses(3, boundary);
    }
    assert_eq!(delivery.desktop_messages(), 3 + LOSS_LIMIT);
    progress.losses_sent.store(1, Ordering::Release);
    session.acknowledge_loss(2, 1);
    session.acknowledge_loss(1, 2);
    delivery.losses(3, boundary);
    assert_eq!(delivery.desktop_messages(), 3 + LOSS_LIMIT);
    assert_eq!(
      delivery.desktop.as_ref().unwrap().pending_loss,
      Some((0, 6))
    );
    session.acknowledge_loss(1, 1);
    delivery.losses(3, boundary);
    assert_eq!(delivery.desktop.as_ref().unwrap().pending_loss, None);
    assert_eq!(delivery.desktop_messages(), 4 + LOSS_LIMIT);
    assert_eq!(session.acknowledged(), 1);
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
    assert!(matches!(
      incoming.try_recv(),
      Ok(Message::Frame {
        seq: 1, projection: Some(first), ..
      }) if first.spatial_frequency && !first.spectral_waveform
    ));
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
        .attach_reader("probe", &history, None, move |message| {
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
    assert_eq!(delivery.desktop_messages(), 0);
  }
}

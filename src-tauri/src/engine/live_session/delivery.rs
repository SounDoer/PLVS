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
use std::sync::Mutex;
use std::{
  collections::VecDeque,
  sync::{
    atomic::Ordering,
    mpsc::{sync_channel, Receiver, SyncSender},
    Arc, Weak,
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

enum Message {
  Frame {
    seq: u64,
    frame: Arc<AudioFramePayload>,
    projection: Option<Arc<AnalysisRequests>>,
    history: Progress,
    boundary: Boundary,
    eager_ack: bool,
    bytes: usize,
  },
  Loss {
    seq: u64,
    chunks: u64,
    boundary: Boundary,
  },
}

pub(crate) struct Reader {
  incoming: Receiver<Message>,
  progress: Arc<StreamProgress>,
  _lease: Arc<()>,
  demand: Option<Arc<demand::Lease>>,
}

impl Reader {
  pub fn configuration(&self) -> Option<demand::Configuration> {
    self.demand.as_ref().map(|lease| lease.configuration())
  }

  // Mark the sequence issued only at the transport boundary. A queued message
  // that this reader has never seen cannot be acknowledged ahead of time.
  pub(crate) fn serve(
    self,
    output: &LiveOutput,
    diagnostics: &UiFrameDiagnosticsCounters,
    resumed: bool,
  ) -> Result<(), String> {
    let send = |body, frame, loss| {
      let channel = {
        let target = self
          .progress
          .replacement
          .lock()
          .map_err(|_| "delivery unavailable")?;
        if let Some(seq) = frame {
          self.progress.issued(seq);
        }
        if let Some(seq) = loss {
          self.progress.losses_sent.store(seq, Ordering::Release);
        }
        target.as_ref().unwrap_or(&output.main).clone()
      };
      channel.send(body).map_err(|e| e.to_string())
    };
    if !resumed {
      send(
        InvokeResponseBody::Json(r#"{"sessionRestarted":true}"#.into()),
        None,
        None,
      )?;
    }
    while let Ok(message) = self.incoming.recv() {
      match message {
        Message::Frame {
          seq,
          mut frame,
          projection,
          history,
          boundary,
          eager_ack,
          bytes,
        } => {
          if let Some(r) = projection {
            demand::project(Arc::make_mut(&mut frame), &r);
          }
          let body = encode_live_frame(&frame, Some(history), Some(boundary), seq, eager_ack)
            .map_err(|e| e.to_string())?;
          if body.len() > bytes {
            return Err("Live frame exceeded its reserved wire size".into());
          }
          send(InvokeResponseBody::Raw(body), Some(seq), None)?;
          diagnostics.record_sent(seq, self.progress.acknowledged.load(Ordering::Relaxed));
        }
        Message::Loss {
          seq,
          chunks,
          boundary,
        } => {
          let marker =
            serde_json::json!({"droppedChunks":chunks,"lossSeq":seq,"liveBoundary":boundary});
          send(
            InvokeResponseBody::Json(marker.to_string()),
            None,
            Some(seq),
          )?;
        }
      }
    }
    Ok(())
  }
}

struct Subscription {
  display: u64,
  outgoing: SyncSender<Message>,
  lease: Weak<()>,
  progress: Arc<StreamProgress>,
  frames: u64,
  losses: u64,
  pending_loss: Option<(u64, u64)>,
  charged: VecDeque<(u64, usize)>,
  bytes: usize,
  skipped: u64,
  boundary: Option<Boundary>,
}

impl Subscription {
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
      && self
        .outgoing
        .try_send(Message::Loss {
          seq,
          chunks,
          boundary,
        })
        .is_ok()
    {
      self.losses = seq;
      self.pending_loss = None;
    }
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
      || self
        .outgoing
        .try_send(Message::Frame {
          seq,
          frame: frame.clone(),
          history,
          boundary,
          bytes,
          projection: plan.projection(self.display),
          eager_ack: self.bytes + bytes >= BYTE_LIMIT / 2,
        })
        .is_err()
    {
      self.skipped += 1;
      return false;
    }
    self.frames = seq;
    self.charged.push_back((seq, bytes));
    self.bytes += bytes;
    true
  }
}

#[derive(Default)]
pub(crate) struct Delivery {
  readers: Vec<Subscription>,
  registry: Arc<Mutex<Registry>>,
  grid: Vec<f64>,
  grid_id: u64,
}

impl Delivery {
  pub fn desktop(
    registry: Arc<Mutex<Registry>>,
    output: Arc<LiveOutput>,
    diagnostics: Arc<UiFrameDiagnosticsCounters>,
    resumed: bool,
  ) -> std::io::Result<(Self, JoinHandle<Result<(), String>>)> {
    output.progress.resumed.store(resumed, Ordering::Release);
    let mut delivery = Self {
      registry,
      ..Default::default()
    };
    let reader = delivery
      .attach(output.progress.clone(), None)
      .map_err(std::io::Error::other)?;
    let worker = thread::Builder::new()
      .name("live-desktop".into())
      .spawn(move || reader.serve(&output, &diagnostics, resumed))?;
    Ok((delivery, worker))
  }

  pub(crate) fn attach(
    &mut self,
    progress: Arc<StreamProgress>,
    requests: Option<AnalysisRequests>,
  ) -> Result<Reader, String> {
    let demand = if self.readers.is_empty() {
      None
    } else {
      Some(demand::Lease::new(&self.registry)?)
    };
    let (outgoing, incoming) = sync_channel((MAX_FRAMES_INFLIGHT + LOSS_LIMIT) as usize);
    let lease = Arc::new(());
    let display = demand.as_ref().map_or(0, |lease| lease.id);
    let reader = Reader {
      incoming,
      progress: progress.clone(),
      _lease: lease.clone(),
      demand,
    };
    if let Some(configuration) = reader.configuration() {
      configuration.replace(0, requests)?;
    } else if requests.is_some() {
      return Err("Desktop requests belong to the Live session".into());
    }
    self.readers.push(Subscription {
      display,
      outgoing,
      lease: Arc::downgrade(&lease),
      progress: progress.clone(),
      frames: 0,
      losses: 0,
      pending_loss: None,
      charged: VecDeque::with_capacity(MAX_FRAMES_INFLIGHT as usize),
      bytes: 0,
      skipped: 0,
      boundary: None,
    });
    Ok(reader)
  }

  pub fn desktop_messages(&self) -> u64 {
    self.readers[0].frames + self.readers[0].losses
  }

  pub fn losses(&mut self, chunks: u64, boundary: Boundary) {
    for reader in &mut self.readers {
      reader.report(chunks, boundary);
    }
  }

  // Only the first reader owns the runtime. Expired observers cannot stop capture.
  pub fn publish(
    &mut self,
    mut frame: AudioFramePayload,
    history: Progress,
    boundary: Boundary,
    plan: &Plan,
  ) -> Option<bool> {
    let _owner = self.readers[0].lease.upgrade()?;
    self.readers.retain(|r| r.lease.strong_count() != 0);
    let rejoined = self.readers[0]
      .progress
      .resend_grid
      .swap(false, Ordering::AcqRel);
    if !frame.band_grid_centers_hz.is_empty() {
      self.grid.clone_from(&frame.band_grid_centers_hz);
      self.grid_id = frame.band_grid_id;
    } else if self.grid_id == frame.band_grid_id
      && (rejoined || self.readers.iter().any(|r| r.frames == 0))
    {
      frame.band_grid_centers_hz.clone_from(&self.grid);
    }
    let bytes = reservation(&frame);
    let frame = Arc::new(frame);
    let mut desktop = false;
    for (index, reader) in self.readers.iter_mut().enumerate() {
      let accepted = reader.frame(&frame, history, boundary, bytes, plan);
      if index == 0 {
        desktop = accepted;
      }
    }
    Some(desktop)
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
  fn byte_pressure_releases_only_issued_credit_and_losses_have_a_separate_limit() {
    let mut delivery = Delivery::default();
    let session = super::super::LiveSession::default();
    let progress = session.begin_delivery(1).unwrap();
    let desktop = delivery.attach(progress.clone(), None).unwrap();
    let frame = Arc::new(frame());
    let boundary = Boundary::default();
    let reader = &mut delivery.readers[0];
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
    assert_eq!(delivery.readers[0].pending_loss, Some((0, 6)));
    session.acknowledge_loss(1, 1);
    delivery.losses(3, boundary);
    assert_eq!(delivery.readers[0].pending_loss, None);
    assert_eq!(delivery.desktop_messages(), 4 + LOSS_LIMIT);
    assert_eq!(session.acknowledged(), 1);
  }

  #[test]
  fn changing_demand_does_not_replace_a_reader_or_relabel_queued_frames() {
    let mut delivery = Delivery::default();
    let _desktop = delivery.attach(StreamProgress::new(1), None).unwrap();
    let peer = delivery.attach(StreamProgress::new(2), None).unwrap();
    delivery
      .registry
      .lock()
      .unwrap()
      .desktop(AnalysisRequests {
        spectral_waveform: true,
        ..Default::default()
      })
      .unwrap();
    let handle = peer.configuration().unwrap();
    let extra = AnalysisRequests {
      spatial_frequency: true,
      ..Default::default()
    };
    assert_eq!(handle.replace(1, Some(extra)), Ok(2));
    let plan = delivery.registry.lock().unwrap().plan.clone();
    assert!(plan.union.spatial_frequency);
    assert!(plan.projection(0).is_some());
    assert!(delivery
      .publish(frame(), Progress::default(), Boundary::default(), &plan)
      .unwrap());
    assert_eq!(handle.replace(2, None), Ok(3));
    let next = delivery.registry.lock().unwrap().plan.clone();
    assert!(!next.union.spatial_frequency);
    assert!(delivery
      .publish(frame(), Progress::default(), Boundary::default(), &next)
      .unwrap());
    assert!(matches!(
      peer.incoming.try_recv(),
      Ok(Message::Frame {
        seq: 1,
        projection: Some(first),
        ..
      }) if first.spatial_frequency && !first.spectral_waveform
    ));
    assert!(matches!(
      peer.incoming.try_recv(),
      Ok(Message::Frame {
        seq: 2,
        projection: None,
        ..
      })
    ));
    drop(peer);
    assert!(handle
      .replace(3, Some(AnalysisRequests::default()))
      .is_err());
  }

  #[test]
  fn rejoining_readers_get_grid_and_local_reset_position_without_inheriting_credit() {
    let mut delivery = Delivery::default();
    let desktop = delivery.attach(StreamProgress::new(1), None).unwrap();
    let mut f = frame();
    f.band_grid_id = 48;
    f.band_grid_centers_hz = vec![100., 200.];
    let first = Boundary::default();
    delivery
      .publish(f.clone(), Progress::default(), first, &Plan::default())
      .unwrap();
    f.band_grid_centers_hz.clear();
    let mut old = StreamProgress::new(2);
    for id in 3..60 {
      let fresh = StreamProgress::new(id);
      let reader = delivery.attach(fresh.clone(), None).unwrap();
      old.acknowledge(old.id, 1);
      let reset = Boundary {
        reset_version: u64::from(id),
        after_messages: delivery.desktop_messages(),
        ..first
      };
      assert_eq!(
        delivery.publish(f.clone(), Progress::default(), reset, &Plan::default()),
        Some(true)
      );
      let Message::Frame {
        seq,
        boundary,
        frame,
        ..
      } = reader.incoming.try_recv().unwrap()
      else {
        panic!()
      };
      assert_eq!(seq, 1);
      assert_eq!(boundary.after_messages, 0);
      assert_eq!(fresh.acknowledged.load(Ordering::Relaxed), 0);
      assert!(!frame.band_grid_centers_hz.is_empty());
      assert_eq!(delivery.readers.len(), 2);
      fresh.issued(1);
      old = fresh;
    }
    drop(desktop);
    let _observer = delivery.attach(StreamProgress::new(61), None).unwrap();
    assert_eq!(
      delivery.publish(f, Progress::default(), first, &Plan::default()),
      None
    );
  }
}

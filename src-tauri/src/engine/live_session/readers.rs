//! Workbench registrations outlive a capture stream. The transport owns one
//! registration, never the source, the Desktop request slot or a Snapshot.
use super::{delivery::Port, demand, Boundary, LiveSession};
use crate::{
  engine::live_history::{self, ReaderHistory},
  ipc::types::AnalysisRequests,
  state::{AppState, UiFrameDiagnosticsCounters},
};
use serde::Serialize;
use std::{
  collections::BTreeMap,
  sync::{atomic::Ordering, Arc, Mutex},
};
use tauri::ipc::{Channel, InvokeResponseBody};

struct Registration {
  owner: String,
  lease: Arc<demand::Lease>,
  port: Arc<Port>,
  version: u64,
  history: ReaderHistory,
}

#[derive(Default)]
pub(crate) struct Readers(Arc<Mutex<BTreeMap<u64, Registration>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReaderState {
  pub(crate) reader_id: u64,
  version: u64,
  pub(crate) boundary: Boundary,
  pub(crate) last_request: u32,
  resumed: bool,
  history_pending: bool,
  sample_peak_after: u64,
  true_peak_after: u64,
  pub(crate) history: live_history::ReaderPosition,
  format: Option<super::control::InputFormat>,
  band_grid_centers_hz: Option<Vec<f64>>,
}

impl Readers {
  pub(crate) fn desktop_inflight(&self) -> u64 {
    self
      .0
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .values()
      .rev()
      .find(|r| r.port.desktop_stream.is_some())
      .map_or(0, |r| {
        let p = r.port.progress();
        p.sent
          .load(Ordering::Acquire)
          .saturating_sub(p.acknowledged.load(Ordering::Acquire))
      })
  }

  fn with<T>(
    &self,
    owner: &str,
    id: u64,
    f: impl FnOnce(&mut Registration) -> Result<T, String>,
  ) -> Result<T, String> {
    let mut entries = self.0.lock().map_err(|_| "readers unavailable")?;
    let reader = entries
      .get_mut(&id)
      .filter(|r| r.owner == owner)
      .ok_or("Display detached")?;
    f(reader)
  }

  pub(crate) fn detach_window(&self, owner: &str) {
    self
      .0
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .retain(|_, r| r.owner != owner);
  }

  pub(crate) fn detach(&self, owner: &str, id: u64) {
    let mut entries = self.0.lock().unwrap_or_else(|e| e.into_inner());
    if entries.get(&id).is_some_and(|r| r.owner == owner) {
      entries.remove(&id);
    }
  }

  pub(crate) fn history<T>(
    &self,
    owner: &str,
    id: u64,
    f: impl FnOnce(&ReaderHistory) -> Result<T, String>,
  ) -> Result<T, String> {
    self.with(owner, id, |r| f(&r.history))
  }

  pub(crate) fn configure(
    &self,
    owner: &str,
    id: u64,
    expected: u64,
    requests: Option<AnalysisRequests>,
  ) -> Result<u64, String> {
    self.with(owner, id, |r| {
      if r.port.desktop_stream.is_some() {
        return Err("Desktop requests belong to the Workbench".into());
      }
      r.version = r.lease.configuration().replace(expected, requests)?;
      Ok(r.version)
    })
  }

  pub(crate) fn ack(
    &self,
    owner: &str,
    id: u64,
    stream: u32,
    seq: u64,
    loss: Option<u64>,
  ) -> Result<(), String> {
    self.with(owner, id, |r| {
      r.port.acknowledge(stream, seq, loss);
      Ok(())
    })
  }
}

// A Follow Desktop publication carries the native boundary and, after
// a delivery gap, the last sequence actually consumed on this registration.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LivePublication {
  reader_id: u64,
  stream_id: u32,
  reset_version: u64,
  check_sequence: Option<u64>,
}

impl LiveSession {
  // A stalled meter is a different fault from a blocked delivery
  // channel. Reattaching a healthy reader cannot restart the meter.
  pub(crate) fn meter_responsive(&self, input: &LivePublication) -> bool {
    input.check_sequence.is_none()
      || self.progress.lock().is_ok_and(|p| {
        p.as_ref().is_some_and(|worker| {
          worker.id == input.stream_id && worker.responsive(std::time::Instant::now())
        })
      })
  }

  pub(crate) fn accepts_publication(&self, owner: &str, input: &LivePublication) -> bool {
    let Ok(control) = self.control.lock() else {
      return false;
    };
    let boundary = control.inspect();
    if boundary.stream_id != Some(input.stream_id) || boundary.reset_version != input.reset_version
    {
      return false;
    }
    drop(control);
    self
      .readers
      .with(owner, input.reader_id, |r| {
        if r.port.desktop_stream.is_some() {
          return Ok(false);
        }
        // Silence is allowed. An issued but undelivered newer frame is
        // positive evidence that this channel needs repair.
        Ok(input.check_sequence.is_none_or(|sequence| {
          let p = r.port.progress();
          p.id != input.stream_id || p.sent.load(Ordering::Acquire) <= sequence
        }))
      })
      .unwrap_or(false)
  }

  pub(crate) fn attach_reader(
    &self,
    owner: &str,
    history: &live_history::Session,
    requests: Option<AnalysisRequests>,
    desktop: Option<(u32, Arc<UiFrameDiagnosticsCounters>)>,
    send: impl Fn(InvokeResponseBody) -> Result<(), String> + Send + 'static,
  ) -> Result<ReaderState, String> {
    let lease = demand::Lease::new(&self.requests)?;
    let id = lease.id;
    let directory = Arc::downgrade(&self.readers.0);
    let port = Port::start(id, desktop, send, move || {
      if let Some(entries) = directory.upgrade() {
        entries
          .lock()
          .unwrap_or_else(|e| e.into_inner())
          .remove(&id);
      }
    })?;
    lease.bind(&port)?;
    {
      let mut control = self.control.lock().map_err(|_| "Live state unavailable")?;
      if let Some(stream) = port.desktop_stream {
        let pending = self
          .tickets
          .lock()
          .map_err(|_| "stream state unavailable")?
          .pending;
        if requests.is_some()
          || (control.inspect().stream_id != Some(stream) && pending != Some(stream))
        {
          return Err("Live stream changed".into());
        }
      }
      control.listen(&port);
      // Serialize the first publication against cleanup from a failed send.
      let mut entries = self.readers.0.lock().map_err(|_| "readers unavailable")?;
      if let Some(stream) = port.desktop_stream {
        if entries.iter().any(|(&other_id, r)| {
          r.port.desktop_stream == Some(stream) && (r.owner != owner || other_id > id)
        }) {
          return Err("Desktop registration changed".into());
        }
      }
      let version = lease.configuration().replace(0, requests)?;
      // Reload renews the transport identity without touching the source or
      // the Workbench demand slot. Retire credit only for the same stream.
      if let Some(stream) = port.desktop_stream {
        entries.retain(|_, r| r.port.desktop_stream != Some(stream));
      }
      entries.insert(
        id,
        Registration {
          owner: owner.to_owned(),
          lease,
          port,
          version,
          history: history.reader(owner, id),
        },
      );
    }
    let result = self.inspect_reader(owner, id, history);
    if result.is_err() {
      self.readers.detach(owner, id);
    }
    result
  }

  fn inspect_reader(
    &self,
    owner: &str,
    id: u64,
    history: &live_history::Session,
  ) -> Result<ReaderState, String> {
    let control = self.control.lock().map_err(|_| "Live state unavailable")?;
    let mut boundary = control.inspect();
    let version = self.readers.with(owner, id, |r| {
      r.port.observe(boundary.stream_id);
      let p = r.port.progress();
      // A Clear can commit in silence. Until the next message records that
      // reset's barrier, all previously admitted messages precede the reset.
      boundary.after_messages = if Some(p.id) != boundary.stream_id {
        0
      } else if p.reset_version.load(Ordering::Acquire) == boundary.reset_version {
        p.reset_after.load(Ordering::Acquire)
      } else {
        p.queued.load(Ordering::Acquire)
      };
      Ok(r.version)
    })?;
    let last_request = control.last_request();
    let resumed = control.resumed;
    let history_pending = control.history_pending;
    let sample_peak_after = control.sample_peak_after;
    let true_peak_after = control.true_peak_after;
    let format = control.format.clone();
    let history = history.reader_position()?;
    drop(control);
    let band_grid_centers_hz = format
      .as_ref()
      .map(|f| crate::dsp::spectrum_band_centers(f.sample_rate as f64));
    Ok(ReaderState {
      reader_id: id,
      version,
      boundary,
      last_request,
      resumed,
      history_pending,
      sample_peak_after,
      true_peak_after,
      history,
      format,
      band_grid_centers_hz,
    })
  }
}

#[tauri::command]
pub(crate) fn attach_live_reader(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AppState>,
  history: tauri::State<'_, live_history::Session>,
  requests: Option<AnalysisRequests>,
  desktop_stream_id: Option<u32>,
  on_frame: Channel<InvokeResponseBody>,
) -> Result<ReaderState, String> {
  state.live.attach_reader(
    window.label(),
    &history,
    requests,
    desktop_stream_id.map(|id| (id, state.ui_frame_diagnostics.clone())),
    move |body| on_frame.send(body).map_err(|e| e.to_string()),
  )
}

#[tauri::command]
pub(crate) fn inspect_live_reader(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AppState>,
  history: tauri::State<'_, live_history::Session>,
  reader_id: u64,
) -> Result<ReaderState, String> {
  state
    .live
    .inspect_reader(window.label(), reader_id, &history)
}

#[tauri::command]
pub(crate) fn configure_live_reader(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AppState>,
  reader_id: u64,
  expected_version: u64,
  expected_stream_id: Option<u32>,
  requests: Option<AnalysisRequests>,
) -> Result<u64, String> {
  // Readers must never reserve the source transition slot. Serialize this
  // comparison and replacement with open/close, just like initial registration.
  let control = state
    .live
    .control
    .lock()
    .map_err(|_| "Live state unavailable")?;
  if control.inspect().stream_id != expected_stream_id {
    return Err("Live input changed".into());
  }
  state
    .live
    .readers
    .configure(window.label(), reader_id, expected_version, requests)
}

#[tauri::command]
pub(crate) fn ack_live_reader(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AppState>,
  reader_id: u64,
  stream_id: u32,
  seq: u64,
  loss_seq: Option<u64>,
) -> Result<(), String> {
  state
    .live
    .readers
    .ack(window.label(), reader_id, stream_id, seq, loss_seq)
}

#[tauri::command]
pub(crate) fn detach_live_reader(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, AppState>,
  reader_id: u64,
) {
  state.live.readers.detach(window.label(), reader_id);
}

#[cfg(test)]
#[path = "hold_probe.rs"]
mod hold_probe;

#[cfg(test)]
mod tests {
  use super::*;
  use crate::{
    audio::capture::MeterResetKind,
    engine::{live_session::delivery::Delivery, MeterPipeline},
  };
  use std::{
    sync::mpsc::{channel, Receiver},
    time::Duration,
  };

  fn receive(rx: &Receiver<InvokeResponseBody>) -> serde_json::Value {
    match rx.recv_timeout(Duration::from_secs(2)).unwrap() {
      InvokeResponseBody::Raw(bytes) => {
        let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        serde_json::from_slice(&bytes[4..4 + len]).unwrap()
      }
      InvokeResponseBody::Json(json) => serde_json::from_str(&json).unwrap(),
    }
  }

  #[test]
  fn desktop_binds_before_start_and_rejoins_with_only_its_own_reset_barrier() {
    let live = LiveSession::default();
    let history = live_history::Session::new(std::env::temp_dir());
    let stream = live.reserve().unwrap();
    let attach = |id| {
      live.attach_reader("main", &history, None, Some((id, Arc::default())), |_| {
        Ok(())
      })
    };
    assert!(attach(stream + 1).is_err());
    let desktop = attach(stream).unwrap();
    assert!(live
      .attach_reader(
        "other",
        &history,
        None,
        Some((stream, Arc::default())),
        |_| Ok(())
      )
      .is_err());
    assert!(desktop.boundary.stream_id.is_none());
    live.consume(stream).unwrap();
    let boundary = live.control.lock().unwrap().open(stream, false);
    let id = desktop.reader_id;
    assert!(live.readers.configure("main", id, 1, None).is_err());
    let mut delivery = Delivery::new(live.requests.clone());
    delivery.losses(1, boundary);
    let other = live
      .attach_reader("main", &history, None, None, |_| Ok(()))
      .unwrap();
    delivery.losses(2, boundary);
    assert_eq!(delivery.desktop_messages(stream), 2);
    let mut control = live.control.lock().unwrap();
    let reset = control
      .reset(
        stream,
        1,
        MeterResetKind::History,
        delivery.desktop_messages(stream),
        |_| Ok(0),
      )
      .unwrap();
    assert!(control
      .reset(stream, 2, MeterResetKind::History, 2, |_| Err(
        "failed".into()
      ))
      .is_err());
    drop(control);
    let inspect = |id| live.inspect_reader("main", id, &history).unwrap();
    assert_eq!(inspect(id).boundary.after_messages, 2);
    assert_eq!(inspect(other.reader_id).boundary.after_messages, 1);
    let joined = attach(stream).unwrap();
    assert_eq!(joined.last_request, 2);
    assert_eq!(joined.boundary.reset_version, reset.reset_version);
    assert_eq!(joined.boundary.after_messages, 0);
    live.readers.detach("main", id);
    assert_eq!(inspect(joined.reader_id).boundary.stream_id, Some(stream));
    assert_eq!(inspect(other.reader_id).boundary.after_messages, 1);
    live.control.lock().unwrap().close(stream);
    assert!(attach(stream).is_err());
    live.readers.detach_window("main");
    assert!(live.requests.lock().unwrap().plan.routes.is_empty());
  }

  #[test]
  fn registration_survives_stop_and_reset_but_never_reuses_stream_credit() {
    let live = LiveSession::default();
    let history = live_history::Session::new(std::env::temp_dir());
    let (tx, rx) = channel();
    let start = live
      .attach_reader("main", &history, None, None, move |m| {
        tx.send(m).map_err(|e| e.to_string())
      })
      .unwrap();
    assert_eq!(start.boundary.stream_id, None);
    let id = start.reader_id;
    let plan = || live.requests.lock().unwrap().plan.clone();
    let old = plan();
    let extra = AnalysisRequests {
      spatial_frequency: true,
      ..Default::default()
    };
    assert!(live.readers.configure("other", id, 1, None).is_err());
    assert_eq!(live.readers.configure("main", id, 1, Some(extra)), Ok(2));
    assert!(live.readers.configure("main", id, 1, None).is_err());
    assert!(plan().union.spatial_frequency);
    let first = live
      .control
      .lock()
      .unwrap()
      .open_input(12, false, 48000, 2, None, true);
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    assert!(
      live
        .inspect_reader("main", id, &history)
        .unwrap()
        .history_pending
    );
    live.control.lock().unwrap().history_published();
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    let attached = live.inspect_reader("main", id, &history).unwrap();
    assert!(!attached.history_pending);
    assert_eq!(attached.format.unwrap().channels, 2);
    assert!(!attached.band_grid_centers_hz.unwrap().is_empty());
    let worker = live.begin_capture(12).unwrap();
    let mut published = LivePublication {
      reader_id: id,
      stream_id: 12,
      reset_version: first.reset_version,
      check_sequence: Some(0),
    };
    assert!(live.accepts_publication("main", &published));
    assert!(!live.accepts_publication("another", &published));
    assert!(live.meter_responsive(&published));
    worker.answer_display_probe();
    let mut delivery = Delivery::new(live.requests.clone());
    let frame = MeterPipeline::new(48000, 2)
      .push_pcm_f32_with_requests(
        &[0.; 9600],
        &Default::default(),
        None,
        false,
        Default::default(),
      )
      .unwrap();
    delivery.publish(frame.clone(), Default::default(), first, &old);
    delivery.losses(5, first);
    let meta = receive(&rx);
    assert_eq!(meta["readerVersion"], 1);
    // A late reader cannot refresh its old view. A caught-up quiet
    // reader can, even before the batched acknowledgement arrives.
    assert!(!live.accepts_publication("main", &published));
    published.check_sequence = Some(1);
    assert!(live.accepts_publication("main", &published));
    assert_eq!(receive(&rx)["lossSeq"], 1);
    live.readers.ack("main", id, 12, 1, None).unwrap();
    live.readers.ack("main", id, 12, 0, Some(1)).unwrap();
    let port = plan().routes[&id].1.upgrade().unwrap();
    assert_eq!(port.progress().acknowledged.load(Ordering::Relaxed), 1);
    assert_eq!(port.progress().losses_acked.load(Ordering::Relaxed), 1);
    let reset = live
      .control
      .lock()
      .unwrap()
      .reset(12, 1, MeterResetKind::History, 50, |_| Ok(0))
      .unwrap();
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    let state = live.inspect_reader("main", id, &history).unwrap();
    assert_eq!(state.boundary.after_messages, 2);
    assert_eq!(state.boundary.measurement_id, reset.measurement_id);
    assert!(!live.accepts_publication("main", &published));
    published.reset_version = reset.reset_version;
    assert!(live.accepts_publication("main", &published));
    delivery.publish(frame.clone(), Default::default(), reset, &plan());
    let meta = receive(&rx);
    assert_eq!(meta["readerVersion"], 2);
    assert_eq!(meta["liveBoundary"]["afterMessages"], 2);
    live.control.lock().unwrap().close(12);
    published.check_sequence = None;
    assert!(!live.accepts_publication("main", &published));
    drop(delivery);
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    assert!(live
      .inspect_reader("main", id, &history)
      .unwrap()
      .boundary
      .stream_id
      .is_none());
    let resumed = live.control.lock().unwrap().open(13, true);
    assert!(!live.accepts_publication("main", &published));
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    let mut delivery = Delivery::new(live.requests.clone());
    delivery.publish(frame, Default::default(), resumed, &plan());
    let meta = receive(&rx);
    assert_eq!(meta["seq"], 1);
    assert_eq!(meta["liveBoundary"]["streamId"], 13);
    assert_eq!(meta["liveBoundary"]["measurementId"], reset.measurement_id);
    live.readers.ack("main", id, 12, 1, None).unwrap();
    live.readers.ack("main", id, 13, 2, None).unwrap();
    assert_eq!(port.progress().acknowledged.load(Ordering::Relaxed), 0);
    assert_eq!(port.progress().losses_acked.load(Ordering::Relaxed), 0);
    live.readers.detach("other", id);
    assert_eq!(live.readers.configure("main", id, 2, None), Ok(3));
    assert!(!plan().union.spatial_frequency);
    live.readers.detach_window("main");
    assert!(plan().routes.is_empty());
    assert!(live.inspect_reader("main", id, &history).is_err());
    assert_eq!(live.control.lock().unwrap().inspect(), resumed);
  }

  #[test]
  fn transport_failure_releases_demand_without_another_audio_frame() {
    let live = LiveSession::default();
    let history = live_history::Session::new(std::env::temp_dir());
    let boundary = live.control.lock().unwrap().open(1, false);
    let extra = AnalysisRequests {
      spectral_waveform: true,
      ..Default::default()
    };
    let (tx, rx) = channel();
    let id = live
      .attach_reader("main", &history, Some(extra), None, move |_| {
        tx.send(()).unwrap();
        Err("disconnected".into())
      })
      .unwrap()
      .reader_id;
    Delivery::new(live.requests.clone()).losses(1, boundary);
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    // The worker releases the sink after retiring the registration.
    assert!(matches!(
      rx.recv_timeout(Duration::from_secs(2)),
      Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
    ));
    assert!(live.inspect_reader("main", id, &history).is_err());
    assert!(!live.requests.lock().unwrap().plan.union.spectral_waveform);
    assert_eq!(live.control.lock().unwrap().inspect(), boundary);
  }
}

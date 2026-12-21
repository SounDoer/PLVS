//! Workbench registrations outlive a capture stream. The transport owns one
//! registration, never the source, the Desktop request slot or a Snapshot.
use super::{delivery::Port, demand, Boundary, LiveSession};
use crate::{
  engine::live_history::{self, ReaderHistory},
  ipc::types::AnalysisRequests,
  state::AppState,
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
  boundary: Boundary,
  pub(crate) history: live_history::ReaderPosition,
  format: Option<super::control::InputFormat>,
  band_grid_centers_hz: Option<Vec<f64>>,
}

impl Readers {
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
      let p = r.port.progress();
      if let Some(loss) = loss {
        p.acknowledge_loss(stream, loss);
      } else {
        p.acknowledge(stream, seq);
      }
      Ok(())
    })
  }
}

impl LiveSession {
  pub(crate) fn attach_reader(
    &self,
    owner: &str,
    history: &live_history::Session,
    requests: Option<AnalysisRequests>,
    send: impl Fn(InvokeResponseBody) -> Result<(), String> + Send + 'static,
  ) -> Result<ReaderState, String> {
    let lease = demand::Lease::new(&self.requests)?;
    let id = lease.id;
    let directory = Arc::downgrade(&self.readers.0);
    let port = Port::start(id, send, move || {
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
      control.listen(&port);
      // Serialize the first publication against cleanup from a failed send.
      let mut entries = self.readers.0.lock().map_err(|_| "readers unavailable")?;
      let version = lease.configuration().replace(0, requests)?;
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
  on_frame: Channel<InvokeResponseBody>,
) -> Result<ReaderState, String> {
  state
    .live
    .attach_reader(window.label(), &history, requests, move |body| {
      on_frame.send(body).map_err(|e| e.to_string())
    })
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
  fn registration_survives_stop_and_reset_but_never_reuses_stream_credit() {
    let live = LiveSession::default();
    let history = live_history::Session::new(std::env::temp_dir());
    let (tx, rx) = channel();
    let start = live
      .attach_reader("main", &history, None, move |m| {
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
      .open_input(12, false, 48000, 2, None);
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    let attached = live.inspect_reader("main", id, &history).unwrap();
    assert_eq!(attached.format.unwrap().channels, 2);
    assert!(!attached.band_grid_centers_hz.unwrap().is_empty());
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
      .reset(12, 1, MeterResetKind::History, 50, |_| Ok(()))
      .unwrap();
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    let state = live.inspect_reader("main", id, &history).unwrap();
    assert_eq!(state.boundary.after_messages, 2);
    assert_eq!(state.boundary.measurement_id, reset.measurement_id);
    delivery.publish(frame.clone(), Default::default(), reset, &plan());
    let meta = receive(&rx);
    assert_eq!(meta["readerVersion"], 2);
    assert_eq!(meta["liveBoundary"]["afterMessages"], 2);
    live.control.lock().unwrap().close(12);
    drop(delivery);
    assert_eq!(receive(&rx)["readerStateChanged"], true);
    assert!(live
      .inspect_reader("main", id, &history)
      .unwrap()
      .boundary
      .stream_id
      .is_none());
    let resumed = live.control.lock().unwrap().open(13, true);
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
      .attach_reader("main", &history, Some(extra), move |_| {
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

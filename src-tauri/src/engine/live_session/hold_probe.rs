//! Isolated native reader probe. Only the producer and its one-slot checkpoint
//! handoff are experimental. All registrations, queue limits and frames use PLVS.
use super::*;
use crate::{
  audio::cpal_backend::MAX_FRAMES_INFLIGHT,
  engine::{live_session::delivery::Delivery, MeterPipeline},
  ipc::{
    types::{AudioFramePayload, SpectrumAnalysisChannel, SpectrumAnalysisRequest},
    wire::{FrameWire, WireSection, FRAME_WIRE_VERSION},
  },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use crossbeam_queue::ArrayQueue;
use std::{sync::mpsc::sync_channel, time::Duration};

const KEY: &str = "spectrum:pair:0:1:lr:sp25:smoff";
const WAIT: Duration = Duration::from_secs(15);

fn requests() -> AnalysisRequests {
  AnalysisRequests {
    spectrum: vec![SpectrumAnalysisRequest {
      key: KEY.into(),
      channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      view: "lr".into(),
      speed_percent: 25.,
      octave_smoothing: "off".into(),
    }],
    ..Default::default()
  }
}

// The test grants a ticket only at a known Follow Desktop attachment.
// Equal analysis requests alone do not identify the owner of a view.
#[derive(Clone, Copy)]
struct Ticket {
  id: u64,
  version: u64,
}

type Rows = [Option<[Vec<f32>; 2]>; 2];

struct Cut {
  ticket: Ticket,
  boundary: Boundary,
  through: u64,
  rows: Arc<Rows>,
}

// Called on the single producer after analysis and before admission.
fn fold(rows: &mut Rows, frame: &AudioFramePayload) {
  let result = &frame.spectrum_results_by_key[KEY];
  let n = result.smooth_db.len();
  assert!(n > 0 && result.smooth_db_b.len() == n);
  for panel in rows {
    let pair = panel.get_or_insert_with(|| std::array::from_fn(|_| vec![f32::NEG_INFINITY; n]));
    for (out, input) in pair
      .iter_mut()
      .zip([&result.smooth_db, &result.smooth_db_b])
    {
      assert_eq!(out.len(), n);
      for (peak, &v) in out.iter_mut().zip(input) {
        if v.is_finite() && v > *peak {
          *peak = v;
        }
      }
    }
  }
}

impl Cut {
  fn take(
    plan: &demand::Plan,
    ticket: Ticket,
    boundary: Boundary,
    rows: Arc<Rows>,
  ) -> Option<Self> {
    let (version, port) = plan.routes.get(&ticket.id)?;
    if ticket.version != *version {
      return None;
    }
    let progress = port.upgrade()?.progress();
    let through = if Some(progress.id) == boundary.stream_id {
      progress.queued.load(Ordering::Acquire)
    } else {
      0
    };
    Some(Self {
      ticket,
      boundary,
      through,
      rows,
    })
  }

  // The inspecting side checks ownership and attachment lifetime before
  // encoding. A control-only replay must never look like a new audio frame.
  fn encode(
    &self,
    live: &LiveSession,
    history: &live_history::Session,
    owner: &str,
  ) -> Result<Vec<u8>, String> {
    let state = live.inspect_reader(owner, self.ticket.id, history)?;
    let b = state.boundary;
    if state.version != self.ticket.version
      || b.stream_id != self.boundary.stream_id
      || b.measurement_id != self.boundary.measurement_id
      || b.reset_version != self.boundary.reset_version
    {
      return Err("Retired state".into());
    }
    let grid = state.band_grid_centers_hz.as_ref().ok_or("No input")?;
    let mut wire = FrameWire::new();
    let mut panels = BTreeMap::new();
    for (id, row) in ["a", "b"].into_iter().zip(self.rows.iter()) {
      if let Some([a, b]) = row {
        if a.len() != grid.len() || b.len() != grid.len() {
          return Err("Wrong grid".into());
        }
        panels.insert(
          id,
          [
            wire.push(WireSection::F32(a)),
            wire.push(WireSection::F32(b)),
          ],
        );
      }
    }
    let header = serde_json::json!({"wireVersion":FRAME_WIRE_VERSION,"state":state,"through":self.through,"key":KEY,"panels":panels});
    Ok(wire.encode(&header.to_string()))
  }
}

fn trace(name: &str, bytes: &[u8]) {
  if std::env::var_os("PLVS_HOLD_TRACE").is_some() {
    println!("HOLD {name} {}", STANDARD.encode(bytes));
  }
}

fn raw(message: InvokeResponseBody) -> Vec<u8> {
  let InvokeResponseBody::Raw(bytes) = message else {
    panic!("expected frame")
  };
  bytes
}

fn setup() -> (LiveSession, live_history::Session, Boundary) {
  let live = LiveSession::default();
  live.requests.lock().unwrap().desktop(requests()).unwrap();
  let first = live
    .control
    .lock()
    .unwrap()
    .open_input(1, false, 48000, 2, None, false);
  (
    live,
    live_history::Session::new(std::env::temp_dir()),
    first,
  )
}

fn observation() -> AudioFramePayload {
  let pcm: Vec<_> = (0..24576)
    .flat_map(|i| {
      let t = i as f32 * std::f32::consts::TAU / 48000.;
      [0.25 * (1000. * t).sin(), 0.125 * (1500. * t).sin()]
    })
    .collect();
  MeterPipeline::new(48000, 2)
    .push_pcm_f32_with_requests(&pcm, &requests(), None, false, Default::default())
    .unwrap()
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
  let (slow_owner, fast_owner) = if block_desktop {
    ("desktop", "external")
  } else {
    ("external", "desktop")
  };
  let (live, history, boundary) = setup();
  let (tx, rx) = sync_channel(1);
  let fast_reader = live
    .attach_reader(
      fast_owner,
      &history,
      None,
      (!block_desktop).then(|| (1, Arc::default())),
      move |m| tx.send(m).map_err(|e| e.to_string()),
    )
    .unwrap();
  let (stalled, entered) = sync_channel(1);
  let (release, resume) = sync_channel(1);
  let (sent, received) = sync_channel(1);
  let blocked = std::sync::atomic::AtomicBool::new(false);
  let slow = live
    .attach_reader(
      slow_owner,
      &history,
      None,
      block_desktop.then(|| (1, Arc::default())),
      move |m| {
        if !blocked.swap(true, Ordering::Relaxed) {
          stalled.send(()).unwrap();
          resume.recv_timeout(WAIT).map_err(|e| e.to_string())?;
        }
        sent.send(m).map_err(|e| e.to_string())
      },
    )
    .unwrap();
  let ticket = Ticket {
    id: slow.reader_id,
    version: slow.version,
  };
  let plan = live.requests.lock().unwrap().plan.clone();
  assert_eq!(plan.union.spectrum.len(), 1);
  let mut delivery = Delivery::new(live.requests.clone());
  let mut frame = observation();
  let grid = slow.band_grid_centers_hz.as_ref().unwrap();
  assert_eq!(
    frame.spectrum_results_by_key[KEY].smooth_db.len(),
    grid.len()
  );
  let mut held = Rows::default();
  let slot = ArrayQueue::new(1);
  let mut frozen = None;
  let mut replaced = 0;
  for i in 1..=300 {
    // Inject known completed rows so the only transient is beyond slow credit.
    let result = frame.spectrum_results_by_key.get_mut(KEY).unwrap();
    result.smooth_db.fill(match i {
      150 => -1.,
      240 => -2.,
      _ => -40.,
    });
    result.smooth_db_b.fill(-55.);
    if i == 240 {
      result.smooth_db_b[grid.len() / 2] = -3.;
    }
    frame.timestamp_ms = i * 20;
    frame.visual_hist_tick = None;
    frame.loudness_hist_tick = None;
    fold(&mut held, &frame);
    assert_eq!(
      delivery.publish(frame.clone(), Default::default(), boundary, &plan),
      Some(!block_desktop || i <= MAX_FRAMES_INFLIGHT)
    );
    if i == 1 {
      entered.recv_timeout(WAIT).unwrap();
    }
    let bytes = raw(rx.recv_timeout(WAIT).unwrap());
    let size = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + size]).unwrap();
    assert_eq!(meta["seq"], i);
    live
      .readers
      .ack(fast_owner, fast_reader.reader_id, 1, i, None)
      .unwrap();
    if i == 200 {
      held[0] = None;
    }
    if i >= 150 && i % 10 == 0 {
      let rows = Arc::new(held.clone());
      let cut = Cut::take(&plan, ticket, boundary, rows.clone()).unwrap();
      assert_eq!(cut.through, MAX_FRAMES_INFLIGHT);
      let fast = Cut::take(
        &plan,
        Ticket {
          id: fast_reader.reader_id,
          version: fast_reader.version,
        },
        boundary,
        rows,
      )
      .unwrap();
      assert_eq!(fast.through, i);
      if i == 200 {
        frozen = Some(fast);
      }
      replaced += usize::from(slot.force_push(cut).is_some());
    }
  }
  assert_eq!(replaced, 15);
  let cut = slot.pop().unwrap();
  assert!(slot.is_empty());
  assert!(cut.encode(&live, &history, fast_owner).is_err());
  let bytes = cut.encode(&live, &history, slow_owner).unwrap();
  assert_eq!(cut.rows[0].as_ref().unwrap()[0][0], -2.);
  assert_eq!(cut.rows[1].as_ref().unwrap()[0][0], -1.);
  let frozen = frozen.unwrap();
  assert!(frozen.rows[0].is_none());
  if !block_desktop {
    trace(
      "clear",
      &frozen.encode(&live, &history, fast_owner).unwrap(),
    );
    trace("recovery", &bytes);
  }
  release.send(()).unwrap();
  for i in 1..=MAX_FRAMES_INFLIGHT {
    let bytes = raw(received.recv_timeout(WAIT).unwrap());
    if !block_desktop && i == 1 {
      trace("old", &bytes);
    }
    live.readers.ack(slow_owner, ticket.id, 1, i, None).unwrap();
  }
  // A newer peak after recovery must survive the ordinary frame path.
  frame
    .spectrum_results_by_key
    .get_mut(KEY)
    .unwrap()
    .smooth_db[0] = -0.5;
  assert_eq!(
    delivery.publish(frame, Default::default(), boundary, &plan),
    Some(true)
  );
  let fresh = raw(received.recv_timeout(WAIT).unwrap());
  if !block_desktop {
    trace("fresh", &fresh);
  }
  let p = plan.routes[&ticket.id].1.upgrade().unwrap().progress();
  assert_eq!(p.queued.load(Ordering::Acquire), MAX_FRAMES_INFLIGHT + 1);
  live
    .readers
    .ack(slow_owner, ticket.id, 1, MAX_FRAMES_INFLIGHT + 1, None)
    .unwrap();
  assert_eq!(
    p.acknowledged.load(Ordering::Acquire),
    MAX_FRAMES_INFLIGHT + 1
  );
  live.readers.detach_window("external");
  live.readers.detach_window("desktop");
  assert!(cut.encode(&live, &history, slow_owner).is_err());
}

#[test]
fn generated_pcm_stop_resume_and_stale_tickets() {
  let (live, history, boundary) = setup();
  let (tx, rx) = sync_channel(4);
  let state = live
    .attach_reader("follow", &history, None, None, move |m| {
      tx.send(m).map_err(|e| e.to_string())
    })
    .unwrap();
  let ticket = Ticket {
    id: state.reader_id,
    version: state.version,
  };
  let plan = || live.requests.lock().unwrap().plan.clone();
  let mut delivery = Delivery::new(live.requests.clone());
  let (host_tx, host_rx) = sync_channel(4);
  let desktop = live
    .attach_reader(
      "desktop",
      &history,
      None,
      Some((1, Arc::default())),
      move |m| host_tx.send(m).map_err(|e| e.to_string()),
    )
    .unwrap();
  let host = Ticket {
    id: desktop.reader_id,
    version: desktop.version,
  };
  let mut rows = Rows::default();
  let initial = Cut::take(&plan(), host, boundary, Arc::new(rows.clone())).unwrap();
  trace(
    "desktopStart",
    &initial.encode(&live, &history, "desktop").unwrap(),
  );
  let frame = observation();
  fold(&mut rows, &frame);
  delivery.publish(frame, Default::default(), boundary, &plan());
  let pcm = raw(rx.recv_timeout(WAIT).unwrap());
  assert_eq!(raw(host_rx.recv_timeout(WAIT).unwrap()), pcm);
  trace("pcm", &pcm);
  let rows = Arc::new(rows);
  let capture = |b| Cut::take(&plan(), ticket, b, rows.clone()).unwrap();
  let active = capture(boundary);
  trace("live", &active.encode(&live, &history, "follow").unwrap());
  live.control.lock().unwrap().close(1);
  assert!(active.encode(&live, &history, "follow").is_err());
  let stopped = capture(live.control.lock().unwrap().inspect());
  trace("stop", &stopped.encode(&live, &history, "follow").unwrap());
  let final_host = Cut::take(&plan(), host, stopped.boundary, rows.clone()).unwrap();
  trace(
    "desktopStop",
    &final_host.encode(&live, &history, "desktop").unwrap(),
  );
  live.readers.detach("desktop", host.id);
  assert!(final_host.encode(&live, &history, "desktop").is_err());
  let resumed = live
    .control
    .lock()
    .unwrap()
    .open_input(2, true, 48000, 2, None, false);
  assert!(stopped.encode(&live, &history, "follow").is_err());
  let resumed_cut = capture(resumed);
  assert_eq!(resumed_cut.through, 0);
  trace(
    "resume",
    &resumed_cut.encode(&live, &history, "follow").unwrap(),
  );
  // Stop twice without a measurement reset. The boundary alone cannot
  // select the latest rows. Replace the pending state even when it matches.
  live.control.lock().unwrap().close(2);
  let again = live.control.lock().unwrap().inspect();
  assert_eq!(stopped.boundary, again);
  let pending = ArrayQueue::new(1);
  assert!(pending.push(stopped).is_ok());
  let mut cleared = (*rows).clone();
  cleared[0] = None;
  let latest = Cut::take(&plan(), ticket, again, Arc::new(cleared)).unwrap();
  assert!(pending.force_push(latest).unwrap().rows[0].is_some());
  let newest = pending.pop().unwrap();
  assert!(newest.rows[0].is_none());
  assert!(newest.encode(&live, &history, "follow").is_ok());
  let resumed = live
    .control
    .lock()
    .unwrap()
    .open_input(3, true, 48000, 2, None, false);
  let rows = newest.rows;
  let resumed_cut = Cut::take(&plan(), ticket, resumed, rows.clone()).unwrap();
  assert!(resumed_cut.encode(&live, &history, "follow").is_ok());
  assert_eq!(
    live
      .readers
      .configure("follow", ticket.id, 1, Some(requests())),
    Ok(2)
  );
  assert!(Cut::take(&plan(), ticket, resumed, rows.clone()).is_none());
  assert!(resumed_cut.encode(&live, &history, "follow").is_err());
  assert_eq!(live.readers.configure("follow", ticket.id, 2, None), Ok(3));
  let current = Cut::take(
    &plan(),
    Ticket {
      id: ticket.id,
      version: 3,
    },
    resumed,
    rows,
  )
  .unwrap();
  assert!(current.encode(&live, &history, "follow").is_ok());
  live
    .control
    .lock()
    .unwrap()
    .reset(
      3,
      1,
      crate::audio::capture::MeterResetKind::History,
      0,
      |_| Ok(0),
    )
    .unwrap();
  assert!(current.encode(&live, &history, "follow").is_err());
  live.readers.detach_window("follow");
}

#[path = "joined_probe.rs"]
mod joined_probe;

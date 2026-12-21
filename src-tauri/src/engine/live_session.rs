//! Workbench-owned Live state. A stream may end without ending a measurement.
mod control;
pub(crate) mod delivery;
pub(crate) mod demand;
pub(crate) mod readers;
use super::meter_pipeline::LiveSessionCarry;

pub use control::Boundary;
use control::Control;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};

#[derive(Default)]
pub(crate) struct LiveSession {
  pub control: Arc<Mutex<Control>>,
  tickets: Mutex<StreamTickets>,
  pub readers: readers::Readers,
  progress: Mutex<Option<Arc<StreamProgress>>>,
  pub requests: Arc<Mutex<demand::Registry>>,
  pub identity: Mutex<Option<(String, String)>>,
  pub carry: Arc<Mutex<Option<LiveSessionCarry>>>,
}

#[derive(Default)]
struct StreamTickets {
  last: u32,
  pending: Option<u32>,
}

pub struct LiveOutput {
  pub(crate) defer_history: bool,
  pub(crate) control: Arc<Mutex<Control>>,
  pub main: Channel<InvokeResponseBody>,
  pub progress: Arc<StreamProgress>,
}

#[derive(Default)]
pub struct StreamProgress {
  // Only the delivery worker and the reload command touch this lock.
  replacement: Mutex<Option<Channel<InvokeResponseBody>>>,
  resend_grid: std::sync::atomic::AtomicBool,
  measured: std::sync::atomic::AtomicBool,
  revision: AtomicU64,
  disconnected: std::sync::atomic::AtomicBool,
  queued: AtomicU64,
  reset_after: AtomicU64,
  reset_version: AtomicU64,
  losses_sent: AtomicU64,
  losses_acked: AtomicU64,
  pub id: u32,
  sent: AtomicU64,
  pub acknowledged: AtomicU64,
}

impl StreamProgress {
  pub(crate) fn new(id: u32) -> Arc<Self> {
    Arc::new(Self {
      id,
      ..Default::default()
    })
  }

  pub(crate) fn mark_measured(&self) {
    self.measured.store(true, Ordering::Release);
  }

  fn acknowledge_loss(&self, id: u32, seq: u64) {
    if self.id == id && seq <= self.losses_sent.load(Ordering::Acquire) {
      self.losses_acked.fetch_max(seq, Ordering::Release);
    }
  }

  pub fn issued(&self, sequence: u64) {
    self.sent.store(sequence, Ordering::Release);
  }

  pub(crate) fn acknowledge(&self, id: u32, sequence: u64) {
    if id == self.id && sequence <= self.sent.load(Ordering::Acquire) {
      self.acknowledged.fetch_max(sequence, Ordering::Relaxed);
    }
  }
}

impl LiveSession {
  // Reserve before opening so startup errors can be attributed even before
  // the invoke reply. Only the most recent reservation can still be consumed.
  pub fn reserve(&self) -> Result<u32, String> {
    let mut tickets = self
      .tickets
      .lock()
      .map_err(|_| "stream state unavailable")?;
    tickets.last = tickets.last.checked_add(1).ok_or("stream IDs exhausted")?;
    tickets.pending = Some(tickets.last);
    Ok(tickets.last)
  }

  pub fn consume(&self, id: u32) -> Result<(), String> {
    let mut tickets = self
      .tickets
      .lock()
      .map_err(|_| "stream state unavailable")?;
    if tickets.pending != Some(id) {
      return Err("Live start was already used or superseded".into());
    }
    tickets.pending = None;
    Ok(())
  }

  pub fn invalidate_pending(&self) -> Result<(), String> {
    self
      .tickets
      .lock()
      .map_err(|_| "stream state unavailable")?
      .pending = None;
    Ok(())
  }

  pub fn begin_delivery(&self, id: u32) -> Result<Arc<StreamProgress>, String> {
    let progress = StreamProgress::new(id);
    *self.progress.lock().map_err(|_| "delivery unavailable")? = Some(progress.clone());
    Ok(progress)
  }

  pub fn rejoin(
    &self,
    id: u32,
    channel: Channel<InvokeResponseBody>,
  ) -> Result<(u64, u32, Boundary), String> {
    let current = self.progress.lock().map_err(|_| "delivery unavailable")?;
    let progress = current
      .as_ref()
      .filter(|p| p.id == id)
      .ok_or("Live stream changed")?;
    let control = self.control.lock().map_err(|_| "Live state unavailable")?;
    if control.inspect().stream_id != Some(id) {
      return Err("Live stream changed".into());
    }
    let mut target = progress
      .replacement
      .lock()
      .map_err(|_| "delivery unavailable")?;
    let frames = progress.sent.load(Ordering::Acquire);
    let losses = progress.losses_sent.load(Ordering::Acquire);
    // Retire only credit issued to the old channel. Queued messages are
    // still delivered in order. Keep stream, measurement and reset IDs.
    progress.acknowledged.fetch_max(frames, Ordering::Release);
    progress.losses_acked.fetch_max(losses, Ordering::Release);
    progress.resend_grid.store(true, Ordering::Release);
    *target = Some(channel);
    progress.revision.fetch_add(1, Ordering::Relaxed);
    progress.disconnected.store(false, Ordering::Release);
    Ok((frames + losses, control.last_request(), control.inspect()))
  }

  pub fn acknowledge(&self, id: u32, seq: u64) {
    if let Some(p) = self
      .progress
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .as_ref()
    {
      p.acknowledge(id, seq);
    }
  }

  pub fn acknowledge_loss(&self, id: u32, seq: u64) {
    if let Some(p) = self
      .progress
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .as_ref()
    {
      p.acknowledge_loss(id, seq);
    }
  }

  // A new application stream may still be waiting for its first PCM.
  // A resumed stream already owns a measurement even before the first frame.
  pub fn has_measurement(&self, stream: Option<u32>) -> bool {
    self
      .progress
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .as_ref()
      .is_some_and(|p| Some(p.id) == stream && p.measured.load(Ordering::Acquire))
  }

  pub fn acknowledged(&self) -> u64 {
    self
      .progress
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .as_ref()
      .map_or(0, |p| p.acknowledged.load(Ordering::Relaxed))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn attachment_distinguishes_an_empty_application_from_a_measured_stream() {
    let session = LiveSession::default();
    let first = session.begin_delivery(1).unwrap();
    assert!(!session.has_measurement(Some(1)));
    first.measured.store(true, Ordering::Release);
    assert!(session.has_measurement(Some(1)));
    let second = session.begin_delivery(2).unwrap();
    assert!(!session.has_measurement(Some(1)));
    second.measured.store(true, Ordering::Release);
    assert!(session.has_measurement(Some(2)));
    assert!(!session.has_measurement(None));
  }

  #[test]
  fn a_superseded_or_used_start_cannot_replace_the_current_source() {
    let session = LiveSession::default();
    let first = session.reserve().unwrap();
    let second = session.reserve().unwrap();
    assert!(session.consume(first).is_err());
    session.consume(second).unwrap();
    assert!(session.consume(second).is_err());
    let pending = session.reserve().unwrap();
    session.invalidate_pending().unwrap();
    assert!(session.consume(pending).is_err());
  }

  #[test]
  fn delayed_or_impossible_acknowledgements_do_not_give_the_next_stream_credit() {
    let session = LiveSession::default();
    let first = session.begin_delivery(1).unwrap();
    first.issued(90);
    session.acknowledge(1, 60);
    let next = session.begin_delivery(2).unwrap();
    next.issued(12);
    session.acknowledge(1, 12);
    session.acknowledge(2, 13);
    assert_eq!(session.acknowledged(), 0);
    session.acknowledge(2, 12);
    session.acknowledge(2, 6);
    assert_eq!(session.acknowledged(), 12);
    assert_eq!(first.acknowledged.load(Ordering::Relaxed), 60);
  }
}

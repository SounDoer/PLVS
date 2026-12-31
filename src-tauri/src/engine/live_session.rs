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

#[derive(Default)]
pub(crate) struct LiveSession {
  pub control: Arc<Mutex<Control>>,
  tickets: Mutex<StreamTickets>,
  pub readers: readers::Readers,
  progress: Mutex<Option<Arc<CaptureProgress>>>,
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
  pub progress: Arc<CaptureProgress>,
}

// The source retains measurement eligibility even with no delivery ports.
pub struct CaptureProgress {
  pub id: u32,
  measured: std::sync::atomic::AtomicBool,
  started: std::time::Instant,
  pending_probe_ms: AtomicU64,
}

impl CaptureProgress {
  // Only an idle display asks. The meter thread can answer in silence
  // with no clock, allocation, wakeup or lock. No audio callback work.
  pub(crate) fn answer_display_probe(&self) {
    if self.pending_probe_ms.load(Ordering::Relaxed) != 0 {
      self.pending_probe_ms.store(0, Ordering::Release);
    }
  }

  fn responsive(&self, now: std::time::Instant) -> bool {
    let ms = now.duration_since(self.started).as_millis() as u64 + 1;
    match self
      .pending_probe_ms
      .compare_exchange(0, ms, Ordering::AcqRel, Ordering::Acquire)
    {
      Ok(_) => true,
      Err(start) => ms.saturating_sub(start) < 2000,
    }
  }

  pub(crate) fn mark_measured(&self) {
    self.measured.store(true, Ordering::Release);
  }
}

#[derive(Default)]
struct StreamProgress {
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

  pub fn begin_capture(&self, id: u32) -> Result<Arc<CaptureProgress>, String> {
    let progress = Arc::new(CaptureProgress {
      id,
      measured: Default::default(),
      started: std::time::Instant::now(),
      pending_probe_ms: AtomicU64::new(0),
    });
    *self.progress.lock().map_err(|_| "delivery unavailable")? = Some(progress.clone());
    Ok(progress)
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
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_quiet_meter_answers_the_display_even_without_pcm_but_a_wedged_one_expires() {
    use std::time::Duration;
    let live = LiveSession::default();
    let worker = live.begin_capture(1).unwrap();
    let at = |ms| worker.started + Duration::from_millis(ms);
    assert!(worker.responsive(at(0)));
    assert!(worker.responsive(at(1999)));
    assert!(!worker.responsive(at(2000)));
    assert!(!worker.responsive(at(15000)));
    worker.answer_display_probe();
    assert!(worker.responsive(at(15001)));
    worker.answer_display_probe();
    assert!(worker.responsive(at(60000)));
    assert!(!worker.measured.load(Ordering::Acquire));
    let replacement = live.begin_capture(2).unwrap();
    assert!(replacement.responsive(replacement.started));
    worker.answer_display_probe();
    assert!(!replacement.responsive(replacement.started + Duration::from_secs(3)));
  }

  #[test]
  fn attachment_distinguishes_an_empty_application_from_a_measured_stream() {
    let session = LiveSession::default();
    let first = session.begin_capture(1).unwrap();
    assert!(!session.has_measurement(Some(1)));
    first.measured.store(true, Ordering::Release);
    assert!(session.has_measurement(Some(1)));
    let second = session.begin_capture(2).unwrap();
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
    let first = StreamProgress::new(1);
    first.issued(90);
    first.acknowledge(1, 60);
    let next = StreamProgress::new(2);
    next.issued(12);
    next.acknowledge(1, 12);
    next.acknowledge(2, 13);
    assert_eq!(next.acknowledged.load(Ordering::Relaxed), 0);
    next.acknowledge(2, 12);
    next.acknowledge(2, 6);
    assert_eq!(next.acknowledged.load(Ordering::Relaxed), 12);
    assert_eq!(first.acknowledged.load(Ordering::Relaxed), 60);
  }
}

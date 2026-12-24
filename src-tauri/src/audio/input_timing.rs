//! Windows CPAL input packet timing. Keep the callback local and allocation-free.
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

// Conservative provisional limits. A clock gap alone cannot establish missing samples.
// The callback timestamp comes from the endpoint clock, not a CPU timer.
const GAP_NS: u64 = 2_000_000;
#[cfg(feature = "dev-identity")]
const LATE_NS: u64 = 10_000_000;

#[derive(Default)]
pub(super) struct Clock {
  expected: Option<u64>,
  #[cfg(feature = "dev-identity")]
  delay: Option<u64>,
  #[cfg(feature = "dev-identity")]
  jump: Option<Jump>,
  pending: Option<u64>,
}

#[derive(Default)]
pub(super) struct Events {
  pub generation: AtomicU64,
  pub xruns: AtomicU64,
  pub reports: AtomicU64,
  pub interruptions: AtomicU64,
}

#[cfg(feature = "dev-identity")]
mod diagnostics {
  use super::*;
  pub(super) static STARTUP: AtomicU64 = AtomicU64::new(0);
  pub(super) static RUNTIME: AtomicU64 = AtomicU64::new(0);
  pub(super) static LATE: AtomicU64 = AtomicU64::new(0);
  pub(super) static DELAY_RETURNS: AtomicU64 = AtomicU64::new(0);
  pub(super) static CAPTURE_RETURNS: AtomicU64 = AtomicU64::new(0);
  pub(super) static GAPS: AtomicU64 = AtomicU64::new(0);
  pub(super) static INVALID: AtomicU64 = AtomicU64::new(0);
  pub(super) static POSSIBLE: AtomicU64 = AtomicU64::new(0);

  pub(crate) fn snapshot() -> serde_json::Value {
    serde_json::json!({
      "startupXruns": STARTUP.load(Relaxed),
      "runtimeXruns": RUNTIME.load(Relaxed),
      "lateDeliveries": LATE.load(Relaxed),
      "delayReturns": DELAY_RETURNS.load(Relaxed),
      "captureReturns": CAPTURE_RETURNS.load(Relaxed),
      "captureGaps": GAPS.load(Relaxed),
      "invalidTimestamps": INVALID.load(Relaxed),
      "possibleInterruptions": POSSIBLE.load(Relaxed),
    })
  }
}
#[cfg(feature = "dev-identity")]
pub(crate) use diagnostics::snapshot;

// Compare only adjacent packets. Totals from a ten-second observation
// cannot distinguish a one-packet excursion from two unrelated events.
#[cfg(feature = "dev-identity")]
enum Jump {
  Delay(u64),
  Capture(u64),
}

#[cfg(feature = "dev-identity")]
impl Jump {
  fn returned(&self, capture: u64, expected: u64, delay: Option<u64>) -> bool {
    match *self {
      Self::Delay(old) => {
        capture.abs_diff(expected) < GAP_NS && delay.is_some_and(|now| now.abs_diff(old) < GAP_NS)
      }
      Self::Capture(old) => {
        capture.saturating_add(GAP_NS) <= expected && capture.abs_diff(old) < GAP_NS
      }
    }
  }
}

impl Clock {
  pub(super) fn packet(
    &mut self,
    capture: u64,
    _callback: u64,
    frames: usize,
    rate: u32,
    events: &Events,
  ) {
    let xruns = events.xruns.swap(0, Relaxed);
    if capture == 0 || frames == 0 || rate == 0 {
      *self = Self::default();
      #[cfg(feature = "dev-identity")]
      diagnostics::INVALID.fetch_add(1, Relaxed);
      return;
    }
    let duration = (frames as u64 * 1_000_000_000).div_ceil(u64::from(rate));
    let previous = self.expected.replace(capture.saturating_add(duration));
    // WASAPI loopback can report an older endpoint clock position than the
    // packet timestamp. Only the delivery delay is unavailable in that case.
    #[cfg(feature = "dev-identity")]
    let delay_pair = {
      let previous = self.delay;
      self.delay = _callback.checked_sub(capture);
      previous.zip(self.delay)
    };
    let Some(expected) = previous else { return };
    let continuous = capture.abs_diff(expected) < GAP_NS;
    #[cfg(feature = "dev-identity")]
    if let Some(jump) = self.jump.take() {
      if jump.returned(capture, expected, self.delay) {
        match jump {
          Jump::Delay(_) => diagnostics::DELAY_RETURNS.fetch_add(1, Relaxed),
          Jump::Capture(_) => diagnostics::CAPTURE_RETURNS.fetch_add(1, Relaxed),
        };
      }
    }
    // A single bad timestamp can jump forward and immediately jump back.
    // Require a following packet on the new clock before notifying a reader.
    if continuous
      && self
        .pending
        .is_some_and(|generation| generation == events.generation.load(Relaxed))
    {
      events.interruptions.fetch_add(1, Relaxed);
      #[cfg(feature = "dev-identity")]
      diagnostics::POSSIBLE.fetch_add(1, Relaxed);
    }
    self.pending = None;
    if continuous {
      #[cfg(feature = "dev-identity")]
      if let Some((old, _)) =
        delay_pair.filter(|(old, delay)| delay.saturating_sub(*old) >= LATE_NS)
      {
        diagnostics::LATE.fetch_add(1, Relaxed);
        self.jump = Some(Jump::Delay(old));
      }
    } else if capture > expected {
      #[cfg(feature = "dev-identity")]
      {
        diagnostics::GAPS.fetch_add(1, Relaxed);
        self.jump = Some(Jump::Capture(expected.saturating_add(duration)));
      }
      self.pending = (xruns != 0).then(|| events.generation.load(Relaxed));
    } else {
      #[cfg(feature = "dev-identity")]
      diagnostics::INVALID.fetch_add(1, Relaxed);
      self.expected = None;
    }
  }
}

impl Events {
  pub(super) fn xrun(&self, startup: bool) {
    if startup {
      #[cfg(feature = "dev-identity")]
      diagnostics::STARTUP.fetch_add(1, Relaxed);
    } else {
      self.xruns.fetch_add(1, Relaxed);
      self.reports.fetch_add(1, Relaxed);
      #[cfg(feature = "dev-identity")]
      diagnostics::RUNTIME.fetch_add(1, Relaxed);
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn run(packets: &[(u64, u64, usize, bool)]) -> u64 {
    let events = Events::default();
    let mut clock = Clock::default();
    for &(ms, delay, frames, xrun) in packets {
      if xrun {
        events.xruns.fetch_add(1, Relaxed);
      }
      clock.packet(
        ms * 1_000_000,
        (ms + delay) * 1_000_000,
        frames,
        48000,
        &events,
      );
    }
    events.interruptions.load(Relaxed)
  }

  #[test]
  fn startup_scheduling_and_variable_packet_lengths_do_not_warn() {
    assert_eq!(
      run(&[
        (10, 10, 480, true),
        (20, 70, 240, true),
        (25, 65, 960, false),
        (45, 45, 480, false)
      ]),
      0
    );
    assert_eq!(
      run(&[
        (10, 10, 480, false),
        (40, 10, 480, false),
        (50, 10, 480, false)
      ]),
      0
    );
  }

  #[test]
  fn older_endpoint_clock_preserves_loopback_capture_continuity() {
    let events = Events::default();
    let mut clock = Clock::default();
    // The 192 kHz endpoint reports 1920 frames per packet, with clock
    // positions trailing capture by 10 or 20 ms, sometimes zero at startup.
    for (capture, callback) in [(100, 0), (110, 100), (120, 100), (140, 130), (150, 130)] {
      if capture == 110 || capture == 140 {
        events.xrun(false);
      }
      clock.packet(
        capture * 1_000_000,
        callback * 1_000_000,
        1920,
        192000,
        &events,
      );
      #[cfg(feature = "dev-identity")]
      assert_eq!(clock.delay, None);
      assert_eq!(
        events.interruptions.load(Relaxed),
        u64::from(capture == 150)
      );
    }
  }

  #[test]
  #[cfg(feature = "dev-identity")]
  fn next_packet_distinguishes_clock_returns_from_sustained_steps() {
    let events = Events::default();
    let mut clock = Clock::default();
    const MS: u64 = 1_000_000;
    clock.packet(10 * MS, 20 * MS, 480, 48000, &events);
    clock.packet(20 * MS, 40 * MS, 480, 48000, &events);
    let jump = clock.jump.as_ref().unwrap();
    assert!(jump.returned(30 * MS, 30 * MS, Some(10 * MS)));
    assert!(!jump.returned(30 * MS, 30 * MS, Some(20 * MS)));
    assert!(!jump.returned(30 * MS, 30 * MS, None));
    clock.packet(30 * MS, 40 * MS, 480, 48000, &events);
    assert!(clock.jump.is_none());
    events.xrun(false);
    clock.packet(50 * MS, 60 * MS, 240, 48000, &events);
    let jump = clock.jump.as_ref().unwrap();
    assert!(jump.returned(45 * MS, 55 * MS, None));
    assert!(!jump.returned(47 * MS, 55 * MS, None));
    assert!(!jump.returned(55 * MS, 55 * MS, None));
    clock.packet(45 * MS, 55 * MS, 480, 48000, &events);
    assert!(clock.jump.is_none());
    assert_eq!(events.interruptions.load(Relaxed), 0);
  }

  #[test]
  fn duration_uses_the_previous_packet_at_the_actual_rate() {
    for (rate, frames) in [(44100, 441), (48000, 480), (192000, 1920)] {
      for gap in [1_999_900, 2_000_000] {
        let events = Events::default();
        let mut clock = Clock::default();
        events.xrun(true);
        clock.packet(10_000_000, 20_000_000, frames, rate, &events);
        events.xrun(false);
        clock.packet(20_000_000 + gap, 50_000_000, frames * 2, rate, &events);
        clock.packet(40_000_000 + gap, 60_000_000, frames, rate, &events);
        assert_eq!(events.interruptions.load(Relaxed), u64::from(gap >= GAP_NS));
      }
    }
  }

  #[test]
  fn clear_retires_unconfirmed_gaps() {
    let events = Events::default();
    let mut clock = Clock::default();
    clock.packet(10_000_000, 20_000_000, 480, 48000, &events);
    events.xrun(false);
    clock.packet(30_000_000, 40_000_000, 480, 48000, &events);
    events.generation.fetch_add(1, Relaxed);
    clock.packet(40_000_000, 50_000_000, 480, 48000, &events);
    assert_eq!(events.interruptions.load(Relaxed), 0);
  }

  #[test]
  fn only_corroborated_forward_gaps_warn() {
    let mut packets = [
      (10, 10, 480, false),
      (30, 10, 480, true),
      (40, 10, 480, false),
    ];
    assert_eq!(run(&packets[..2]), 0);
    assert_eq!(run(&packets), 1);
    packets[2].0 = 30;
    assert_eq!(run(&packets), 0);
    packets[1].0 = 0;
    assert_eq!(run(&packets), 0);
  }
}

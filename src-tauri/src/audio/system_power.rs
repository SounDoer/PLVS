//! System sleep and wake, as the capture stall watch needs to see them.
//!
//! macOS stops audio IO as soon as sleep is requested, then takes several seconds to acknowledge
//! every sleep client before the machine actually sleeps. The capture watch keeps running during
//! that window, so without this it reports a healthy stream as stalled just before sleep.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

static ASLEEP: AtomicBool = AtomicBool::new(false);
static WAKES: AtomicU64 = AtomicU64::new(0);

/// What the system has announced about sleep. `wakes` counts completed wakes, so a watch can tell
/// that a wake happened between two polls even when it never saw the system asleep.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct PowerSnapshot {
  pub asleep: bool,
  pub wakes: u64,
}

pub(crate) fn snapshot() -> PowerSnapshot {
  PowerSnapshot {
    asleep: ASLEEP.load(Ordering::Acquire),
    wakes: WAKES.load(Ordering::Acquire),
  }
}

fn note_will_sleep() {
  ASLEEP.store(true, Ordering::Release);
  log::info!("system is going to sleep; the capture stall watch is paused");
}

fn note_did_wake() {
  WAKES.fetch_add(1, Ordering::AcqRel);
  ASLEEP.store(false, Ordering::Release);
  log::info!("system woke; capture has a grace period to resume");
}

#[cfg(target_os = "macos")]
mod macos {
  unsafe extern "C" {
    fn macos_power_observe(will_sleep: extern "C" fn(), did_wake: extern "C" fn());
  }

  extern "C" fn will_sleep() {
    super::note_will_sleep();
  }

  extern "C" fn did_wake() {
    super::note_did_wake();
  }

  pub(super) fn observe() {
    // SAFETY: plain function pointers with no captured state; the bridge registers them once.
    unsafe { macos_power_observe(will_sleep, did_wake) };
  }
}

/// Starts following system sleep and wake. Call once from the app's setup; other platforms report
/// their own stream errors on sleep and keep the default "awake" state.
pub fn observe() {
  #[cfg(target_os = "macos")]
  macos::observe();
}

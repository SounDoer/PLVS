//! System sleep and wake, as the capture stall watch needs to see them.
//!
//! macOS stops audio IO as soon as sleep is requested, then takes several seconds to acknowledge
//! every sleep client before the machine actually sleeps. The capture watch keeps running during
//! that window, so without this it reports a healthy stream as stalled just before sleep.
//!
//! Windows has the opposite gap: its monotonic clock keeps counting while the machine sleeps, so
//! the first poll after resume sees the whole sleep as silence and reports a stall at once.
//! Linux needs neither: its monotonic clock stops during suspend and audio resumes on its own.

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

pub(crate) fn wake_count() -> u64 {
  WAKES.load(Ordering::Acquire)
}

#[cfg(target_os = "macos")]
mod macos {
  use super::{Ordering, ASLEEP, WAKES};

  unsafe extern "C" {
    fn macos_power_observe(will_sleep: extern "C" fn(), did_wake: extern "C" fn());
  }

  extern "C" fn will_sleep() {
    ASLEEP.store(true, Ordering::Release);
    log::info!("system is going to sleep; the capture stall watch is paused");
  }

  extern "C" fn did_wake() {
    WAKES.fetch_add(1, Ordering::AcqRel);
    ASLEEP.store(false, Ordering::Release);
    log::info!("system woke; capture has a grace period to resume");
  }

  pub(super) fn observe() {
    // SAFETY: plain function pointers with no captured state; the bridge registers them once.
    unsafe { macos_power_observe(will_sleep, did_wake) };
  }
}

#[cfg(target_os = "windows")]
mod windows {
  use super::{Ordering, ASLEEP, WAKES};
  use std::ffi::c_void;
  use windows_sys::Win32::System::Power::{
    PowerRegisterSuspendResumeNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS,
  };
  use windows_sys::Win32::UI::WindowsAndMessaging::{
    DEVICE_NOTIFY_CALLBACK, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND,
  };

  #[derive(Debug, PartialEq, Eq)]
  pub(super) enum Transition {
    Sleep,
    Wake,
  }

  /// A user wake reports both resume events; each one counts, which only restarts the allowance.
  pub(super) fn transition(event: u32) -> Option<Transition> {
    match event {
      PBT_APMSUSPEND => Some(Transition::Sleep),
      PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => Some(Transition::Wake),
      _ => None,
    }
  }

  unsafe extern "system" fn on_power_event(
    _context: *const c_void,
    event: u32,
    _setting: *const c_void,
  ) -> u32 {
    match transition(event) {
      Some(Transition::Sleep) => {
        ASLEEP.store(true, Ordering::Release);
        log::info!("system is going to sleep; the capture stall watch is paused");
      }
      Some(Transition::Wake) => {
        WAKES.fetch_add(1, Ordering::AcqRel);
        ASLEEP.store(false, Ordering::Release);
        log::info!("system woke; capture has a grace period to resume");
      }
      None => {}
    }
    0
  }

  pub(super) fn observe() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
      // The registration lasts for the process, so its parameters must as well.
      let parameters = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
        Callback: Some(on_power_event),
        Context: std::ptr::null_mut(),
      }));
      let mut registration = std::ptr::null_mut();
      // SAFETY: `parameters` is leaked and so outlives the registration, and the callback is a
      // plain function that touches only atomics and the logger.
      let status = unsafe {
        PowerRegisterSuspendResumeNotification(
          DEVICE_NOTIFY_CALLBACK,
          (parameters as *mut DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS).cast(),
          &mut registration,
        )
      };
      if status != 0 {
        log::warn!("sleep and resume notifications are unavailable (error {status})");
      }
    });
  }

  #[cfg(test)]
  mod tests {
    use super::*;

    #[test]
    fn maps_suspend_and_both_resume_events() {
      assert_eq!(transition(PBT_APMSUSPEND), Some(Transition::Sleep));
      assert_eq!(transition(PBT_APMRESUMEAUTOMATIC), Some(Transition::Wake));
      assert_eq!(transition(PBT_APMRESUMESUSPEND), Some(Transition::Wake));
      assert_eq!(transition(10), None); // PBT_APMPOWERSTATUSCHANGE
    }
  }
}

/// Starts following system sleep and wake on macOS and Windows. On Linux this observer stays
/// inactive, and capture handles audio backend events independently.
pub fn observe() {
  #[cfg(target_os = "macos")]
  macos::observe();
  #[cfg(target_os = "windows")]
  windows::observe();
}

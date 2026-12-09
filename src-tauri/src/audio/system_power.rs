//! System sleep and wake, as Live capture needs to see them.
//!
//! Live stops when the computer sleeps; the user selects Start after waking. Every sleep and wake
//! the process learns of advances `transitions` and tells the WebView, which stops Live through its
//! ordinary Stop. A capture session that sees `transitions` change neither reports a stall nor
//! measures more audio (see `wait_for_stop_or_stall` and `run_meter_pipeline_bridge_thread`), so
//! nothing captured across the sleep reaches the measurement before that Stop arrives.
//!
//! macOS and Windows announce sleep before it happens and wake after it. Linux announces nothing
//! to this process; a watcher thread notices a suspend at wake from `CLOCK_BOOTTIME`, which counts
//! it, drifting from `CLOCK_MONOTONIC`, which does not.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter};

static TRANSITIONS: AtomicU64 = AtomicU64::new(0);
static APP: OnceLock<AppHandle> = OnceLock::new();

/// The event the WebView receives on every sleep and wake.
pub(crate) const SYSTEM_POWER_EVENT: &str = "system-power-changed";

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum PowerTransition {
  Sleep,
  Wake,
}

#[derive(Clone, serde::Serialize)]
struct PowerEvent {
  transition: PowerTransition,
}

/// Advances on every sleep and wake the process learns of.
pub(crate) fn transitions() -> u64 {
  TRANSITIONS.load(Ordering::Acquire)
}

fn announce(transition: PowerTransition) {
  TRANSITIONS.fetch_add(1, Ordering::AcqRel);
  if let Some(app) = APP.get() {
    let _ = app.emit(SYSTEM_POWER_EVENT, PowerEvent { transition });
  }
}

fn note_sleep() {
  log::info!("system is going to sleep; Live stops");
  announce(PowerTransition::Sleep);
}

fn note_wake() {
  log::info!("system woke");
  announce(PowerTransition::Wake);
}

#[cfg(target_os = "macos")]
mod macos {
  unsafe extern "C" {
    fn macos_power_observe(will_sleep: extern "C" fn(), did_wake: extern "C" fn());
  }

  extern "C" fn will_sleep() {
    super::note_sleep();
  }

  extern "C" fn did_wake() {
    super::note_wake();
  }

  pub(super) fn observe() {
    // SAFETY: plain function pointers with no captured state; the bridge registers them once.
    unsafe { macos_power_observe(will_sleep, did_wake) };
  }
}

#[cfg(target_os = "windows")]
mod windows {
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

  /// A user wake reports both resume events. Each is announced; stopping an already stopped Live
  /// does nothing.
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
      Some(Transition::Sleep) => super::note_sleep(),
      Some(Transition::Wake) => super::note_wake(),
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
      // plain function that touches only an atomic, the logger and the app's event emitter.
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

#[cfg(target_os = "linux")]
mod linux {
  use std::time::Duration;

  /// How often the watcher compares the clocks, and the drift that counts as a suspend. A busy
  /// machine never drifts by this much: both clocks advance together while it runs.
  const POLL: Duration = Duration::from_secs(1);
  const SUSPEND_DRIFT: Duration = Duration::from_secs(2);

  fn read(clock: libc::clockid_t) -> Duration {
    let mut now = libc::timespec {
      tv_sec: 0,
      tv_nsec: 0,
    };
    // SAFETY: `now` is a valid out-parameter; both clocks exist on every supported kernel.
    unsafe { libc::clock_gettime(clock, &mut now) };
    Duration::new(
      now.tv_sec.max(0) as u64,
      now.tv_nsec.clamp(0, 999_999_999) as u32,
    )
  }

  /// Time the machine has spent suspended since boot.
  fn suspended() -> Duration {
    read(libc::CLOCK_BOOTTIME).saturating_sub(read(libc::CLOCK_MONOTONIC))
  }

  /// True when the suspended time grew by a suspend's worth between two readings.
  pub(super) fn resumed(before: Duration, after: Duration) -> bool {
    after.saturating_sub(before) >= SUSPEND_DRIFT
  }

  pub(super) fn observe() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
      let spawned = std::thread::Builder::new()
        .name("plvs-suspend-watch".into())
        .spawn(|| {
          let mut last = suspended();
          loop {
            std::thread::sleep(POLL);
            let now = suspended();
            if resumed(last, now) {
              log::info!(
                "system resumed from a {:.0} s suspend",
                (now - last).as_secs_f64()
              );
              // The suspend itself went unannounced: it ends a running Live session at wake.
              super::note_wake();
            }
            last = now;
          }
        });
      if let Err(error) = spawned {
        log::warn!("suspend detection is unavailable: {error}");
      }
    });
  }

  #[cfg(test)]
  mod tests {
    use super::*;

    #[test]
    fn counts_only_a_suspend_sized_drift() {
      let base = Duration::from_secs(100);
      assert!(!resumed(base, base));
      assert!(!resumed(base, base + Duration::from_millis(1500)));
      assert!(resumed(base, base + Duration::from_secs(60)));
    }
  }
}

/// Starts following system sleep and wake: notifications on macOS and Windows, a clock watcher on
/// Linux. `app`, when given, receives `SYSTEM_POWER_EVENT`; the capture harness has none.
pub fn observe(app: Option<AppHandle>) {
  if let Some(app) = app {
    let _ = APP.set(app);
  }
  #[cfg(target_os = "macos")]
  macos::observe();
  #[cfg(target_os = "windows")]
  windows::observe();
  #[cfg(target_os = "linux")]
  linux::observe();
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn sleep_and_wake_each_advance_the_transitions() {
    let before = transitions();
    note_sleep();
    note_wake();
    assert!(transitions() >= before + 2);
  }
}

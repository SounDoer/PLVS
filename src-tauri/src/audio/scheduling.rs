//! Best effort on dedicated Live meter threads only. The consumer also runs visual analysis
//! and IPC, so it must never request hard real-time scheduling or change the process class.

#[cfg(target_os = "windows")]
pub(super) struct MeterScheduling(windows_sys::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
impl Drop for MeterScheduling {
  fn drop(&mut self) {
    // SAFETY: the non-Send guard owns this successful registration on the calling thread.
    unsafe {
      windows_sys::Win32::System::Threading::AvRevertMmThreadCharacteristics(self.0);
    }
  }
}

#[cfg(target_os = "windows")]
pub(super) fn meter_thread() -> Option<MeterScheduling> {
  use windows_sys::Win32::System::Threading::{
    AvSetMmThreadCharacteristicsW, AvSetMmThreadPriority, AVRT_PRIORITY_LOW,
  };
  let mut index = 0;
  // SAFETY: static NUL-terminated task name and writable index, no borrowed output.
  let handle = unsafe { AvSetMmThreadCharacteristicsW(windows_sys::w!("Audio"), &mut index) };
  if handle.is_null() {
    log::info!(
      "Live meter MMCSS unavailable: {}",
      std::io::Error::last_os_error()
    );
    return None;
  }
  let guard = MeterScheduling(handle);
  // SAFETY: handle remains registered on this thread until guard drops.
  if unsafe { AvSetMmThreadPriority(handle, AVRT_PRIORITY_LOW) } == 0 {
    log::info!(
      "Live meter MMCSS priority unavailable: {}",
      std::io::Error::last_os_error()
    );
    return None;
  }
  Some(guard)
}

// These changes expire with the dedicated consumer thread.
#[cfg(not(target_os = "windows"))]
pub(super) fn meter_thread() -> bool {
  #[cfg(target_os = "macos")]
  {
    unsafe extern "C" {
      fn plvs_meter_thread_qos() -> libc::c_int;
    }
    // SAFETY: no arguments, affects only the current pthread.
    let result = unsafe { plvs_meter_thread_qos() };
    if result != 0 {
      log::info!("Live meter QoS unavailable: {result}");
    }
    result == 0
  }
  #[cfg(target_os = "linux")]
  {
    // Respect inherited non-default nice values. Only use headroom already granted by the
    // host. A normal account without RLIMIT_NICE keeps the default fair scheduling policy.
    // SAFETY: PRIO_PROCESS with id zero refers to the calling thread on Linux.
    unsafe {
      if libc::getpriority(libc::PRIO_PROCESS, 0) != 0 {
        return false;
      }
      if libc::setpriority(libc::PRIO_PROCESS, 0, -1) != 0 {
        log::info!(
          "Live meter using inherited scheduling: {}",
          std::io::Error::last_os_error()
        );
        return false;
      }
    }
    true
  }
  #[cfg(not(any(target_os = "linux", target_os = "macos")))]
  {
    false
  }
}

#[cfg(test)]
mod tests {
  #[test]
  fn registration_or_fallback_allows_worker_exit() {
    std::thread::spawn(|| {
      let _registration = super::meter_thread();
    })
    .join()
    .unwrap();
  }
}

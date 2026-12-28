//! Whether another app's window lies over the PLVS main window.
//!
//! A tray click raises a covered window and hides one that is already in front. Focus cannot tell
//! the two apart: PLVS often stays visible beside the focused app, and on Windows clicking the
//! tray takes the focus away first. The window order answers the question directly.

use tauri::WebviewWindow;

/// Neighbouring windows may share a few pixels of border without hiding anything.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const MIN_OVERLAP: u32 = 8;

/// Linux reports no tray clicks, so nothing asks there. Tauri runs this on the main thread.
#[tauri::command]
pub fn window_is_covered(window: WebviewWindow) -> Result<bool, String> {
  is_covered(&window)
}

#[cfg(target_os = "macos")]
fn is_covered(window: &WebviewWindow) -> Result<bool, String> {
  extern "C" {
    fn plvs_macos_window_is_covered(window: *mut std::ffi::c_void, min_overlap: f64) -> bool;
  }
  let raw = window.ns_window().map_err(|error| error.to_string())?;
  Ok(unsafe { plvs_macos_window_is_covered(raw as *mut _, f64::from(MIN_OVERLAP)) })
}

#[cfg(target_os = "windows")]
fn is_covered(window: &WebviewWindow) -> Result<bool, String> {
  let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
  Ok(unsafe { windows_order::is_covered(hwnd) })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn is_covered(_window: &WebviewWindow) -> Result<bool, String> {
  Ok(false)
}

#[cfg(target_os = "windows")]
mod windows_order {
  use crate::appbar::stacked_window;
  use windows_sys::Win32::Foundation::{HWND, RECT};
  use windows_sys::Win32::System::Threading::GetCurrentProcessId;
  use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindow, GW_HWNDPREV};

  pub unsafe fn is_covered(hwnd: HWND) -> bool {
    let process = GetCurrentProcessId();
    // Minimized windows and those on another virtual desktop need to be restored.
    let Some(own) = stacked_window(hwnd, process) else {
      return true;
    };
    let mut above = GetWindow(hwnd, GW_HWNDPREV);
    while !above.is_null() {
      if stacked_window(above, process)
        .is_some_and(|other| other.can_cover(own) && overlaps(own.rect, other.rect))
      {
        return true;
      }
      above = GetWindow(above, GW_HWNDPREV);
    }
    false
  }

  fn overlaps(a: RECT, b: RECT) -> bool {
    let minimum = super::MIN_OVERLAP as i32;
    a.right.min(b.right) - a.left.max(b.left) >= minimum
      && a.bottom.min(b.bottom) - a.top.max(b.top) >= minimum
  }

  #[cfg(test)]
  mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
      RECT {
        left,
        top,
        right,
        bottom,
      }
    }

    #[test]
    fn neighbours_that_only_touch_do_not_cover() {
      let plvs = rect(0, 0, 800, 600);
      assert!(overlaps(plvs, rect(400, 300, 1200, 900)));
      assert!(!overlaps(plvs, rect(800, 0, 1600, 600)));
      assert!(!overlaps(plvs, rect(797, 0, 1600, 600)));
      assert!(!overlaps(plvs, rect(0, -1080, 800, 0)));
    }
  }
}

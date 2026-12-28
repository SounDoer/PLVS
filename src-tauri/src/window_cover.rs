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
  use std::mem::size_of;
  use windows_sys::Win32::Foundation::{HWND, RECT};
  use windows_sys::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
  };
  use windows_sys::Win32::System::Threading::GetCurrentProcessId;
  use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    GWL_EXSTYLE, GW_HWNDPREV, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
  };

  /// A minimized window, or one on another virtual desktop, counts as covered: Windows still
  /// calls it visible, and the click should bring it back.
  pub unsafe fn is_covered(hwnd: HWND) -> bool {
    if IsIconic(hwnd) != 0 || cloaked(hwnd) {
      return true;
    }
    let Some(bounds) = bounds(hwnd) else {
      return false;
    };
    let process = GetCurrentProcessId();
    let mut above = GetWindow(hwnd, GW_HWNDPREV);
    while !above.is_null() {
      if covers(above, process) && self::bounds(above).is_some_and(|rect| overlaps(bounds, rect)) {
        return true;
      }
      above = GetWindow(above, GW_HWNDPREV);
    }
    false
  }

  /// Topmost windows, the taskbar included, stay above PLVS even after it is raised.
  unsafe fn covers(hwnd: HWND, process: u32) -> bool {
    let mut owner = 0u32;
    GetWindowThreadProcessId(hwnd, &mut owner);
    let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
    owner != process
      && IsWindowVisible(hwnd) != 0
      && IsIconic(hwnd) == 0
      && style & (WS_EX_TOPMOST | WS_EX_TRANSPARENT) == 0
      && !cloaked(hwnd)
  }

  unsafe fn cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    DwmGetWindowAttribute(
      hwnd,
      DWMWA_CLOAKED as u32,
      (&mut cloaked as *mut u32).cast(),
      size_of::<u32>() as u32,
    ) == 0
      && cloaked != 0
  }

  /// The frame DWM draws. GetWindowRect also includes invisible resize borders.
  unsafe fn bounds(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    let read = DwmGetWindowAttribute(
      hwnd,
      DWMWA_EXTENDED_FRAME_BOUNDS as u32,
      (&mut rect as *mut RECT).cast(),
      size_of::<RECT>() as u32,
    ) == 0
      || GetWindowRect(hwnd, &mut rect) != 0;
    read.then_some(rect)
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

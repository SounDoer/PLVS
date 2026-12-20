use std::sync::{
  atomic::{AtomicBool, Ordering},
  Arc,
};

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
use fs4::{FileExt, TryLockError};
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
use std::{
  fs::{File, OpenOptions},
  path::Path,
  sync::Mutex,
};
use tauri::Manager;
use tauri_plugin_store::StoreExt;

use crate::window_state::{
  applied_placement, apply_resolved_placement, persist_window_bounds, read_persisted_window_bounds,
  resolve_placement, save_window_bounds, MonitorRect, WindowBounds, WindowPlacement,
};

/// Logical (DPI-independent) strip height. Single source of truth: the
/// frontend strip simply fills the viewport, so no JS copy of this number.
pub const DOCK_MIN_LOGICAL_HEIGHT: u32 = 68;
pub const DOCK_DEFAULT_LOGICAL_HEIGHT: u32 = 150;
// Transport bound only. The actual limit is derived from the destination work area.
pub const DOCK_MAX_LOGICAL_HEIGHT: u32 = u32::MAX;
// Budget for the largest profile before the accessory WebViews have initialized.
pub const DOCK_MAX_HEADER_HEIGHT: f64 = 40.0;
pub const DOCK_EDITOR_MIN_LOGICAL_WIDTH: f64 = 176.0;
// Menus remain content-sized; event dialogs also use this host and grow with Interface Size.
pub const DOCK_EDITOR_MAX_LOGICAL_WIDTH: f64 = 768.0;
pub const DOCK_EDITOR_MIN_LOGICAL_HEIGHT: f64 = 80.0;
pub const DOCK_EDITOR_MAX_LOGICAL_HEIGHT: f64 = 720.0;
pub const DOCK_EDITOR_LOGICAL_INSET: f64 = 8.0;

pub fn is_supported_platform() -> bool {
  #[cfg(target_os = "linux")]
  return crate::linux_dock::supported();
  #[cfg(not(target_os = "linux"))]
  cfg!(any(target_os = "windows", target_os = "macos"))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DockAccessoryRects {
  pub header: WindowBounds,
  pub editor: WindowBounds,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DockEdge {
  Top,
  Bottom,
}

/// Persisted under the Rust-owned top-level `dockState` key in
/// `plvs-settings.json` (sibling of `windowBounds`; same single-owner rule).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockStateRecord {
  pub enabled: bool,
  pub edge: DockEdge,
  #[serde(default)]
  pub monitor: Option<String>,
  #[serde(default = "default_reserve_space")]
  pub reserve_space: bool,
  #[serde(default = "default_dock_height")]
  pub height: u32,
  /// Stays above full-screen windows instead of stepping aside like the taskbar.
  /// Stored on every platform so Presets round-trip where it has no effect yet.
  #[serde(default = "default_above_full_screen")]
  pub above_full_screen: bool,
  /// Private native restore metadata: bit 0 FullSizeContentView, bit 1 transparent title bar.
  /// Keep it with Dock state so boot does not substitute the new strip builder's chrome.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub macos_normal_chrome: Option<u8>,
}

fn default_above_full_screen() -> bool {
  true
}

fn default_reserve_space() -> bool {
  cfg!(target_os = "windows")
}

fn reserve_space_with_support(reserve_space: bool, supported: bool) -> bool {
  supported && reserve_space
}

impl DockStateRecord {
  fn with_reserve_space_support(mut self, supported: bool) -> Self {
    self.reserve_space = reserve_space_with_support(self.reserve_space, supported);
    self
  }

  pub(crate) fn normalize_for_platform(self) -> Self {
    let mut state = self.with_reserve_space_support(is_supported_platform());
    if cfg!(target_os = "linux") {
      state.above_full_screen = false;
    }
    state
  }
}

fn default_dock_height() -> u32 {
  DOCK_DEFAULT_LOGICAL_HEIGHT
}

pub fn clamp_dock_height(height: u32) -> u32 {
  height.clamp(DOCK_MIN_LOGICAL_HEIGHT, DOCK_MAX_LOGICAL_HEIGHT)
}

/// Leave enough adjacent space for the toolbar, an editor viewport and its inset.
pub(crate) fn fit_dock_height(height: u32, available_height: u32, scale: f64) -> u32 {
  let available = (available_height as f64 / scale.max(0.1)).floor() as u32;
  let accessory_space = (DOCK_MAX_HEADER_HEIGHT
    + DOCK_EDITOR_MIN_LOGICAL_HEIGHT
    + 2.0 * DOCK_EDITOR_LOGICAL_INSET) as u32;
  clamp_dock_height(height).min(
    available
      .saturating_sub(accessory_space)
      .max(DOCK_MIN_LOGICAL_HEIGHT),
  )
}

pub(crate) fn fitted_height<R: tauri::Runtime>(
  window: &tauri::WebviewWindow<R>,
  monitor: Option<&str>,
  height: u32,
) -> Result<u32, String> {
  let (area, scale, _) = work_area_and_scale(window, monitor)?;
  Ok(fit_dock_height(height, area.height, scale))
}

/// Compute the docked strip rect (physical px) inside a monitor work area.
#[cfg(any(not(target_os = "windows"), test))]
pub fn dock_strip_rect(work_area: MonitorRect, edge: DockEdge, height: u32) -> WindowBounds {
  let height = height.min(work_area.height).max(1);
  let y = match edge {
    DockEdge::Top => work_area.y,
    DockEdge::Bottom => work_area.y + work_area.height as i32 - height as i32,
  };
  WindowBounds {
    x: work_area.x,
    y,
    width: work_area.width,
    height,
    is_maximized: false,
  }
}

fn scaled_px(logical: f64, scale: f64) -> u32 {
  (logical * scale.max(0.1)).round().max(1.0) as u32
}

/// Compute physical-pixel accessory rectangles outside the accepted meter strip.
/// The strip/AppBar rectangle is input-only and never grows with either accessory.
///
/// `webview_scale` must be a webview's `devicePixelRatio`, never a monitor's
/// `scale_factor()`. Every logical length here is a CSS pixel measured inside an
/// accessory webview, and WebView2 folds the Windows *text* scaling factor into
/// `devicePixelRatio` on top of the monitor's DPI scale. A monitor scale factor
/// misses that factor entirely, so the windows come out short by exactly the
/// text-scaling ratio and clip their own content.
#[allow(clippy::too_many_arguments)]
pub fn dock_accessory_rects(
  monitor: MonitorRect,
  strip: WindowBounds,
  edge: DockEdge,
  webview_scale: f64,
  header_logical_height: f64,
  editor_logical_width: f64,
  editor_logical_height: f64,
  editor_anchor_logical_x: Option<f64>,
) -> DockAccessoryRects {
  let header_height = scaled_px(
    header_logical_height.clamp(32.0, DOCK_MAX_HEADER_HEIGHT),
    webview_scale,
  )
  .min(monitor.height);
  let requested_editor_width =
    editor_logical_width.clamp(DOCK_EDITOR_MIN_LOGICAL_WIDTH, DOCK_EDITOR_MAX_LOGICAL_WIDTH);
  let preferred_editor_width = scaled_px(requested_editor_width, webview_scale);
  let inset = scaled_px(DOCK_EDITOR_LOGICAL_INSET, webview_scale) as i32;
  let requested_editor_height = editor_logical_height.clamp(
    DOCK_EDITOR_MIN_LOGICAL_HEIGHT,
    DOCK_EDITOR_MAX_LOGICAL_HEIGHT,
  );

  let header_y = match edge {
    DockEdge::Top => strip.y + strip.height as i32,
    DockEdge::Bottom => strip.y - header_height as i32,
  };
  let header = WindowBounds {
    x: strip.x,
    y: header_y.clamp(
      monitor.y,
      monitor.y + monitor.height.saturating_sub(header_height) as i32,
    ),
    width: strip.width.min(monitor.width).max(1),
    height: header_height.max(1),
    is_maximized: false,
  };

  let available_height = match edge {
    DockEdge::Top => monitor.y + monitor.height as i32 - (header.y + header.height as i32),
    DockEdge::Bottom => header.y - monitor.y,
  }
  .max(1) as u32;
  let editor_height = scaled_px(requested_editor_height, webview_scale).min(available_height);
  let editor_width = preferred_editor_width
    .min(
      monitor
        .width
        .saturating_sub((inset.max(0) as u32).saturating_mul(2)),
    )
    .max(1);
  let editor_anchor_x = editor_anchor_logical_x
    .filter(|value| value.is_finite())
    .map(|value| header.x + (value * webview_scale.max(0.1)).round() as i32)
    .unwrap_or(header.x + header.width as i32 / 2);
  let editor_x = (editor_anchor_x - editor_width as i32 / 2).clamp(
    monitor.x,
    monitor.x + monitor.width.saturating_sub(editor_width) as i32,
  );
  let editor_y = match edge {
    DockEdge::Top => header.y + header.height as i32,
    DockEdge::Bottom => header.y - editor_height as i32,
  };
  let editor = WindowBounds {
    x: editor_x,
    y: editor_y.clamp(
      monitor.y,
      monitor.y + monitor.height.saturating_sub(editor_height) as i32,
    ),
    width: editor_width,
    height: editor_height.max(1),
    is_maximized: false,
  };

  DockAccessoryRects { header, editor }
}

/// True while the window is docked. The window-state flush thread checks this
/// so strip geometry can never leak into the `windowBounds` key (the height
/// guard in `is_unusable_bounds` would miss it on high-DPI monitors where
/// 72 logical px exceeds 240 physical px).
pub struct DockedFlag(pub Arc<AtomicBool>);

/// False while setup is still applying the persisted Dock shell and AppBar.
/// Frontend reconciliation must not treat DockedFlag's default value as final
/// until this becomes true.
pub struct DockBootReady(pub Arc<AtomicBool>);

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
#[derive(Debug)]
struct HeldDockReservation {
  key: String,
  file: File,
}

/// Process-scoped ownership for the one system work-area reservation identified by monitor+edge.
/// The lock handle is released by the OS after a crash, so another live workbench can recover it.
#[derive(Debug, Default)]
pub struct DockReservationLease(
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
  Mutex<Option<HeldDockReservation>>,
);

impl DockReservationLease {
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
  pub fn acquire(
    &self,
    identity_root: &Path,
    monitor: &str,
    edge: DockEdge,
  ) -> Result<bool, String> {
    let key = format!("{monitor}:{}", edge.as_key());
    let mut held = self.0.lock().expect("dock reservation lease poisoned");
    if held.as_ref().is_some_and(|lease| lease.key == key) {
      return Ok(true);
    }
    let directory = identity_root.join("runtime").join("dock-reservations");
    std::fs::create_dir_all(&directory)
      .map_err(|error| format!("Unable to create Dock reservation directory: {error}"))?;
    let path = reservation_path(identity_root, monitor, edge);
    let file = OpenOptions::new()
      .read(true)
      .write(true)
      .create(true)
      .truncate(false)
      .open(path)
      .map_err(|error| format!("Unable to open Dock reservation lock: {error}"))?;
    match FileExt::try_lock(&file) {
      Ok(()) => {
        *held = Some(HeldDockReservation { key, file });
        Ok(true)
      }
      Err(TryLockError::WouldBlock) => Ok(false),
      Err(TryLockError::Error(error)) => {
        Err(format!("Unable to acquire Dock reservation lock: {error}"))
      }
    }
  }

  pub fn release(&self) {
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
    {
      let mut held = self.0.lock().expect("dock reservation lease poisoned");
      if let Some(lease) = held.take() {
        let _ = FileExt::unlock(&lease.file);
      }
    }
  }
}

impl DockEdge {
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
  fn as_key(self) -> &'static str {
    match self {
      Self::Top => "top",
      Self::Bottom => "bottom",
    }
  }
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
pub(crate) fn reservation_path(
  identity_root: &Path,
  monitor: &str,
  edge: DockEdge,
) -> std::path::PathBuf {
  let key = format!("{monitor}:{}", edge.as_key());
  identity_root
    .join("runtime")
    .join("dock-reservations")
    .join(format!("{:016x}.lock", stable_key_hash(key.as_bytes())))
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux", test))]
fn stable_key_hash(bytes: &[u8]) -> u64 {
  bytes.iter().fold(0xcbf29ce484222325_u64, |hash, byte| {
    (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
  })
}

pub const DOCK_STATE_KEY: &str = "dockState";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockStateSnapshot {
  pub ready: bool,
  pub state: Option<DockStateRecord>,
}

#[derive(Default)]
pub(crate) struct EffectiveDockState(std::sync::Mutex<Option<DockStateRecord>>);

impl EffectiveDockState {
  fn record(
    &self,
    record: DockStateRecord,
    save: impl FnOnce(&DockStateRecord) -> Result<(), String>,
  ) -> Result<(), String> {
    let mut current = self.0.lock().expect("effective Dock state lock poisoned");
    let result = save(&record);
    *current = Some(record);
    result.map_err(|error| format!("Could not save applied Dock settings: {error}"))
  }
}

pub fn read_dock_state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<DockStateRecord> {
  if let Some(record) = app
    .state::<EffectiveDockState>()
    .0
    .lock()
    .expect("effective Dock state lock poisoned")
    .clone()
  {
    return Some(record);
  }
  let runtime = app.state::<crate::persistence::commands::PersistenceRuntime>();
  let value = if runtime.is_installed() {
    runtime
      .workspace_value(crate::persistence::WorkspaceValue::DockState)
      .ok()
      .flatten()
  } else {
    app
      .store("plvs-settings.json")
      .ok()
      .and_then(|store| store.get(DOCK_STATE_KEY))
  }?;
  serde_json::from_value(value)
    .ok()
    .map(DockStateRecord::normalize_for_platform)
}

pub(crate) fn write_dock_state<R: tauri::Runtime>(
  app: &tauri::AppHandle<R>,
  record: &DockStateRecord,
) -> Result<(), String> {
  app
    .state::<EffectiveDockState>()
    .record(record.clone().normalize_for_platform(), |record| {
      let value = serde_json::to_value(record).map_err(|error| error.to_string())?;
      let runtime = app.state::<crate::persistence::commands::PersistenceRuntime>();
      if runtime.is_installed() {
        runtime.save_workspace_value(crate::persistence::WorkspaceValue::DockState, &value)
      } else {
        let store = app
          .store("plvs-settings.json")
          .map_err(|error| error.to_string())?;
        store.set(DOCK_STATE_KEY, value);
        store.save().map_err(|error| error.to_string())
      }
    })
}

pub(crate) fn remember_dock_state<R: tauri::Runtime>(
  app: &tauri::AppHandle<R>,
  record: &DockStateRecord,
) {
  if let Err(error) = write_dock_state(app, record) {
    log::warn!("{error}");
  }
}

fn work_area_and_scale<R: tauri::Runtime>(
  window: &tauri::WebviewWindow<R>,
  monitor_name: Option<&str>,
) -> Result<(MonitorRect, f64, Option<String>), String> {
  #[cfg(target_os = "linux")]
  return crate::linux_dock::work_area(window, monitor_name);
  #[cfg(not(target_os = "linux"))]
  {
    let monitors = window
      .available_monitors()
      .map_err(|e| format!("monitors: {e}"))?;
    let by_name = monitor_name.and_then(|n| {
      monitors
        .iter()
        .find(|m| m.name().map(|s| s.as_str()) == Some(n))
        .cloned()
    });
    let monitor = by_name
      .or_else(|| window.current_monitor().ok().flatten())
      .or_else(|| window.primary_monitor().ok().flatten())
      .ok_or_else(|| "no monitor available".to_string())?;
    let wa = monitor.work_area();
    #[cfg(target_os = "windows")]
    let (restored_height, restored_top) =
      crate::appbar::own_reserved_height(window, monitor.name().map(String::as_str));
    #[cfg(not(target_os = "windows"))]
    let (restored_height, restored_top) = (0, 0);
    Ok((
      MonitorRect {
        x: wa.position.x,
        y: wa.position.y - restored_top,
        width: wa.size.width,
        height: wa.size.height.saturating_add(restored_height),
      },
      monitor.scale_factor(),
      monitor.name().cloned(),
    ))
  }
}

#[derive(Clone, Copy)]
struct WindowFormSnapshot {
  bounds: WindowBounds,
  decorations: bool,
  resizable: bool,
  always_on_top: bool,
  /// Passed in, not read back: Tauri exposes no `is_shadow()`. Deriving it from
  /// `decorations` is what this field replaces — a borderless normal window has
  /// no title bar but does keep its shadow, so the two are not the same fact.
  shadow: bool,
}

fn capture_window_form<R: tauri::Runtime>(
  window: &tauri::WebviewWindow<R>,
  shadow: bool,
) -> Result<WindowFormSnapshot, String> {
  let position = window
    .outer_position()
    .map_err(|e| format!("snapshot position: {e}"))?;
  let size = window
    .inner_size()
    .map_err(|e| format!("snapshot size: {e}"))?;
  Ok(WindowFormSnapshot {
    bounds: WindowBounds {
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
      is_maximized: window.is_maximized().unwrap_or(false),
    },
    decorations: window.is_decorated().unwrap_or(true),
    resizable: window.is_resizable().unwrap_or(true),
    always_on_top: window.is_always_on_top().unwrap_or(false),
    shadow,
  })
}

fn restore_window_form<R: tauri::Runtime>(
  window: &tauri::WebviewWindow<R>,
  snapshot: WindowFormSnapshot,
) {
  #[cfg(target_os = "macos")]
  let _ = crate::macos_dock_window::restore_host(window);
  if window.is_maximized().unwrap_or(false) {
    let _ = window.unmaximize();
  }
  let _ = window.set_resizable(snapshot.resizable);
  let _ = window.set_decorations(snapshot.decorations);
  #[cfg(target_os = "windows")]
  crate::window_chrome::set_native_border(window, snapshot.decorations);
  let _ = window.set_shadow(snapshot.shadow);
  let _ = window.set_always_on_top(snapshot.always_on_top);
  #[cfg(target_os = "macos")]
  let _ = crate::macos_dock_window::restore_chrome(window);
  let _ = window.set_size(tauri::PhysicalSize::new(
    snapshot.bounds.width,
    snapshot.bounds.height,
  ));
  let _ = window.set_position(tauri::PhysicalPosition::new(
    snapshot.bounds.x,
    snapshot.bounds.y,
  ));
  if snapshot.bounds.is_maximized {
    let _ = window.maximize();
  }
  #[cfg(target_os = "macos")]
  let _ = crate::macos_dock_window::sync_content(window);
}

/// Force the window into the docked strip form. Attribute overrides here are
/// runtime-only: stored settings (windowPinned, focusView) are never written.
/// On Err the window shell has been rolled back to its previous form (best
/// effort), so callers falling back to the normal UI don't inherit a chromeless,
/// topmost strip window.
///
/// `previous_shadow` is explicit because Tauri cannot read that native state.
/// Callers know whether the previous form was the shadowless Dock or a normal
/// window whose desired shadow is owned by `NormalWindowShadow`.
pub fn apply_dock_form<R: tauri::Runtime>(
  window: &tauri::WebviewWindow<R>,
  edge: DockEdge,
  monitor_name: Option<&str>,
  logical_height: u32,
  previous_shadow: bool,
) -> Result<Option<String>, String> {
  #[cfg(target_os = "macos")]
  crate::macos_dock_window::remember_chrome(window)?;
  let previous_form = capture_window_form(window, previous_shadow)?;
  let (wa, scale, resolved_monitor) = work_area_and_scale(window, monitor_name)?;
  let logical_height = fit_dock_height(logical_height, wa.height, scale);
  #[cfg(target_os = "windows")]
  let _ = (wa, scale);
  #[cfg(not(target_os = "windows"))]
  let height = (logical_height as f64 * scale).round() as u32;
  #[cfg(not(target_os = "windows"))]
  let rect = dock_strip_rect(wa, edge, height);
  if window.is_maximized().unwrap_or(false) {
    let _ = window.unmaximize();
  }
  let applied = (|| -> Result<(), String> {
    #[cfg(target_os = "macos")]
    window
      .set_resizable(false)
      .map_err(|e| format!("resizable: {e}"))?;
    window
      .set_decorations(false)
      .map_err(|e| format!("decorations: {e}"))?;
    #[cfg(target_os = "windows")]
    crate::window_chrome::set_native_border(window, false);
    let _ = window.set_shadow(false);
    window
      .set_always_on_top(true)
      .map_err(|e| format!("always on top: {e}"))?;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    window
      .set_resizable(false)
      .map_err(|e| format!("resizable: {e}"))?;
    #[cfg(target_os = "windows")]
    crate::appbar::position_overlay(window, edge, wa, scale, logical_height)?;
    #[cfg(not(target_os = "windows"))]
    {
      window
        .set_size(tauri::PhysicalSize::new(rect.width, rect.height))
        .map_err(|e| format!("size: {e}"))?;
      window
        .set_position(tauri::PhysicalPosition::new(rect.x, rect.y))
        .map_err(|e| format!("position: {e}"))?;
    }
    Ok(())
  })();
  applied.inspect_err(|_| restore_window_form(window, previous_form))?;
  #[cfg(target_os = "macos")]
  crate::macos_dock_window::settle(window)?;
  Ok(resolved_monitor)
}

#[allow(clippy::too_many_arguments)]
fn enter_dock_inner<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  edge: DockEdge,
  reserve_space: Option<bool>,
  monitor: Option<String>,
  height: Option<u32>,
  origin: Option<crate::feedback_diagnostics::Origin>,
  above_full_screen: Option<bool>,
) -> Result<DockStateRecord, String> {
  let flag = window.state::<DockedFlag>();
  if !is_supported_platform() {
    return Err("Dock is unavailable on this platform.".to_string());
  }
  let normal_shadow = window.state::<crate::window_chrome::NormalWindowShadow>();
  crate::feedback_diagnostics::observe(
    &window,
    "dock.enter",
    origin,
    serde_json::json!({"edge":edge,"reserveSpace":reserve_space,"aboveFullScreen":above_full_screen,"height":height,"monitorSpecified":monitor.is_some()}),
    true,
    false,
    || {
      let previous = read_dock_state(window.app_handle());
      let was_docked = flag.0.load(Ordering::Relaxed);
      let previous_shadow = !was_docked && normal_shadow.load();
      let previous_form = capture_window_form(&window, previous_shadow)?;
      let requested_reserve_space = reserve_space_with_support(
        reserve_space.unwrap_or_else(|| {
          previous
            .as_ref()
            .map(|state| state.reserve_space)
            .unwrap_or_else(default_reserve_space)
        }),
        is_supported_platform(),
      );
      let above_full_screen = above_full_screen.unwrap_or_else(|| {
        previous
          .as_ref()
          .map(|state| state.above_full_screen)
          .unwrap_or_else(default_above_full_screen)
      });
      let above_full_screen = !cfg!(target_os = "linux") && above_full_screen;
      let height = fitted_height(
        &window,
        monitor.as_deref(),
        height.unwrap_or_else(|| {
          previous
            .as_ref()
            .map(|state| state.height)
            .unwrap_or(DOCK_DEFAULT_LOGICAL_HEIGHT)
        }),
      )?;
      let transition = (|| -> Result<(Option<String>, bool), String> {
        #[cfg(target_os = "windows")]
        crate::appbar::set_reserved(&window, false, edge, height)?;
        // Persist the latest normal-form geometry, then raise the suppression flag
        // BEFORE moving the window so the flush thread can't record strip bounds.
        if !was_docked {
          save_window_bounds(&window);
        }
        flag.0.store(true, Ordering::Relaxed);
        // A docked strip's AppKit owner reconciles every Tao move; give it the new form first so
        // it does not snap the strip back to the old edge in between.
        #[cfg(target_os = "macos")]
        if was_docked {
          crate::macos_dock_window::configure(&window, true, edge, height, above_full_screen)?;
        }
        let monitor = apply_dock_form(&window, edge, monitor.as_deref(), height, previous_shadow)?;
        let reserve_space = requested_reserve_space;
        #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
        let mut reserve_space = reserve_space;
        #[cfg(target_os = "linux")]
        {
          reserve_space =
            crate::linux_dock::configure(&window, edge, height, reserve_space, monitor.as_deref())?;
        }
        #[cfg(target_os = "windows")]
        if reserve_space {
          let monitor_key = monitor.as_deref().unwrap_or("primary");
          let root = window
            .app_handle()
            .state::<crate::persistence::commands::PersistenceRuntime>()
            .identity_root()?;
          if window
            .app_handle()
            .state::<DockReservationLease>()
            .acquire(&root, monitor_key, edge)?
          {
            if let Err(error) = crate::appbar::set_reserved(&window, true, edge, height) {
              window
                .app_handle()
                .state::<DockReservationLease>()
                .release();
              return Err(error);
            }
          } else {
            window
              .app_handle()
              .state::<DockReservationLease>()
              .release();
            reserve_space = false;
          }
        } else {
          window
            .app_handle()
            .state::<DockReservationLease>()
            .release();
        }
        #[cfg(target_os = "macos")]
        {
          reserve_space = crate::macos_dock::configure(
            &window,
            reserve_space,
            edge,
            monitor.as_deref(),
            height,
            true,
          )?;
        }
        #[cfg(target_os = "windows")]
        {
          crate::appbar::set_above_full_screen(&window, above_full_screen)?;
          crate::appbar::watch_fullscreen(&window, true)?;
        }
        #[cfg(target_os = "macos")]
        crate::macos_dock_window::configure(&window, true, edge, height, above_full_screen)?;
        Ok((monitor, reserve_space))
      })();
      let (monitor, reserve_space) = match transition {
        Ok(result) => result,
        Err(error) => {
          #[cfg(target_os = "linux")]
          {
            let _ = crate::linux_dock::clear(&window, !was_docked);
            if let Some(previous) = previous.as_ref().filter(|_| was_docked) {
              let _ = crate::linux_dock::configure(
                &window,
                previous.edge,
                previous.height,
                previous.reserve_space,
                previous.monitor.as_deref(),
              );
            }
          }
          flag.0.store(was_docked, Ordering::Relaxed);
          restore_window_form(&window, previous_form);
          #[cfg(target_os = "macos")]
          if let Some(previous) = previous.as_ref().filter(|_| was_docked) {
            let _ = crate::macos_dock_window::configure(
              &window,
              true,
              previous.edge,
              previous.height,
              previous.above_full_screen,
            );
          } else {
            let _ =
              crate::macos_dock_window::configure(&window, false, edge, height, above_full_screen);
          }
          #[cfg(target_os = "windows")]
          if was_docked {
            if let Some(previous) = previous.as_ref() {
              let _ = crate::appbar::set_reserved(
                &window,
                previous.reserve_space,
                previous.edge,
                previous.height,
              );
            }
          }
          return Err(error);
        }
      };
      let macos_normal_chrome = previous
        .as_ref()
        .and_then(|state| state.macos_normal_chrome);
      #[cfg(target_os = "macos")]
      let macos_normal_chrome =
        crate::macos_dock_window::saved_chrome(&window)?.or(macos_normal_chrome);
      let next = DockStateRecord {
        macos_normal_chrome,
        enabled: true,
        edge,
        monitor,
        reserve_space,
        height,
        above_full_screen,
      };
      write_dock_state(window.app_handle(), &next)?;
      Ok(next)
    },
  )
}

fn exit_dock_inner<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  decorations: bool,
  always_on_top: bool,
  bounds: Option<WindowPlacement>,
  origin: Option<crate::feedback_diagnostics::Origin>,
) -> Result<(), String> {
  let flag = window.state::<DockedFlag>();
  let normal_shadow = window.state::<crate::window_chrome::NormalWindowShadow>();
  crate::feedback_diagnostics::observe(
    &window,
    "dock.exit",
    origin,
    serde_json::json!({"decorations":decorations,"alwaysOnTop":always_on_top}),
    true,
    false,
    || {
      crate::dock_accessories::hide_all(window.app_handle());
      #[cfg(target_os = "linux")]
      crate::linux_dock::clear(&window, true)?;
      #[cfg(target_os = "macos")]
      crate::macos_dock::stop()?;
      // Also stops the AppKit presentation owner before the class is restored.
      #[cfg(target_os = "macos")]
      crate::macos_dock_window::restore_host(&window)?;
      #[cfg(target_os = "windows")]
      crate::appbar::watch_fullscreen(&window, false)?;
      #[cfg(target_os = "windows")]
      let unreserve_result = crate::appbar::set_reserved(
        &window,
        false,
        DockEdge::Bottom,
        read_dock_state(window.app_handle())
          .map(|state| clamp_dock_height(state.height))
          .unwrap_or(DOCK_DEFAULT_LOGICAL_HEIGHT),
      );
      window
        .app_handle()
        .state::<DockReservationLease>()
        .release();
      #[cfg(target_os = "windows")]
      unreserve_result?;
      window
        .set_resizable(true)
        .map_err(|e| format!("resizable: {e}"))?;
      window
        .set_decorations(decorations)
        .map_err(|e| format!("decorations: {e}"))?;
      #[cfg(target_os = "windows")]
      crate::window_chrome::set_native_border(&window, decorations);
      // Restore the current normal-window shadow before geometry. On macOS zero
      // surface opacity deliberately has no native shadow; other normal forms keep
      // it even when borderless.
      let _ = window.set_shadow(normal_shadow.load());
      window
        .set_always_on_top(always_on_top)
        .map_err(|e| format!("always on top: {e}"))?;
      #[cfg(target_os = "macos")]
      crate::macos_dock_window::restore_chrome(&window)?;
      let saved = bounds.or_else(|| read_persisted_window_bounds(window.app_handle()));
      let placement = resolve_placement(&window, saved.as_ref()).and_then(|resolved| {
        match apply_resolved_placement(&window, &resolved) {
          Ok(()) => Some(applied_placement(&resolved, saved.as_ref())),
          Err(error) => {
            log::warn!("normal window bounds could not be restored after Dock exit: {error}");
            None
          }
        }
      });
      let app = window.app_handle();
      let prev = read_dock_state(app);
      let next = DockStateRecord {
        macos_normal_chrome: prev.as_ref().and_then(|state| state.macos_normal_chrome),
        enabled: false,
        edge: prev.as_ref().map(|s| s.edge).unwrap_or(DockEdge::Bottom),
        monitor: prev.as_ref().and_then(|s| s.monitor.clone()),
        reserve_space: prev.as_ref().map(|s| s.reserve_space).unwrap_or(true),
        height: prev
          .as_ref()
          .map(|s| clamp_dock_height(s.height))
          .unwrap_or(DOCK_DEFAULT_LOGICAL_HEIGHT),
        above_full_screen: prev
          .as_ref()
          .map(|s| s.above_full_screen)
          .unwrap_or_else(default_above_full_screen),
      };
      flag.0.store(false, Ordering::Relaxed);
      #[cfg(target_os = "macos")]
      crate::macos_dock_window::normal(&window)?;
      if let Some(placement) = placement {
        if let Err(error) = persist_window_bounds(&window, placement) {
          log::warn!("normal window bounds could not be saved after Dock exit: {error}");
        }
      }
      write_dock_state(app, &next)
    },
  )
}

#[tauri::command]
pub fn get_dock_state<R: tauri::Runtime>(
  app: tauri::AppHandle<R>,
  flag: tauri::State<'_, DockedFlag>,
  ready: tauri::State<'_, DockBootReady>,
) -> Result<DockStateSnapshot, String> {
  let ready = ready.0.load(Ordering::Acquire);
  let state = ready.then(|| {
    read_dock_state(&app).map(|mut state| {
      state.enabled = flag.0.load(Ordering::Relaxed);
      if state.enabled {
        if let Some(window) = app.get_webview_window("main") {
          if let Ok(height) = fitted_height(&window, state.monitor.as_deref(), state.height) {
            state.height = height;
          }
        }
      }
      state
    })
  });
  Ok(DockStateSnapshot {
    ready,
    state: state.flatten(),
  })
}

#[tauri::command]
pub fn set_dock_reserve_space<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  flag: tauri::State<'_, DockedFlag>,
  enabled: bool,
  edge: DockEdge,
  origin: Option<crate::feedback_diagnostics::Origin>,
) -> Result<(), String> {
  crate::feedback_diagnostics::observe(
    &window,
    "dock.reserve",
    origin,
    serde_json::json!({"enabled":enabled,"edge":edge}),
    true,
    false,
    || {
      if !flag.0.load(Ordering::Relaxed) {
        return Err("window is not docked".into());
      }

      #[cfg(target_os = "linux")]
      {
        let previous = read_dock_state(window.app_handle()).ok_or("Dock state is unavailable.")?;
        if !crate::linux_dock::configure(
          &window,
          edge,
          previous.height,
          enabled,
          previous.monitor.as_deref(),
        )? && enabled
        {
          return Err("Another PLVS instance already reserves this screen edge.".into());
        }
      }
      #[cfg(target_os = "windows")]
      {
        let previous = read_dock_state(window.app_handle());
        let height = read_dock_state(window.app_handle())
          .map(|state| clamp_dock_height(state.height))
          .unwrap_or(DOCK_DEFAULT_LOGICAL_HEIGHT);
        if enabled {
          let root = window
            .app_handle()
            .state::<crate::persistence::commands::PersistenceRuntime>()
            .identity_root()?;
          let monitor = previous
            .as_ref()
            .and_then(|state| state.monitor.as_deref())
            .unwrap_or("primary");
          if !window
            .app_handle()
            .state::<DockReservationLease>()
            .acquire(&root, monitor, edge)?
          {
            return Err("Another PLVS instance already reserves this screen edge.".into());
          }
        }
        if let Err(error) = crate::appbar::set_reserved(&window, enabled, edge, height) {
          if enabled {
            window
              .app_handle()
              .state::<DockReservationLease>()
              .release();
          }
          return Err(error);
        }
        if !enabled {
          window
            .app_handle()
            .state::<DockReservationLease>()
            .release();
        }
      }
      #[cfg(target_os = "macos")]
      {
        let previous = read_dock_state(window.app_handle());
        let reserved = crate::macos_dock::configure(
          &window,
          enabled,
          edge,
          previous.as_ref().and_then(|state| state.monitor.as_deref()),
          previous
            .as_ref()
            .map(|state| state.height)
            .unwrap_or(DOCK_DEFAULT_LOGICAL_HEIGHT),
          true,
        )?;
        if enabled && !reserved {
          return Err("Another PLVS instance already reserves this display.".into());
        }
      }
      #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
      if enabled {
        return Err("reserve screen space is only available on Windows".into());
      }

      let previous = read_dock_state(window.app_handle());
      #[cfg(target_os = "macos")]
      if let Some(previous) = previous.as_ref() {
        crate::macos_dock_window::configure(
          &window,
          true,
          edge,
          previous.height,
          previous.above_full_screen,
        )?;
      }
      write_dock_state(
        window.app_handle(),
        &DockStateRecord {
          macos_normal_chrome: previous
            .as_ref()
            .and_then(|state| state.macos_normal_chrome),
          enabled: true,
          edge,
          above_full_screen: previous
            .as_ref()
            .map(|state| state.above_full_screen)
            .unwrap_or_else(default_above_full_screen),
          monitor: previous.and_then(|state| state.monitor),
          reserve_space: enabled,
          height: read_dock_state(window.app_handle())
            .map(|state| clamp_dock_height(state.height))
            .unwrap_or(DOCK_DEFAULT_LOGICAL_HEIGHT),
        },
      )
    },
  )
}

/// Change Above Full Screen while docked. Linux refuses this control; saved Preset documents
/// retain their portable setting independently of the live Dock state.
#[tauri::command]
pub fn set_dock_above_full_screen<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  flag: tauri::State<'_, DockedFlag>,
  enabled: bool,
  origin: Option<crate::feedback_diagnostics::Origin>,
) -> Result<(), String> {
  if cfg!(target_os = "linux") {
    return Err("Above Full Screen is unavailable on Linux.".into());
  }
  crate::feedback_diagnostics::observe(
    &window,
    "dock.aboveFullScreen",
    origin,
    serde_json::json!({"enabled":enabled}),
    true,
    false,
    || {
      if !flag.0.load(Ordering::Relaxed) {
        return Err("window is not docked".into());
      }
      #[cfg(target_os = "windows")]
      crate::appbar::set_above_full_screen(&window, enabled)?;
      let Some(previous) = read_dock_state(window.app_handle()) else {
        return Err("dock state is unavailable".into());
      };
      #[cfg(target_os = "macos")]
      crate::macos_dock_window::configure(&window, true, previous.edge, previous.height, enabled)?;
      write_dock_state(
        window.app_handle(),
        &DockStateRecord {
          above_full_screen: enabled,
          ..previous
        },
      )
    },
  )
}

/// Temporarily hide or restore the complete Dock form without changing the
/// persisted enabled state. Capture and Dock layout continue running while
/// suspended; only native window visibility and AppBar reservation change.
#[tauri::command]
pub fn set_dock_suspended<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  flag: tauri::State<'_, DockedFlag>,
  suspended: bool,
  origin: Option<crate::feedback_diagnostics::Origin>,
) -> Result<DockStateRecord, String> {
  crate::feedback_diagnostics::observe(
    &window,
    "dock.visibility",
    origin,
    serde_json::json!({"suspended":suspended}),
    true,
    false,
    || {
      if !flag.0.load(Ordering::Relaxed) {
        return Err("window is not docked".into());
      }
      let mut state = read_dock_state(window.app_handle())
        .filter(|state| state.enabled)
        .ok_or_else(|| "dock state unavailable".to_string())?;

      if suspended {
        crate::dock_accessories::hide_all(window.app_handle());
        #[cfg(target_os = "linux")]
        crate::linux_dock::clear(&window, false)?;
        #[cfg(target_os = "macos")]
        crate::macos_dock::stop()?;
        #[cfg(target_os = "windows")]
        crate::appbar::watch_fullscreen(&window, false)?;
        #[cfg(target_os = "windows")]
        if state.reserve_space {
          crate::appbar::set_reserved(&window, false, state.edge, state.height)?;
        }
        #[cfg(target_os = "macos")]
        crate::macos_dock_window::present(&window, false, false)?;
        #[cfg(not(target_os = "macos"))]
        window
          .hide()
          .map_err(|e| format!("suspend dock hide: {e}"))?;
        window
          .set_skip_taskbar(true)
          .map_err(|e| format!("suspend dock taskbar: {e}"))?;
        return Ok(state);
      }

      // Resuming a suspended Dock: the guard above already rejected a window that
      // is not docked, so the form to roll back to is the strip.
      state.height = fitted_height(&window, state.monitor.as_deref(), state.height)?;
      state.monitor = apply_dock_form(
        &window,
        state.edge,
        state.monitor.as_deref(),
        state.height,
        false,
      )?;
      #[cfg(target_os = "linux")]
      {
        state.reserve_space = crate::linux_dock::configure(
          &window,
          state.edge,
          state.height,
          state.reserve_space,
          state.monitor.as_deref(),
        )?;
      }
      #[cfg(target_os = "windows")]
      if state.reserve_space
        && crate::appbar::set_reserved(&window, true, state.edge, state.height).is_err()
      {
        // Resume as a usable overlay Dock. The UI receives this resolved record,
        // so Reserve never claims to be active when Shell rejected registration.
        state.reserve_space = false;
      }
      #[cfg(target_os = "windows")]
      crate::appbar::watch_fullscreen(&window, true)?;
      #[cfg(target_os = "macos")]
      if state.reserve_space {
        state.reserve_space = crate::macos_dock::configure(
          &window,
          true,
          state.edge,
          state.monitor.as_deref(),
          state.height,
          false,
        )
        .unwrap_or(false);
      }
      remember_dock_state(window.app_handle(), &state);
      window
        .set_skip_taskbar(false)
        .map_err(|e| format!("resume dock taskbar: {e}"))?;
      #[cfg(target_os = "macos")]
      {
        crate::macos_dock_window::configure(
          &window,
          true,
          state.edge,
          state.height,
          state.above_full_screen,
        )?;
        crate::macos_dock_window::present(&window, true, false)?;
      }
      #[cfg(not(target_os = "macos"))]
      {
        window
          .show()
          .map_err(|e| format!("resume dock show: {e}"))?;
        window
          .set_focus()
          .map_err(|e| format!("resume dock focus: {e}"))?;
      }
      Ok(state)
    },
  )
}

#[tauri::command]
pub fn set_dock_height<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  flag: tauri::State<'_, DockedFlag>,
  height: u32,
  persist: bool,
  origin: Option<crate::feedback_diagnostics::Origin>,
  cancelled: Option<bool>,
) -> Result<u32, String> {
  crate::feedback_diagnostics::observe(
    &window,
    "dock.resize",
    origin,
    serde_json::json!({"height":height}),
    persist,
    cancelled.unwrap_or(false),
    || {
      if !flag.0.load(Ordering::Relaxed) {
        return Err("window is not docked".into());
      }
      let height = clamp_dock_height(height);
      let previous = read_dock_state(window.app_handle()).unwrap_or(DockStateRecord {
        macos_normal_chrome: None,
        enabled: true,
        edge: DockEdge::Bottom,
        monitor: None,
        reserve_space: true,
        height: DOCK_DEFAULT_LOGICAL_HEIGHT,
        above_full_screen: default_above_full_screen(),
      });
      let (work_area, scale, resolved_monitor) =
        work_area_and_scale(&window, previous.monitor.as_deref())?;
      let height = fit_dock_height(height, work_area.height, scale);

      #[cfg(target_os = "linux")]
      {
        apply_dock_form(
          &window,
          previous.edge,
          previous.monitor.as_deref(),
          height,
          false,
        )?;
        // Preview only moves the strip. Reserve the final size on commit/cancel, matching Windows.
        if persist {
          crate::linux_dock::configure(
            &window,
            previous.edge,
            height,
            previous.reserve_space,
            previous.monitor.as_deref(),
          )?;
        } else {
          crate::linux_dock::preview_height(
            &window,
            previous.edge,
            height,
            previous.monitor.as_deref(),
          )?;
        }
      }

      #[cfg(target_os = "windows")]
      if previous.reserve_space {
        if persist {
          crate::appbar::set_reserved(&window, true, previous.edge, height)?;
        } else {
          crate::appbar::preview_reserved_height(&window, previous.edge, height)?;
        }
      } else {
        crate::appbar::position_overlay(&window, previous.edge, work_area, scale, height)?;
      }
      // The AppKit owner places the strip itself, from the safe display frame in a full-screen
      // Space. Resizing through Tao first would make it snap back to the old height in between.
      #[cfg(target_os = "macos")]
      crate::macos_dock_window::configure(
        &window,
        true,
        previous.edge,
        height,
        previous.above_full_screen,
      )?;

      #[cfg(target_os = "macos")]
      if persist && previous.reserve_space {
        crate::macos_dock::configure(
          &window,
          true,
          previous.edge,
          resolved_monitor.as_deref().or(previous.monitor.as_deref()),
          height,
          false,
        )?;
      }
      if persist {
        write_dock_state(
          window.app_handle(),
          &DockStateRecord {
            macos_normal_chrome: previous.macos_normal_chrome,
            enabled: true,
            edge: previous.edge,
            monitor: resolved_monitor.or(previous.monitor),
            reserve_space: previous.reserve_space,
            height,
            above_full_screen: previous.above_full_screen,
          },
        )?;
      }
      Ok(height)
    },
  )
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn failed_dock_save_reports_the_error_and_keeps_the_native_form() {
    let state = EffectiveDockState::default();
    let record: DockStateRecord =
      serde_json::from_value(serde_json::json!({"enabled":true,"edge":"bottom","height":78}))
        .unwrap();
    let error = state
      .record(record, |_| Err("disk full".into()))
      .unwrap_err();
    assert_eq!(error, "Could not save applied Dock settings: disk full");
    assert_eq!(state.0.lock().unwrap().as_ref().unwrap().height, 78);
  }

  #[test]
  fn dock_support_matches_the_native_platform_contract() {
    #[cfg(target_os = "linux")]
    assert_eq!(is_supported_platform(), crate::linux_dock::supported());
    #[cfg(not(target_os = "linux"))]
    assert_eq!(
      is_supported_platform(),
      cfg!(any(target_os = "windows", target_os = "macos"))
    );
  }

  #[test]
  fn only_one_process_role_can_reserve_the_same_monitor_edge() {
    let root = std::env::temp_dir().join(format!(
      "plvs-dock-lease-{}-{}",
      std::process::id(),
      std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    let first = DockReservationLease::default();
    let second = DockReservationLease::default();

    assert!(first.acquire(&root, "DISPLAY-1", DockEdge::Top).unwrap());
    assert!(!second.acquire(&root, "DISPLAY-1", DockEdge::Top).unwrap());
    assert!(second
      .acquire(&root, "DISPLAY-1", DockEdge::Bottom)
      .unwrap());

    first.release();
    assert!(second.acquire(&root, "DISPLAY-1", DockEdge::Top).unwrap());
    second.release();
    let _ = std::fs::remove_dir_all(root);
  }

  #[test]
  fn dock_state_without_above_full_screen_defaults_on() {
    let state: DockStateRecord =
      serde_json::from_value(serde_json::json!({"enabled":true,"edge":"top"})).unwrap();
    assert!(state.above_full_screen);
  }

  #[test]
  fn normalize_for_platform_keeps_above_full_screen() {
    let state: DockStateRecord = serde_json::from_value(
      serde_json::json!({"enabled":true,"edge":"top","aboveFullScreen":false}),
    )
    .unwrap();
    assert!(!state.normalize_for_platform().above_full_screen);
  }

  fn wa() -> MonitorRect {
    // e.g. 1920x1080 monitor with a 40px taskbar at the bottom
    MonitorRect {
      x: 0,
      y: 0,
      width: 1920,
      height: 1040,
    }
  }

  #[test]
  fn top_edge_spans_work_area_width_at_its_top() {
    let r = dock_strip_rect(wa(), DockEdge::Top, 108);
    assert_eq!((r.x, r.y, r.width, r.height), (0, 0, 1920, 108));
    assert!(!r.is_maximized);
  }

  #[test]
  fn bottom_edge_sits_flush_above_the_taskbar() {
    let r = dock_strip_rect(wa(), DockEdge::Bottom, 108);
    assert_eq!((r.x, r.y, r.width, r.height), (0, 1040 - 108, 1920, 108));
  }

  #[test]
  fn secondary_monitor_offsets_are_respected() {
    let wa2 = MonitorRect {
      x: 1920,
      y: -200,
      width: 2560,
      height: 1400,
    };
    let r = dock_strip_rect(wa2, DockEdge::Bottom, 150);
    assert_eq!((r.x, r.y, r.width), (1920, -200 + 1400 - 150, 2560));
  }

  #[test]
  fn height_is_clamped_to_work_area() {
    let tiny = MonitorRect {
      x: 0,
      y: 0,
      width: 800,
      height: 50,
    };
    let r = dock_strip_rect(tiny, DockEdge::Top, 108);
    assert_eq!(r.height, 50);
  }

  #[test]
  fn dock_state_serializes_camel_case_and_lowercase_edge() {
    let s = DockStateRecord {
      macos_normal_chrome: None,
      enabled: true,
      edge: DockEdge::Bottom,
      monitor: Some("\\\\.\\DISPLAY1".into()),
      reserve_space: true,
      height: DOCK_DEFAULT_LOGICAL_HEIGHT,
      above_full_screen: false,
    };
    let v = serde_json::to_value(&s).unwrap();
    assert_eq!(v["enabled"], true);
    assert_eq!(v["edge"], "bottom");
    assert_eq!(v["monitor"], "\\\\.\\DISPLAY1");
    assert_eq!(v["reserveSpace"], true);
    assert_eq!(v["height"], DOCK_DEFAULT_LOGICAL_HEIGHT);
    assert_eq!(v["aboveFullScreen"], false);
    let back: DockStateRecord = serde_json::from_value(v).unwrap();
    assert_eq!(back, s);
  }

  #[test]
  fn normal_macos_chrome_round_trips_without_changing_legacy_dock_records() {
    let legacy = serde_json::json!({"enabled":true,"edge":"bottom"});
    let mut state: DockStateRecord = serde_json::from_value(legacy).unwrap();
    assert_eq!(state.macos_normal_chrome, None);
    assert!(serde_json::to_value(&state)
      .unwrap()
      .get("macosNormalChrome")
      .is_none());
    // Zero is meaningful: an ordinary decorated window can have FullSizeContentView cleared.
    for policy in 0..=3 {
      state.macos_normal_chrome = Some(policy);
      let restored: DockStateRecord =
        serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
      assert_eq!(restored.macos_normal_chrome, Some(policy));
      assert_eq!(
        restored.normalize_for_platform().macos_normal_chrome,
        Some(policy)
      );
    }
  }

  #[test]
  fn first_run_dock_height_leaves_room_for_expanded_stats() {
    assert_eq!(DOCK_DEFAULT_LOGICAL_HEIGHT, 150);
  }

  #[test]
  fn dock_state_defaults_reserve_space_for_the_current_platform_when_missing() {
    let back: DockStateRecord =
      serde_json::from_value(serde_json::json!({ "enabled": true, "edge": "bottom" })).unwrap();
    assert_eq!(back.reserve_space, cfg!(target_os = "windows"));
    assert_eq!(back.height, DOCK_DEFAULT_LOGICAL_HEIGHT);
  }

  #[test]
  fn dock_state_disables_reserve_space_on_unsupported_platforms() {
    let state = DockStateRecord {
      macos_normal_chrome: None,
      enabled: true,
      edge: DockEdge::Bottom,
      monitor: None,
      reserve_space: true,
      height: DOCK_DEFAULT_LOGICAL_HEIGHT,
      above_full_screen: true,
    };

    assert!(!state.with_reserve_space_support(false).reserve_space);
  }

  #[test]
  fn dock_state_preserves_overlay_dock_without_reserve_space_support() {
    let state = DockStateRecord {
      macos_normal_chrome: None,
      enabled: true,
      edge: DockEdge::Bottom,
      monitor: None,
      reserve_space: false,
      height: DOCK_DEFAULT_LOGICAL_HEIGHT,
      above_full_screen: true,
    };

    assert!(state.with_reserve_space_support(false).enabled);
  }

  #[test]
  fn dock_state_snapshot_distinguishes_pending_boot_from_resolved_state() {
    let pending = DockStateSnapshot {
      ready: false,
      state: None,
    };
    assert_eq!(
      serde_json::to_value(pending).unwrap(),
      serde_json::json!({ "ready": false, "state": null })
    );
  }

  #[test]
  fn dock_height_clamps_to_supported_range() {
    assert_eq!(clamp_dock_height(1), DOCK_MIN_LOGICAL_HEIGHT);
    assert_eq!(clamp_dock_height(72), 72);
    assert_eq!(clamp_dock_height(999), 999);
    assert_eq!(fit_dock_height(900, 1080, 1.0), 900);
    assert_eq!(fit_dock_height(u32::MAX, 1080, 1.0), 944);
    assert_eq!(fit_dock_height(999, 1080, 1.5), 584);
    assert_eq!(fit_dock_height(56, 100, 1.0), DOCK_MIN_LOGICAL_HEIGHT);
  }

  #[test]
  fn header_follows_the_css_profile_at_webview_scale() {
    let strip = dock_strip_rect(wa(), DockEdge::Top, 120);
    for height in [32.0, 34.0, 36.0, 40.0] {
      let rects = dock_accessory_rects(wa(), strip, DockEdge::Top, 1.5, height, 400.0, 300.0, None);
      assert_eq!(rects.header.height, (height * 1.5) as u32);
      assert_eq!(rects.editor.y, rects.header.y + rects.header.height as i32);
    }
  }

  #[test]
  fn bottom_accessories_open_above_the_strip_and_anchor_editor() {
    let strip = dock_strip_rect(wa(), DockEdge::Bottom, 72);
    let rects = dock_accessory_rects(
      wa(),
      strip,
      DockEdge::Bottom,
      1.0,
      36.0,
      400.0,
      480.0,
      Some(1200.0),
    );
    assert_eq!(
      (
        rects.header.x,
        rects.header.y,
        rects.header.width,
        rects.header.height
      ),
      (0, 1040 - 72 - 36, 1920, 36)
    );
    assert_eq!(
      (
        rects.editor.x,
        rects.editor.y,
        rects.editor.width,
        rects.editor.height
      ),
      (1200 - 400 / 2, 1040 - 72 - 36 - 480, 400, 480)
    );
  }

  #[test]
  fn top_accessories_open_below_the_strip_at_scaled_size() {
    let strip = dock_strip_rect(wa(), DockEdge::Top, 108);
    let rects = dock_accessory_rects(
      wa(),
      strip,
      DockEdge::Top,
      1.5,
      36.0,
      400.0,
      300.0,
      Some(1000.0),
    );
    assert_eq!((rects.header.y, rects.header.height), (108, 54));
    assert_eq!(
      (rects.editor.y, rects.editor.width, rects.editor.height),
      (162, 600, 450)
    );
    assert_eq!(rects.editor.x, 1500 - 600 / 2);
  }

  #[test]
  fn accessories_respect_negative_secondary_monitor_offsets() {
    let monitor = MonitorRect {
      x: -2560,
      y: -200,
      width: 2560,
      height: 1400,
    };
    let strip = dock_strip_rect(monitor, DockEdge::Top, 72);
    let rects = dock_accessory_rects(
      monitor,
      strip,
      DockEdge::Top,
      1.0,
      36.0,
      400.0,
      400.0,
      Some(600.0),
    );
    assert_eq!((rects.header.x, rects.header.y), (-2560, -128));
    assert_eq!(rects.editor.x, -2560 + 600 - 400 / 2);
    assert_eq!(rects.editor.y, -92);
  }

  #[test]
  fn editor_is_clamped_when_monitor_cannot_fit_preferred_size() {
    let monitor = MonitorRect {
      x: 10,
      y: 20,
      width: 320,
      height: 240,
    };
    let strip = dock_strip_rect(monitor, DockEdge::Bottom, 72);
    let rects = dock_accessory_rects(
      monitor,
      strip,
      DockEdge::Bottom,
      1.0,
      36.0,
      400.0,
      640.0,
      Some(160.0),
    );
    assert_eq!((rects.header.y, rects.header.height), (152, 36));
    assert_eq!((rects.editor.x, rects.editor.y), (18, 20));
    assert_eq!((rects.editor.width, rects.editor.height), (304, 132));
  }

  #[test]
  fn text_surfaces_grow_beyond_the_former_menu_cap_and_stay_on_the_monitor() {
    let monitor = wa();
    let strip = dock_strip_rect(monitor, DockEdge::Top, 72);
    let large = dock_accessory_rects(monitor, strip, DockEdge::Top, 1.5, 36.0, 672.0, 300.0, None);
    assert_eq!(large.editor.width, 1008);
    assert!(large.editor.x >= monitor.x);
    assert!(large.editor.x + large.editor.width as i32 <= monitor.x + monitor.width as i32);
    let oversized =
      dock_accessory_rects(monitor, strip, DockEdge::Top, 4.0, 36.0, 672.0, 300.0, None);
    assert_eq!(oversized.editor.width, monitor.width - 64);
  }
}

// Window transitions must yield AppKit while Tao's queued decoration changes settle. Keeping
// their complete business operation on one worker also preserves diagnostics and rollback ordering.
#[cfg(target_os = "macos")]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn enter_dock<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  edge: DockEdge,
  reserve_space: Option<bool>,
  monitor: Option<String>,
  height: Option<u32>,
  origin: Option<crate::feedback_diagnostics::Origin>,
  above_full_screen: Option<bool>,
) -> Result<DockStateRecord, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let _transition = MACOS_TRANSITION.lock().unwrap_or_else(|e| e.into_inner());
    enter_dock_inner(
      window,
      edge,
      reserve_space,
      monitor,
      height,
      origin,
      above_full_screen,
    )
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn exit_dock<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  decorations: bool,
  always_on_top: bool,
  bounds: Option<WindowPlacement>,
  origin: Option<crate::feedback_diagnostics::Origin>,
) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let _transition = MACOS_TRANSITION.lock().unwrap_or_else(|e| e.into_inner());
    exit_dock_inner(window, decorations, always_on_top, bounds, origin)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
static MACOS_TRANSITION: std::sync::Mutex<()> = std::sync::Mutex::new(());

// Preserve the existing synchronous command execution on other platforms.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn enter_dock<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  edge: DockEdge,
  reserve_space: Option<bool>,
  monitor: Option<String>,
  height: Option<u32>,
  origin: Option<crate::feedback_diagnostics::Origin>,
  above_full_screen: Option<bool>,
) -> Result<DockStateRecord, String> {
  enter_dock_inner(
    window,
    edge,
    reserve_space,
    monitor,
    height,
    origin,
    above_full_screen,
  )
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn exit_dock<R: tauri::Runtime>(
  window: tauri::WebviewWindow<R>,
  decorations: bool,
  always_on_top: bool,
  bounds: Option<WindowPlacement>,
  origin: Option<crate::feedback_diagnostics::Origin>,
) -> Result<(), String> {
  exit_dock_inner(window, decorations, always_on_top, bounds, origin)
}

pub mod artifacts;
#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod platform;
pub mod recording;
#[cfg(target_os = "windows")]
pub mod windows;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::SystemTime;

use serde::Serialize;
#[cfg(any(target_os = "windows", target_os = "macos"))]
use tauri::Manager;
use tauri::{AppHandle, State};

use artifacts::{ArtifactKind, ArtifactMetadata, ArtifactStore};
#[cfg(target_os = "linux")]
use linux::LinuxPlatform;
#[cfg(target_os = "macos")]
use macos::MacOsPlatform;
#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
use platform::UnsupportedPlatform;
use platform::{CaptureError, PlatformCapabilities, ScreenshotRequest, VisualCapturePlatform};
use recording::state::{RecordingAudioSource, RecordingSnapshot, StopReason};
use recording::{
  RecordingAudioStateRequest, RecordingController, RecordingGeometryRequest, RecordingIdRequest,
  RecordingRenderStateRequest, RecordingSourceMode, RecordingStartRequest,
};
#[cfg(target_os = "windows")]
use windows::WindowsPlatform;

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
const RECORDING_PCM_QUEUE_CAPACITY: usize = 256;

#[derive(Default)]
pub struct ScreenshotCaptureState {
  active: Arc<AtomicBool>,
}

#[derive(Debug)]
struct CapturePermit(Arc<AtomicBool>);

impl Drop for CapturePermit {
  fn drop(&mut self) {
    self.0.store(false, Ordering::Release);
  }
}

impl ScreenshotCaptureState {
  fn acquire(&self) -> Result<CapturePermit, NativeCaptureError> {
    self
      .active
      .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
      .map(|_| CapturePermit(Arc::clone(&self.active)))
      .map_err(|_| NativeCaptureError::new("captureBusy", "A screenshot is already in progress."))
  }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCaptureError {
  reason: &'static str,
  message: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  details: Option<serde_json::Value>,
}

impl NativeCaptureError {
  fn new(reason: &'static str, message: impl Into<String>) -> Self {
    Self {
      reason,
      message: message.into(),
      details: None,
    }
  }

  fn artifact(message: impl Into<String>) -> Self {
    Self::new("artifactWriteFailed", message)
  }

  fn recording(reason: &'static str, message: impl Into<String>) -> Self {
    Self::new(reason, message)
  }
}

impl From<recording::system_ffmpeg::EncoderUnavailable> for NativeCaptureError {
  fn from(value: recording::system_ffmpeg::EncoderUnavailable) -> Self {
    Self {
      reason: value.reason,
      message: value.message,
      details: serde_json::to_value(value.details).ok(),
    }
  }
}

impl From<CaptureError> for NativeCaptureError {
  fn from(value: CaptureError) -> Self {
    Self::new(value.reason, value.message)
  }
}

fn platform_capabilities() -> PlatformCapabilities {
  let mut capabilities = window_capabilities();
  // The connected Workbench further narrows this list using the display's Hello.
  if crate::hardware_display::AVAILABLE && capabilities.screenshot.available {
    capabilities.screenshot.targets.push("hardwareDisplay");
  }
  capabilities
}

fn window_capabilities() -> PlatformCapabilities {
  #[cfg(target_os = "windows")]
  {
    WindowsPlatform.capabilities()
  }
  #[cfg(target_os = "macos")]
  {
    MacOsPlatform.capabilities()
  }
  #[cfg(target_os = "linux")]
  {
    LinuxPlatform.capabilities()
  }
  #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
  {
    UnsupportedPlatform.capabilities()
  }
}

/// Async so that Linux's encoder probe, which runs FFmpeg once, never blocks the main thread.
#[tauri::command]
pub async fn visual_capture_capabilities() -> PlatformCapabilities {
  tauri::async_runtime::spawn_blocking(platform_capabilities)
    .await
    .unwrap_or_else(|_| platform::UnsupportedPlatform.capabilities())
}

/// Reveals the calling PLVS window without taking keyboard focus: restores it from minimized and,
/// unless `raise` is false, orders it above other windows so a stalled WebView renders again.
#[tauri::command]
pub fn visual_reveal_window(
  window: tauri::WebviewWindow,
  raise: Option<bool>,
) -> Result<(), String> {
  if window.label() != "main" {
    return Err("Only the main PLVS window can be revealed for capture.".to_string());
  }
  crate::window_reveal::reveal_without_focus(&window, raise.unwrap_or(true))
}

fn display_rgb(bytes: &[u8]) -> Vec<u8> {
  bytes
    .as_chunks::<2>()
    .0
    .iter()
    .flat_map(|pair| {
      let pixel = u16::from_le_bytes(*pair);
      let r = (pixel >> 11) as u8;
      let g = ((pixel >> 5) & 63) as u8;
      let b = (pixel & 31) as u8;
      [
        (r << 3) | (r >> 2),
        (g << 2) | (g >> 4),
        (b << 3) | (b >> 2),
      ]
    })
    .collect()
}

fn display_image(frame: crate::hardware_display::DisplayFrame) -> Option<image::RgbImage> {
  let fmt = frame.format;
  let native = image::RgbImage::from_raw(
    fmt.native_width,
    fmt.native_height,
    display_rgb(&frame.bytes),
  )?;
  match fmt.clockwise {
    0 => Some(native),
    180 => Some(image::imageops::rotate180(&native)),
    270 => Some(image::imageops::rotate270(&native)),
    _ => None,
  }
}

#[tauri::command]
pub async fn visual_capture_display(
  app: AppHandle,
  artifact_store: State<'_, Result<ArtifactStore, String>>,
  capture_state: State<'_, ScreenshotCaptureState>,
  connection_id: u64,
) -> Result<ArtifactMetadata, NativeCaptureError> {
  use tauri::Manager;
  let _permit = capture_state.acquire()?;
  let store = artifact_store
    .inner()
    .as_ref()
    .map_err(|_| {
      NativeCaptureError::artifact("The visual capture staging directory is unavailable.")
    })?
    .clone();
  let pending = store.begin(ArtifactKind::Screenshot).map_err(|_| {
    NativeCaptureError::artifact("The screenshot staging file could not be created.")
  })?;
  let (pending, width, height) = tauri::async_runtime::spawn_blocking(move || {
    let frame = app
      .state::<crate::hardware_display::HardwareDisplayState>()
      .screenshot(connection_id)
      .map_err(|e| NativeCaptureError::new("captureFailed", e))?;
    let image = display_image(frame)
      .ok_or_else(|| NativeCaptureError::new("captureFailed", "Invalid display frame."))?;
    image
      .save_with_format(pending.path(), image::ImageFormat::Png)
      .map_err(|e| NativeCaptureError::artifact(e.to_string()))?;
    Ok::<_, NativeCaptureError>((pending, image.width(), image.height()))
  })
  .await
  .map_err(|e| NativeCaptureError::new("captureFailed", e.to_string()))??;
  store
    .publish(pending, width, height, SystemTime::now())
    .await
    .map_err(|_| NativeCaptureError::artifact("The screenshot artifact could not be published."))
}

#[tauri::command]
pub async fn visual_capture_screenshot(
  app: AppHandle,
  artifact_store: State<'_, Result<ArtifactStore, String>>,
  capture_state: State<'_, ScreenshotCaptureState>,
  request: ScreenshotRequest,
) -> Result<ArtifactMetadata, NativeCaptureError> {
  let _permit = capture_state.acquire()?;
  if !matches!(
    request.window_label.as_str(),
    "main"
      | "dock-header"
      | "dock-editor"
      | "dock-update"
      | "dock-import"
      | "dock-settings"
      | "dock-authoring"
      | "tray-workbench"
  ) {
    return Err(NativeCaptureError::new(
      "targetUnavailable",
      "The requested window is not a PLVS capture surface.",
    ));
  }
  if !request.device_pixel_ratio.is_finite() || request.device_pixel_ratio <= 0.0 {
    return Err(NativeCaptureError::new(
      "captureFailed",
      "The frontend device pixel ratio is invalid.",
    ));
  }

  let store = artifact_store
    .inner()
    .as_ref()
    .map_err(|_| {
      NativeCaptureError::artifact("The visual capture staging directory is unavailable.")
    })?
    .clone();
  let pending = store.begin(ArtifactKind::Screenshot).map_err(|_| {
    NativeCaptureError::artifact("The screenshot staging file could not be created.")
  })?;

  #[cfg(target_os = "windows")]
  let captured = WindowsPlatform
    .capture_screenshot(&app, &request, pending.path())
    .await;
  #[cfg(target_os = "macos")]
  let captured = MacOsPlatform
    .capture_screenshot(&app, &request, pending.path())
    .await;
  #[cfg(target_os = "linux")]
  let captured = LinuxPlatform
    .capture_screenshot(&app, &request, pending.path())
    .await;
  #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
  let captured = UnsupportedPlatform
    .capture_screenshot(&app, &request, pending.path())
    .await;
  let captured = captured.map_err(|error| {
    log::warn!("visual screenshot failed: {error}");
    NativeCaptureError::from(error)
  })?;
  store
    .publish(pending, captured.width, captured.height, SystemTime::now())
    .await
    .map_err(|_| NativeCaptureError::artifact("The screenshot artifact could not be published."))
}

fn output_canvas(request: &RecordingStartRequest) -> Result<(u32, u32), NativeCaptureError> {
  let values = [
    request.rect.width,
    request.rect.height,
    request.device_pixel_ratio,
  ];
  if values
    .iter()
    .any(|value| !value.is_finite() || *value <= 0.0)
  {
    return Err(NativeCaptureError::recording(
      "recordingFailed",
      "The recording output geometry is invalid.",
    ));
  }
  let even = |value: f64| -> Result<u32, NativeCaptureError> {
    let rounded = value.round();
    if rounded < 2.0 || rounded > f64::from(u32::MAX) {
      return Err(NativeCaptureError::recording(
        "recordingFailed",
        "The recording output geometry is out of range.",
      ));
    }
    Ok((rounded as u32) & !1)
  };
  Ok((
    even(request.rect.width * request.device_pixel_ratio)?,
    even(request.rect.height * request.device_pixel_ratio)?,
  ))
}

#[tauri::command]
pub async fn visual_recording_start(
  app: AppHandle,
  artifact_store: State<'_, Result<ArtifactStore, String>>,
  controller: State<'_, RecordingController>,
  _engine_state: State<'_, crate::state::AppState>,
  request: RecordingStartRequest,
) -> Result<RecordingSnapshot, NativeCaptureError> {
  let artifact_store = artifact_store.inner().as_ref().map_err(|_| {
    NativeCaptureError::artifact("The visual capture staging directory is unavailable.")
  })?;
  if request.window_label != "main" {
    return Err(NativeCaptureError::recording(
      "targetUnavailable",
      "Recordings can only capture the PLVS main window.",
    ));
  }
  if request.screen_region && !cfg!(any(target_os = "windows", target_os = "macos")) {
    return Err(NativeCaptureError::recording(
      "targetUnavailable",
      "Recording the Dock is not supported on this platform yet.",
    ));
  }
  let audio_source = request.resolved_audio_source();
  if audio_source == RecordingAudioSource::MeasuredSource
    && request.source_mode == RecordingSourceMode::File
  {
    return Err(NativeCaptureError::recording(
      "audioUnavailable",
      "Measured-source audio is unavailable while File is selected.",
    ));
  }
  #[cfg(target_os = "macos")]
  {
    macos::request_recording_permission().map_err(NativeCaptureError::from)?;
  }
  // Probe again rather than trust the boot-time capabilities: FFmpeg may have been removed since.
  // A missing encoder is refused before a recording record exists, like the File-audio check.
  #[cfg(target_os = "linux")]
  let recording_ffmpeg = {
    let probe = tauri::async_runtime::spawn_blocking(recording::system_ffmpeg::probe)
      .await
      .map_err(|_| {
        NativeCaptureError::recording(
          "recordingFailed",
          "The recording encoder probe did not finish.",
        )
      })?;
    if let Some(unavailable) =
      probe.unavailable(audio_source == RecordingAudioSource::MeasuredSource)
    {
      return Err(unavailable.into());
    }
    probe.path
  };
  let (width, height) = output_canvas(&request)?;
  let created = controller
    .registry()
    .create(
      width,
      height,
      request.fps,
      request.max_duration_seconds,
      audio_source,
      request.cursor,
    )
    .map_err(|reason| {
      NativeCaptureError::recording(reason, "The recording request is invalid or busy.")
    })?;
  let pending = match artifact_store.begin(ArtifactKind::Recording) {
    Ok(pending) => pending,
    Err(error) => {
      controller
        .registry()
        .fail(&created.recording_id, error.to_string());
      return Err(NativeCaptureError::artifact(
        "The recording staging file could not be created.",
      ));
    }
  };

  #[cfg(target_os = "windows")]
  {
    let Some(window) = app.get_webview_window("main") else {
      controller.registry().fail(
        &created.recording_id,
        "The PLVS main window does not exist.",
      );
      return Err(NativeCaptureError::recording(
        "targetUnavailable",
        "The PLVS main window does not exist.",
      ));
    };
    let hwnd = match window.hwnd() {
      Ok(hwnd) => hwnd.0 as usize,
      Err(error) => {
        controller
          .registry()
          .fail(&created.recording_id, error.to_string());
        return Err(NativeCaptureError::recording(
          "recordingFailed",
          "The PLVS main window handle is unavailable.",
        ));
      }
    };
    let recording_id = created.recording_id.clone();
    let store = artifact_store.clone();
    let registry = controller.registry().clone();
    let rect = request.rect;
    let viewport = request.viewport;
    let fps = request.fps;
    let max_duration_seconds = request.max_duration_seconds;
    let measured_pcm = _engine_state.inner().measured_pcm.clone();
    let clock_origin = std::time::Instant::now();
    let audio_origin_ns = measured_pcm.timestamp_ns();
    let audio_receiver = if audio_source == RecordingAudioSource::MeasuredSource {
      // Windows devices may deliver one-millisecond buffers while the encoder drains on the video
      // cadence. Keep the queue bounded but large enough for the 100 ms A/V settlement window and
      // ordinary scheduler jitter, so a healthy source does not manufacture backpressure gaps.
      match measured_pcm.subscribe(RECORDING_PCM_QUEUE_CAPACITY) {
        Ok(receiver) => Some(receiver),
        Err(reason) => {
          controller.registry().fail(
            &created.recording_id,
            "Measured-source audio could not be attached.",
          );
          return Err(NativeCaptureError::recording(
            reason,
            "Measured-source audio could not be attached.",
          ));
        }
      }
    } else {
      None
    };
    let session_result = tauri::async_runtime::spawn_blocking(move || {
      recording::windows::start_recording(
        hwnd as *mut std::ffi::c_void,
        recording_id,
        width,
        height,
        fps,
        recording::windows::RecordingGeometry { rect, viewport },
        pending,
        store,
        registry,
        audio_source,
        request.cursor,
        audio_origin_ns,
        clock_origin,
        audio_receiver,
        request.audio_state.silence_reason(),
        request.screen_region,
      )
    })
    .await;
    let session = match session_result {
      Ok(Ok(session)) => session,
      Ok(Err(message)) => {
        log::warn!("visual recording start failed: {message}");
        controller
          .registry()
          .fail(&created.recording_id, message.clone());
        return Err(NativeCaptureError::recording("recordingFailed", message));
      }
      Err(error) => {
        controller
          .registry()
          .fail(&created.recording_id, error.to_string());
        return Err(NativeCaptureError::recording(
          "recordingFailed",
          "The recording startup worker failed.",
        ));
      }
    };
    if let Err(reason) = controller.insert_session(session.clone(), max_duration_seconds) {
      session.request_stop(StopReason::CaptureFailure);
      controller.registry().fail(
        &created.recording_id,
        "The recording session could not be retained.",
      );
      return Err(NativeCaptureError::recording(
        reason,
        "The recording session could not be retained.",
      ));
    }
    Ok(controller.inspect(&created.recording_id).unwrap_or(created))
  }
  #[cfg(target_os = "macos")]
  {
    let Some(window) = app.get_webview_window("main") else {
      controller.registry().fail(
        &created.recording_id,
        "The PLVS main window does not exist.",
      );
      return Err(NativeCaptureError::recording(
        "targetUnavailable",
        "The PLVS main window does not exist.",
      ));
    };
    let recording_id = created.recording_id.clone();
    let session_recording_id = recording_id.clone();
    let store = artifact_store.clone();
    let registry = controller.registry().clone();
    let measured_pcm = _engine_state.inner().measured_pcm.clone();
    let audio_origin_ns = measured_pcm.timestamp_ns();
    let audio_receiver = if audio_source == RecordingAudioSource::MeasuredSource {
      match measured_pcm.subscribe(RECORDING_PCM_QUEUE_CAPACITY) {
        Ok(receiver) => Some(receiver),
        Err(reason) => {
          controller.registry().fail(
            &created.recording_id,
            "Measured-source audio could not be attached.",
          );
          return Err(NativeCaptureError::recording(
            reason,
            "Measured-source audio could not be attached.",
          ));
        }
      }
    } else {
      None
    };
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    window
      .with_webview(move |platform_webview| {
        let result = recording::macos::begin_recording(
          platform_webview.inner() as usize,
          session_recording_id,
          width,
          height,
          request.fps,
          request.max_duration_seconds,
          request.rect,
          request.viewport,
          request.cursor,
          request.screen_region,
          audio_source,
          audio_origin_ns,
          audio_receiver,
          request.audio_state.silence_reason(),
          pending,
          store,
          registry,
        );
        let _ = sender.send(result);
      })
      .map_err(|_| {
        controller
          .registry()
          .fail(&recording_id, "The recording task could not be scheduled.");
        NativeCaptureError::recording(
          "recordingFailed",
          "The recording task could not be scheduled.",
        )
      })?;
    let (session, startup_receiver) = receiver
      .recv()
      .map_err(|_| {
        controller.registry().fail(
          &recording_id,
          "The native recording session was not returned.",
        );
        NativeCaptureError::recording(
          "recordingFailed",
          "The native recording session was not returned.",
        )
      })?
      .map_err(|message| {
        controller.registry().fail(&recording_id, message.clone());
        NativeCaptureError::recording("recordingFailed", message)
      })?;
    let startup = tauri::async_runtime::spawn_blocking(move || {
      recording::macos::wait_until_started(&session, startup_receiver).map(|()| session)
    })
    .await;
    let session = match startup {
      Ok(Ok(session)) => session,
      Ok(Err(message)) => {
        controller.registry().fail(&recording_id, message.clone());
        return Err(NativeCaptureError::recording("recordingFailed", message));
      }
      Err(error) => {
        controller.registry().fail(&recording_id, error.to_string());
        return Err(NativeCaptureError::recording(
          "recordingFailed",
          "The recording startup worker failed.",
        ));
      }
    };
    if let Err(reason) = controller.insert_session(session, request.max_duration_seconds) {
      controller.registry().fail(
        &recording_id,
        "The recording session could not be retained.",
      );
      return Err(NativeCaptureError::recording(
        reason,
        "The recording session could not be retained.",
      ));
    }
    Ok(controller.inspect(&recording_id).unwrap_or(created))
  }
  #[cfg(target_os = "linux")]
  {
    if request.cursor != recording::state::RecordingCursorMode::None {
      controller.registry().fail(
        &created.recording_id,
        "Linux WebKit capture cannot include the system pointer.",
      );
      return Err(NativeCaptureError::recording(
        "recordingFailed",
        "Linux visual recording currently supports --cursor none only.",
      ));
    }
    let measured_pcm = _engine_state.inner().measured_pcm.clone();
    let audio_origin_ns = measured_pcm.timestamp_ns();
    let audio_receiver = if audio_source == RecordingAudioSource::MeasuredSource {
      match measured_pcm.subscribe(RECORDING_PCM_QUEUE_CAPACITY) {
        Ok(receiver) => Some(receiver),
        Err(reason) => {
          controller.registry().fail(
            &created.recording_id,
            "Measured-source audio could not be attached.",
          );
          return Err(NativeCaptureError::recording(
            reason,
            "Measured-source audio could not be attached.",
          ));
        }
      }
    } else {
      None
    };
    let recording_id = created.recording_id.clone();
    let session = recording::linux::begin_recording(
      app,
      recording_ffmpeg,
      recording_id.clone(),
      width,
      height,
      request.fps,
      recording::linux::RecordingGeometry {
        rect: request.rect,
        viewport: request.viewport,
      },
      audio_source,
      audio_origin_ns,
      audio_receiver,
      request.audio_state.silence_reason(),
      pending,
      artifact_store.clone(),
      controller.registry().clone(),
    )
    .map_err(|message| {
      controller.registry().fail(&recording_id, message.clone());
      NativeCaptureError::recording("recordingFailed", message)
    })?;
    if let Err(reason) = controller.insert_session(session, request.max_duration_seconds) {
      controller.registry().fail(
        &recording_id,
        "The recording session could not be retained.",
      );
      return Err(NativeCaptureError::recording(
        reason,
        "The recording session could not be retained.",
      ));
    }
    Ok(controller.inspect(&recording_id).unwrap_or(created))
  }
  #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
  {
    let _ = (app, pending);
    controller
      .registry()
      .fail(&created.recording_id, "Visual recording is unavailable.");
    Err(NativeCaptureError::recording(
      "visualUnavailable",
      "Visual recording is unavailable on this platform.",
    ))
  }
}

#[tauri::command]
pub fn visual_recording_update_audio_state(
  controller: State<'_, RecordingController>,
  request: RecordingAudioStateRequest,
) -> Result<(), NativeCaptureError> {
  controller.update_audio_state(request).map_err(|reason| {
    NativeCaptureError::recording(reason, "The recording audio state could not be updated.")
  })
}

/// Records in the recording's events when the captured WebView stops or resumes drawing.
#[tauri::command]
pub fn visual_recording_update_render_state(
  controller: State<'_, RecordingController>,
  request: RecordingRenderStateRequest,
) -> Result<(), NativeCaptureError> {
  controller.update_render_state(request).map_err(|reason| {
    NativeCaptureError::recording(reason, "The recording render state could not be updated.")
  })
}

#[tauri::command]
pub fn visual_recording_inspect(
  controller: State<'_, RecordingController>,
  request: RecordingIdRequest,
) -> Result<RecordingSnapshot, NativeCaptureError> {
  controller.inspect(&request.recording_id).ok_or_else(|| {
    NativeCaptureError::recording("recordingNotFound", "The recording ID is unknown.")
  })
}

#[tauri::command]
pub fn visual_recording_update_geometry(
  controller: State<'_, RecordingController>,
  request: RecordingGeometryRequest,
) -> Result<(), NativeCaptureError> {
  controller.update_geometry(request).map_err(|reason| {
    NativeCaptureError::recording(reason, "The recording geometry update was rejected.")
  })
}

#[tauri::command]
pub async fn visual_recording_stop(
  controller: State<'_, RecordingController>,
  request: RecordingIdRequest,
) -> Result<RecordingSnapshot, NativeCaptureError> {
  let snapshot = controller
    .request_stop(&request.recording_id, StopReason::Explicit)
    .ok_or_else(|| {
      NativeCaptureError::recording("recordingNotFound", "The recording ID is unknown.")
    })?;
  Ok(snapshot)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn scanout_pixels_are_restored_to_the_logical_orientation() {
    use crate::hardware_display::{DisplayFrame, ScreenshotFormat};
    for (clockwise, size, expected) in [
      (0, (2, 3), [1, 2, 3, 4, 5, 6]),
      (180, (2, 3), [6, 5, 4, 3, 2, 1]),
      (270, (3, 2), [2, 4, 6, 1, 3, 5]),
    ] {
      let image = display_image(DisplayFrame {
        format: ScreenshotFormat {
          native_width: 2,
          native_height: 3,
          clockwise,
        },
        bytes: (1..=6).flat_map(|blue| [blue, 0]).collect(),
      })
      .unwrap();
      assert_eq!(image.dimensions(), size);
      assert_eq!(
        image.pixels().map(|p| p[2] >> 3).collect::<Vec<_>>(),
        expected
      );
    }
  }

  #[test]
  fn display_preserves_rgb565_primaries_and_bit_replication() {
    assert_eq!(
      display_rgb(&[0, 248, 224, 7, 31, 0, 16, 132]),
      [255, 0, 0, 0, 255, 0, 0, 0, 255, 132, 130, 132]
    );
  }

  #[test]
  fn capture_permit_enforces_one_active_screenshot_and_releases_on_drop() {
    let state = ScreenshotCaptureState::default();
    let permit = state.acquire().unwrap();
    assert_eq!(state.acquire().unwrap_err().reason, "captureBusy");
    drop(permit);
    assert!(state.acquire().is_ok());
  }

  #[test]
  fn current_platform_reports_visual_support() {
    let capabilities = platform_capabilities();
    assert_eq!(capabilities.platform, std::env::consts::OS);
    assert_eq!(
      capabilities.screenshot.available,
      cfg!(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "linux"
      ))
    );
    assert_eq!(
      capabilities.screenshot.targets.contains(&"hardwareDisplay"),
      crate::hardware_display::AVAILABLE && capabilities.screenshot.available
    );
    assert!(!capabilities.recording.targets.contains(&"hardwareDisplay"));
    // Linux recording depends on the host's distribution FFmpeg; its mapping is tested with
    // fixed probe results in `recording::system_ffmpeg`.
    if !cfg!(target_os = "linux") {
      assert_eq!(
        capabilities.recording.available,
        cfg!(any(target_os = "windows", target_os = "macos"))
      );
      assert_eq!(
        capabilities.recording.cursor_modes,
        if cfg!(any(target_os = "windows", target_os = "macos")) {
          vec!["none", "visible"]
        } else {
          Vec::new()
        }
      );
      assert_eq!(capabilities.recording.unavailable, None);
    }
  }

  #[test]
  fn recording_canvas_rounds_to_even_h264_dimensions() {
    let request = RecordingStartRequest {
      window_label: "main".into(),
      rect: platform::CssRect {
        x: 0.0,
        y: 0.0,
        width: 101.0,
        height: 51.0,
      },
      viewport: platform::CssViewport {
        width: 200.0,
        height: 100.0,
      },
      device_pixel_ratio: 1.25,
      fps: 30,
      max_duration_seconds: 60,
      audio: Some(RecordingAudioSource::None),
      cursor: recording::state::RecordingCursorMode::None,
      source_mode: RecordingSourceMode::Live,
      audio_state: recording::RecordingAudioState::Active,
      screen_region: false,
    };
    assert_eq!(output_canvas(&request).unwrap(), (126, 64));
  }

  #[cfg(target_os = "windows")]
  #[test]
  fn recording_pcm_queue_covers_the_audio_settlement_window_at_one_ms_cadence() {
    let hub = crate::audio::MeasuredPcmSubscriptions::default();
    let receiver = hub.subscribe(RECORDING_PCM_QUEUE_CAPACITY).unwrap();
    for _ in 0..100 {
      hub.publish(&[0.0, 0.0], 48_000, 2);
    }
    let mut received = 0;
    while let Some(frame) = receiver.try_recv() {
      assert_eq!(frame.dropped_before, 0);
      received += 1;
      receiver.recycle(frame);
    }
    assert_eq!(received, 100);
    assert_eq!(receiver.dropped_chunks(), 0);
  }
}

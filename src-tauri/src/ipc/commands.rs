//! `#[tauri::command]` handlers (Phase 2: capture + DSP → Channel / Events).

use std::collections::HashSet;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::audio::capture::{AudioCapture, MeterResetKind, MeterResetRequest};
use crate::audio::cpal_backend;
use crate::audio::device::DeviceInfo;
#[cfg(target_os = "windows")]
use crate::audio::windows_process_loopback::{start_process_session, ProcessCaptureSource};
use crate::audio::AppAudioBackend;
use crate::crash_report::{
  normalize_frontend_crash, normalize_frontend_log, CrashKind, CrashReport, CrashReporterState,
  FrontendCrashInput,
};
use crate::dsp::channel_layouts::ChannelSelection;
use crate::dsp::speech::VadEngineKind;
use crate::ipc::types::{
  AnalysisRequests, AudioDevicePreview, EngineStateChanged, FileAnalysisProbeResult,
  FrameSubscribers, SpectrumAnalysisChannel, StereoMapAnalysisPair, UiFrameDiagnostics,
};
use crate::state::{AppState, EngineSource};

const MAX_ANALYSIS_CHANNEL_INDEX: u16 = 63;

#[tauri::command]
pub fn record_frontend_crash(
  input: FrontendCrashInput,
  reporter: State<'_, Arc<CrashReporterState>>,
) -> Result<(), String> {
  let error = normalize_frontend_crash(input)?;
  let report = reporter
    .new_report(CrashKind::FrontendRender, error)
    .map_err(|error| format!("Unable to create crash report: {error}"))?;
  reporter
    .save_report(&report)
    .map(|_| ())
    .map_err(|error| format!("Unable to save crash report: {error}"))
}

#[tauri::command]
pub fn log_frontend_error(message: String) -> Result<(), String> {
  let message = normalize_frontend_log(message)?;
  log::error!(target: "frontend", "{message}");
  Ok(())
}

#[tauri::command]
pub fn read_pending_crash_report(
  reporter: State<'_, Arc<CrashReporterState>>,
) -> Result<Option<CrashReport>, String> {
  reporter
    .newest_pending()
    .map_err(|error| format!("Unable to read crash report: {error}"))
}

#[tauri::command]
pub fn discard_crash_report(
  id: String,
  reporter: State<'_, Arc<CrashReporterState>>,
) -> Result<bool, String> {
  reporter
    .discard(&id)
    .map_err(|error| format!("Unable to discard crash report: {error}"))
}

#[tauri::command]
pub fn set_crash_prompt_enabled(enabled: bool, reporter: State<'_, Arc<CrashReporterState>>) {
  reporter.set_prompt_enabled(enabled);
}

#[tauri::command]
pub async fn read_feedback_diagnostics(
  app: tauri::AppHandle,
  frontend: Option<crate::feedback_diagnostics::FrontendSnapshot>,
  reporter: State<'_, Arc<CrashReporterState>>,
) -> Result<serde_json::Value, String> {
  use crate::feedback_diagnostics::{bound_export, native_snapshot, DiagnosticsState};
  use tauri::Manager;
  let reporter = reporter.inner().clone();
  let mut report = tauri::async_runtime::spawn_blocking(move || reporter.feedback_diagnostics())
    .await
    .map_err(|_| "Unable to collect diagnostics".to_string())?;
  report["hardwareDisplay"] = app
    .state::<crate::hardware_display::HardwareDisplayState>()
    .feedback_snapshot();
  report["frontend"] = frontend
    .map(|value| value.validated())
    .unwrap_or_else(|| serde_json::json!({"status":"unavailable"}));
  let diagnostics = app.state::<DiagnosticsState>();
  report["operations"] = diagnostics.export();
  report["uptimeMs"] = serde_json::json!(diagnostics.uptime_ms());
  if diagnostics
    .collecting_native
    .swap(true, std::sync::atomic::Ordering::AcqRel)
  {
    report["native"] = serde_json::json!({"status":"busy"});
    return Ok(bound_export(report));
  }
  let native_app = app.clone();
  let (sender, receiver) = std::sync::mpsc::sync_channel(1);
  // At most one native collector per process, even after timeout and repeated exports.
  if std::thread::Builder::new()
    .name("diagnostic-snapshot".into())
    .spawn(move || {
      let _ = sender.send(native_snapshot(&native_app));
      native_app
        .state::<DiagnosticsState>()
        .collecting_native
        .store(false, std::sync::atomic::Ordering::Release);
    })
    .is_err()
  {
    diagnostics
      .collecting_native
      .store(false, std::sync::atomic::Ordering::Release);
    report["native"] = serde_json::json!({"status":"readFailed"});
    return Ok(bound_export(report));
  }
  report["native"] = tauri::async_runtime::spawn_blocking(move || {
    receiver
      .recv_timeout(std::time::Duration::from_millis(1500))
      .unwrap_or_else(|_| serde_json::json!({"status":"timeout"}))
  })
  .await
  .unwrap_or_else(|_| serde_json::json!({"status":"readFailed"}));
  Ok(bound_export(report))
}

#[tauri::command]
pub fn list_audio_devices() -> Result<Vec<DeviceInfo>, String> {
  AudioCapture::list_devices(&AppAudioBackend)
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub fn list_capture_applications(
) -> Result<Vec<crate::audio::windows_capture_apps::CaptureApplication>, String> {
  crate::audio::windows_capture_apps::list_capture_applications()
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn list_capture_applications(
) -> Result<Vec<crate::audio::macos_capture_apps::CaptureApplication>, String> {
  crate::audio::macos_capture_apps::list_capture_applications()
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub fn list_capture_applications(
) -> Result<Vec<crate::audio::linux_pulse_mix::CaptureApplication>, String> {
  crate::audio::linux_pulse_mix::list_capture_applications()
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
#[tauri::command]
pub fn list_capture_applications() -> Result<Vec<serde_json::Value>, String> {
  Ok(Vec::new())
}

#[tauri::command]
pub fn preview_audio_device(device_id: String) -> Result<AudioDevicePreview, String> {
  read_audio_device_preview(&device_id)
}

pub(crate) fn read_audio_device_preview(device_id: &str) -> Result<AudioDevicePreview, String> {
  let (device, supported) = crate::audio::device_enum::resolve_device(device_id)?;
  let label = crate::audio::device_enum::device_list_label(&device)?;
  let output = device_id.is_empty()
    || device_id == "default"
    || crate::audio::device_id::is_stable_loopback_id(device_id)
    || crate::audio::device_id::parse_legacy_output_index(device_id).is_some();
  // A macOS multi-output device is measured through its first member; preview what capture uses,
  // and name that member in the signature so a change of first member restarts capture.
  #[cfg(target_os = "macos")]
  let (device, supported, signature_prefix) = if output {
    let requested_key = crate::audio::device_enum::device_id_key(&device)?;
    let (target, supported) = crate::audio::macos::capture_target(device, supported)?;
    let target_key = crate::audio::device_enum::device_id_key(&target)?;
    let prefix = if target_key == requested_key {
      String::new()
    } else {
      format!("{target_key}|")
    };
    (target, supported, prefix)
  } else {
    (device, supported, String::new())
  };
  // Other platforms capture the requested output itself.
  #[cfg(not(target_os = "macos"))]
  let signature_prefix = String::new();
  #[cfg(target_os = "windows")]
  let (plan, reference_roles) = if output {
    let layout = crate::audio::windows_layout::read_output(&device, supported.channels());
    let reference_roles = layout
      .as_ref()
      .and_then(|layout| layout.reference_roles.clone());
    let plan = crate::audio::source_layout::plan_device_layout(
      supported.channels(),
      true,
      layout.map(|layout| layout.into_layout()),
    );
    (plan, reference_roles)
  } else {
    (
      crate::audio::source_layout::device_plan(&device, supported.channels(), output),
      None,
    )
  };
  #[cfg(not(target_os = "windows"))]
  let (plan, reference_roles) = {
    let plan = crate::audio::source_layout::device_plan(&device, supported.channels(), output);
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let reference = plan
      .roles
      .as_ref()
      .filter(|roles| output && crate::audio::capture::valid_mix_roles(roles))
      .cloned();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let reference = None;
    (plan, reference)
  };
  let sample_rate_hz = supported.sample_rate();
  let channels = plan.channels();
  Ok(AudioDevicePreview {
    label,
    reference_roles,
    endpoint_id: crate::audio::device_enum::endpoint_id(&device)
      .ok()
      .map(|id| id.to_string()),
    monitor_signature: output.then(|| format!("{signature_prefix}{}", plan.signature())),
    sample_rate_hz,
    channels,
  })
}

/// If `device_id` is an old format-based `lb-*` / `cap-*` v1 hash, resolve it and return the current v2 id;
/// [`None`] if unknown or unplugged; the caller keeps the requested ID.
#[tauri::command]
pub fn migrate_capture_device_id(device_id: String) -> Result<Option<String>, String> {
  if device_id.is_empty() || device_id == "default" {
    return Ok(None);
  }
  let list = AudioCapture::list_devices(&AppAudioBackend)?;
  if list.iter().any(|d| d.id == device_id) {
    return Ok(Some(device_id.clone()));
  }
  let (_label, id_key, sr, ch) = match cpal_backend::preview_device(&device_id) {
    Ok(v) => v,
    Err(_) => return Ok(None),
  };
  if let Some(id) = cpal_backend::loopback_list_id_for_row(&id_key, ch, sr)? {
    return Ok(Some(id));
  }
  if let Some(id) = cpal_backend::capture_list_id_for_row(&id_key, ch, sr)? {
    return Ok(Some(id));
  }
  Ok(None)
}

#[cfg(target_os = "windows")]
fn normalize_process_capture_format(sample_rate: u32, channels: u16) -> (u32, u16) {
  let channels = crate::audio::windows_process_loopback::normalize_application_channels(channels);
  (sample_rate, channels)
}

#[tauri::command]
pub fn reserve_audio_stream(state: State<'_, AppState>) -> Result<u32, String> {
  state.live.reserve()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn audio_start(
  app: AppHandle,
  stream_id: u32,
  device_id: String,
  endpoint_key: Option<String>,
  recovery_attempt: Option<u32>,
  process_id: Option<u32>,
  application_id: Option<String>,
  mix_application_ids: Option<Vec<String>>,
  mix_input: Option<crate::audio::capture::MixInput>,
  mix_output_id: Option<String>,
  mix_inputs: Option<Vec<crate::audio::capture::MixInput>>,
  mix_routing: Option<crate::audio::capture::MixRouting>,
  continue_session: Option<bool>,
  continuation_key: Option<(String, String)>,
  state: State<'_, AppState>,
) -> Result<(), String> {
  if usize::from(process_id.is_some())
    + usize::from(application_id.is_some())
    + usize::from(mix_application_ids.is_some())
    > 1
  {
    return Err("audio_start accepts only one application source selector".into());
  }
  if (mix_input.is_some()
    || mix_inputs.is_some()
    || mix_output_id.is_some()
    || mix_routing.is_some())
    && mix_application_ids.is_none()
  {
    return Err("mix endpoints require a mix source selector".into());
  }
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
  let mix_inputs = {
    if mix_input.is_some() && mix_inputs.is_some() {
      return Err("Supply either a single Mix input or a list of inputs.".into());
    }
    let inputs = mix_inputs.unwrap_or_else(|| mix_input.into_iter().collect());
    if let Some(ids) = &mix_application_ids {
      validate_mix_sources(ids, &inputs, mix_output_id.as_deref())?;
      #[cfg(any(target_os = "macos", target_os = "linux"))]
      if mix_routing.is_none() {
        return Err("This platform requires a Mix routing plan.".into());
      }
      if let Some(routing) = &mix_routing {
        routing.validate(ids, &inputs, mix_output_id.as_deref())?;
      }
    }
    inputs
  };
  #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
  if mix_application_ids.is_some() {
    return Err("mix sources are not available on this platform".into());
  }
  #[cfg(target_os = "linux")]
  if application_id
    .as_deref()
    .is_some_and(|id| !crate::audio::linux_pulse_mix::is_application_id(id))
  {
    return Err("Invalid capture application ID.".into());
  }
  let _transition = state.begin_transition()?;
  state.live.consume(stream_id)?;
  state.retire_source(|_| true)?;
  // Joining the previous worker returns its carry before a fresh start discards it.
  if continue_session != Some(true) {
    state
      .live
      .carry
      .lock()
      .map_err(|_| "live session lock poisoned")?
      .take();
  }
  state.ui_frame_diagnostics.reset();
  let pool: FrameSubscribers = Arc::new(crate::engine::live_session::LiveOutput {
    defer_history: cfg!(target_os = "linux") && application_id.is_some(),
    control: state.live.control.clone(),
    progress: state.live.begin_capture(stream_id)?,
  });
  if let Some(attempt) = recovery_attempt {
    log::info!("Opening replacement capture (stream={stream_id}, attempt={attempt})");
  }
  let channel_selection = state.inner().channel_selection.clone();
  let dialogue_gating = state.inner().dialogue_gating_enabled.clone();
  let dialogue_vad_engine = state.inner().dialogue_vad_engine.clone();
  #[cfg(not(target_os = "windows"))]
  if process_id.is_some() {
    return Err("direct per-process capture is not available on this platform".to_string());
  }
  #[cfg(target_os = "windows")]
  let resolved_application_process = application_id
    .as_deref()
    .map(crate::audio::windows_capture_apps::resolve_capture_application)
    .transpose()?
    .map(|application| application.process_id);
  #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
  if application_id.is_some() {
    return Err("per-process capture is not available on this platform".to_string());
  }
  #[cfg(target_os = "windows")]
  let process_id = process_id.or(resolved_application_process);
  #[cfg(target_os = "windows")]
  let process_format = process_id.map(|_| {
    let (sample_rate, channels) =
      cpal_backend::device_default_format(&device_id).unwrap_or((48_000, 2));
    // The explicit WAVEFORMATEXTENSIBLE masks validated by the process-loopback probe currently
    // cover mono, stereo, 5.1, and 7.1. Preserve a safe stereo fallback for uncommon layouts until
    // their speaker masks are verified on a real endpoint.
    normalize_process_capture_format(sample_rate, channels)
  });
  #[cfg(target_os = "linux")]
  let linux_app = application_id.is_some();
  #[cfg(not(target_os = "linux"))]
  let linux_app = false;
  let is_mix = mix_application_ids.is_some();
  let session = if let Some(ids) = mix_application_ids {
    #[cfg(target_os = "windows")]
    {
      start_process_session(
        ProcessCaptureSource::Mix {
          applications: ids,
          inputs: mix_inputs,
          output_id: mix_output_id,
          routing: mix_routing,
        },
        48_000,
        2,
        pool,
        app.clone(),
        channel_selection,
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(target_os = "macos")]
    {
      use crate::audio::live_mix::MixSources;
      crate::audio::macos::start_mix(
        MixSources {
          applications: ids,
          inputs: mix_inputs,
          output: mix_output_id,
          routing: mix_routing.ok_or("Missing Mix routing plan.")?,
        },
        pool,
        app.clone(),
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(target_os = "linux")]
    {
      use crate::audio::live_mix::MixSources;
      crate::audio::linux_pulse_mix::start_mix(
        MixSources {
          standalone_application: false,
          applications: ids,
          inputs: mix_inputs,
          output: mix_output_id,
          routing: mix_routing.ok_or("Missing Mix routing plan.")?,
        },
        pool,
        app.clone(),
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
      let _ = ids;
      return Err("application mixes are not available on this platform".into());
    }
  } else if let Some(application_id) = application_id {
    #[cfg(target_os = "windows")]
    {
      let _ = application_id;
      let process_id =
        process_id.ok_or_else(|| "capture application process was not resolved".to_string())?;
      let (sample_rate, channels) =
        process_format.ok_or_else(|| "process capture format was not resolved".to_string())?;
      start_process_session(
        ProcessCaptureSource::Single(process_id),
        sample_rate,
        channels,
        pool,
        app.clone(),
        channel_selection,
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(target_os = "macos")]
    {
      crate::audio::macos::start_application_session(
        &application_id,
        pool,
        app.clone(),
        channel_selection,
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(target_os = "linux")]
    {
      crate::audio::linux_pulse_mix::start_application(
        application_id,
        pool,
        app.clone(),
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
      let _ = application_id;
      return Err("per-process capture is not available on this platform".to_string());
    }
  } else {
    #[cfg(target_os = "windows")]
    if let Some(process_id) = process_id {
      #[cfg(target_os = "windows")]
      {
        let (sample_rate, channels) =
          process_format.ok_or_else(|| "process capture format was not resolved".to_string())?;
        start_process_session(
          ProcessCaptureSource::Single(process_id),
          sample_rate,
          channels,
          pool,
          app.clone(),
          channel_selection,
          dialogue_gating,
          dialogue_vad_engine,
          state.inner().measured_pcm.clone(),
        )?
      }
    } else {
      AudioCapture::start_session(
        &AppAudioBackend,
        &device_id,
        endpoint_key.as_deref(),
        pool,
        app.clone(),
        channel_selection,
        dialogue_gating,
        dialogue_vad_engine,
        state.inner().measured_pcm.clone(),
      )?
    }
    #[cfg(not(target_os = "windows"))]
    AudioCapture::start_session(
      &AppAudioBackend,
      &device_id,
      endpoint_key.as_deref(),
      pool,
      app.clone(),
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
      state.inner().measured_pcm.clone(),
    )?
  };
  {
    let mut source = state
      .inner()
      .source
      .lock()
      .map_err(|_| "state lock poisoned".to_string())?;
    *state
      .live
      .identity
      .lock()
      .map_err(|_| "source identity unavailable")? = continuation_key;
    *source = EngineSource::Live {
      id: stream_id,
      session,
    };
  }
  if is_mix || linux_app {
    let _ = app.emit("sample-rate-changed", 48_000u32);
  } else {
    #[cfg(target_os = "windows")]
    if process_id.is_some() {
      if let Some((sample_rate, _)) = process_format {
        let _ = app.emit("sample-rate-changed", sample_rate);
      }
    } else if let Ok((sr, _ch)) = cpal_backend::device_default_format(&device_id) {
      let _ = app.emit("sample-rate-changed", sr);
    }
    #[cfg(not(target_os = "windows"))]
    if let Ok((sr, _ch)) = cpal_backend::device_default_format(&device_id) {
      let _ = app.emit("sample-rate-changed", sr);
    }
  }
  let _ = app.emit(
    "engine-state-changed",
    EngineStateChanged {
      state: "running".into(),
      stream_id: Some(stream_id),
      phase: None,
      error: None,
      reason: None,
    },
  );
  Ok(())
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
fn validate_mix_sources(
  ids: &[String],
  inputs: &[crate::audio::capture::MixInput],
  output_id: Option<&str>,
) -> Result<(), String> {
  let mut seen = HashSet::new();
  if let Some(id) = output_id {
    if !ids.is_empty() {
      return Err("a mix cannot combine applications with an output".into());
    }
    if !crate::audio::device_id::is_stable_loopback_id(id) {
      return Err("a mix output requires a playback device ID".into());
    }
  }
  if inputs.is_empty() && ids.is_empty() && output_id.is_none() {
    return Err("a mix requires at least one source".into());
  }
  #[cfg(target_os = "linux")]
  use crate::audio::linux_pulse_mix::is_application_id;
  #[cfg(target_os = "macos")]
  use crate::audio::macos_capture_apps::is_application_id;
  #[cfg(target_os = "windows")]
  use crate::audio::windows_capture_apps::is_application_id;
  if ids
    .iter()
    .any(|id| !is_application_id(id) || !seen.insert(id))
  {
    return Err("a mix requires distinct application IDs".into());
  }
  if inputs.len() > 16 {
    return Err("A Mix supports up to 16 input devices.".into());
  }
  for input in inputs {
    if !crate::audio::device_id::is_stable_capture_id(&input.id)
      || !input.has_valid_channels()
      || !seen.insert(&input.id)
    {
      return Err("a mix input requires a capture device ID and a valid channel selection".into());
    }
  }
  Ok(())
}

pub fn parse_spectrum_view(s: &str) -> Result<crate::dsp::SpectrumView, String> {
  use crate::dsp::SpectrumView;
  match s {
    "combined" => Ok(SpectrumView::Combined),
    "lr" => Ok(SpectrumView::Lr),
    "ms" => Ok(SpectrumView::Ms),
    other => Err(format!("unknown spectrum_view: {other}")),
  }
}

/// Frequency-axis smoothing width. Wire values match `SPECTRUM_OCTAVE_SMOOTHING_OPTIONS`
/// in `src/lib/panelControls.js`.
pub fn parse_octave_smoothing(s: &str) -> Result<crate::dsp::OctaveSmoothing, String> {
  use crate::dsp::OctaveSmoothing;
  match s {
    "off" => Ok(OctaveSmoothing::Off),
    "1/12" => Ok(OctaveSmoothing::OneTwelfth),
    "1/6" => Ok(OctaveSmoothing::OneSixth),
    "1/3" => Ok(OctaveSmoothing::OneThird),
    other => Err(format!("unknown octave_smoothing: {other}")),
  }
}

fn expected_spectrum_request_key(
  channel: &SpectrumAnalysisChannel,
  view: &str,
  speed_percent: f64,
  octave_smoothing: &str,
) -> Result<String, String> {
  parse_spectrum_view(view)?;
  let smoothing = parse_octave_smoothing(octave_smoothing)?;
  if !speed_percent.is_finite() || !(0.0..=100.0).contains(&speed_percent) {
    return Err("spectrum speedPercent must be finite and between 0 and 100".to_string());
  }
  let speed = speed_percent.round() as i64;
  // Smoothing belongs in the key: it changes the row, and panels that share a key share one
  // meter — and therefore one smoothing setting, which they would otherwise fight over.
  let sm = smoothing.key_token();
  Ok(match channel {
    SpectrumAnalysisChannel::Pair { x, y } => {
      format!("spectrum:pair:{x}:{y}:{view}:sp{speed}:sm{sm}")
    }
    SpectrumAnalysisChannel::Single { ch } => {
      format!("spectrum:single:{ch}:combined:sp{speed}:sm{sm}")
    }
  })
}

fn expected_stereo_map_request_key(
  pair: &StereoMapAnalysisPair,
  speed_percent: f64,
  octave_smoothing: &str,
) -> Result<String, String> {
  if pair.first > MAX_ANALYSIS_CHANNEL_INDEX || pair.second > MAX_ANALYSIS_CHANNEL_INDEX {
    return Err(format!(
      "stereo map channel indices must be between 0 and {MAX_ANALYSIS_CHANNEL_INDEX}"
    ));
  }
  if pair.first == pair.second {
    return Err("stereo map pair must contain two different channels".to_string());
  }
  if !speed_percent.is_finite() || !(0.0..=100.0).contains(&speed_percent) {
    return Err("stereo map speedPercent must be finite and between 0 and 100".to_string());
  }
  let smoothing = parse_octave_smoothing(octave_smoothing)?;
  let speed = speed_percent.round() as i64;
  Ok(format!(
    "stereoMap:pair:{}:{}:sp{speed}:sm{}",
    pair.first,
    pair.second,
    smoothing.key_token()
  ))
}

fn validate_analysis_request_key(key: &str, label: &str) -> Result<(), String> {
  if key.is_empty() {
    return Err(format!("{label} request key cannot be empty"));
  }
  if key.len() > 128 {
    return Err(format!("{label} request key cannot exceed 128 bytes"));
  }
  Ok(())
}

pub(crate) fn validate_analysis_requests(requests: &AnalysisRequests) -> Result<(), String> {
  for request in &requests.spectrum {
    validate_analysis_request_key(&request.key, "spectrum")?;
    let expected = expected_spectrum_request_key(
      &request.channel,
      &request.view,
      request.speed_percent,
      &request.octave_smoothing,
    )?;
    if request.key != expected {
      return Err(format!(
        "spectrum request key mismatch: expected {expected}, got {}",
        request.key
      ));
    }
  }

  for request in &requests.vectorscope {
    validate_analysis_request_key(&request.key, "vectorscope")?;
    let expected = format!("vectorscope:pair:{}:{}", request.x, request.y);
    if request.key != expected {
      return Err(format!(
        "vectorscope request key mismatch: expected {expected}, got {}",
        request.key
      ));
    }
  }

  let mut stereo_map_keys = HashSet::with_capacity(requests.stereo_map.len());
  for request in &requests.stereo_map {
    validate_analysis_request_key(&request.key, "stereo map")?;
    if !stereo_map_keys.insert(request.key.as_str()) {
      return Err(format!("duplicate stereo map request key: {}", request.key));
    }
    let expected = expected_stereo_map_request_key(
      &request.pair,
      request.speed_percent,
      &request.octave_smoothing,
    )?;
    if request.key != expected {
      return Err(format!(
        "stereo map request key mismatch: expected {expected}, got {}",
        request.key
      ));
    }
  }
  Ok(())
}

/// Store the active per-instance analysis request set requested by the workspace UI.
#[tauri::command]
pub fn set_analysis_requests(
  requests: AnalysisRequests,
  state: State<'_, AppState>,
) -> Result<(), String> {
  let mut g = state
    .inner()
    .live
    .requests
    .lock()
    .map_err(|_| "analysis requests lock poisoned".to_string())?;
  g.desktop(requests)
}

pub(crate) fn apply_dialogue_gating(flag: &std::sync::Arc<std::sync::Mutex<bool>>, enabled: bool) {
  if let Ok(mut g) = flag.lock() {
    *g = enabled;
  }
}

pub(crate) fn apply_dialogue_vad_engine(
  engine: &std::sync::Arc<std::sync::Mutex<VadEngineKind>>,
  key: &str,
) -> Result<(), String> {
  let kind = VadEngineKind::from_key(key).ok_or_else(|| format!("unknown VAD engine: {key}"))?;
  let mut g = engine
    .lock()
    .map_err(|_| "dialogue vad engine lock poisoned".to_string())?;
  *g = kind;
  Ok(())
}

#[tauri::command]
pub fn set_channel_roles(
  roles: Option<Vec<String>>,
  state: State<'_, AppState>,
) -> Result<(), String> {
  let selection = match roles {
    Some(roles) => {
      Some(ChannelSelection::from_roles(roles).ok_or_else(|| "invalid channel roles".to_string())?)
    }
    None => None,
  };
  let mut g = state
    .inner()
    .channel_selection
    .lock()
    .map_err(|_| "channel selection lock poisoned".to_string())?;
  *g = selection;
  Ok(())
}

#[tauri::command]
pub fn set_dialogue_gating(enabled: bool, state: State<'_, AppState>) -> Result<(), String> {
  apply_dialogue_gating(&state.inner().dialogue_gating_enabled, enabled);
  Ok(())
}

#[tauri::command]
pub fn set_dialogue_vad_engine(engine: String, state: State<'_, AppState>) -> Result<(), String> {
  apply_dialogue_vad_engine(&state.inner().dialogue_vad_engine, &engine)
}

fn frame_diagnostics(state: &AppState) -> UiFrameDiagnostics {
  let inflight = state.live.readers.desktop_inflight();
  state
    .ui_frame_diagnostics
    .snapshot(inflight, cpal_backend::MAX_FRAMES_INFLIGHT)
}

#[cfg(not(feature = "dev-identity"))]
#[tauri::command]
pub fn get_ui_frame_diagnostics(state: State<'_, AppState>) -> Result<UiFrameDiagnostics, String> {
  Ok(frame_diagnostics(&state))
}

#[cfg(feature = "dev-identity")]
#[tauri::command]
pub fn get_ui_frame_diagnostics(
  app: AppHandle,
  state: State<'_, AppState>,
) -> Result<impl serde::Serialize, String> {
  #[derive(serde::Serialize)]
  struct Diagnostics {
    #[serde(flatten)]
    frames: UiFrameDiagnostics,
    #[serde(rename = "historyFileBytes")]
    history_file_bytes: Option<u64>,
    #[cfg(windows)]
    memory: crate::dev_memory::Memory,
    #[cfg(windows)]
    #[serde(rename = "historyWrites")]
    history_writes: crate::engine::history_writes::HistoryWrites,
    #[cfg(windows)]
    #[serde(rename = "inputTiming")]
    input_timing: serde_json::Value,
  }
  let session = app.try_state::<crate::engine::live_history::Session>();
  Ok(Diagnostics {
    frames: frame_diagnostics(&state),
    history_file_bytes: session.as_deref().and_then(|history| history.file_bytes()),
    #[cfg(windows)]
    memory: crate::dev_memory::snapshot(session.as_deref()),
    #[cfg(windows)]
    history_writes: crate::engine::history_writes::snapshot(),
    #[cfg(windows)]
    input_timing: crate::audio::input_timing::snapshot(),
  })
}

#[tauri::command]
pub fn audio_stop(
  app: AppHandle,
  continuable: Option<bool>,
  stream_id: u32,
  state: State<'_, AppState>,
) -> Result<Option<crate::state::StoppedLive>, String> {
  let Some(final_boundary) = state.stop_live(stream_id, continuable.unwrap_or(true))? else {
    return Ok(None);
  };
  let _ = app.emit(
    "engine-state-changed",
    EngineStateChanged {
      state: "stopped".into(),
      stream_id: Some(stream_id),
      phase: None,
      error: None,
      reason: None,
    },
  );
  Ok(Some(final_boundary))
}

#[tauri::command]
pub fn file_analysis_reserve_probe(
  probes: State<'_, crate::file_analysis::probe::FileProbes>,
) -> Result<u32, String> {
  probes.reserve()
}

#[tauri::command]
pub fn file_analysis_cancel_probe(
  probe_id: u32,
  probes: State<'_, crate::file_analysis::probe::FileProbes>,
) -> Result<(), String> {
  probes.cancel(probe_id)
}

#[tauri::command]
pub async fn file_analysis_probe(
  app: AppHandle,
  path: String,
  probe_id: u32,
) -> Result<FileAnalysisProbeResult, String> {
  tauri::async_runtime::spawn_blocking(move || {
    app
      .state::<crate::file_analysis::probe::FileProbes>()
      .run(probe_id, std::path::Path::new(&path))
  })
  .await
  .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn file_analysis_start(
  app: AppHandle,
  path: String,
  probe: Option<FileAnalysisProbeResult>,
  run_id: String,
  settings: crate::file_analysis::types::FileAnalysisRunSettings,
  on_frame: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
  state: State<'_, AppState>,
) -> Result<(), String> {
  validate_analysis_requests(&settings.requests)?;
  let config = crate::file_analysis::session::file_config(settings)?;
  let _transition = state.begin_transition()?;
  state.live.invalidate_pending()?;
  state.retire_source(|_| true)?;
  state.ui_frame_diagnostics.reset();
  let session = crate::file_analysis::session::FileAnalysisSession::start(
    path, probe, run_id, config, on_frame, app,
  )?;
  let mut source = state
    .inner()
    .source
    .lock()
    .map_err(|_| "state lock poisoned".to_string())?;
  *source = EngineSource::File(session);
  Ok(())
}

#[tauri::command]
pub fn file_analysis_stop(run_id: String, state: State<'_, AppState>) -> Result<(), String> {
  let _transition = state.begin_transition()?;
  state
    .retire_source(|source| matches!(source, EngineSource::File(file) if file.run_id == run_id))?;
  Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveMeterRules {
  channel_roles: Option<Vec<String>>,
  dialogue_gating: bool,
  dialogue_vad_engine: String,
}

#[tauri::command]
pub fn live_attachment(
  app: AppHandle,
  state: State<'_, AppState>,
  runtime: State<'_, crate::persistence::commands::PersistenceRuntime>,
) -> Result<serde_json::Value, String> {
  let _transition = state.begin_transition()?;
  crate::engine::live_history::clear_paused_live(&app, &state, true)?;
  let boundary = state
    .live
    .control
    .lock()
    .map_err(|_| "Live state unavailable")?
    .inspect();
  let roles = state
    .channel_selection
    .lock()
    .map_err(|_| "channel selection unavailable")?
    .as_ref()
    .map(|v| v.roles.clone());
  let key = state
    .live
    .identity
    .lock()
    .map_err(|_| "source identity unavailable")?
    .clone();
  // The source slot can still own a completed File worker. Only Live
  // owns the paused measurement, its identity and its continuation.
  let continuable = boundary.stream_id.is_none()
    && key.is_some()
    && state
      .live
      .carry
      .lock()
      .map_err(|_| "Live carry unavailable")?
      .is_some();
  // The startup script still contains the launch-time preferences. A stopped
  // Workbench may have selected a different source since the previous Start.
  let measurement_settings = if runtime.is_installed() {
    Some(runtime.with_session_raw(|session| session.live_measurement_settings())?)
  } else {
    None
  };
  let selected = if boundary.stream_id.is_none() && measurement_settings.is_some() {
    runtime.workspace_value(crate::persistence::WorkspaceValue::CaptureDeviceId)?
  } else {
    None
  };
  let history = app
    .try_state::<crate::engine::live_history::Session>()
    .map(|session| session.reload_history())
    .transpose()?;
  Ok(serde_json::json!({
    "history":history,
    "boundary": boundary,
    "channelRoles": roles,
    "continuationKey": key,
    "selectedDeviceId": selected,
    "measurementSettings": measurement_settings,
    "continuable": continuable
  }))
}

#[tauri::command]
pub fn inspect_live_boundary(
  state: State<'_, AppState>,
) -> Result<crate::engine::live_session::Boundary, String> {
  Ok(
    state
      .live
      .control
      .lock()
      .map_err(|_| "Live state unavailable")?
      .inspect(),
  )
}

/// Reset the current Live measurement and optionally apply new measurement rules.
#[tauri::command]
pub async fn clear_audio_history(
  stream_id: u32,
  request_id: u32,
  rules: Option<LiveMeterRules>,
  state: State<'_, AppState>,
) -> Result<crate::engine::live_session::Boundary, String> {
  let kind = match rules {
    Some(rules) => MeterResetKind::Rules {
      channel_selection: rules
        .channel_roles
        .map(|roles| ChannelSelection::from_roles(roles).ok_or("invalid channel roles"))
        .transpose()?,
      dialogue_gating: rules.dialogue_gating,
      dialogue_vad_engine: VadEngineKind::from_key(&rules.dialogue_vad_engine)
        .ok_or_else(|| format!("unknown VAD engine: {}", rules.dialogue_vad_engine))?,
    },
    None => MeterResetKind::History,
  };
  reset_live_meter(stream_id, request_id, kind, &state).await
}

/// Reset only the active Live session's True Peak Max hold.
#[tauri::command]
pub async fn reset_true_peak_max(
  stream_id: u32,
  request_id: u32,
  state: State<'_, AppState>,
) -> Result<crate::engine::live_session::Boundary, String> {
  reset_live_meter(stream_id, request_id, MeterResetKind::TruePeakMax, &state).await
}

/// Reset only the active Live session's Sample Peak Max hold.
#[tauri::command]
pub async fn reset_sample_peak_max(
  stream_id: u32,
  request_id: u32,
  state: State<'_, AppState>,
) -> Result<crate::engine::live_session::Boundary, String> {
  reset_live_meter(stream_id, request_id, MeterResetKind::SamplePeakMax, &state).await
}

async fn reset_live_meter(
  stream_id: u32,
  request_id: u32,
  kind: MeterResetKind,
  state: &AppState,
) -> Result<crate::engine::live_session::Boundary, String> {
  let (completion, mut result) = tauri::async_runtime::channel(1);
  {
    let source = state.source.lock().map_err(|_| "state lock poisoned")?;
    let EngineSource::Live { id, session } = &*source else {
      return Err("There is no active Live measurement to reset".to_string());
    };
    if *id != stream_id {
      return Err("The Live source changed before the reset".to_string());
    }
    session
      .meter_resets()
      .try_send(MeterResetRequest {
        kind,
        request_id,
        completion,
      })
      .map_err(|_| "The Live meter cannot accept a reset right now")?;
  }
  result
    .recv()
    .await
    .ok_or_else(|| "The Live source stopped before the reset".to_string())?
}

/// `running` or `stopped`.
#[tauri::command]
pub fn get_engine_state(state: State<'_, AppState>) -> Result<String, String> {
  let g = state
    .inner()
    .source
    .lock()
    .map_err(|_| "state lock poisoned".to_string())?;
  // Only live capture maps to the "running" engine state the UI reconciles against; file analysis
  // is a separate, self-completing source and reports as stopped here, matching prior behavior.
  Ok(if matches!(&*g, EngineSource::Live { .. }) {
    "running".into()
  } else {
    "stopped".into()
  })
}

#[cfg(test)]
mod tests {
  use super::ChannelSelection;
  use crate::ipc::types::{
    AnalysisRequests, SpectrumAnalysisChannel, SpectrumAnalysisRequest, StereoMapAnalysisPair,
    StereoMapAnalysisRequest, VectorscopeAnalysisRequest,
  };

  #[cfg(target_os = "windows")]
  #[test]
  fn process_capture_format_preserves_verified_layouts_and_falls_back_to_stereo() {
    for channels in [1, 2, 6, 8] {
      assert_eq!(
        super::normalize_process_capture_format(96_000, channels),
        (96_000, channels)
      );
    }
    for channels in [3, 4, 5, 7, 16] {
      assert_eq!(
        super::normalize_process_capture_format(44_100, channels),
        (44_100, 2)
      );
    }
  }

  #[test]
  fn channel_selection_derives_weights_and_a_layout_name() {
    let roles: Vec<String> = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"]
      .iter()
      .map(|s| s.to_string())
      .collect();
    let selection = ChannelSelection::from_roles(roles.clone()).expect("valid roles");
    assert_eq!(selection.layout, "7.1");
    assert_eq!(selection.weights.len(), 8);
    assert_eq!(selection.weights[3], 0.0);

    let mut swapped = roles;
    swapped.swap(4, 6);
    let custom = ChannelSelection::from_roles(swapped).expect("valid roles");
    assert_eq!(custom.layout, "custom");

    assert!(ChannelSelection::from_roles(vec!["Nope".to_string()]).is_none());
    assert!(ChannelSelection::from_roles(Vec::new()).is_none());
    assert!(ChannelSelection::from_roles(vec!["L".to_string(); 65]).is_none());
  }

  #[test]
  fn set_dialogue_gating_updates_shared_flag() {
    let flag = std::sync::Arc::new(std::sync::Mutex::new(false));
    super::apply_dialogue_gating(&flag, true);
    assert!(*flag.lock().unwrap());
    super::apply_dialogue_gating(&flag, false);
    assert!(!*flag.lock().unwrap());
  }

  #[test]
  fn set_dialogue_vad_engine_updates_shared_kind() {
    let engine = std::sync::Arc::new(std::sync::Mutex::new(
      crate::dsp::speech::VadEngineKind::Silero,
    ));
    super::apply_dialogue_vad_engine(&engine, "firered").unwrap();
    assert_eq!(
      *engine.lock().unwrap(),
      crate::dsp::speech::VadEngineKind::FireRed
    );
    super::apply_dialogue_vad_engine(&engine, "silero").unwrap();
    assert_eq!(
      *engine.lock().unwrap(),
      crate::dsp::speech::VadEngineKind::Silero
    );
    assert!(super::apply_dialogue_vad_engine(&engine, "ten").is_err());
    assert!(super::apply_dialogue_vad_engine(&engine, "unknown").is_err());
  }

  #[test]
  fn analysis_requests_validation_accepts_frontend_keys() {
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![
        SpectrumAnalysisRequest {
          key: "spectrum:pair:0:1:lr:sp50:smoff".to_string(),
          channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
          view: "lr".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        },
        SpectrumAnalysisRequest {
          key: "spectrum:single:2:combined:sp25:smoff".to_string(),
          channel: SpectrumAnalysisChannel::Single { ch: 2 },
          view: "combined".to_string(),
          speed_percent: 25.0,
          octave_smoothing: "off".to_string(),
        },
      ],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vectorscope:pair:0:1".to_string(),
        x: 0,
        y: 1,
      }],
      stereo_map: vec![],
    };
    assert!(super::validate_analysis_requests(&requests).is_ok());
  }

  #[test]
  fn analysis_requests_validation_rejects_mismatched_keys() {
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: "spectrum:pair:0:1:combined:sp50:smoff".to_string(),
        channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
        view: "ms".to_string(),
        speed_percent: 50.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vectorscope:pair:1:2".to_string(),
        x: 0,
        y: 1,
      }],
      stereo_map: vec![],
    };
    assert!(super::validate_analysis_requests(&requests).is_err());
  }

  #[test]
  fn analysis_requests_validation_accepts_more_than_four_requests_per_family() {
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: (0..5)
        .map(|idx| SpectrumAnalysisRequest {
          key: format!("spectrum:single:{idx}:combined:sp50:smoff"),
          channel: SpectrumAnalysisChannel::Single { ch: idx as u16 },
          view: "combined".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        })
        .collect(),
      vectorscope: (0..5)
        .map(|idx| VectorscopeAnalysisRequest {
          key: format!("vectorscope:pair:{idx}:{}", idx + 1),
          x: idx as u16,
          y: idx as u16 + 1,
        })
        .collect(),
      stereo_map: (0..5)
        .map(|idx| StereoMapAnalysisRequest {
          key: format!("stereoMap:pair:{idx}:{}:sp25:sm12", idx + 1),
          pair: StereoMapAnalysisPair {
            first: idx as u16,
            second: idx as u16 + 1,
          },
          speed_percent: 25.0,
          octave_smoothing: "1/12".to_string(),
        })
        .collect(),
    };
    assert!(super::validate_analysis_requests(&requests).is_ok());
  }

  #[test]
  fn shared_wire_payload_deserializes_and_validates() {
    // Keep the established Spectrum/Vectorscope fixture as one half of the JS parity guard. The
    // Stereo Map fixture below owns the new family's required wire shape; compose its empty array
    // here so this older fixture remains focused on the two families it records.
    let raw = include_str!(concat!(
      env!("CARGO_MANIFEST_DIR"),
      "/../shared/analysis-request-key-fixtures.json"
    ));
    let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture parses");
    let mut wire_payload = fixture["wirePayload"].clone();
    wire_payload
      .as_object_mut()
      .expect("wire payload object")
      .insert("stereoMap".to_string(), serde_json::Value::Array(vec![]));
    let requests: AnalysisRequests = serde_json::from_value(wire_payload)
      .expect("wire payload must deserialize into AnalysisRequests");
    assert!(
      super::validate_analysis_requests(&requests).is_ok(),
      "wire payload rejected by validator"
    );
  }

  #[test]
  fn analysis_request_keys_match_shared_fixture() {
    // Parity guard against the JS deriver: the Rust validator must accept exactly the request-key
    // strings recorded in the shared fixture. The JS test (src/analysis/analysisRequestKeyFormat.test.js)
    // asserts the same file, so the key grammar cannot drift on one side unnoticed.
    let raw = include_str!(concat!(
      env!("CARGO_MANIFEST_DIR"),
      "/../shared/analysis-request-key-fixtures.json"
    ));
    let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture parses");

    for entry in fixture["spectrum"].as_array().expect("spectrum array") {
      let key = entry["key"].as_str().unwrap().to_string();
      let view = entry["view"].as_str().unwrap().to_string();
      let speed_percent = entry["speedPercent"].as_f64().unwrap();
      let octave_smoothing = entry["octaveSmoothing"].as_str().unwrap().to_string();
      let channel = if entry["type"] == "single" {
        SpectrumAnalysisChannel::Single {
          ch: entry["ch"].as_u64().unwrap() as u16,
        }
      } else {
        SpectrumAnalysisChannel::Pair {
          x: entry["x"].as_u64().unwrap() as u16,
          y: entry["y"].as_u64().unwrap() as u16,
        }
      };
      let requests = AnalysisRequests {
        spatial_frequency: false,
        spectral_waveform: false,
        spectrum: vec![SpectrumAnalysisRequest {
          key,
          channel,
          view,
          speed_percent,
          octave_smoothing,
        }],
        vectorscope: vec![],
        stereo_map: vec![],
      };
      assert!(
        super::validate_analysis_requests(&requests).is_ok(),
        "spectrum fixture entry {entry:?} rejected by validator"
      );
    }

    for entry in fixture["vectorscope"]
      .as_array()
      .expect("vectorscope array")
    {
      let requests = AnalysisRequests {
        spatial_frequency: false,
        spectral_waveform: false,
        spectrum: vec![],
        vectorscope: vec![VectorscopeAnalysisRequest {
          key: entry["key"].as_str().unwrap().to_string(),
          x: entry["x"].as_u64().unwrap() as u16,
          y: entry["y"].as_u64().unwrap() as u16,
        }],
        stereo_map: vec![],
      };
      assert!(
        super::validate_analysis_requests(&requests).is_ok(),
        "vectorscope fixture entry {entry:?} rejected by validator"
      );
    }
  }

  #[test]
  fn stereo_map_request_keys_match_shared_fixture() {
    let raw = include_str!(concat!(
      env!("CARGO_MANIFEST_DIR"),
      "/../shared/stereo-map-request-key-fixtures.json"
    ));
    let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture parses");

    for pair in fixture["pairs"].as_array().expect("pairs array") {
      for speed_percent in fixture["speedPercentValues"]
        .as_array()
        .expect("speed values array")
      {
        for smoothing in fixture["smoothingValues"]
          .as_array()
          .expect("smoothing values array")
        {
          let first = pair["first"].as_u64().unwrap() as u16;
          let second = pair["second"].as_u64().unwrap() as u16;
          let speed_percent = speed_percent.as_f64().unwrap();
          let octave_smoothing = smoothing["value"].as_str().unwrap().to_string();
          let expected = fixture["keyFormat"]
            .as_str()
            .unwrap()
            .replace("<first>", &first.to_string())
            .replace("<second>", &second.to_string())
            .replace("<speedPercent>", &speed_percent.to_string())
            .replace("<smoothingToken>", smoothing["token"].as_str().unwrap());
          let requests = AnalysisRequests {
            spatial_frequency: false,
            spectral_waveform: false,
            spectrum: vec![],
            vectorscope: vec![],
            stereo_map: vec![StereoMapAnalysisRequest {
              key: expected,
              pair: StereoMapAnalysisPair { first, second },
              speed_percent,
              octave_smoothing,
            }],
          };

          assert!(
            super::validate_analysis_requests(&requests).is_ok(),
            "Stereo Map fixture entry pair={pair:?}, speed={speed_percent}, smoothing={smoothing:?} rejected"
          );
        }
      }
    }
  }

  #[test]
  fn stereo_map_wire_payload_deserializes_and_validates() {
    let raw = include_str!(concat!(
      env!("CARGO_MANIFEST_DIR"),
      "/../shared/stereo-map-request-key-fixtures.json"
    ));
    let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture parses");
    let requests: AnalysisRequests = serde_json::from_value(fixture["wirePayload"].clone())
      .expect("wire payload must deserialize into AnalysisRequests");

    assert!(super::validate_analysis_requests(&requests).is_ok());
  }

  #[test]
  fn stereo_map_wire_payload_requires_the_request_array() {
    let raw = include_str!(concat!(
      env!("CARGO_MANIFEST_DIR"),
      "/../shared/stereo-map-request-key-fixtures.json"
    ));
    let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture parses");
    let mut wire_payload = fixture["wirePayload"].clone();
    wire_payload
      .as_object_mut()
      .expect("wire payload object")
      .remove("stereoMap");

    assert!(serde_json::from_value::<AnalysisRequests>(wire_payload).is_err());
  }

  #[test]
  fn analysis_wire_payload_requires_the_spectral_waveform_flag() {
    let raw = include_str!(concat!(
      env!("CARGO_MANIFEST_DIR"),
      "/../shared/stereo-map-request-key-fixtures.json"
    ));
    let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture parses");
    let mut wire_payload = fixture["wirePayload"].clone();
    wire_payload
      .as_object_mut()
      .expect("wire payload object")
      .remove("spectralWaveform");

    assert!(serde_json::from_value::<AnalysisRequests>(wire_payload).is_err());
  }

  #[test]
  fn stereo_map_validation_rejects_duplicate_keys() {
    let request = StereoMapAnalysisRequest {
      key: "stereoMap:pair:0:1:sp25:sm12".to_string(),
      pair: StereoMapAnalysisPair {
        first: 0,
        second: 1,
      },
      speed_percent: 25.0,
      octave_smoothing: "1/12".to_string(),
    };
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![],
      vectorscope: vec![],
      stereo_map: vec![request.clone(), request],
    };

    assert!(super::validate_analysis_requests(&requests).is_err());
  }

  #[test]
  fn stereo_map_validation_rejects_noncanonical_keys() {
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![],
      vectorscope: vec![],
      stereo_map: vec![StereoMapAnalysisRequest {
        key: "stereoMap:pair:0:1:sp25:smoff".to_string(),
        pair: StereoMapAnalysisPair {
          first: 0,
          second: 1,
        },
        speed_percent: 25.0,
        octave_smoothing: "1/12".to_string(),
      }],
    };

    assert!(super::validate_analysis_requests(&requests).is_err());
  }

  #[test]
  fn stereo_map_validation_rejects_invalid_channel_indices() {
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![],
      vectorscope: vec![],
      stereo_map: vec![StereoMapAnalysisRequest {
        key: "stereoMap:pair:0:64:sp25:sm12".to_string(),
        pair: StereoMapAnalysisPair {
          first: 0,
          second: 64,
        },
        speed_percent: 25.0,
        octave_smoothing: "1/12".to_string(),
      }],
    };

    assert!(super::validate_analysis_requests(&requests).is_err());
  }

  #[test]
  fn parse_spectrum_view_maps_strings() {
    use crate::dsp::SpectrumView;
    use crate::ipc::commands::parse_spectrum_view;
    assert_eq!(
      parse_spectrum_view("combined").unwrap(),
      SpectrumView::Combined
    );
    assert_eq!(parse_spectrum_view("lr").unwrap(), SpectrumView::Lr);
    assert_eq!(parse_spectrum_view("ms").unwrap(), SpectrumView::Ms);
    assert!(parse_spectrum_view("bogus").is_err());
  }

  #[cfg(target_os = "windows")]
  #[test]
  fn live_mix_accepts_single_sources_and_rejects_empty_or_invalid_selections() {
    let first = format!("app-{}", "1".repeat(32));
    let second = format!("app-{}", "2".repeat(32));
    assert!(super::validate_mix_sources(&[], &[], None).is_err());
    assert!(super::validate_mix_sources(std::slice::from_ref(&first), &[], None).is_ok());
    assert!(super::validate_mix_sources(&[first.clone(), first.clone()], &[], None).is_err());
    assert!(super::validate_mix_sources(&[first.clone(), "default".into()], &[], None).is_err());
    let mut input = crate::audio::capture::MixInput {
      id: format!("cap-{}", "3".repeat(32)),
      channels: vec![0],
    };
    assert!(super::validate_mix_sources(
      std::slice::from_ref(&first),
      std::slice::from_ref(&input),
      None
    )
    .is_ok());
    assert!(super::validate_mix_sources(&[], std::slice::from_ref(&input), None).is_ok());
    let output = format!("lb-{}", "4".repeat(32));
    assert!(super::validate_mix_sources(&[], &[], Some(&output)).is_ok());
    assert!(super::validate_mix_sources(&[], std::slice::from_ref(&input), Some(&output)).is_ok());
    assert!(super::validate_mix_sources(std::slice::from_ref(&first), &[], Some(&output)).is_err());
    assert!(super::validate_mix_sources(&[], &[], Some(&input.id)).is_err());
    input.channels = vec![0, 2];
    assert!(super::validate_mix_sources(&[], std::slice::from_ref(&input), None).is_ok());
    input.channels.clear();
    assert!(super::validate_mix_sources(&[], std::slice::from_ref(&input), None).is_err());
    input.channels = vec![1, 1];
    assert!(super::validate_mix_sources(
      std::slice::from_ref(&first),
      std::slice::from_ref(&input),
      None
    )
    .is_err());
    assert!(super::validate_mix_sources(&[first, second], &[], None).is_ok());
  }
}

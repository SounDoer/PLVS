//! macOS 14.2+ system audio via Core Audio process tap + private aggregate device (`native/macos/tap_bridge.m`).
//! Physical inputs still use cpal (same `cap-*` ids as Windows).

mod mix_member;
mod pcm_shim;

use std::collections::{HashMap, HashSet};
use std::ffi::{c_char, c_int, c_void, CString};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

use cpal::{traits::DeviceTrait, StreamConfig};
use tauri::AppHandle;

use super::capture::{
  AudioCapture, AudioCaptureSession, MeasuredPcmSubscriptions, MeterResetRequest,
};
use super::cpal_backend::{
  append_input_devices, collect_outputs, create_silence_output_stream, device_id_key,
  device_list_label, emit_capture_failure, pick_output_by_index, pooled_pcm_buffer_capacity,
  resolve_default_output, run_meter_pipeline_bridge_thread, wait_for_first_activity_or_stop,
  wait_for_stop_or_stall, CaptureProgress, CpalBackend, PcmBufferPool, PcmCallbackForwarder,
  PcmDeliveryQueue, CAPTURE_START_TIMEOUT, PCM_QUEUE_CAP,
};
use super::device::DeviceInfo;
use super::device_id;
use super::source_layout::CaptureWorkerError;
use crate::dsp::speech::VadEngineKind;
use crate::ipc::types::FrameSubscribers;

use pcm_shim::PcmBridgeCtx;

#[link(name = "tap_bridge", kind = "static")]
unsafe extern "C" {
  fn macos_output_channel_labels(uid: *const c_char, channels: u32, labels: *mut u32) -> c_int;
  fn macos_default_output_uid(out_uid: *mut c_char, out_cap: usize) -> c_int;
  fn macos_output_stream_count(uid_utf8: *const c_char) -> c_int;
  fn macos_multi_output_first_member_uid(
    uid_utf8: *const c_char,
    out_uid: *mut c_char,
    out_cap: usize,
  ) -> c_int;
  fn macos_application_output(
    processes: *const u32,
    count: usize,
    uid: *mut c_char,
    capacity: usize,
    rate: *mut f64,
  ) -> c_int;
  fn macos_tap_create(
    device_uid_utf8: *const c_char,
    stream_index: isize,
    process_object_ids: *const u32,
    process_object_count: usize,
    pcm_callback: unsafe extern "C" fn(*mut c_void, *const f32, u32, u32, u64),
    pcm_userdata: *mut c_void,
    err_out: *mut c_char,
    err_cap: usize,
  ) -> *mut c_void;
  fn macos_process_is_running_output(process_id: u32) -> bool;
  fn macos_tap_format(opaque: *mut c_void, sample_rate: *mut u32, channels: *mut u32) -> c_int;
  fn macos_tap_destroy(opaque: *mut c_void, out_pcm_userdata: *mut *mut c_void);
}

fn device_uid(device: &cpal::Device) -> Option<String> {
  device.id().ok().map(|id| id.id().to_string())
}

fn uid_for_default_output() -> Result<String, String> {
  let mut buf = vec![0u8; 512];
  let st = unsafe { macos_default_output_uid(buf.as_mut_ptr().cast(), buf.len()) };
  if st != 0 {
    return Err(
      "failed to resolve default output device UID (is an audio output device available?)".into(),
    );
  }
  let n = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
  Ok(String::from_utf8_lossy(&buf[..n]).into_owned())
}

fn output_stream_count(uid: &str) -> Option<u32> {
  let cuid = CString::new(uid).ok()?;
  let count = unsafe { macos_output_stream_count(cuid.as_ptr()) };
  u32::try_from(count).ok()
}

/// The first active member of a multi-output device, or `None` for any other output.
fn multi_output_first_member(uid: &str) -> Option<String> {
  let cuid = CString::new(uid).ok()?;
  let mut buf = vec![0u8; 512];
  let st = unsafe {
    macos_multi_output_first_member_uid(cuid.as_ptr(), buf.as_mut_ptr().cast(), buf.len())
  };
  if st != 1 {
    return None;
  }
  let n = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
  Some(String::from_utf8_lossy(&buf[..n]).into_owned())
}

/// The output PLVS actually taps for `device`. A multi-output device is captured through its first
/// active member: tapping the multi-output device folds that member's channels into a stereo stream
/// and reads low (see `macos_multi_output_first_member_uid`). Inventory, preview and capture all
/// resolve through here so they agree on the channel count and speaker mapping.
pub(crate) fn capture_target(
  device: cpal::Device,
  config: cpal::SupportedStreamConfig,
) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
  let Some(uid) = device_uid(&device) else {
    return Ok((device, config));
  };
  let Some(member) = multi_output_first_member(&uid) else {
    log::debug!("macOS capture target output={uid} is not a multi-output device");
    return Ok((device, config));
  };
  for (_idx, candidate, candidate_config) in collect_outputs()? {
    let candidate_uid = device_uid(&candidate);
    if candidate_uid.as_deref() == Some(member.as_str()) {
      log::info!("macOS multi-output output={uid} captures its first member={member}");
      return Ok((candidate, candidate_config));
    }
  }
  Err(format!(
    "The first device of this Multi-Output Device ({member}) is not available. Reconnect it or select another output."
  ))
}

pub(crate) fn device_layout(
  device: &cpal::Device,
  channels: u16,
  output: bool,
) -> Option<super::source_layout::NativeLayout> {
  if !output {
    return None;
  }
  let uid = device_uid(device)?;
  layout_for_uid(&uid, channels)
}

fn layout_for_uid(uid: &str, channels: u16) -> Option<super::source_layout::NativeLayout> {
  let uid = CString::new(uid).ok()?;
  let mut labels = vec![u32::MAX; usize::from(channels)];
  let status =
    unsafe { macos_output_channel_labels(uid.as_ptr(), u32::from(channels), labels.as_mut_ptr()) };
  (status >= 0).then(|| super::source_layout::apple_layout(&labels, status == 0))
}

#[derive(Clone, PartialEq)]
pub(super) struct ApplicationTap {
  uid: Option<String>,
  channels: u16,
  rate: Option<u32>,
  layout: super::source_layout::NativeLayout,
  pub(super) plan: super::source_layout::MonitoringPlan,
}

impl ApplicationTap {
  pub(super) fn signature(&self) -> String {
    let endpoint = self.uid.as_deref().map(device_id::endpoint_key);
    format!(
      "{endpoint:?}|{:?}|{}|{}",
      self.rate,
      self.channels,
      self.plan.signature()
    )
  }

  // The unbound stereo tap follows a restarting stereo render client. A device-bound
  // tap is needed for native multichannel samples or a nonstandard physical mapping.
  fn device_binding(&self) -> Option<&str> {
    if self.channels == 2
      && self.plan.indices == [0, 1]
      && self
        .plan
        .roles
        .as_ref()
        .is_some_and(|roles| roles == &["L", "R"])
    {
      None
    } else {
      self.uid.as_deref()
    }
  }

  fn observe(processes: &[u32]) -> Option<Self> {
    let mut buffer = [0u8; 1024];
    let mut rate = 0.0;
    let channels = unsafe {
      macos_application_output(
        processes.as_ptr(),
        processes.len(),
        buffer.as_mut_ptr().cast(),
        buffer.len(),
        &mut rate,
      )
    };
    if channels == 0 {
      return None;
    }
    Some(Self::mapped(channels, &buffer, rate).unwrap_or_else(Self::stereo))
  }

  fn mapped(channels: c_int, buffer: &[u8], rate: f64) -> Option<Self> {
    let channels = u16::try_from(channels).ok()?;
    let uid = std::ffi::CStr::from_bytes_until_nul(buffer)
      .ok()?
      .to_str()
      .ok()?;
    let layout = layout_for_uid(uid, channels)?;
    let plan =
      super::source_layout::MonitoringPlan::require_system_scope(channels, Some(layout.clone()))
        .ok()?;
    if !super::capture::valid_mix_roles(plan.roles.as_deref()?)
      || !(1.0..=f64::from(u32::MAX)).contains(&rate)
    {
      return None;
    }
    Some(Self {
      uid: Some(uid.into()),
      channels,
      rate: Some(rate as u32),
      layout,
      plan,
    })
  }

  fn stereo() -> Self {
    let layout = super::source_layout::apple_layout(&[1, 2], true);
    Self {
      uid: None,
      channels: 2,
      rate: None,
      plan: super::source_layout::MonitoringPlan::new(2, Some(layout.clone())),
      layout,
    }
  }
}

// A helper can exit while the same application is idle. Key by application identity.
static APPLICATION_TAPS: std::sync::LazyLock<std::sync::Mutex<HashMap<String, ApplicationTap>>> =
  std::sync::LazyLock::new(Default::default);

pub(super) fn retain_application_taps(live_apps: &HashSet<&str>) {
  APPLICATION_TAPS
    .lock()
    .unwrap_or_else(|e| e.into_inner())
    .retain(|id, _| live_apps.contains(id.as_str()));
}

pub(super) fn application_tap(id: &str, processes: &[u32]) -> ApplicationTap {
  known_application_tap(id, processes).unwrap_or_else(ApplicationTap::stereo)
}

pub(super) fn known_application_tap(id: &str, processes: &[u32]) -> Option<ApplicationTap> {
  let observed = ApplicationTap::observe(processes);
  let mut previous = APPLICATION_TAPS.lock().unwrap_or_else(|e| e.into_inner());
  resolve_application_tap(&mut previous, id, observed)
}

fn resolve_application_tap(
  previous: &mut HashMap<String, ApplicationTap>,
  id: &str,
  observed: Option<ApplicationTap>,
) -> Option<ApplicationTap> {
  if let Some(tap) = observed {
    if previous.get(id) != Some(&tap) {
      previous.insert(id.to_owned(), tap.clone());
    }
    Some(tap)
  } else {
    previous.get(id).cloned()
  }
}

/// Loopback rows only (same ordering and `lb-*` ids as [`super::cpal_backend::build_device_list`] on Windows).
fn list_loopback_rows_macos() -> Result<Vec<DeviceInfo>, String> {
  let mut out = Vec::new();
  let mut used_lb = HashSet::new();
  for (_idx, device, cfg) in collect_outputs()? {
    let key = device_id_key(&device)?;
    let label = device_list_label(&device)?;
    let core_uid = device_uid(&device);
    let id = device_id::alloc_loopback_id(&key, &mut used_lb);
    // A multi-output row keeps its own identity and label but reports what capture measures.
    let Ok((target, cfg)) = capture_target(device, cfg) else {
      continue;
    };
    let target_uid = device_uid(&target);
    let endpoint_key = target_uid.as_deref().map(device_id::endpoint_key);
    let native = target_uid
      .as_deref()
      .and_then(|uid| layout_for_uid(uid, cfg.channels()));
    let plan = super::source_layout::plan_device_layout(cfg.channels(), true, native.clone());
    // Name the captured member in the signature, so a change of first member restarts capture
    // even when both members map the same speakers.
    let signature = if target_uid == core_uid {
      plan.signature()
    } else {
      format!(
        "{}|{}",
        endpoint_key.as_deref().unwrap_or_default(),
        plan.signature()
      )
    };
    let mix_roles = target_uid
      .as_deref()
      .filter(|uid| output_stream_count(uid) == Some(1))
      .and_then(|_| {
        super::source_layout::MonitoringPlan::require_system_scope(cfg.channels(), native).ok()
      })
      .and_then(|plan| plan.roles)
      .filter(|roles| super::capture::valid_mix_roles(roles));
    out.push(DeviceInfo {
      id,
      endpoint_key,
      label,
      is_system_output_monitor: true,
      is_loopback: true,
      default_sample_rate: cfg.sample_rate(),
      channels: plan.channels(),
      mix_stereo_output: false,
      mix_output_roles: mix_roles.clone(),
      reference_roles: mix_roles,
      monitor_signature: Some(signature),
      core_audio_output_uid: core_uid,
    });
  }
  Ok(out)
}

pub fn list_devices() -> Result<Vec<DeviceInfo>, String> {
  let mut out = list_loopback_rows_macos()?;
  append_input_devices(&mut out)?;
  Ok(out)
}

struct ResolvedTapOutput {
  uid: String,
  device: cpal::Device,
  config: cpal::SupportedStreamConfig,
}

fn resolved_tap_output(
  device: cpal::Device,
  config: cpal::SupportedStreamConfig,
) -> Result<ResolvedTapOutput, String> {
  let (device, config) = capture_target(device, config)?;
  let uid = device_uid(&device).ok_or("The selected output has no Core Audio device UID.")?;
  Ok(ResolvedTapOutput {
    uid,
    device,
    config,
  })
}

fn resolve_tap_output(device_id: &str) -> Result<ResolvedTapOutput, String> {
  if device_id.is_empty() || device_id == "default" {
    let uid = uid_for_default_output()?;
    let (device, config) = resolve_default_output()?;
    if multi_output_first_member(&uid).is_some() {
      return resolved_tap_output(device, config);
    }
    return Ok(ResolvedTapOutput {
      uid,
      device,
      config,
    });
  }
  if let Some(n) = device_id::parse_legacy_output_index(device_id) {
    let (device, config) = pick_output_by_index(n)?;
    return resolved_tap_output(device, config);
  }
  if device_id::is_stable_loopback_id(device_id) {
    let mut used_ids = HashSet::new();
    for (_idx, device, config) in collect_outputs()? {
      let key = device_id_key(&device)?;
      if device_id::alloc_loopback_id(&key, &mut used_ids) == device_id {
        return resolved_tap_output(device, config);
      }
    }
    // Legacy v1 ids (included channel count + sample rate); still resolve to the same Core Audio UID.
    let mut used_legacy = HashSet::new();
    for (_idx, device, config) in collect_outputs()? {
      let key = device_id_key(&device)?;
      let legacy_id = device_id::legacy_alloc_loopback_id(
        &key,
        config.channels(),
        config.sample_rate(),
        &mut used_legacy,
      );
      if legacy_id == device_id {
        return resolved_tap_output(device, config);
      }
    }
    return Err(format!("unknown loopback device id: {device_id}"));
  }
  Err(format!("not a loopback device id: {device_id}"))
}

struct MacosTapWorkerArgs {
  progress: Arc<CaptureProgress>,
  source_id: String,
  endpoint_key: Option<String>,
  process_object_ids: Vec<u32>,
  frame_subscribers: FrameSubscribers,
  app: AppHandle,
  stop_rx: std::sync::mpsc::Receiver<()>,
  meter_resets: tauri::async_runtime::Receiver<MeterResetRequest>,
  channel_selection: Arc<std::sync::Mutex<Option<crate::dsp::channel_layouts::ChannelSelection>>>,
  dialogue_gating: Arc<std::sync::Mutex<bool>>,
  dialogue_vad_engine: Arc<std::sync::Mutex<VadEngineKind>>,
  measured_pcm: Arc<MeasuredPcmSubscriptions>,
  dropped_chunks: Arc<AtomicU64>,
}

fn run_macos_tap_worker(args: MacosTapWorkerArgs) -> Result<(), CaptureWorkerError> {
  let MacosTapWorkerArgs {
    progress,
    source_id,
    endpoint_key,
    process_object_ids,
    frame_subscribers,
    app,
    stop_rx,
    meter_resets,
    channel_selection,
    dialogue_gating,
    dialogue_vad_engine,
    measured_pcm,
    dropped_chunks,
  } = args;

  let output = if process_object_ids.is_empty() {
    Some(resolve_tap_output(&source_id)?)
  } else {
    None
  };
  let (uid, channels, native_layout, pool_rate) = if let Some(output) = &output {
    if endpoint_key
      .as_deref()
      .is_some_and(|key| key != device_id::endpoint_key(&output.uid))
    {
      return Err("The selected audio source changed. Select Start to retry. If that fails, reselect it in Source.".to_string().into());
    }
    if output_stream_count(&output.uid).is_some_and(|streams| streams > 1) {
      return Err(CaptureWorkerError::SystemSpeakerLayout(
        "This output combines several devices (an aggregate device), which PLVS cannot measure yet. Select one of the devices it combines.".into(),
      ));
    }
    let channels = output.config.channels();
    let layout = layout_for_uid(&output.uid, channels);
    super::source_layout::MonitoringPlan::require_system_scope(channels, layout.clone())
      .map_err(CaptureWorkerError::SystemSpeakerLayout)?;
    (
      Some(output.uid.clone()),
      channels,
      layout,
      output.config.sample_rate(),
    )
  } else {
    let target = application_tap(&source_id, &process_object_ids);
    (
      target.device_binding().map(str::to_owned),
      target.channels,
      Some(target.layout),
      target.rate.unwrap_or(192_000),
    )
  };
  let uid_c = uid
    .map(CString::new)
    .transpose()
    .map_err(|_| "device UID contains NUL".to_string())?;
  let pcm_pool = PcmBufferPool::new(
    PCM_QUEUE_CAP + 1,
    pooled_pcm_buffer_capacity(pool_rate, channels),
  );
  let bridge_pool = pcm_pool.clone();
  let delivery = PcmDeliveryQueue::new(PCM_QUEUE_CAP);
  let consumer_delivery = delivery.clone();
  let dropped_for_thread = dropped_chunks.clone();
  let forwarder = PcmCallbackForwarder::new(delivery.producer(), pcm_pool, dropped_chunks);
  let activity = forwarder.activity();
  let ctx = Box::new(PcmBridgeCtx {
    forwarder,
    channels,
  });
  let ctx_ptr = Box::into_raw(ctx);
  let mut err = vec![0u8; 512];
  let tap = unsafe {
    let process_object_ids_ptr = if process_object_ids.is_empty() {
      std::ptr::null()
    } else {
      process_object_ids.as_ptr()
    };
    macos_tap_create(
      uid_c.as_ref().map_or(std::ptr::null(), |uid| uid.as_ptr()),
      0isize,
      process_object_ids_ptr,
      process_object_ids.len(),
      pcm_shim::pcm_bridge,
      ctx_ptr.cast(),
      err.as_mut_ptr().cast(),
      err.len(),
    )
  };
  if tap.is_null() {
    unsafe {
      drop(Box::from_raw(ctx_ptr));
    }
    delivery.stop_producer();
    let msg = err
      .iter()
      .position(|&b| b == 0)
      .map(|n| String::from_utf8_lossy(&err[..n]).into_owned())
      .filter(|s| !s.is_empty())
      .unwrap_or_else(|| "macos_tap_create failed".into());
    return Err(msg.into());
  }

  let mut sample_rate = 0;
  let mut actual_channels = 0;
  if unsafe { macos_tap_format(tap, &mut sample_rate, &mut actual_channels) } != 0
    || actual_channels != u32::from(channels)
  {
    unsafe {
      macos_tap_destroy(tap, std::ptr::null_mut());
      drop(Box::from_raw(ctx_ptr));
    }
    return Err(
      "Core Audio tap format does not match the capture layout."
        .to_string()
        .into(),
    );
  }
  let bridge = std::thread::spawn(move || {
    run_meter_pipeline_bridge_thread(
      consumer_delivery,
      sample_rate,
      channels,
      frame_subscribers,
      app,
      meter_resets,
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
      measured_pcm,
      true,
      dropped_for_thread,
      bridge_pool,
      native_layout,
      progress,
    );
  });

  // A Core Audio tap started while its output device is completely idle does not receive an IOProc
  // callback until some render client wakes that device. Prime a global tap with a temporary zero
  // output stream on the same device, then release it as soon as the first tap callback proves that
  // the aggregate is clocked. The ordinary 5 s stall watch remains active after startup.
  let stall = AtomicU8::new(0);
  let outcome = if let Some(output) = output {
    let stream_config = StreamConfig {
      channels,
      sample_rate: output.config.sample_rate(),
      buffer_size: cpal::BufferSize::Default,
    };
    match create_silence_output_stream(&output.device, &stream_config, Arc::new(AtomicU8::new(0))) {
      Some(primer) => {
        let startup =
          wait_for_first_activity_or_stop(&stop_rx, activity.as_ref(), CAPTURE_START_TIMEOUT);
        drop(primer);
        match startup {
          Ok(true) => wait_for_stop_or_stall(&stop_rx, Some(activity.as_ref()), &stall),
          Ok(false) => Ok(()),
          Err(error) => Err(error),
        }
      }
      None => Err("Capture did not start: failed to wake the audio output device.".into()),
    }
  } else {
    // A process-specific tap may legitimately stop invoking the IOProc while its target is paused.
    wait_for_stop_or_stall(&stop_rx, None, &AtomicU8::new(0))
  };

  let mut userdata_out: *mut c_void = std::ptr::null_mut();
  unsafe {
    macos_tap_destroy(tap, &mut userdata_out);
    if !userdata_out.is_null() {
      drop(Box::from_raw(userdata_out.cast::<PcmBridgeCtx>()));
    }
  }
  delivery.stop_producer();
  let _ = bridge.join();
  outcome.map_err(|error| {
    use super::cpal_backend::{STREAM_ERROR_CALLBACK_STALLED, STREAM_ERROR_WAKE_STALLED};
    use crate::ipc::types::CaptureFailureReason;
    match stall.load(Ordering::Relaxed) {
      STREAM_ERROR_CALLBACK_STALLED => {
        CaptureWorkerError::Backend(CaptureFailureReason::CallbackStalled, error)
      }
      // Core Audio did not resume the tap after a wake: restart like an interrupted service.
      STREAM_ERROR_WAKE_STALLED => {
        CaptureWorkerError::Backend(CaptureFailureReason::AudioServiceInterrupted, error)
      }
      _ => CaptureWorkerError::from(error),
    }
  })
}

pub(crate) struct MacosTapCaptureSession {
  stop_tx: std::sync::mpsc::Sender<()>,
  join: Option<JoinHandle<Result<(), CaptureWorkerError>>>,
  meter_resets: tauri::async_runtime::Sender<MeterResetRequest>,
}

impl Drop for MacosTapCaptureSession {
  fn drop(&mut self) {
    let _ = self.stop_tx.send(());
    if let Some(j) = self.join.take() {
      let _ = j.join();
    }
  }
}

impl AudioCaptureSession for MacosTapCaptureSession {
  fn meter_resets(&self) -> &tauri::async_runtime::Sender<MeterResetRequest> {
    &self.meter_resets
  }
}

impl MacosTapCaptureSession {
  #[allow(clippy::too_many_arguments)]
  fn start(
    source_id: &str,
    endpoint_key: Option<&str>,
    process_object_ids: Vec<u32>,
    frame_subscribers: FrameSubscribers,
    app: AppHandle,
    channel_selection: Arc<std::sync::Mutex<Option<crate::dsp::channel_layouts::ChannelSelection>>>,
    dialogue_gating: Arc<std::sync::Mutex<bool>>,
    dialogue_vad_engine: Arc<std::sync::Mutex<VadEngineKind>>,
    measured_pcm: Arc<MeasuredPcmSubscriptions>,
  ) -> Result<Self, String> {
    let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
    let (meter_resets, reset_requests) = tauri::async_runtime::channel(1);
    let dropped_chunks = Arc::new(AtomicU64::new(0));
    let source_id = source_id.to_owned();
    let endpoint_key = endpoint_key.map(str::to_string);
    let failure_app = app.clone();
    let progress = CaptureProgress::new(&frame_subscribers);
    let join = std::thread::Builder::new()
      .name("capture".into())
      .spawn(move || {
        let result = run_macos_tap_worker(MacosTapWorkerArgs {
          progress: progress.clone(),
          source_id,
          endpoint_key,
          process_object_ids,
          frame_subscribers,
          app,
          stop_rx,
          meter_resets: reset_requests,
          channel_selection,
          dialogue_gating,
          dialogue_vad_engine,
          measured_pcm,
          dropped_chunks,
        });
        if let Err(error) = &result {
          emit_capture_failure(&failure_app, &progress, error.message(), error.reason());
        }
        result
      })
      .map_err(|e| e.to_string())?;
    Ok(MacosTapCaptureSession {
      stop_tx,
      join: Some(join),
      meter_resets,
    })
  }
}

fn is_macos_loopback_selection(device_id: &str) -> bool {
  device_id.is_empty()
    || device_id == "default"
    || device_id::is_stable_loopback_id(device_id)
    || device_id::parse_legacy_output_index(device_id).is_some()
}

#[allow(clippy::too_many_arguments)]
pub fn start_session(
  device_id: &str,
  endpoint_key: Option<&str>,
  frame_subscribers: FrameSubscribers,
  app: AppHandle,
  channel_selection: Arc<std::sync::Mutex<Option<crate::dsp::channel_layouts::ChannelSelection>>>,
  dialogue_gating: Arc<std::sync::Mutex<bool>>,
  dialogue_vad_engine: Arc<std::sync::Mutex<VadEngineKind>>,
  measured_pcm: Arc<MeasuredPcmSubscriptions>,
) -> Result<Box<dyn AudioCaptureSession>, String> {
  if is_macos_loopback_selection(device_id) {
    Ok(Box::new(MacosTapCaptureSession::start(
      device_id,
      endpoint_key,
      Vec::new(),
      frame_subscribers,
      app,
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
      measured_pcm,
    )?))
  } else {
    CpalBackend.start_session(
      device_id,
      endpoint_key,
      frame_subscribers,
      app,
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
      measured_pcm,
    )
  }
}

#[allow(clippy::too_many_arguments)]
pub fn start_application_session(
  application_id: &str,
  frame_subscribers: FrameSubscribers,
  app: AppHandle,
  channel_selection: Arc<std::sync::Mutex<Option<crate::dsp::channel_layouts::ChannelSelection>>>,
  dialogue_gating: Arc<std::sync::Mutex<bool>>,
  dialogue_vad_engine: Arc<std::sync::Mutex<VadEngineKind>>,
  measured_pcm: Arc<MeasuredPcmSubscriptions>,
) -> Result<Box<dyn AudioCaptureSession>, String> {
  let processes = super::macos_capture_apps::process_objects(application_id)?;
  Ok(Box::new(MacosTapCaptureSession::start(
    application_id,
    None,
    processes,
    frame_subscribers,
    app,
    channel_selection,
    dialogue_gating,
    dialogue_vad_engine,
    measured_pcm,
  )?))
}

pub(crate) fn start_mix(
  sources: super::live_mix::MixSources,
  frame_subscribers: FrameSubscribers,
  app: AppHandle,
  dialogue_gating: Arc<std::sync::Mutex<bool>>,
  dialogue_vad_engine: Arc<std::sync::Mutex<VadEngineKind>>,
  measured_pcm: Arc<MeasuredPcmSubscriptions>,
) -> Result<Box<dyn AudioCaptureSession>, String> {
  super::live_mix::start(
    sources,
    mix_member::capture,
    frame_subscribers,
    app,
    dialogue_gating,
    dialogue_vad_engine,
    measured_pcm,
  )
}

#[cfg(test)]
mod application_tap_tests {
  use super::*;

  #[test]
  fn idle_processes_keep_their_last_mapping_until_a_render_device_is_observed() {
    let mut cache = HashMap::new();
    let mut mapped = ApplicationTap::stereo();
    mapped.uid = Some("test-output".into());
    mapped.channels = 8;
    mapped.layout = super::super::source_layout::apple_layout(&[1, 2, 3, 4, 5, 6, 33, 34], true);
    mapped.plan = super::super::source_layout::MonitoringPlan::new(8, Some(mapped.layout.clone()));
    let wide = resolve_application_tap(&mut cache, "first", Some(mapped))
      .unwrap()
      .signature();
    assert_eq!(
      resolve_application_tap(&mut cache, "first", None)
        .unwrap()
        .signature(),
      wide
    );
    assert!(resolve_application_tap(&mut cache, "second", None).is_none());
    resolve_application_tap(&mut cache, "first", Some(ApplicationTap::stereo()));
    assert_eq!(
      resolve_application_tap(&mut cache, "first", None)
        .unwrap()
        .channels,
      2
    );
  }
}

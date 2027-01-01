//! Device enumeration, labelling, and id resolution for cpal capture backends.
//! Kept separate from the capture I/O loop in `cpal_backend`.

use std::collections::HashSet;

#[cfg(target_os = "linux")]
pub(crate) use super::linux_devices::{
  collect_inputs, collect_outputs, pick_input_by_index, pick_output_by_index,
  resolve_default_output,
};
use crate::audio::device::DeviceInfo;
use crate::audio::device_id;
use cpal::traits::DeviceTrait;
#[cfg(not(target_os = "linux"))]
use cpal::traits::HostTrait;

pub(crate) fn is_name_heuristic_loopback(name: &str) -> bool {
  let n = name.to_lowercase();
  n.contains("loopback")
    || n.contains("stereo mix")
    || n.contains("what u hear")
    || n.contains("立体声混音")
}

/// Name of the private aggregate device PLVS creates for a macOS process tap
/// (`native/macos/tap_bridge.m`). A private aggregate stays visible to the process that created it,
/// so PLVS would otherwise list its own capture plumbing as a selectable source.
#[cfg(target_os = "macos")]
const MACOS_TAP_AGGREGATE_NAME: &str = "PLVSTapAggregate";

/// Whether an enumerated device is PLVS's own capture plumbing rather than a user source.
#[cfg(not(target_os = "linux"))]
pub(crate) fn is_internal_capture_device(name: &str) -> bool {
  #[cfg(target_os = "macos")]
  {
    name.trim() == MACOS_TAP_AGGREGATE_NAME
  }
  #[cfg(not(target_os = "macos"))]
  {
    let _ = name;
    false
  }
}

#[cfg(not(target_os = "linux"))]
fn is_internal_device(device: &cpal::Device) -> bool {
  device_id_key(device)
    .map(|name| is_internal_capture_device(&name))
    .unwrap_or(false)
}

/// Check if a device id refers to a loopback capture (system output monitor).
/// Loopback devices need a silence stream on Windows to keep the audio engine active.
#[cfg(target_os = "windows")]
pub(crate) fn is_loopback_capture(device_id: &str) -> bool {
  device_id.is_empty()
    || device_id == "default"
    || device_id::is_stable_loopback_id(device_id)
    || device_id::parse_legacy_output_index(device_id).is_some()
}

/// Short name from cpal / WASAPI (`DeviceDesc` on Windows). Used for **stable device ids**
/// (`lb-*` / `cap-*`) so ids do not change when we only enrich the UI label.
#[cfg(not(target_os = "linux"))]
pub(crate) fn device_id_key(device: &cpal::Device) -> Result<String, String> {
  Ok(
    device
      .description()
      .map_err(|e| e.to_string())?
      .name()
      .trim()
      .to_string(),
  )
}

/// User-facing list label: on Windows, cpal often puts the generic endpoint name in `name()` and
/// the hardware / driver product string in `extended()`.
pub(crate) fn device_list_label(device: &cpal::Device) -> Result<String, String> {
  let d = device.description().map_err(|e| e.to_string())?;
  let primary = d.name().trim();
  let parts: Vec<&str> = d
    .extended()
    .map(|s| s.trim())
    .filter(|s| !s.is_empty())
    .collect();
  if parts.is_empty() {
    return Ok(primary.to_string());
  }
  let detail = parts.join(" · ");
  if detail == primary {
    return Ok(primary.to_string());
  }
  Ok(format!("{detail} — {primary}"))
}

#[cfg(target_os = "linux")]
pub(crate) fn device_id_key(device: &cpal::Device) -> Result<String, String> {
  device
    .id()
    .map(|id| id.to_string())
    .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn collect_outputs(
) -> Result<Vec<(usize, cpal::Device, cpal::SupportedStreamConfig)>, String> {
  let host = cpal::default_host();
  let mut rows = Vec::new();
  for (idx, device) in host
    .output_devices()
    .map_err(|e| e.to_string())?
    .enumerate()
  {
    if is_internal_device(&device) {
      continue;
    }
    if let Ok(cfg) = device.default_output_config() {
      rows.push((idx, device, cfg));
    }
  }
  rows.sort_by(|a, b| {
    let na = device_list_label(&a.1).unwrap_or_default();
    let nb = device_list_label(&b.1).unwrap_or_default();
    na.to_lowercase().cmp(&nb.to_lowercase())
  });
  Ok(rows)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn collect_inputs(
) -> Result<Vec<(usize, cpal::Device, cpal::SupportedStreamConfig)>, String> {
  let host = cpal::default_host();
  let mut rows = Vec::new();
  for (idx, device) in host.input_devices().map_err(|e| e.to_string())?.enumerate() {
    if is_internal_device(&device) {
      continue;
    }
    if let Ok(cfg) = device.default_input_config() {
      rows.push((idx, device, cfg));
    }
  }
  rows.sort_by(|a, b| {
    let na = device_list_label(&a.1).unwrap_or_default();
    let nb = device_list_label(&b.1).unwrap_or_default();
    na.to_lowercase().cmp(&nb.to_lowercase())
  });
  Ok(rows)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn pick_output_by_index(
  target: usize,
) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
  let host = cpal::default_host();
  for (idx, device) in host
    .output_devices()
    .map_err(|e| e.to_string())?
    .enumerate()
  {
    if idx != target {
      continue;
    }
    let cfg = device
      .default_output_config()
      .map_err(|e| format!("{e} (output index {target})"))?;
    return Ok((device, cfg));
  }
  Err(format!("Output device index not found: {target}"))
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn pick_input_by_index(
  target: usize,
) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
  let host = cpal::default_host();
  for (idx, device) in host.input_devices().map_err(|e| e.to_string())?.enumerate() {
    if idx != target {
      continue;
    }
    let cfg = device
      .default_input_config()
      .map_err(|e| format!("{e} (input index {target})"))?;
    return Ok((device, cfg));
  }
  Err(format!("Input device index not found: {target}"))
}

/// Selectable sources: system **outputs** (loopback) first, then **inputs**.
pub(crate) fn build_device_list() -> Result<Vec<DeviceInfo>, String> {
  let mut out = Vec::new();
  let mut used_lb = HashSet::new();

  for (_idx, device, cfg) in collect_outputs()? {
    let key = device_id_key(&device)?;
    let label = device_list_label(&device)?;
    let id = device_id::alloc_loopback_id(&key, &mut used_lb);
    #[cfg(target_os = "windows")]
    let (plan, mix_stereo_output, mix_output_roles, reference_roles) = {
      let observed = super::windows_layout::read_output(&device, cfg.channels());
      let mix_stereo_output = observed.as_ref().is_some_and(|value| value.stereo);
      let mix_output_roles = observed
        .as_ref()
        .and_then(|value| value.monitor_plan(cfg.channels()).ok()?.roles)
        .filter(|roles| super::capture::valid_mix_roles(roles));
      let reference_roles = observed
        .as_ref()
        .and_then(|value| value.reference_roles.clone());
      let plan = super::source_layout::plan_device_layout(
        cfg.channels(),
        true,
        observed.map(|value| value.into_layout()),
      );
      (plan, mix_stereo_output, mix_output_roles, reference_roles)
    };
    #[cfg(target_os = "linux")]
    let (plan, mix_stereo_output, mix_output_roles, reference_roles) = {
      let native = super::linux_layout::device_layout(&device, cfg.channels(), true);
      let mix_roles =
        super::source_layout::MonitoringPlan::require_system_scope(cfg.channels(), native.clone())
          .ok()
          .and_then(|plan| plan.roles)
          .filter(|roles| super::capture::valid_mix_roles(roles));
      let plan = super::source_layout::plan_device_layout(cfg.channels(), true, native);
      (plan, false, mix_roles.clone(), mix_roles)
    };
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let (plan, mix_stereo_output, mix_output_roles, reference_roles) = (
      super::source_layout::device_plan(&device, cfg.channels(), true),
      false,
      None,
      None,
    );
    out.push(DeviceInfo {
      id,
      endpoint_key: native_endpoint_key(&device),
      label,
      is_system_output_monitor: true,
      is_loopback: true,
      default_sample_rate: cfg.sample_rate(),
      channels: plan.channels(),
      mix_stereo_output,
      mix_output_roles,
      reference_roles,
      monitor_signature: Some(plan.signature()),
      core_audio_output_uid: None,
    });
  }

  append_input_devices(&mut out)?;
  Ok(out)
}

/// Append microphone / line-in / virtual input rows using `cap-*` ids.
pub(crate) fn append_input_devices(out: &mut Vec<DeviceInfo>) -> Result<(), String> {
  let mut used_cap = HashSet::new();
  for (_idx, device, cfg) in collect_inputs()? {
    let key = device_id_key(&device)?;
    let label = device_list_label(&device)?;
    let is_loopback = is_name_heuristic_loopback(&key) || is_name_heuristic_loopback(&label);
    let id = device_id::alloc_capture_id(&key, &mut used_cap);
    out.push(DeviceInfo {
      id,
      endpoint_key: native_endpoint_key(&device),
      label,
      is_system_output_monitor: false,
      is_loopback,
      default_sample_rate: cfg.sample_rate(),
      channels: cfg.channels(),
      mix_stereo_output: false,
      mix_output_roles: None,
      reference_roles: None,
      monitor_signature: None,
      core_audio_output_uid: None,
    });
  }
  Ok(())
}

#[cfg(not(windows))]
pub(crate) fn endpoint_id(device: &cpal::Device) -> Result<cpal::DeviceId, String> {
  device.id().map_err(|error| error.to_string())
}

// CPAL 0.18.2's WASAPI Device::id leaves the GetId allocation behind on every
// device-watch pass. Use CPAL's own endpoint (including default resolution)
// until its implementation frees the string on both conversion paths.
#[cfg(windows)]
pub(crate) fn endpoint_id(device: &cpal::Device) -> Result<cpal::DeviceId, String> {
  use windows::Win32::System::Com::CoTaskMemFree;

  let cpal::platform::DeviceInner::Wasapi(wasapi) = device.as_inner();
  let endpoint = wasapi.immdevice().ok_or("Default device not found")?;
  // SAFETY: GetId returns a caller-owned, null-terminated UTF-16 string.
  // Copy it before freeing it, and only then propagate a decoding error.
  let id = unsafe {
    let raw = endpoint.GetId().map_err(|error| error.to_string())?;
    let result = raw.to_string();
    CoTaskMemFree(Some(raw.as_ptr().cast()));
    result
  };
  id.map(|value| cpal::DeviceId::new(cpal::HostId::Wasapi, value))
    .map_err(|error| error.to_string())
}

pub(crate) fn native_endpoint_key(device: &cpal::Device) -> Option<String> {
  endpoint_id(device)
    .ok()
    .map(|id| device_id::endpoint_key(id.id()))
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn resolve_default_output() -> Result<(cpal::Device, cpal::SupportedStreamConfig), String>
{
  let host = cpal::default_host();
  if let Some(def) = host.default_output_device() {
    let cfg = def
      .default_output_config()
      .map_err(|e| format!("default output format: {e}"))?;
    return Ok((def, cfg));
  }
  for device in host.output_devices().map_err(|e| e.to_string())? {
    if let Ok(cfg) = device.default_output_config() {
      return Ok((device, cfg));
    }
  }
  pick_input_by_index(0)
}

fn resolve_stable_loopback(
  target: &str,
) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
  #[cfg(target_os = "linux")]
  {
    super::linux_devices::resolve_stable_source(target, true)
  }
  #[cfg(not(target_os = "linux"))]
  {
    let mut used_lb = HashSet::new();
    for (_, device, cfg) in collect_outputs()? {
      let key = device_id_key(&device)?;
      let id = device_id::alloc_loopback_id(&key, &mut used_lb);
      if id == target {
        return Ok((device, cfg));
      }
    }
    let mut used_legacy = HashSet::new();
    for (_, device, cfg) in collect_outputs()? {
      let name = device_id_key(&device)?;
      let id = device_id::legacy_alloc_loopback_id(
        &name,
        cfg.channels(),
        cfg.sample_rate(),
        &mut used_legacy,
      );
      if id == target {
        return Ok((device, cfg));
      }
    }
    Err(format!("Unknown loopback device id: {target}"))
  }
}

fn resolve_stable_capture(
  target: &str,
) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
  #[cfg(target_os = "linux")]
  {
    super::linux_devices::resolve_stable_source(target, false)
  }
  #[cfg(not(target_os = "linux"))]
  {
    let mut used_cap = HashSet::new();
    for (_, device, cfg) in collect_inputs()? {
      let key = device_id_key(&device)?;
      let id = device_id::alloc_capture_id(&key, &mut used_cap);
      if id == target {
        return Ok((device, cfg));
      }
    }
    let mut used_legacy = HashSet::new();
    for (_, device, cfg) in collect_inputs()? {
      let name = device_id_key(&device)?;
      let id = device_id::legacy_alloc_capture_id(
        &name,
        cfg.channels(),
        cfg.sample_rate(),
        &mut used_legacy,
      );
      if id == target {
        return Ok((device, cfg));
      }
    }
    Err(format!("Unknown capture device id: {target}"))
  }
}

/// v2 list id for a loopback row matching the given **id key** and current default format.
pub fn loopback_list_id_for_row(
  name: &str,
  channels: u16,
  sample_rate: u32,
) -> Result<Option<String>, String> {
  let mut used_lb = HashSet::new();
  for (_, device, cfg) in collect_outputs()? {
    let row_key = device_id_key(&device)?;
    let id = device_id::alloc_loopback_id(&row_key, &mut used_lb);
    if row_key == name && cfg.channels() == channels && cfg.sample_rate() == sample_rate {
      return Ok(Some(id));
    }
  }
  Ok(None)
}

/// v2 list id for a capture row matching the given **id key** and current default format.
pub fn capture_list_id_for_row(
  name: &str,
  channels: u16,
  sample_rate: u32,
) -> Result<Option<String>, String> {
  let mut used_cap = HashSet::new();
  for (_, device, cfg) in collect_inputs()? {
    let row_key = device_id_key(&device)?;
    let id = device_id::alloc_capture_id(&row_key, &mut used_cap);
    if row_key == name && cfg.channels() == channels && cfg.sample_rate() == sample_rate {
      return Ok(Some(id));
    }
  }
  Ok(None)
}

/// Resolve any supported device id (stable `lb-*`/`cap-*`, legacy index, or `"default"`) to a
/// cpal device + stream config.
pub(crate) fn resolve_device(
  device_id: &str,
) -> Result<(cpal::Device, cpal::SupportedStreamConfig), String> {
  if device_id.is_empty() || device_id == "default" {
    return resolve_default_output();
  }
  if let Some(n) = device_id::parse_legacy_output_index(device_id) {
    return pick_output_by_index(n);
  }
  if let Some(n) = device_id::parse_legacy_input_index(device_id) {
    return pick_input_by_index(n);
  }
  if device_id::is_stable_loopback_id(device_id) {
    return resolve_stable_loopback(device_id);
  }
  if device_id::is_stable_capture_id(device_id) {
    return resolve_stable_capture(device_id);
  }
  Err(format!("Unknown device id: {device_id}"))
}

/// Default `(sample_rate_hz, channels)` for a device id (UI hints).
pub fn device_default_format(device_id: &str) -> Result<(u32, u16), String> {
  let (device, supported) = resolve_device(device_id)?;
  let output = device_id.is_empty()
    || device_id == "default"
    || device_id::is_stable_loopback_id(device_id)
    || device_id::parse_legacy_output_index(device_id).is_some();
  let plan = super::source_layout::device_plan(&device, supported.channels(), output);
  Ok((supported.sample_rate(), plan.channels()))
}

/// Human-readable label, stable id key, and format for a capture target.
pub fn preview_device(device_id: &str) -> Result<(String, String, u32, u16), String> {
  let (device, supported) = resolve_device(device_id)?;
  let label = device_list_label(&device)?;
  let key = device_id_key(&device)?;
  Ok((label, key, supported.sample_rate(), supported.channels()))
}

fn format_device_lines(devices: &[DeviceInfo]) -> String {
  devices
    .iter()
    .map(|d| format!("  - {}", d.label))
    .collect::<Vec<_>>()
    .join("\n")
}

/// Resolve a case-insensitive label substring to exactly one device id.
/// Ambiguity is an error on purpose: VB-Cable installs as two rows ("CABLE
/// Input" and "CABLE Output"), so silently picking one would capture the wrong
/// end of the loop.
pub fn match_device_substring(devices: &[DeviceInfo], needle: &str) -> Result<String, String> {
  let needle_lower = needle.to_lowercase();
  let matches: Vec<&DeviceInfo> = devices
    .iter()
    .filter(|d| d.label.to_lowercase().contains(&needle_lower))
    .collect();

  match matches.len() {
    1 => Ok(matches[0].id.clone()),
    0 => Err(format!(
      "No capture device matches \"{needle}\". Available:\n{}",
      format_device_lines(devices)
    )),
    n => {
      let owned: Vec<DeviceInfo> = matches.into_iter().cloned().collect();
      Err(format!(
        "\"{needle}\" matches {n} devices. Be more specific:\n{}",
        format_device_lines(&owned)
      ))
    }
  }
}

/// Live wrapper: enumerate real devices, then resolve `needle` against them.
pub fn resolve_device_id_by_substring(needle: &str) -> Result<String, String> {
  let devices = build_device_list()?;
  match_device_substring(&devices, needle)
}

/// True when `selector` is already a capture device id (`default`, stable `lb-*` /
/// `cap-*`, or legacy `out:N` / `in:N`) rather than a label substring.
pub fn looks_like_device_id(selector: &str) -> bool {
  selector.eq_ignore_ascii_case("default")
    || device_id::is_stable_loopback_id(selector)
    || device_id::is_stable_capture_id(selector)
    || device_id::parse_legacy_output_index(selector).is_some()
    || device_id::parse_legacy_input_index(selector).is_some()
}

/// Resolve a CLI `--device` value: exact ids pass through after validation;
/// anything else is treated as a case-insensitive label substring.
pub fn resolve_device_selector(selector: &str) -> Result<String, String> {
  if selector.is_empty() || selector.eq_ignore_ascii_case("default") {
    return Ok("default".to_string());
  }
  if looks_like_device_id(selector) {
    resolve_device(selector)?;
    return Ok(selector.to_string());
  }
  resolve_device_id_by_substring(selector)
}

/// Stable id of the device that `"default"` currently resolves to, when present
/// in the enumerated list.
pub fn default_device_list_id() -> Option<String> {
  let (device, config) = resolve_default_output().ok()?;
  let key = device_id_key(&device).ok()?;
  loopback_list_id_for_row(&key, config.channels(), config.sample_rate())
    .ok()
    .flatten()
}

/// Enumerate devices for headless CLI listing (same list capture substring matching uses).
pub fn list_devices_for_cli() -> Result<Vec<DeviceInfo>, String> {
  build_device_list()
}

/// Capture backend label used by CLI/doctor reporting.
pub fn capture_backend_name() -> &'static str {
  #[cfg(target_os = "windows")]
  {
    "wasapi"
  }
  #[cfg(target_os = "macos")]
  {
    "coreaudio"
  }
  #[cfg(target_os = "linux")]
  {
    "pulseaudio"
  }
  #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
  {
    "cpal"
  }
}

#[cfg(test)]
mod substring_tests {
  use super::match_device_substring;
  use crate::audio::device::DeviceInfo;

  fn device(id: &str, label: &str) -> DeviceInfo {
    DeviceInfo {
      id: id.to_string(),
      endpoint_key: None,
      label: label.to_string(),
      is_system_output_monitor: false,
      is_loopback: false,
      default_sample_rate: 48000,
      channels: 2,
      mix_stereo_output: false,
      mix_output_roles: None,
      reference_roles: None,
      monitor_signature: None,
      core_audio_output_uid: None,
    }
  }

  fn fixture() -> Vec<DeviceInfo> {
    vec![
      device("lb-1", "CABLE Input (VB-Audio Virtual Cable)"),
      device("cap-1", "Microphone (Realtek High Definition Audio)"),
      device("cap-2", "CABLE Output (VB-Audio Virtual Cable)"),
    ]
  }

  #[test]
  fn matches_one_device_case_insensitively() {
    assert_eq!(
      match_device_substring(&fixture(), "cable output"),
      Ok("cap-2".to_string())
    );
  }

  #[test]
  fn rejects_ambiguous_substring_and_lists_the_candidates() {
    // VB-Cable installs as both an output (loopback) and an input row, so a bare
    // "CABLE" is genuinely ambiguous and must never silently pick one.
    let err = match_device_substring(&fixture(), "CABLE").unwrap_err();
    assert!(err.contains("matches 2 devices"), "unexpected: {err}");
    assert!(
      err.contains("CABLE Input (VB-Audio Virtual Cable)"),
      "unexpected: {err}"
    );
    assert!(
      err.contains("CABLE Output (VB-Audio Virtual Cable)"),
      "unexpected: {err}"
    );
  }

  #[test]
  fn reports_available_devices_when_nothing_matches() {
    let err = match_device_substring(&fixture(), "vb-cable").unwrap_err();
    assert!(
      err.contains("No capture device matches \"vb-cable\""),
      "unexpected: {err}"
    );
    assert!(
      err.contains("Microphone (Realtek High Definition Audio)"),
      "unexpected: {err}"
    );
  }

  #[test]
  fn looks_like_device_id_recognizes_stable_and_legacy_forms() {
    assert!(super::looks_like_device_id("default"));
    assert!(super::looks_like_device_id(
      "lb-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    ));
    assert!(super::looks_like_device_id(
      "cap-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    ));
    assert!(super::looks_like_device_id("out:0"));
    assert!(super::looks_like_device_id("in:2"));
    assert!(!super::looks_like_device_id("CABLE Output"));
  }
}

#[cfg(all(test, not(target_os = "linux")))]
mod tests {
  use super::is_internal_capture_device;

  #[test]
  fn hides_only_the_private_tap_aggregate() {
    assert_eq!(
      is_internal_capture_device("PLVSTapAggregate"),
      cfg!(target_os = "macos")
    );
    assert!(!is_internal_capture_device("BlackHole 2ch"));
    assert!(!is_internal_capture_device("PLVSTapAggregate Pro"));
  }
}

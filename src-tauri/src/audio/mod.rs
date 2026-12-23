//! System audio capture: WASAPI loopback, macOS Core Audio taps, and Linux PulseAudio monitors.

pub mod capture;
#[cfg(feature = "capture-harness")]
mod capture_evidence;
pub mod capture_summary;
pub mod cpal_backend;
pub mod device;
pub mod device_enum;
pub mod device_id;
#[cfg(windows)]
pub(crate) mod input_timing;
#[cfg(target_os = "linux")]
mod linux_capture;
#[cfg(target_os = "linux")]
mod linux_devices;
#[cfg(target_os = "linux")]
mod linux_layout;
#[cfg(target_os = "linux")]
pub(crate) mod linux_pulse_mix;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) mod live_mix;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "macos")]
pub mod macos_capture_apps;
mod performance;
mod platform_backend;
pub(crate) mod scheduling;
pub(crate) mod source_layout;
#[cfg(any(test, target_os = "windows", target_os = "macos", target_os = "linux"))]
mod stereo_mix_timeline;
pub(crate) mod system_power;
#[cfg(target_os = "windows")]
pub mod windows_capture_apps;
#[cfg(target_os = "windows")]
pub(crate) mod windows_layout;
#[cfg(target_os = "windows")]
pub mod windows_process_loopback;

pub use capture::{
  AudioCapture, AudioCaptureSession, MeasuredPcmReceiver, MeasuredPcmSubscriptions, PcmFrame,
};
pub use device::DeviceInfo;
pub use platform_backend::AppAudioBackend;

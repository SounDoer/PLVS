//! Payload shapes for Channel / Event streams (IPC in `docs/architecture.md`).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tauri::ipc::{Channel, InvokeResponseBody};

pub use crate::file_analysis::types::{FileAnalysisProbeResult, FileAnalysisSummaryMetrics};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SpectrumAnalysisChannel {
  Pair { x: u16, y: u16 },
  Single { ch: u16 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumAnalysisRequest {
  pub key: String,
  pub channel: SpectrumAnalysisChannel,
  pub view: String,
  pub speed_percent: f64,
  pub octave_smoothing: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorscopeAnalysisRequest {
  pub key: String,
  pub x: u16,
  pub y: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StereoMapAnalysisPair {
  pub first: u16,
  pub second: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StereoMapAnalysisRequest {
  pub key: String,
  pub pair: StereoMapAnalysisPair,
  pub speed_percent: f64,
  pub octave_smoothing: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisRequests {
  pub spectrum: Vec<SpectrumAnalysisRequest>,
  pub vectorscope: Vec<VectorscopeAnalysisRequest>,
  pub stereo_map: Vec<StereoMapAnalysisRequest>,
  #[serde(default)]
  pub spatial_frequency: bool,
  pub spectral_waveform: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
/// Per-band dB for one request key. The DSP computes these in `f64`, but they are narrowed here:
/// the frontend's only destination for them is an Int16 centi-dB slab, and `f32` sits three orders
/// of magnitude below that step (`spectrum_db_narrowing_stays_far_below_display_precision`). The
/// narrowing halves what the wire carries, which is the point -- see `https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/notes/perf/protocol.md`.
pub struct SpectrumFrameResult {
  pub smooth_db: Vec<f32>,
  pub peak_db: Vec<f32>,
  pub smooth_db_b: Vec<f32>,
  pub peak_db_b: Vec<f32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorscopeFrameResult {
  pub path: String,
  pub correlation: f64,
  pub side_to_mid_db: f64,
  pub mid_energy: f64,
  pub side_energy: f64,
  pub pair_x: u16,
  pub pair_y: u16,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StereoMapFrameResult {
  pub pl: Vec<f32>,
  pub pr: Vec<f32>,
  pub c: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureFailureReason {
  DeviceDisconnected,
  DeviceInvalidated,
  InputStreamInvalidated,
  InputCallbackStalled,
  CallbackStalled,
  SystemSpeakerLayout,
  OutputInUse,
  AudioServiceInterrupted,
  PermissionDenied,
  UnsupportedFormat,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureFailurePhase {
  Starting,
  Measuring,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStateChanged {
  pub state: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub stream_id: Option<u32>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub phase: Option<CaptureFailurePhase>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub error: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub reason: Option<CaptureFailureReason>,
}

/// Backpressure / drop signal for user-visible meter health (low-frequency).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineBackpressurePayload {
  pub dropped_chunks: u64,
}

/// Read-only native-to-WebView frame bridge counters for performance diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiFrameDiagnostics {
  pub sent_frames: u64,
  pub dropped_frames: u64,
  pub audio_dropped_chunks: u64,
  pub current_inflight_frames: u64,
  pub max_inflight_frames: u64,
  pub inflight_limit: u64,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub mix_drops: Option<MixDropDiagnostics>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MixDropDiagnostics {
  pub invalid_timestamps: u64,
  pub ingress_queue_rejected: u64,
  pub timeline_overflow: u64,
  pub late_frames: u64,
  pub analysis_queue_rejected: u64,
}

/// Resolved device identity and format for the WebView.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevicePreview {
  pub label: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub reference_roles: Option<Vec<String>>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub endpoint_id: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub monitor_signature: Option<String>,
  pub sample_rate_hz: u32,
  pub channels: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAnalysisProgressPayload {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub run_id: Option<String>,
  pub path: String,
  pub decoded_frames: u64,
  /// Total decodable frames for the selected track, when known from the container.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub total_frames: Option<u64>,
  /// Real progress fraction in `0.0..=1.0`, `None` only when total frames are unknown.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub progress: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAnalysisCompletedPayload {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub run_id: Option<String>,
  pub final_sequence: u64,
  pub path: String,
  pub decoded_frames: u64,
  pub summary: FileAnalysisSummaryMetrics,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAnalysisErrorPayload {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub run_id: Option<String>,
  pub path: String,
  pub message: String,
}

/// One aligned history row (~10 Hz): loudness chart + snapshot tracks + fields for `audioSnapRef` replay.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeterHistoryEntry {
  pub timestamp_ms: u64,
  /// Per-channel unweighted 400ms sliding-window sample RMS in dBFS.
  pub rms_db: Vec<f64>,
  pub lufs_momentary: f64,
  pub lufs_short_term: f64,
  pub lufs_m_max: f64,
  pub lufs_st_max: f64,
  pub integrated: f64,
  pub lra: f64,
  /// Dialogue Loudness (LUFS) as of this tick; non-finite until detector evidence exists.
  pub dialogue_integrated: f64,
  /// Percentage of valid measurement time classified as dialogue as of this tick.
  pub dialogue_percent: f64,
  /// PLVS Dialogue Range (LU) as of this tick; non-finite until an observation exists.
  pub dialogue_lra: f64,
  /// Whether this tick's 100ms block was classified as active speech.
  pub dialogue_active_now: bool,
  pub true_peak_l: f64,
  pub true_peak_r: f64,
  pub true_peak_max_dbtp: f64,
  pub true_peak_max_by_channel: Vec<f64>,
  pub sample_peak_max_by_channel: Vec<f64>,
  pub sample_l_db: f64,
  pub sample_r_db: f64,
  pub sample_peak_max_l: f64,
  pub sample_peak_max_r: f64,
  pub correlation: f64,
  pub side_to_mid_db: f64,
  pub vectorscope_pair_x: u16,
  pub vectorscope_pair_y: u16,
  /// Loudness layout semantics for this entry (e.g. `stereo`, `5.1`, `unknown`).
  pub loudness_layout: String,
  /// Whether the loudness layout is known/correct for the input stream.
  pub loudness_layout_known: bool,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub auto_channel_roles: Option<Vec<String>>,
  /// Per-channel linear amplitude minimum over this ~100ms history window. Length == channel count.
  pub waveform_min: Vec<f32>,
  /// Per-channel linear amplitude maximum over this ~100ms history window. Length == channel count.
  pub waveform_max: Vec<f32>,
  /// Per-channel sub-block (min, max) pairs over this ~100ms window, flat row-major:
  /// [min_ch0, max_ch0, min_ch1, max_ch1, ...] per sub-block. Stride = 2 * channel_count.
  pub waveform_sub_pairs: Vec<f32>,
  /// Number of sub-blocks in this tick. Equals waveform_sub_pairs.len() / (2 * channel_count).
  pub waveform_sub_count: u32,
}

/// Per-request-key spectrum sample for one visual history tick.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumVisualEntry {
  pub smooth_db: Vec<f32>,
  /// Secondary smoothed per-band dB (empty unless view is lr/ms).
  pub smooth_db_b: Vec<f32>,
}

/// Per-request-key vectorscope sample for one visual history tick.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorscopeVisualEntry {
  /// Lissajous pairs: interleaved [x0,y0, x1,y1, …] for the subsampled points.
  pub pairs: Vec<f32>,
  pub correlation: f64,
  pub side_to_mid_db: f64,
  pub mid_energy: f64,
  pub side_energy: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StereoMapVisualEntry {
  pub pl: Vec<f32>,
  pub pr: Vec<f32>,
  pub c: Vec<f32>,
}

/// Visual history snapshot at ~25 Hz, independent of loudness tick.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualHistEntry {
  /// Thirty quantized band levels per monitored channel in interleaved channel order.
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub spatial_bands: Vec<u8>,
  pub timestamp_ms: u64,
  /// Per-channel linear amplitude minimum over this ~40ms window.
  pub waveform_min: Vec<f32>,
  /// Per-channel linear amplitude maximum over this ~40ms window.
  pub waveform_max: Vec<f32>,
  /// Interleaved per-channel min/max for each PCM sub-block in this visual tick.
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub waveform_sub_pairs: Vec<f32>,
  /// Per-channel dominant frequency in Hz. Zero means silence or no spectral estimate.
  pub dominant_frequency_hz: Vec<f32>,
  /// Per-channel power-weighted spectral centroid in Hz.
  pub spectral_centroid_hz: Vec<f32>,
  /// Per-channel normalized spectral concentration in [0, 1].
  pub tonality: Vec<f32>,
  /// Pearson correlation coefficient [-1, 1].
  pub correlation: f64,
  pub side_to_mid_db: f64,
  /// Request-keyed spectrum samples for snapshot history. Only active request keys appear in a
  /// given tick; the frontend retains per-key history rings so inactive requests stay scrubbable.
  pub spectrum_by_key: HashMap<String, SpectrumVisualEntry>,
  /// Request-keyed vectorscope samples for snapshot history (same lifecycle as `spectrum_by_key`).
  pub vectorscope_by_key: HashMap<String, VectorscopeVisualEntry>,
  /// Request-keyed Stereo Map primitives. Only active keys are published.
  pub stereo_map_by_key: HashMap<String, StereoMapVisualEntry>,
}

/// Consecutive complete 256-sample blocks, timestamped on the Live capture timeline.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformBlockBatch {
  pub start_ms: f64,
  pub block_ms: f64,
  pub channels: u16,
  /// Interleaved f32 minima and maxima, one pair per channel per block.
  pub pairs: Vec<f32>,
}

/// High-rate meter frame (~60 Hz) on Tauri Channel `audio-frame`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFramePayload {
  pub peak_db: Vec<f64>,
  /// Per-channel unweighted 400ms sliding-window sample RMS in dBFS.
  pub rms_db: Vec<f64>,
  pub true_peak_max_dbtp: f64,
  pub true_peak_max_by_channel: Vec<f64>,
  pub sample_peak_max_by_channel: Vec<f64>,
  pub lufs_momentary: f64,
  pub lufs_short_term: f64,
  pub lufs_m_max: f64,
  pub lufs_st_max: f64,
  pub integrated: f64,
  pub lra: f64,
  pub true_peak_l: f64,
  pub true_peak_r: f64,
  pub sample_l_db: f64,
  pub sample_r_db: f64,
  pub correlation: f64,
  pub side_to_mid_db: f64,
  pub vectorscope_pair_x: u16,
  pub vectorscope_pair_y: u16,
  /// Request-keyed Spectrum/Spectrogram live results, one entry per active analysis request key.
  pub spectrum_results_by_key: HashMap<String, SpectrumFrameResult>,
  /// Request-keyed Vectorscope live results, one entry per active analysis request key.
  pub vectorscope_results_by_key: HashMap<String, VectorscopeFrameResult>,
  /// Request-keyed Stereo Map live primitives, one entry per active analysis request key.
  pub stereo_map_results_by_key: HashMap<String, StereoMapFrameResult>,
  /// Loudness layout semantics for this frame (e.g. `stereo`, `5.1`, `unknown`).
  pub loudness_layout: String,
  /// Whether the loudness layout is known/correct for the input stream.
  pub loudness_layout_known: bool,
  /// Native roles for Auto labels, independent of persisted user overrides.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub auto_channel_roles: Option<Vec<String>>,
  pub timestamp_ms: u64,
  /// Identifies the log-frequency grid every band row on this frame is sampled on -- Spectrum's
  /// and Stereo Map's alike, which sit on the same grid by construction (pinned by
  /// `stereo_map::tests::rows_sit_on_the_same_band_grid_the_spectrum_does`). The grid
  /// depends only on the sample rate, so it is sent in `band_grid_centers_hz` when it changes
  /// and periodically after that; frames in between carry the id alone and the UI reads the grid
  /// out of its own cache. Frames are dropped when the webview falls behind, which is why this is
  /// re-sent on a period rather than exactly once.
  pub band_grid_id: u64,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub band_grid_centers_hz: Vec<f64>,
  /// Monotonic per-session sequence number, assigned by the capture bridge as each frame is sent.
  /// The UI echoes the latest value back via `ack_frames` so the bridge can bound its send backlog.
  pub seq: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub loudness_hist_tick: Option<MeterHistoryEntry>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub visual_hist_tick: Option<VisualHistEntry>,
  /// Live PCM envelope delivered independently of loudness checkpoints.
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub waveform_blocks: Vec<WaveformBlockBatch>,
  /// Dialogue Loudness (LUFS); non-finite until detector evidence exists.
  pub dialogue_integrated: f64,
  /// Percentage of valid measurement time classified as dialogue; non-finite before evidence.
  pub dialogue_percent: f64,
  /// PLVS Dialogue Range (LU); non-finite until a complete masked observation exists.
  pub dialogue_lra: f64,
  /// Whether the current 100ms block was classified as active speech.
  pub dialogue_active_now: bool,
  /// Stable dialogue detector failure code for this measurement, or absent while healthy.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub dialogue_detection_error: Option<String>,
  /// File-mode batch of loudness history ticks accumulated since the previous emitted frame.
  /// Empty in live mode (which uses `loudness_hist_tick`).
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub loudness_hist_batch: Vec<MeterHistoryEntry>,
  /// File-mode batch of visual history ticks accumulated since the previous emitted frame.
  /// Empty in live mode (which uses `visual_hist_tick`).
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub visual_hist_batch: Vec<VisualHistEntry>,
}

/// Channel holder for the primary UI's ~60Hz frame stream. The channel carries encoded messages
/// rather than [`AudioFramePayload`] itself: Spectrum's band rows travel as binary sections beside
/// the JSON envelope, which `crate::ipc::frame_encode` lays out and `src/ipc/frameWire.js` reads.
pub type FrameSubscribers = Arc<Mutex<HashMap<String, Channel<InvokeResponseBody>>>>;

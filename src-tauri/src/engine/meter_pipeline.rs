//! PCM 鈫?meters; drives the `AudioFramePayload` emit rate.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::dsp::channel_layouts::ChannelSelection;
use crate::dsp::channel_weights::standard_layout_name;
use crate::dsp::loudness::LoudnessBlock;
use crate::dsp::peak::{
  fold_sample_peak_abs_per_channel_interleaved, linear_peak_to_db, sample_peak_db_interleaved,
  sample_peak_db_mono, RmsWindow,
};
#[cfg(test)]
use crate::dsp::shared_spectral_engine::{RuntimeConsumerSnapshot, SpectralCheckpointTime};
use crate::dsp::shared_spectral_engine::{SharedSpectralRuntime, SpectralDspTime};
use crate::dsp::speech::VadEngineKind;
use crate::dsp::{
  LoudnessMeter, Meter, PcmContext, SpectrumChannelSel, SpectrumView, VectorscopeMeter,
};
use crate::engine::file_timeline::FileTimeline;
use crate::engine::waveform_accumulator::{
  FileWaveformAccumulator, HistoryWaveform, LiveWaveformAccumulator,
};
use crate::ipc::types::{
  AnalysisRequests, AudioFramePayload, MeterHistoryEntry, SpectrumFrameResult, SpectrumVisualEntry,
  StereoMapFrameResult, StereoMapVisualEntry, VectorscopeFrameResult, VectorscopeVisualEntry,
  VisualHistEntry,
};

const FRAME_EMIT_MS: u128 = 16;
/// How often the band grid rides along on a frame that did not have to carry it. The UI caches it
/// by id, so this only has to be often enough to recover from a dropped frame — the bridge drops
/// frames whenever the webview falls behind, and a lost grid would otherwise blank every spectrum
/// panel for the rest of the session. One second of frames costs ~17 KiB.
const BAND_GRID_RESEND_FRAMES: u32 = 64;
/// File-mode media-time gate for history checkpoints, matching `HIST_SAMPLE_SEC` (~10 Hz). Live
/// history needs no gate: it emits one row per 100 ms loudness block.
const HIST_EMIT_MS: u128 = 95;
const VISUAL_EMIT_MS: u128 = 40;
pub(crate) const FILE_LOUDNESS_HISTORY_MAX_ROWS: u64 = 4 * 60 * 60 * 10;
pub(crate) const FILE_VISUAL_HISTORY_MAX_ROWS: u64 = 4 * 60 * 60 * 25;
const VS_HISTORY_POINTS: usize = 100;

fn instant_ago(duration: Duration) -> Instant {
  let now = Instant::now();
  now.checked_sub(duration).unwrap_or(now)
}
const RMS_WINDOW_MS: u32 = 400;

/// The layout to report for this push: the user's selection when it covers every channel,
/// otherwise auto detection by channel count.
fn loudness_layout_meta(channels: u16, selection: Option<&ChannelSelection>) -> (String, bool) {
  let ch = channels.max(1);
  match selection {
    Some(selection) if selection.roles.len() == ch as usize => {
      (selection.layout.to_string(), selection.layout != "unknown")
    }
    _ => match standard_layout_name(ch) {
      Some(name) => (name.to_string(), true),
      None => ("unknown".to_string(), false),
    },
  }
}

fn resolved_dialogue_roles(
  channels: u16,
  selection: Option<&ChannelSelection>,
) -> Option<&[String]> {
  selection
    .filter(|selection| selection.roles.len() == usize::from(channels))
    .map(|selection| selection.roles.as_slice())
    .or_else(|| {
      standard_layout_name(channels).and_then(crate::dsp::channel_layouts::roles_for_layout)
    })
}

/// The DSP works in `f64`; the payload carries `f32`. See [`SpectrumFrameResult`] for why that is
/// far below anything the display or the history slab can represent.
fn narrowed(row: &[f64]) -> Vec<f32> {
  row.iter().map(|value| *value as f32).collect()
}

fn spectrum_payload_from_shared_output(
  output: Option<crate::dsp::SpectralOutput<'_>>,
) -> (SpectrumFrameResult, SpectrumVisualEntry) {
  let Some(output) = output else {
    return (
      SpectrumFrameResult::default(),
      SpectrumVisualEntry::default(),
    );
  };
  let (smooth_db_b, peak_db_b) = output
    .secondary
    .map(|secondary| (narrowed(secondary.smooth_db), narrowed(secondary.peak_db)))
    .unwrap_or_default();
  let result = SpectrumFrameResult {
    smooth_db: narrowed(output.smooth_db),
    peak_db: narrowed(output.peak_db),
    smooth_db_b,
    peak_db_b,
  };
  let visual = SpectrumVisualEntry {
    smooth_db: result.smooth_db.clone(),
    smooth_db_b: result.smooth_db_b.clone(),
  };
  (result, visual)
}

fn stereo_map_result_from_shared_output(
  output: &crate::dsp::stereo_map::StereoMapPrimitiveRow,
) -> StereoMapFrameResult {
  StereoMapFrameResult {
    pl: output.pl.clone(),
    pr: output.pr.clone(),
    c: output.c.clone(),
  }
}

fn stereo_map_visual_from_result(result: &StereoMapFrameResult) -> StereoMapVisualEntry {
  StereoMapVisualEntry {
    pl: result.pl.clone(),
    pr: result.pr.clone(),
    c: result.c.clone(),
  }
}

fn stereo_map_visual_from_shared_output(
  output: &crate::dsp::stereo_map::StereoMapPrimitiveRow,
) -> StereoMapVisualEntry {
  StereoMapVisualEntry {
    pl: output.pl.clone(),
    pr: output.pr.clone(),
    c: output.c.clone(),
  }
}

struct PendingFileLoudnessCheckpoint {
  vectorscope: Option<(u16, u16, f64, f64)>,
  momentary: f64,
  short_term: f64,
  integrated: f64,
  lra: f64,
  m_max: f64,
  st_max: f64,
  true_peak_l: f64,
  true_peak_r: f64,
  true_peak_max: f64,
  true_peak_max_by_channel: Vec<f64>,
  sample_peak_max_by_channel: Vec<f64>,
  dialogue_integrated: f64,
  dialogue_lra: f64,
  dialogue_percent: f64,
  timestamp_ms: u64,
  rms_db: Vec<f64>,
  waveform: HistoryWaveform,
}

type PipelineFileTimeline = FileTimeline<PendingFileLoudnessCheckpoint, VisualHistEntry>;

enum PcmArrival {
  Samples(Instant),
  FileEnd,
}

pub struct MeterPipeline {
  sample_rate: u32,
  channels: u16,
  /// The frequency grid every spectrum row is sampled on, sent out of band. Fixed for the life of
  /// the pipeline: a different sample rate builds a new one.
  band_grid: Vec<f64>,
  band_grid_id: u64,
  frames_since_band_grid_send: u32,
  loudness: LoudnessMeter,
  shared_spectral_runtime: SharedSpectralRuntime,
  vectorscope_by_key: HashMap<String, VectorscopeMeter>,
  /// Measures the top-level Correlation and Side/Mid on channels 1/2 when no Vectorscope request
  /// supplies them, so Stats and the scalar history read a real value in any layout.
  scalar_vectorscope: VectorscopeMeter,
  last_channel_selection: Option<ChannelSelection>,
  source_channel_roles: Option<Vec<String>>,
  last_loudness: Option<LoudnessBlock>,
  m_max: f64,
  st_max: f64,
  tp_max_db: f64,
  sample_peak_max_l: f64,
  sample_peak_max_r: f64,
  /// Per-channel linear sample peak of every buffer since the last emitted frame. The Level Meter
  /// shows `peak_db` without a hold, so a transient in a buffer that did not trigger a frame would
  /// otherwise never reach it. Sized once from `channels`; reset to zero on each emit.
  frame_peak_abs: Vec<f64>,
  file_peaks_emitted: bool,
  last_file_samples: Option<(f64, f64)>,
  last_file_vectorscope: Option<(u16, u16, f64, f64)>,
  rms_window: RmsWindow,
  t0: Instant,
  last_frame_emit: Instant,
  pending_loudness_hist: Option<(f64, f64)>,
  waveform: FileWaveformAccumulator,
  live_waveform: Option<LiveWaveformAccumulator>,
  last_visual_emit: Instant,
  last_dialogue_gating: bool,
  last_dialogue_vad_engine: VadEngineKind,
  /// Layout reported with the most recent PCM push, for whole-file summaries.
  last_loudness_layout: (String, bool),
  /// Present only for pipelines created for offline file analysis.
  file_timeline: Option<PipelineFileTimeline>,
  #[cfg(test)]
  shared_spectral_last_dsp_time_sec: HashMap<String, f64>,
  #[cfg(test)]
  shared_spectral_file_attempts: HashMap<String, Vec<(u64, bool)>>,
  #[cfg(test)]
  shared_spectral_output_checkpoints: HashMap<String, Vec<u64>>,
  #[cfg(test)]
  shared_spectral_cached_snapshots: HashMap<String, RuntimeConsumerSnapshot>,
  #[cfg(test)]
  dsp_time_override: Option<SpectralDspTime>,
}

/// What a stopped Live session leaves for the next Start of the same Source. See
/// [`MeterPipeline::into_live_session_carry`].
pub(crate) struct LiveSessionCarry {
  pub(crate) history: Option<super::live_history::Capture>,
  pub(crate) history_clock: super::live_history::SessionClock,
  sample_rate: u32,
  channels: u16,
  source_channel_roles: Option<Vec<String>>,
  loudness: crate::dsp::loudness::LoudnessSessionCarry,
  last_loudness: Option<LoudnessBlock>,
  m_max: f64,
  st_max: f64,
  tp_max_db: f64,
  sample_peak_max_l: f64,
  sample_peak_max_r: f64,
  last_channel_selection: Option<ChannelSelection>,
  last_dialogue_gating: bool,
  last_dialogue_vad_engine: VadEngineKind,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoppedHistory {
  generation: u64,
  sample_rate: u32,
}

impl LiveSessionCarry {
  // Use the producer's final generation. The writer may still be processing
  // a Clear or the first observation when the desktop receives Stop.
  pub(crate) fn stopped_history(&self) -> Option<StoppedHistory> {
    self.history.as_ref().map(|capture| StoppedHistory {
      generation: capture.generation,
      sample_rate: self.sample_rate,
    })
  }
}

pub struct PipelineSummary {
  pub integrated_lufs: f64,
  pub lra: f64,
  pub m_max_lufs: f64,
  pub st_max_lufs: f64,
  pub true_peak_max_dbtp: f64,
  pub sample_peak_max_db: f64,
  pub channel_peaks: Vec<crate::dsp::summary_meter::ChannelPeakMax>,
  pub maxima_locations: Option<crate::dsp::max_locations::MaximaLocations>,
  pub sample_peak_max_l_db: f64,
  pub sample_peak_max_r_db: f64,
  pub dialogue_integrated: f64,
  pub dialogue_lra: f64,
  pub dialogue_percent: f64,
  pub dialogue_detection_error: Option<String>,
  pub loudness_layout: String,
  pub loudness_layout_known: bool,
}

impl MeterPipeline {
  pub fn new(sample_rate: u32, channels: u16) -> Self {
    let sr = sample_rate as f64;
    Self {
      sample_rate,
      channels,
      band_grid: crate::dsp::spectrum_band_centers(sr),
      // Starts at 1 so a zero on the wire is always "no grid", never a real one.
      band_grid_id: 1,
      // Forces the first frame that has rows to carry the grid.
      frames_since_band_grid_send: BAND_GRID_RESEND_FRAMES,
      loudness: LoudnessMeter::new(sr),
      shared_spectral_runtime: SharedSpectralRuntime::new(sr),
      vectorscope_by_key: HashMap::new(),
      scalar_vectorscope: VectorscopeMeter::new(sample_rate),
      last_channel_selection: None,
      source_channel_roles: None,
      last_loudness: None,
      m_max: f64::NEG_INFINITY,
      st_max: f64::NEG_INFINITY,
      tp_max_db: f64::NEG_INFINITY,
      sample_peak_max_l: f64::NEG_INFINITY,
      sample_peak_max_r: f64::NEG_INFINITY,
      frame_peak_abs: vec![0.0; channels.max(1) as usize],
      file_peaks_emitted: false,
      last_file_samples: None,
      last_file_vectorscope: None,
      rms_window: RmsWindow::new(sample_rate, channels, RMS_WINDOW_MS),
      t0: Instant::now(),
      last_frame_emit: Instant::now(),
      pending_loudness_hist: None,
      waveform: FileWaveformAccumulator::new(channels),
      live_waveform: Some(LiveWaveformAccumulator::new(channels, sample_rate)),
      last_visual_emit: instant_ago(Duration::from_millis(200)),
      last_dialogue_gating: false,
      last_dialogue_vad_engine: VadEngineKind::default(),
      last_loudness_layout: loudness_layout_meta(channels, None),
      file_timeline: None,
      #[cfg(test)]
      shared_spectral_last_dsp_time_sec: HashMap::new(),
      #[cfg(test)]
      shared_spectral_file_attempts: HashMap::new(),
      #[cfg(test)]
      shared_spectral_output_checkpoints: HashMap::new(),
      #[cfg(test)]
      shared_spectral_cached_snapshots: HashMap::new(),
      #[cfg(test)]
      dsp_time_override: None,
    }
  }

  /// Live capture: dialogue detection runs on its own thread so it cannot delay metering or the
  /// measured PCM published from the same thread (see `dsp::dialogue_worker`).
  pub fn enable_live(&mut self) {
    self.loudness.enable_live_statistics();
    self.loudness.enable_async_dialogue();
  }

  /// End a Live capture session, keeping only what Stop/Start continues: the session statistics,
  /// the measurement rules they were measured under, and the format they belong to.
  pub(crate) fn into_live_session_carry(mut self, sample_rate: u32) -> LiveSessionCarry {
    LiveSessionCarry {
      history: None,
      history_clock: Default::default(),
      sample_rate,
      channels: self.channels,
      source_channel_roles: self.source_channel_roles.take(),
      loudness: self.loudness.take_session_carry(),
      last_loudness: self.last_loudness.take(),
      m_max: self.m_max,
      st_max: self.st_max,
      tp_max_db: self.tp_max_db,
      sample_peak_max_l: self.sample_peak_max_l,
      sample_peak_max_r: self.sample_peak_max_r,
      last_channel_selection: self.last_channel_selection.take(),
      last_dialogue_gating: self.last_dialogue_gating,
      last_dialogue_vad_engine: self.last_dialogue_vad_engine,
    }
  }

  /// Continue a stopped Live session's statistics on this fresh pipeline. Refuses, leaving the
  /// pipeline fresh, when the Source format or channel roles differ. Carrying the rules matters:
  /// a rule that changed while stopped is then detected on the first push and clears as it would
  /// while running, instead of a fresh pipeline mistaking its defaults for a change.
  pub(crate) fn resume_live_session(&mut self, carry: LiveSessionCarry, sample_rate: u32) -> bool {
    if carry.sample_rate != sample_rate
      || carry.channels != self.channels
      || carry.source_channel_roles != self.source_channel_roles
    {
      return false;
    }
    self.loudness.resume_session(carry.loudness);
    // Publish the last completed block until the next 100 ms block replaces it.
    // The new PCM windows start empty. Never enqueue the old block as a history tick.
    self.last_loudness = carry.last_loudness;
    self.m_max = carry.m_max;
    self.st_max = carry.st_max;
    self.tp_max_db = carry.tp_max_db;
    self.sample_peak_max_l = carry.sample_peak_max_l;
    self.sample_peak_max_r = carry.sample_peak_max_r;
    self.last_channel_selection = carry.last_channel_selection;
    self.last_dialogue_gating = carry.last_dialogue_gating;
    self.last_dialogue_vad_engine = carry.last_dialogue_vad_engine;
    true
  }

  /// Clears peak maxima, loudness/spectrum/vectorscope DSP state, and history accumulators (UI Clear).
  pub fn clear_peak_and_history(&mut self) {
    self.pending_loudness_hist = None;
    self.t0 = Instant::now();
    self.m_max = f64::NEG_INFINITY;
    self.st_max = f64::NEG_INFINITY;
    self.tp_max_db = f64::NEG_INFINITY;
    self.sample_peak_max_l = f64::NEG_INFINITY;
    self.sample_peak_max_r = f64::NEG_INFINITY;
    self.frame_peak_abs.fill(0.0);
    self.file_peaks_emitted = false;
    self.last_file_samples = None;
    self.last_file_vectorscope = None;
    self.rms_window.reset();
    self.loudness.reset();
    self.shared_spectral_runtime.reset();
    for meter in self.vectorscope_by_key.values_mut() {
      meter.reset();
    }
    self.scalar_vectorscope.reset();
    self.last_loudness = None;
    self.waveform.reset();
    if let Some(waveform) = &mut self.live_waveform {
      waveform.reset();
    }
    self.last_visual_emit = instant_ago(Duration::from_millis(200));
    if let Some(timeline) = self.file_timeline.as_mut() {
      timeline.reset();
    }
    #[cfg(test)]
    {
      self.shared_spectral_last_dsp_time_sec.clear();
      self.shared_spectral_file_attempts.clear();
      self.shared_spectral_output_checkpoints.clear();
      self.shared_spectral_cached_snapshots.clear();
    }
  }

  pub fn reset_sample_peak_max(&mut self) {
    self.loudness.reset_sample_peak_max();
    self.sample_peak_max_l = f64::NEG_INFINITY;
    self.sample_peak_max_r = f64::NEG_INFINITY;
  }

  /// Resets only the session True Peak Max hold, leaving momentary/short-term/sample-peak
  /// maxima and history accumulators untouched (per-metric reset, e.g. click on the TP Max
  /// marker).
  pub fn reset_true_peak_max(&mut self) {
    self.tp_max_db = f64::NEG_INFINITY;
    self.loudness.reset_true_peak_max();
  }

  /// Create a pipeline configured for offline file analysis. Timestamps on emitted frames and
  /// history ticks are driven by the caller-supplied media time rather than wall-clock elapsed.
  pub fn new_for_file(sample_rate: u32, channels: u16) -> Self {
    Self::new_for_file_with_duration(sample_rate, channels, None)
  }

  pub fn new_for_file_with_duration(
    sample_rate: u32,
    channels: u16,
    duration_ms: Option<u64>,
  ) -> Self {
    let mut pipeline = Self::new(sample_rate, channels);
    pipeline.live_waveform = None;
    pipeline.loudness.enable_file_locations(channels);
    let cadence = |base_ms: u64, max_rows: u64| {
      duration_ms
        // Reserve one row for the forced end-of-file checkpoint so the frontend's bounded store
        // keeps both ends of the programme without evicting the first checkpoint.
        .map(|duration| duration.div_ceil(max_rows.saturating_sub(1)).max(base_ms))
        .unwrap_or(base_ms)
    };
    pipeline.file_timeline = Some(PipelineFileTimeline::new(
      cadence(HIST_EMIT_MS as u64, FILE_LOUDNESS_HISTORY_MAX_ROWS),
      cadence(VISUAL_EMIT_MS as u64, FILE_VISUAL_HISTORY_MAX_ROWS),
    ));
    // Pre-expire the frame emit timer so the first push can emit a frame immediately,
    // even before 16 ms of wall-clock time has elapsed (offline decoding is faster than real-time).
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    pipeline
  }

  // File Speed follows the decoded audio even when progress frames are coalesced.
  // Live retains its continuous monotonic clock and sub-millisecond precision.
  fn spectral_now_sec(&self) -> f64 {
    if self.file_timeline.is_some() {
      self.timestamp_ms() as f64 / 1000.0
    } else {
      self.t0.elapsed().as_secs_f64()
    }
  }

  fn timestamp_ms(&self) -> u64 {
    self
      .file_timeline
      .as_ref()
      .and_then(PipelineFileTimeline::timestamp_ms)
      .unwrap_or_else(|| self.t0.elapsed().as_millis() as u64)
  }

  fn is_file_mode(&self) -> bool {
    self.file_timeline.is_some()
  }

  pub fn summary_metrics(&self) -> PipelineSummary {
    let (integrated_lufs, lra, dialogue_integrated, dialogue_lra, dialogue_percent) =
      match &self.last_loudness {
        Some(l) => (
          l.integrated,
          l.lra,
          l.dialogue_integrated,
          l.dialogue_lra,
          l.dialogue_percent,
        ),
        None => (f64::NEG_INFINITY, 0.0, f64::NEG_INFINITY, 0.0, 0.0),
      };
    let channel_peaks = self.loudness.channel_peaks(self.channels);
    PipelineSummary {
      integrated_lufs,
      lra,
      m_max_lufs: self.m_max,
      st_max_lufs: self.st_max,
      true_peak_max_dbtp: self.tp_max_db,
      sample_peak_max_db: channel_peaks
        .iter()
        .filter_map(|p| p.sample_peak_max_db)
        .fold(f64::NEG_INFINITY, f64::max),
      channel_peaks,
      maxima_locations: self.loudness.maxima_locations(),
      sample_peak_max_l_db: self.sample_peak_max_l,
      sample_peak_max_r_db: self.sample_peak_max_r,
      dialogue_integrated,
      dialogue_lra,
      dialogue_percent,
      dialogue_detection_error: self.loudness.dialogue_detection_error().map(str::to_string),
      loudness_layout: self.last_loudness_layout.0.clone(),
      loudness_layout_known: self.last_loudness_layout.1,
    }
  }

  pub(crate) fn set_source_channel_roles(&mut self, roles: Option<Vec<String>>) {
    self.source_channel_roles = roles.filter(|roles| {
      roles.len() == usize::from(self.channels)
        && roles
          .iter()
          .all(|role| crate::dsp::channel_layouts::role_weight(role).is_some())
    });
  }

  fn source_selection(&self) -> Option<ChannelSelection> {
    let roles = self.source_channel_roles.as_ref()?;
    let mut selection = ChannelSelection::from_roles(roles.clone())?;
    if roles.iter().any(|role| role == "generic") {
      // A known stereo pair does not identify the other tracks or authorize summing them.
      selection.layout = "unknown";
      selection.weights.fill(0.0);
      for weight in selection.weights.iter_mut().take(2) {
        *weight = 1.0;
      }
    }
    Some(selection)
  }

  #[cfg(test)]
  pub(crate) fn expire_frame_throttle(&mut self) {
    self.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
    self.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
  }

  pub fn push_pcm_f32_with_requests(
    &mut self,
    interleaved: &[f32],
    analysis_requests: &AnalysisRequests,
    channel_selection: Option<ChannelSelection>,
    dialogue_gating: bool,
    dialogue_vad_engine: VadEngineKind,
  ) -> Option<AudioFramePayload> {
    self.push_pcm_arrived_at(
      interleaved,
      analysis_requests,
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
      Instant::now(),
    )
  }

  pub(crate) fn push_pcm_arrived_at(
    &mut self,
    interleaved: &[f32],
    analysis_requests: &AnalysisRequests,
    channel_selection: Option<ChannelSelection>,
    dialogue_gating: bool,
    dialogue_vad_engine: VadEngineKind,
    arrived_at: Instant,
  ) -> Option<AudioFramePayload> {
    self.process_pcm(
      interleaved,
      analysis_requests,
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
      PcmArrival::Samples(arrived_at),
    )
  }

  fn process_pcm(
    &mut self,
    interleaved: &[f32],
    analysis_requests: &AnalysisRequests,
    channel_selection: Option<ChannelSelection>,
    dialogue_gating: bool,
    dialogue_vad_engine: VadEngineKind,
    arrival: PcmArrival,
  ) -> Option<AudioFramePayload> {
    if let (Some(waveform), PcmArrival::Samples(arrived_at)) = (&mut self.live_waveform, &arrival) {
      // Capture can deliver callbacks queued before this pipeline's t0. Keep their PCM at its true,
      // negative capture time instead of dropping it from Waveform alone; the frontend places a
      // pre-epoch first block after the retained history.
      let arrival_ms = match arrived_at.checked_duration_since(self.t0) {
        Some(elapsed) => elapsed.as_secs_f64() * 1000.0,
        None => -self.t0.duration_since(*arrived_at).as_secs_f64() * 1000.0,
      };
      waveform.push(interleaved, arrival_ms);
    } else {
      self.waveform.push_interleaved(interleaved);
    }
    let now_sec = self.spectral_now_sec();
    #[cfg(test)]
    let now_sec = self
      .dsp_time_override
      .map(SpectralDspTime::as_seconds)
      .unwrap_or(now_sec);
    let ch = self.channels.max(1);
    let channel_selection = channel_selection
      .filter(|selection| selection.roles.len() == usize::from(ch))
      .or_else(|| self.source_selection());
    // The weights the DSP applies to this push: the selection's, when it covers every channel.
    let selected_weights = channel_selection
      .as_ref()
      .filter(|selection| selection.roles.len() == ch as usize)
      .map(|selection| selection.weights.clone());
    let spectral_plan =
      crate::dsp::spectral_plan::plan_analysis_requests(self.channels, analysis_requests);
    self.shared_spectral_runtime.update_plan(spectral_plan);
    self
      .shared_spectral_runtime
      .push_interleaved(interleaved, self.channels);

    let active_vectorscope_keys: HashSet<&str> = analysis_requests
      .vectorscope
      .iter()
      .map(|request| request.key.as_str())
      .collect();
    self
      .vectorscope_by_key
      .retain(|key, _| active_vectorscope_keys.contains(key.as_str()));

    let mut spectrum_results_by_key = HashMap::new();
    let mut spectrum_by_key = Vec::with_capacity(analysis_requests.spectrum.len());
    let dsp_time = SpectralDspTime::from_monotonic_seconds(now_sec);
    let draining_file = matches!(arrival, PcmArrival::FileEnd);
    for request in &analysis_requests.spectrum {
      let output = if draining_file {
        // EOF can force a checkpoint for the last partial chunk. Reading it must not
        // advance the envelope after the last PCM has been analyzed.
        self
          .shared_spectral_runtime
          .last_consumer_output(&request.key)
      } else {
        self
          .shared_spectral_runtime
          .consumer_output_at_dsp_time(&request.key, dsp_time)
      };
      let (result, visual) = spectrum_payload_from_shared_output(output);
      spectrum_results_by_key.insert(request.key.clone(), result);
      spectrum_by_key.push((request.key.clone(), visual));

      #[cfg(test)]
      {
        let snapshot = self
          .shared_spectral_runtime
          .consumer_snapshot_after_output_for_test(&request.key);
        let output_present = snapshot
          .as_ref()
          .is_some_and(|snapshot| snapshot.output_present);
        if output_present && !draining_file {
          self
            .shared_spectral_last_dsp_time_sec
            .insert(request.key.clone(), dsp_time.as_seconds());
        }
        if let Some(snapshot) = snapshot {
          self
            .shared_spectral_cached_snapshots
            .insert(request.key.clone(), snapshot);
        }
        if self.is_file_mode() && !interleaved.is_empty() {
          let timestamp_ms =
            SpectralCheckpointTime::from_media_millis(self.timestamp_ms()).as_millis();
          self
            .shared_spectral_file_attempts
            .entry(request.key.clone())
            .or_default()
            .push((timestamp_ms, output_present));
          if output_present {
            self
              .shared_spectral_output_checkpoints
              .entry(request.key.clone())
              .or_default()
              .push(timestamp_ms);
          }
        }
      }
    }

    let mut vectorscope_results_by_key = HashMap::new();
    for request in &analysis_requests.vectorscope {
      let meter = self
        .vectorscope_by_key
        .entry(request.key.clone())
        .or_insert_with(|| VectorscopeMeter::new(self.sample_rate));
      let ctx = PcmContext {
        interleaved,
        channels: ch,
        now_sec,
        loudness_weights: selected_weights.clone(),
        dialogue_channel_roles: None,
        vectorscope_pair: (request.x, request.y),
        spectrum_channel: SpectrumChannelSel::default(),
        spectrum_view: SpectrumView::default(),
        dialogue_gating,
        dialogue_vad_engine,
      };
      meter.push_pcm(&ctx);
      let (metrics, path) = meter.get_output();
      vectorscope_results_by_key.insert(
        request.key.clone(),
        VectorscopeFrameResult {
          path,
          correlation: metrics.correlation,
          side_to_mid_db: metrics.side_to_mid_db,
          mid_energy: metrics.mid_energy,
          side_energy: metrics.side_energy,
          pair_x: request.x,
          pair_y: request.y,
        },
      );
    }

    let primary_vectorscope_summary = if let Some(request) = analysis_requests.vectorscope.first() {
      // Dropped so it never resumes on stale samples once the last Vectorscope request goes.
      self.scalar_vectorscope.reset();
      vectorscope_results_by_key.get(&request.key).map(|result| {
        (
          result.pair_x,
          result.pair_y,
          result.correlation,
          result.side_to_mid_db,
        )
      })
    } else if ch >= 2 {
      let ctx = PcmContext {
        interleaved,
        channels: ch,
        now_sec,
        loudness_weights: selected_weights.clone(),
        dialogue_channel_roles: None,
        vectorscope_pair: (0, 1),
        spectrum_channel: SpectrumChannelSel::default(),
        spectrum_view: SpectrumView::default(),
        dialogue_gating,
        dialogue_vad_engine,
      };
      self.scalar_vectorscope.push_pcm(&ctx);
      let metrics = self.scalar_vectorscope.metrics();
      Some((0, 1, metrics.correlation, metrics.side_to_mid_db))
    } else {
      // A mono stream has no pair to correlate; its reading stays absent.
      None
    };
    if self.is_file_mode() {
      // Stats and the visual row must describe the same PCM, even when
      // delivery batches several checkpoints or EOF adds a partial row.
      self.last_file_vectorscope = primary_vectorscope_summary;
      let push_timestamp_ms = self.timestamp_ms();
      let timeline = self.file_timeline.as_mut().expect("file timeline");
      let checkpoint_ms = if draining_file {
        timeline.final_visual_checkpoint_due()
      } else {
        (!interleaved.is_empty() && timeline.visual_checkpoint_due(push_timestamp_ms))
          .then_some(push_timestamp_ms)
      };
      if let Some(timestamp_ms) = checkpoint_ms {
        self.queue_file_visual_checkpoint(
          timestamp_ms,
          analysis_requests,
          primary_vectorscope_summary,
          std::mem::take(&mut spectrum_by_key),
        );
      }
    }

    let mut frame = self.push_pcm_f32_optional(
      interleaved,
      primary_vectorscope_summary,
      channel_selection,
      selected_weights,
      dialogue_gating,
      dialogue_vad_engine,
    )?;
    frame.spectrum_results_by_key = spectrum_results_by_key;
    frame.vectorscope_results_by_key = vectorscope_results_by_key;
    // The runtime lends its persistent row; clone it only after a frame has passed the emit gate.
    frame.stereo_map_results_by_key = analysis_requests
      .stereo_map
      .iter()
      .filter_map(|request| {
        self
          .shared_spectral_runtime
          .stereo_map_output(&request.key)
          .map(|output| {
            (
              request.key.clone(),
              stereo_map_result_from_shared_output(output),
            )
          })
      })
      .collect();
    // The grid rides along only when the UI could be without it: the first frame that carries band
    // rows, and once a second after that in case the one carrying it was dropped. A frame with no
    // band rows never carries it -- there is nothing for the UI to plot against yet. Spectrum and
    // Stereo Map rows share this one grid; see `AudioFramePayload::band_grid_id`.
    frame.band_grid_id = self.band_grid_id;
    let has_band_rows =
      !frame.spectrum_results_by_key.is_empty() || !frame.stereo_map_results_by_key.is_empty();
    if !has_band_rows {
      frame.band_grid_centers_hz = Vec::new();
    } else {
      // Counted before the test, so consecutive sends sit exactly BAND_GRID_RESEND_FRAMES apart.
      self.frames_since_band_grid_send += 1;
      if self.frames_since_band_grid_send >= BAND_GRID_RESEND_FRAMES {
        frame.band_grid_centers_hz = self.band_grid.clone();
        self.frames_since_band_grid_send = 0;
      } else {
        frame.band_grid_centers_hz = Vec::new();
      }
    }

    if self.is_file_mode() {
      return Some(frame);
    }

    let spectral_waveform_metrics = analysis_requests.spectral_waveform.then(|| {
      self
        .shared_spectral_runtime
        .spectral_waveform_metrics(self.channels.max(1) as usize)
    });

    // Visual rows have their own cadence, so do not duplicate the large primitive arrays for
    // ordinary live frames that carry no visual checkpoint.
    let stereo_map_by_key = if frame.visual_hist_tick.is_some() {
      analysis_requests
        .stereo_map
        .iter()
        .filter_map(|request| {
          frame
            .stereo_map_results_by_key
            .get(&request.key)
            .map(|result| (request.key.clone(), stereo_map_visual_from_result(result)))
        })
        .collect::<Vec<_>>()
    } else {
      Vec::new()
    };

    if let Some(entry) = frame.visual_hist_tick.as_mut() {
      if analysis_requests.spatial_frequency {
        entry.spatial_bands = self
          .shared_spectral_runtime
          .spatial_frequency_bands(usize::from(self.channels));
      }
      entry.spectrum_by_key = spectrum_by_key.iter().cloned().collect();
      entry.vectorscope_by_key = self.vectorscope_visual_rows(analysis_requests);
      entry.stereo_map_by_key = stereo_map_by_key.iter().cloned().collect();
      if let Some((dominant_frequency_hz, spectral_centroid_hz, tonality)) =
        &spectral_waveform_metrics
      {
        entry
          .dominant_frequency_hz
          .clone_from(dominant_frequency_hz);
        entry.spectral_centroid_hz.clone_from(spectral_centroid_hz);
        entry.tonality.clone_from(tonality);
      }
    }
    Some(frame)
  }

  fn vectorscope_visual_rows(
    &mut self,
    analysis_requests: &AnalysisRequests,
  ) -> HashMap<String, VectorscopeVisualEntry> {
    analysis_requests
      .vectorscope
      .iter()
      .filter_map(|request| {
        self.vectorscope_by_key.get_mut(&request.key).map(|meter| {
          let (metrics, pairs) = meter.get_history_pairs(VS_HISTORY_POINTS);
          (
            request.key.clone(),
            VectorscopeVisualEntry {
              pairs,
              correlation: metrics.correlation,
              side_to_mid_db: metrics.side_to_mid_db,
              mid_energy: metrics.mid_energy,
              side_energy: metrics.side_energy,
            },
          )
        })
      })
      .collect()
  }

  fn queue_file_visual_checkpoint(
    &mut self,
    timestamp_ms: u64,
    analysis_requests: &AnalysisRequests,
    vectorscope_summary: Option<(u16, u16, f64, f64)>,
    spectrum_by_key: Vec<(String, SpectrumVisualEntry)>,
  ) {
    // Capture the rows while their media timestamp is current. Frame delivery can drain multiple
    // checkpoints at once, depending on decode speed and the wall-clock frame throttle.
    let waveform = self.waveform.take_visual();
    let stereo_map_by_key = analysis_requests
      .stereo_map
      .iter()
      .filter_map(|request| {
        self
          .shared_spectral_runtime
          .stereo_map_output(&request.key)
          .map(|output| {
            (
              request.key.clone(),
              stereo_map_visual_from_shared_output(output),
            )
          })
      })
      .collect();
    let vectorscope_by_key = self.vectorscope_visual_rows(analysis_requests);
    let (dominant_frequency_hz, spectral_centroid_hz, tonality) =
      if analysis_requests.spectral_waveform {
        self
          .shared_spectral_runtime
          .spectral_waveform_metrics(usize::from(self.channels.max(1)))
      } else {
        Default::default()
      };
    let (_, _, correlation, side_to_mid_db) =
      vectorscope_summary.unwrap_or((0, 1, f64::NEG_INFINITY, f64::NEG_INFINITY));
    self
      .file_timeline
      .as_mut()
      .expect("file timeline")
      .queue_visual(VisualHistEntry {
        timestamp_ms,
        waveform_min: waveform.min,
        waveform_max: waveform.max,
        waveform_sub_pairs: Vec::new(),
        spatial_bands: if analysis_requests.spatial_frequency {
          self
            .shared_spectral_runtime
            .spatial_frequency_bands(usize::from(self.channels))
        } else {
          Vec::new()
        },
        dominant_frequency_hz,
        spectral_centroid_hz,
        tonality,
        correlation,
        side_to_mid_db,
        spectrum_by_key: spectrum_by_key.into_iter().collect(),
        vectorscope_by_key,
        stereo_map_by_key,
      });
  }

  /// File-analysis variant: sets the current media time before pushing PCM so all emitted
  /// timestamps (frame, loudness history, visual history) reflect the decoded position.
  #[allow(clippy::too_many_arguments)]
  pub fn push_pcm_f32_with_requests_at_media_time(
    &mut self,
    interleaved: &[f32],
    analysis_requests: &AnalysisRequests,
    channel_selection: Option<ChannelSelection>,
    dialogue_gating: bool,
    dialogue_vad_engine: VadEngineKind,
    media_time_ms: u64,
  ) -> Option<AudioFramePayload> {
    self
      .file_timeline
      .as_mut()
      .expect("media-time push requires a file pipeline")
      .begin_push(media_time_ms, !interleaved.is_empty());
    let frame = self.push_pcm_f32_with_requests(
      interleaved,
      analysis_requests,
      channel_selection,
      dialogue_gating,
      dialogue_vad_engine,
    );
    self
      .file_timeline
      .as_mut()
      .expect("media-time push requires a file pipeline")
      .end_push();
    frame
  }

  /// Drain any buffered file-mode history ticks into a final frame after end-of-stream.
  /// Returns `None` if not in file mode or if both queues are empty.
  ///
  /// Takes the live `analysis_requests` so the flushed frame carries real per-request-key
  /// spectrum/vectorscope results (each meter's retained last_output). Passing empty requests here
  /// would clear `spectrum_results_by_key`/`vectorscope_results_by_key`, leaving the post-completion
  /// "latest" view blank for the request-keyed Spectrum/Vectorscope panels.
  pub fn flush_file_batch(
    &mut self,
    analysis_requests: &AnalysisRequests,
  ) -> Option<AudioFramePayload> {
    self.queue_final_file_loudness_checkpoint();
    if !self
      .file_timeline
      .as_ref()
      .is_some_and(|timeline| timeline.has_pending() || timeline.needs_final_visual_checkpoint())
    {
      return None;
    }
    // Force the wall-clock throttle to expire so the next push assembles and emits a frame.
    self.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    // Push empty PCM through the normal path; DSP state is unchanged (no samples), so each meter's
    // last_output is retained, and the frame assembly code drains both batch queues into the payload.
    self.process_pcm(
      &[],
      analysis_requests,
      self.last_channel_selection.clone(),
      self.last_dialogue_gating,
      self.last_dialogue_vad_engine,
      PcmArrival::FileEnd,
    )
  }

  fn fold_loudness_max(&mut self, momentary_max: f64, short_term_max: f64) {
    if momentary_max.is_finite() {
      self.m_max = self.m_max.max(momentary_max);
    }
    if short_term_max.is_finite() {
      self.st_max = self.st_max.max(short_term_max);
    }
  }

  fn queue_final_file_loudness_checkpoint(&mut self) {
    // A file rarely ends on a 100 ms boundary; windows ending in its last partial block are
    // complete windows and count toward the maxima, and its samples toward True Peak Max, as they
    // do in `SummaryMeter::finish`.
    if self.file_timeline.is_some() {
      let (momentary_max, short_term_max) = self.loudness.partial_block_max();
      self.fold_loudness_max(momentary_max, short_term_max);
      self.tp_max_db = self.tp_max_db.max(self.loudness.true_peak_max());
    }
    let Some(timeline) = self.file_timeline.as_mut() else {
      return;
    };
    if let Some(timestamp_ms) = timeline.final_loudness_checkpoint_due() {
      self.queue_file_meter_row(timestamp_ms);
    }
  }

  fn queue_file_meter_row(&mut self, timestamp_ms: u64) {
    // Even a file shorter than one loudness block has measured peaks and a waveform.
    let lb = self.last_loudness.as_ref();
    let unavailable = f64::NEG_INFINITY;
    let checkpoint = PendingFileLoudnessCheckpoint {
      vectorscope: self.last_file_vectorscope,
      momentary: lb.map_or(unavailable, |l| l.momentary),
      short_term: lb.map_or(unavailable, |l| l.short_term),
      integrated: lb.map_or(unavailable, |l| l.integrated),
      lra: lb.map_or(0.0, |l| l.lra),
      m_max: self.m_max,
      st_max: self.st_max,
      true_peak_l: lb.map_or(unavailable, |l| l.true_peak_l),
      true_peak_r: lb.map_or(unavailable, |l| l.true_peak_r),
      true_peak_max: self.tp_max_db.max(self.loudness.true_peak_max()),
      true_peak_max_by_channel: self.loudness.true_peak_max_by_channel(self.channels),
      sample_peak_max_by_channel: self.loudness.sample_peak_max_by_channel(self.channels),
      dialogue_integrated: lb.map_or(unavailable, |l| l.dialogue_integrated),
      dialogue_lra: lb.map_or(unavailable, |l| l.dialogue_lra),
      dialogue_percent: lb.map_or(unavailable, |l| l.dialogue_percent),
      timestamp_ms,
      rms_db: self.rms_window.db_per_channel(),
      waveform: self.waveform.take_history(),
    };
    self
      .file_timeline
      .as_mut()
      .expect("file timeline")
      .queue_loudness(checkpoint);
  }

  #[allow(clippy::too_many_arguments)]
  fn push_pcm_f32_optional(
    &mut self,
    interleaved: &[f32],
    vectorscope_summary: Option<(u16, u16, f64, f64)>,
    channel_selection: Option<ChannelSelection>,
    selected_weights: Option<Vec<f64>>,
    dialogue_gating: bool,
    dialogue_vad_engine: VadEngineKind,
  ) -> Option<AudioFramePayload> {
    let now_sec = self.spectral_now_sec();
    let ch = self.channels.max(1);
    let dialogue_channel_roles = resolved_dialogue_roles(ch, channel_selection.as_ref());
    let (pair_x, pair_y) = vectorscope_summary
      .map(|(x, y, _, _)| (x, y))
      .unwrap_or((0, 1));

    if dialogue_gating != self.last_dialogue_gating
      || dialogue_vad_engine != self.last_dialogue_vad_engine
    {
      self.loudness.reset_dialogue();
      self.last_dialogue_gating = dialogue_gating;
      self.last_dialogue_vad_engine = dialogue_vad_engine;
      if let Some(block) = self.last_loudness.as_mut() {
        block.clear_dialogue();
      }
    }

    if channel_selection != self.last_channel_selection {
      self.loudness.reset_for_channel_selection();
      self.last_loudness = None;
      self.pending_loudness_hist = None;
      self.m_max = f64::NEG_INFINITY;
      self.st_max = f64::NEG_INFINITY;
      self.last_channel_selection = channel_selection.clone();
    }

    let (loudness_layout, loudness_layout_known) =
      loudness_layout_meta(ch, channel_selection.as_ref());
    if self.last_loudness_layout.0 != loudness_layout
      || self.last_loudness_layout.1 != loudness_layout_known
    {
      self.last_loudness_layout = (loudness_layout.clone(), loudness_layout_known);
    }

    // --- PCM intake: uniform push through Meter trait ---
    let ctx = PcmContext {
      interleaved,
      channels: ch,
      now_sec,
      loudness_weights: selected_weights,
      dialogue_channel_roles,
      vectorscope_pair: (pair_x, pair_y),
      spectrum_channel: SpectrumChannelSel::default(),
      spectrum_view: SpectrumView::default(),
      dialogue_gating,
      dialogue_vad_engine,
    };
    self.loudness.push_pcm(&ctx);
    self.rms_window.push_interleaved(interleaved, ch);

    // --- Apply loudness block if a new one arrived ---
    if let Some(lb) = self.loudness.take_block() {
      self.apply_loudness_block(&lb);
    }

    // --- Sample peak (stereo L/R for history) ---
    let (sl, sr) = if ch == 1 {
      sample_peak_db_mono(interleaved)
    } else {
      sample_peak_db_interleaved(interleaved, self.channels)
    };

    if sl.is_finite() {
      self.sample_peak_max_l = self.sample_peak_max_l.max(sl);
    }
    if sr.is_finite() {
      self.sample_peak_max_r = self.sample_peak_max_r.max(sr);
    }
    // A checkpoint-only EOF flush must retain the previous frame's peaks.
    // Start a fresh window only when the next real file samples arrive.
    if self.is_file_mode() && !interleaved.is_empty() {
      self.last_file_samples = Some((sl, sr));
      if self.file_peaks_emitted {
        self.frame_peak_abs.fill(0.0);
        self.file_peaks_emitted = false;
      }
    }
    fold_sample_peak_abs_per_channel_interleaved(interleaved, &mut self.frame_peak_abs);

    // In file mode, pending_loudness_hist is never set (ticks go to the file timeline),
    // so force_frame is always false. The wall-clock throttle governs emit cadence.
    let force_frame = !self.is_file_mode() && self.pending_loudness_hist.is_some();
    if !force_frame && self.last_frame_emit.elapsed().as_millis() < FRAME_EMIT_MS {
      return None;
    }
    self.last_frame_emit = Instant::now();

    // --- Assemble frame ---
    let lb = self.last_loudness.clone();
    let precision_limited = lb.as_ref().map_or(0, |l| l.precision_limited);
    let (lm, lst, integ, lra, tpl, tpr, _tpg) = match &lb {
      Some(l) => (
        l.momentary,
        l.short_term,
        l.integrated,
        l.lra,
        l.true_peak_l,
        l.true_peak_r,
        l.true_peak,
      ),
      None => (
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        0.0,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
      ),
    };

    // Top-level correlation is the shared scalar read by stats/snapshots: the first vectorscope
    // request's reading, or the Ch1/Ch2 scalar meter's when no request exists.
    let corr = vectorscope_summary
      .map(|(_, _, correlation, _)| correlation)
      .unwrap_or(f64::NEG_INFINITY);
    let side_to_mid_db = vectorscope_summary
      .map(|(_, _, _, side_to_mid_db)| side_to_mid_db)
      .unwrap_or(f64::NEG_INFINITY);

    let sample_peak_max_by_channel = self.loudness.sample_peak_max_by_channel(self.channels);
    let true_peak_max_by_channel = self.loudness.true_peak_max_by_channel(self.channels);
    // The live marker and the channel readouts include the same in-flight block.
    self.tp_max_db = self.tp_max_db.max(self.loudness.true_peak_max());
    let peak_db: Vec<f64> = self
      .frame_peak_abs
      .iter()
      .copied()
      .map(linear_peak_to_db)
      .collect();
    let (sl, sr) = if self.is_file_mode() {
      self.file_peaks_emitted = true;
      self.last_file_samples.unwrap_or((sl, sr))
    } else {
      self.frame_peak_abs.fill(0.0);
      (sl, sr)
    };
    let rms_db = self.rms_window.db_per_channel();

    let dialogue_integrated = lb
      .as_ref()
      .map(|l| l.dialogue_integrated)
      .unwrap_or(f64::NEG_INFINITY);
    let dialogue_percent = lb
      .as_ref()
      .map(|l| l.dialogue_percent)
      .unwrap_or(f64::NEG_INFINITY);
    let dialogue_lra = lb
      .as_ref()
      .map(|l| l.dialogue_lra)
      .unwrap_or(f64::NEG_INFINITY);

    // One reading for the whole emit: the frame, its nested visual tick and the loudness tick all
    // describe the same instant, and `timestamp_ms()` is a wall-clock read in live mode. Reading it
    // per structure let a millisecond boundary fall between two of them, which is a real (if
    // harmless) inconsistency in the emitted history and made
    // `production_spectrum_payload_matches_legacy_...` fail under a loaded parallel suite.
    let emit_timestamp_ms = self.timestamp_ms();

    let loudness_hist_tick = if let Some((m, st)) = self.pending_loudness_hist.take() {
      let entry = MeterHistoryEntry {
        timestamp_ms: emit_timestamp_ms,
        rms_db: rms_db.clone(),
        lufs_momentary: m,
        lufs_short_term: st,
        lufs_m_max: self.m_max,
        lufs_st_max: self.st_max,
        integrated: integ,
        precision_limited,
        lra,
        dialogue_integrated,
        dialogue_percent,
        dialogue_lra,
        dialogue_active_now: self.last_dialogue_gating && self.loudness.speech_now(),
        true_peak_l: tpl,
        true_peak_r: tpr,
        true_peak_max_dbtp: self.tp_max_db,
        true_peak_max_by_channel: true_peak_max_by_channel.clone(),
        sample_peak_max_by_channel: sample_peak_max_by_channel.clone(),
        sample_l_db: sl,
        sample_r_db: sr,
        sample_peak_max_l: self.sample_peak_max_l,
        sample_peak_max_r: self.sample_peak_max_r,
        correlation: corr,
        side_to_mid_db,
        vectorscope_pair_x: pair_x,
        vectorscope_pair_y: pair_y,
        loudness_layout: loudness_layout.clone(),
        loudness_layout_known,
        auto_channel_roles: self.source_channel_roles.clone(),
        waveform_min: Vec::new(),
        waveform_max: Vec::new(),
        waveform_sub_pairs: Vec::new(),
        waveform_sub_count: 0,
      };
      Some(entry)
    } else {
      None
    };

    let visual_hist_tick = {
      let now = Instant::now();
      // In file mode, visual ticks were already queued into the file timeline above.
      if !self.is_file_mode()
        && now.duration_since(self.last_visual_emit).as_millis() >= VISUAL_EMIT_MS
      {
        self.last_visual_emit = now;
        let visual_corr = vectorscope_summary
          .map(|(_, _, correlation, _)| correlation)
          .unwrap_or(f64::NEG_INFINITY);
        let visual_side_to_mid_db = vectorscope_summary
          .map(|(_, _, _, side_to_mid_db)| side_to_mid_db)
          .unwrap_or(f64::NEG_INFINITY);

        Some(VisualHistEntry {
          timestamp_ms: emit_timestamp_ms,
          waveform_min: Vec::new(),
          waveform_max: Vec::new(),
          waveform_sub_pairs: Vec::new(),
          spatial_bands: Vec::new(),
          dominant_frequency_hz: Vec::new(),
          spectral_centroid_hz: Vec::new(),
          tonality: Vec::new(),
          correlation: visual_corr,
          side_to_mid_db: visual_side_to_mid_db,
          spectrum_by_key: HashMap::new(),
          vectorscope_by_key: HashMap::new(),
          stereo_map_by_key: HashMap::new(),
        })
      } else {
        None
      }
    };

    // File mode: drain queued loudness and visual ticks into per-frame batches.
    // Each entry keeps the media-time timestamp that was stamped when it was queued.
    let (loudness_hist_batch, visual_hist_batch) =
      if let Some(timeline) = self.file_timeline.as_mut() {
        let (pending_loudness, pending_visual) = timeline.drain();
        let mut loudness_batch = Vec::new();
        for checkpoint in pending_loudness {
          // Batch delivery can lag several checkpoints. Mono mirrors its first channel.
          let peaks = &checkpoint.sample_peak_max_by_channel;
          let sample_peak_max_l = peaks[0];
          let sample_peak_max_r = peaks.get(1).copied().unwrap_or(sample_peak_max_l);
          let local_peak = |channel: usize| {
            let wave = &checkpoint.waveform;
            let magnitude = wave.min[channel].abs().max(wave.max[channel].abs());
            linear_peak_to_db(f64::from(magnitude))
          };
          let (pair_x, pair_y, correlation, side_to_mid_db) =
            checkpoint
              .vectorscope
              .unwrap_or((0, 1, f64::NEG_INFINITY, f64::NEG_INFINITY));
          loudness_batch.push(MeterHistoryEntry {
            timestamp_ms: checkpoint.timestamp_ms,
            rms_db: checkpoint.rms_db,
            lufs_momentary: checkpoint.momentary,
            lufs_short_term: checkpoint.short_term,
            lufs_m_max: checkpoint.m_max,
            lufs_st_max: checkpoint.st_max,
            integrated: checkpoint.integrated,
            precision_limited: 0,
            lra: checkpoint.lra,
            dialogue_integrated: checkpoint.dialogue_integrated,
            dialogue_percent: checkpoint.dialogue_percent,
            dialogue_lra: checkpoint.dialogue_lra,
            dialogue_active_now: self.last_dialogue_gating && self.loudness.speech_now(),
            true_peak_l: checkpoint.true_peak_l,
            true_peak_r: checkpoint.true_peak_r,
            true_peak_max_dbtp: checkpoint.true_peak_max,
            true_peak_max_by_channel: checkpoint.true_peak_max_by_channel,
            sample_l_db: local_peak(0),
            sample_r_db: local_peak(usize::from(peaks.len() > 1)),
            sample_peak_max_by_channel: checkpoint.sample_peak_max_by_channel,
            sample_peak_max_l,
            sample_peak_max_r,
            correlation,
            side_to_mid_db,
            vectorscope_pair_x: pair_x,
            vectorscope_pair_y: pair_y,
            loudness_layout: loudness_layout.clone(),
            loudness_layout_known,
            auto_channel_roles: self.source_channel_roles.clone(),
            waveform_min: checkpoint.waveform.min,
            waveform_max: checkpoint.waveform.max,
            waveform_sub_pairs: checkpoint.waveform.sub_pairs,
            waveform_sub_count: checkpoint.waveform.sub_count,
          });
        }

        (loudness_batch, pending_visual)
      } else {
        (Vec::new(), Vec::new())
      };

    // The meter worker already has an outgoing frame. Drain complete PCM blocks even
    // between visual checkpoints, leaving partial blocks for the next frame.
    let waveform_blocks = self
      .live_waveform
      .as_mut()
      .map_or_else(Vec::new, LiveWaveformAccumulator::take_batches);
    let frame = AudioFramePayload {
      // Stamped by the caller once the frame is known to be emitted; see the band-grid block there.
      band_grid_id: 0,
      band_grid_centers_hz: Vec::new(),
      peak_db,
      rms_db,
      true_peak_max_dbtp: self.tp_max_db,
      true_peak_max_by_channel,
      sample_peak_max_by_channel,
      lufs_momentary: lm,
      lufs_short_term: lst,
      lufs_m_max: self.m_max,
      lufs_st_max: self.st_max,
      integrated: integ,
      precision_limited,
      lra,
      true_peak_l: tpl,
      true_peak_r: tpr,
      sample_l_db: sl,
      sample_r_db: sr,
      correlation: corr,
      side_to_mid_db,
      vectorscope_pair_x: pair_x,
      vectorscope_pair_y: pair_y,
      spectrum_results_by_key: HashMap::new(),
      vectorscope_results_by_key: HashMap::new(),
      stereo_map_results_by_key: HashMap::new(),
      loudness_layout,
      loudness_layout_known,
      auto_channel_roles: self.source_channel_roles.clone(),
      timestamp_ms: emit_timestamp_ms,
      // Assigned by the capture bridge when the frame is actually sent (see run_meter_pipeline_bridge_thread).
      seq: 0,
      loudness_hist_tick,
      visual_hist_tick,
      waveform_blocks,
      dialogue_integrated,
      dialogue_percent,
      dialogue_lra,
      dialogue_active_now: self.last_dialogue_gating && self.loudness.speech_now(),
      dialogue_detection_error: self
        .last_dialogue_gating
        .then(|| self.loudness.dialogue_detection_error())
        .flatten()
        .map(str::to_string),
      loudness_hist_batch,
      visual_hist_batch,
    };
    Some(frame)
  }

  fn apply_loudness_block(&mut self, lb: &LoudnessBlock) {
    // The block's sample-accurate maxima, not its boundary readings: a burst between two 100 ms
    // readings would otherwise read up to ~0.5 dB low (EBU Tech 3341 cases 13 and 14).
    self.fold_loudness_max(lb.momentary_max, lb.short_term_max);
    if lb.true_peak.is_finite() {
      self.tp_max_db = self.tp_max_db.max(lb.true_peak);
    }
    self.last_loudness = Some(lb.clone());
    // Keep appending history during digital silence (M/S are -inf from zero energy) so the chart
    // and snapshot ring continue to advance while capture is running.
    if self.is_file_mode() {
      // Offline file analysis decodes far faster than real time, so gate history ticks by MEDIA
      // time, not wall clock -- otherwise the whole file collapses into a couple of wall-clock
      // windows and almost every tick is dropped. Queue the tick without forcing a frame; the batch
      // is drained when the frame throttle next allows a frame (or on flush_file_batch).
      let ts = self.timestamp_ms();
      let checkpoint_due = self
        .file_timeline
        .as_mut()
        .expect("file timeline")
        .loudness_checkpoint_due(ts);
      if !checkpoint_due {
        return;
      }
      // The final chunk can include a sub-millisecond tail after the block boundary.
      let (momentary, short_term) = self.loudness.partial_block_max();
      self.fold_loudness_max(momentary, short_term);
      self.queue_file_meter_row(ts);
      return;
    }
    // Live: every loudness block is exactly 100 ms of audio, so each one is a history row. Do not
    // gate this on wall clock: blocks close whenever PCM is drained, and a slow build drains queued
    // callbacks back to back, so a wall-clock gate drops rows and compresses the time axis.
    self.pending_loudness_hist = Some((lb.momentary, lb.short_term));
  }
}

#[cfg(test)]
impl MeterPipeline {
  fn spectral_plan_for_test(
    &self,
    analysis_requests: &AnalysisRequests,
  ) -> crate::dsp::spectral_plan::SpectralPlan {
    crate::dsp::spectral_plan::plan_analysis_requests(self.channels, analysis_requests)
  }

  pub(crate) fn push_shared_runtime_for_test(
    &mut self,
    interleaved: &[f32],
    analysis_requests: &AnalysisRequests,
    dsp_time: SpectralDspTime,
  ) {
    self.push_shared_runtime_at_times_for_test(interleaved, analysis_requests, dsp_time, None);
  }

  fn push_shared_runtime_at_times_for_test(
    &mut self,
    interleaved: &[f32],
    analysis_requests: &AnalysisRequests,
    dsp_time: SpectralDspTime,
    checkpoint_time: Option<SpectralCheckpointTime>,
  ) {
    let plan = self.spectral_plan_for_test(analysis_requests);
    self.shared_spectral_runtime.update_plan(plan);
    self
      .shared_spectral_runtime
      .push_interleaved(interleaved, self.channels);
    for request in &analysis_requests.spectrum {
      let snapshot = self
        .shared_spectral_runtime
        .consumer_snapshot_at_dsp_time_for_test(&request.key, dsp_time);
      let output_present = snapshot
        .as_ref()
        .is_some_and(|snapshot| snapshot.output_present);
      if output_present {
        self
          .shared_spectral_last_dsp_time_sec
          .insert(request.key.clone(), dsp_time.as_seconds());
      }
      if let Some(snapshot) = snapshot {
        self
          .shared_spectral_cached_snapshots
          .insert(request.key.clone(), snapshot);
      }
      if let Some(checkpoint_time) = checkpoint_time.filter(|_| !interleaved.is_empty()) {
        let timestamp_ms = checkpoint_time.as_millis();
        self
          .shared_spectral_file_attempts
          .entry(request.key.clone())
          .or_default()
          .push((timestamp_ms, output_present));
        if output_present {
          self
            .shared_spectral_output_checkpoints
            .entry(request.key.clone())
            .or_default()
            .push(timestamp_ms);
        }
      }
    }
  }

  pub(crate) fn shared_runtime_snapshot_for_test(
    &mut self,
    key: &str,
    now_sec: f64,
  ) -> Option<crate::dsp::shared_spectral_engine::RuntimeConsumerSnapshot> {
    self
      .shared_spectral_runtime
      .consumer_snapshot_for_test(key, now_sec)
  }

  pub(crate) fn shared_runtime_sample_clock_for_test(&self) -> u64 {
    self.shared_spectral_runtime.sample_clock_for_test()
  }

  fn stereo_map_consume_counts_for_test(&self, key: &str) -> Option<[u64; 3]> {
    self
      .shared_spectral_runtime
      .stereo_map_consume_counts_for_test(key)
  }

  pub(crate) fn shared_runtime_last_output_dsp_time_for_test(&self, key: &str) -> Option<f64> {
    self.shared_spectral_last_dsp_time_sec.get(key).copied()
  }

  pub(crate) fn shared_runtime_cached_snapshot_for_test(
    &self,
    key: &str,
  ) -> Option<RuntimeConsumerSnapshot> {
    self.shared_spectral_cached_snapshots.get(key).cloned()
  }

  pub(crate) fn set_dsp_time_for_test(&mut self, dsp_time: SpectralDspTime) {
    self.dsp_time_override = Some(dsp_time);
  }

  pub(crate) fn set_file_media_time_for_test(&mut self, media_time_ms: u64) {
    self
      .file_timeline
      .as_mut()
      .expect("test media time requires a file pipeline")
      .begin_push(media_time_ms, false);
  }

  pub(crate) fn shared_runtime_file_attempts_for_test(&self, key: &str) -> Vec<(u64, bool)> {
    self
      .shared_spectral_file_attempts
      .get(key)
      .cloned()
      .unwrap_or_default()
  }

  pub(crate) fn shared_runtime_output_checkpoints_for_test(&self, key: &str) -> Vec<u64> {
    self
      .shared_spectral_output_checkpoints
      .get(key)
      .cloned()
      .unwrap_or_default()
  }

  fn shared_runtime_lifecycle_for_test(
    &self,
  ) -> crate::dsp::shared_spectral_engine::RuntimeLifecycleSnapshot {
    self.shared_spectral_runtime.lifecycle_snapshot_for_test()
  }
}

#[cfg(test)]
mod tests {
  mod history_replay;
  use super::*;

  #[test]
  fn planner_inspection_uses_current_spectrum_requests_and_pipeline_channel_count() {
    use crate::dsp::spectral_plan::TransformStreamId;
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let pipeline = MeterPipeline::new(48_000, 2);
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: "active-single".to_string(),
        channel: SpectrumAnalysisChannel::Single { ch: 99 },
        view: "combined".to_string(),
        speed_percent: 50.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };

    let active_plan = pipeline.spectral_plan_for_test(&requests);
    assert_eq!(
      active_plan.streams,
      vec![TransformStreamId::Physical(1)],
      "selection must clamp to this pipeline's channel count"
    );
    assert_eq!(active_plan.consumers.len(), 1);
    assert_eq!(active_plan.consumers[0].request_key, "active-single");

    let empty_plan = pipeline.spectral_plan_for_test(&AnalysisRequests::default());
    assert!(empty_plan.streams.is_empty());
    assert!(empty_plan.consumers.is_empty());
    assert!(!empty_plan
      .consumers
      .iter()
      .any(|binding| binding.request_key == "active-single"));
  }

  fn combined_request(key: &str) -> crate::ipc::types::SpectrumAnalysisRequest {
    crate::ipc::types::SpectrumAnalysisRequest {
      key: key.to_string(),
      channel: crate::ipc::types::SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      view: "combined".to_string(),
      speed_percent: 50.0,
      octave_smoothing: "off".to_string(),
    }
  }

  fn stereo_map_request(key: &str) -> crate::ipc::types::StereoMapAnalysisRequest {
    crate::ipc::types::StereoMapAnalysisRequest {
      key: key.to_string(),
      pair: crate::ipc::types::StereoMapAnalysisPair {
        first: 0,
        second: 1,
      },
      speed_percent: 50.0,
      octave_smoothing: "off".to_string(),
    }
  }

  fn deterministic_stereo(frames: usize, start_clock: u64) -> Vec<f32> {
    let sample = |clock: u64, seed: u32| {
      let mut value = (clock as u32).wrapping_add(seed);
      value ^= value >> 16;
      value = value.wrapping_mul(0x7FEB_352D);
      value ^= value >> 15;
      value = value.wrapping_mul(0x846C_A68B);
      value ^= value >> 16;
      (value as f32 / u32::MAX as f32) * 2.0 - 1.0
    };
    (0..frames)
      .flat_map(|offset| {
        let clock = start_clock + offset as u64;
        [sample(clock, 0x1234_5678), sample(clock, 0x8765_4321)]
      })
      .collect()
  }

  fn assert_visible_rows_close(actual: &[f64], expected: &[f64], checkpoint: &str, row: &str) {
    // Same route-specific bound as `spectrum_differential`: physical-pair Combined combines
    // already-rounded complex f32 bins, while the direct stream combines f32 PCM before FFT.
    const DIRECT_TO_PHYSICAL_TOLERANCE_DB: f64 = 0.0225;
    assert_eq!(actual.len(), expected.len(), "{checkpoint} {row} shape");
    for (index, (&actual, &expected)) in actual.iter().zip(expected).enumerate() {
      assert!(
        (actual - expected).abs() <= DIRECT_TO_PHYSICAL_TOLERANCE_DB,
        "{checkpoint} {row}[{index}]: actual={actual}, expected={expected}"
      );
    }
  }

  fn assert_visible_checkpoint(
    runtime: &mut SharedSpectralRuntime,
    reference: &mut SharedSpectralRuntime,
    clock: u64,
    expected_identity: Option<u64>,
    expected_state_epoch: Option<u64>,
    previous_last_time: f64,
    checkpoint: &str,
  ) -> (u64, u64, f64) {
    let now_sec = clock as f64 / 48_000.0;
    let actual = runtime
      .consumer_snapshot_for_test("combined", now_sec)
      .unwrap_or_else(|| panic!("{checkpoint}: transitioning output is blank"));
    let expected = reference
      .consumer_snapshot_for_test("combined", now_sec)
      .unwrap_or_else(|| panic!("{checkpoint}: uninterrupted reference is blank"));

    assert_eq!(actual.request_key, "combined", "{checkpoint} request key");
    if let Some(identity) = expected_identity {
      assert_eq!(actual.identity, identity, "{checkpoint} consumer identity");
    }
    if let Some(epoch) = expected_state_epoch {
      assert_eq!(
        actual.state.state_epoch, epoch,
        "{checkpoint} consumer DSP state was recreated"
      );
    }
    assert!(actual.output_present, "{checkpoint} output presence");
    assert_eq!(
      actual.centers_hz.len(),
      actual.smooth_db.len(),
      "{checkpoint} smooth/grid shape"
    );
    assert_eq!(
      actual.centers_hz.len(),
      actual.peak_db.len(),
      "{checkpoint} peak/grid shape"
    );
    assert!(!actual.centers_hz.is_empty(), "{checkpoint} empty grid");
    assert_eq!(
      actual.centers_hz, expected.centers_hz,
      "{checkpoint} frequency grid"
    );
    assert_visible_rows_close(&actual.smooth_db, &expected.smooth_db, checkpoint, "smooth");
    assert_visible_rows_close(&actual.peak_db, &expected.peak_db, checkpoint, "peak");

    assert_eq!(
      actual.state.ema_initialized, [true; 3],
      "{checkpoint} all resolution EMAs"
    );
    assert!(
      actual.state.envelope_last_time > previous_last_time,
      "{checkpoint} envelope time did not advance: previous={}, current={}",
      previous_last_time,
      actual.state.envelope_last_time
    );
    assert_eq!(
      actual.state.envelope_last_time, now_sec,
      "{checkpoint} envelope time"
    );
    assert_eq!(
      actual.state.peak_hold_len,
      actual.peak_db.len(),
      "{checkpoint} peak hold shape"
    );
    assert!(
      actual.state.peak_hold_max_until >= now_sec,
      "{checkpoint} peak hold was not armed"
    );
    assert_eq!(
      actual.state.peak_hold_max_until, expected.state.peak_hold_max_until,
      "{checkpoint} peak hold diverged from uninterrupted state"
    );

    (
      actual.identity,
      actual.state.state_epoch,
      actual.state.envelope_last_time,
    )
  }

  fn push_both_to_clock(
    runtime: &mut SharedSpectralRuntime,
    reference: &mut SharedSpectralRuntime,
    from_clock: &mut u64,
    to_clock: u64,
  ) {
    assert!(to_clock >= *from_clock);
    let pcm = deterministic_stereo((to_clock - *from_clock) as usize, *from_clock);
    runtime.push_interleaved(&pcm, 2);
    reference.push_interleaved(&pcm, 2);
    *from_clock = to_clock;
  }

  #[test]
  fn shared_runtime_request_changes_start_new_keys_at_activation_and_preserve_unchanged_state() {
    use crate::dsp::spectral_plan::plan_spectral_requests;
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let unchanged = combined_request("unchanged");
    let added = SpectrumAnalysisRequest {
      key: "added".to_string(),
      channel: SpectrumAnalysisChannel::Single { ch: 0 },
      ..unchanged.clone()
    };
    let mut runtime = SharedSpectralRuntime::new(48_000.0);
    runtime.update_plan(plan_spectral_requests(
      2,
      std::slice::from_ref(&unchanged),
      &[],
    ));
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG, 0), 2);
    let before = runtime
      .consumer_snapshot_for_test("unchanged", 1.0)
      .expect("warmed unchanged consumer");

    runtime.update_plan(plan_spectral_requests(
      2,
      &[unchanged.clone(), added.clone()],
      &[],
    ));
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG - 1, FFT_BIG as u64), 2);
    let during = runtime
      .consumer_snapshot_for_test("unchanged", 1.5)
      .expect("unchanged output survives");
    assert_eq!(during.identity, before.identity);
    assert_eq!(during.state.state_epoch, before.state.state_epoch);
    assert!(
      runtime
        .consumer_snapshot_for_test("added", 1.5)
        .is_some_and(|snapshot| !snapshot.output_present),
      "a late key must not backfill from pre-activation PCM"
    );

    runtime.push_interleaved(&deterministic_stereo(1, (FFT_BIG * 2 - 1) as u64), 2);
    assert!(runtime
      .consumer_snapshot_for_test("added", 2.0)
      .is_some_and(|snapshot| snapshot.output_present));
    let removed_counts = runtime.consumer_counts_for_test("unchanged").unwrap();
    runtime.update_plan(plan_spectral_requests(2, std::slice::from_ref(&added), &[]));
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG, (FFT_BIG * 2) as u64), 2);
    assert_eq!(runtime.consumer_identity_for_test("unchanged"), None);
    assert_eq!(
      runtime.removed_consumer_counts_for_test("unchanged"),
      Some(removed_counts),
      "removed consumers must stop immediately"
    );
  }

  #[test]
  fn pipeline_clear_restarts_shared_runtime_warmup_and_is_repeatable_when_empty() {
    use crate::dsp::spectral_plan::{ProjectionKind, TransformStreamId};
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let combined = combined_request("combined");
    let secondary = SpectrumAnalysisRequest {
      key: "secondary".to_string(),
      channel: SpectrumAnalysisChannel::Pair { x: 2, y: 3 },
      view: "lr".to_string(),
      ..combined.clone()
    };
    let pair_need = SpectrumAnalysisRequest {
      key: "pair-need".to_string(),
      channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      view: "lr".to_string(),
      ..combined.clone()
    };
    let initial_requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![combined.clone(), secondary.clone()],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let transition_requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![combined, secondary, pair_need],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let pcm = vec![0.25_f32; FFT_BIG * 4];
    let mut pipeline = MeterPipeline::new(48_000, 4);
    pipeline.push_shared_runtime_for_test(
      &pcm,
      &initial_requests,
      SpectralDspTime::from_monotonic_seconds(1.0),
    );
    pipeline.push_shared_runtime_for_test(
      &[],
      &transition_requests,
      SpectralDspTime::from_monotonic_seconds(1.1),
    );

    let before_primary = pipeline
      .shared_runtime_snapshot_for_test("combined", 1.0)
      .expect("warmed shared consumer");
    let before_secondary = pipeline
      .shared_runtime_snapshot_for_test("secondary", 1.0)
      .expect("warmed secondary consumer");
    for state in [
      &before_primary.state.primary,
      before_secondary
        .state
        .secondary
        .as_ref()
        .expect("L/R secondary state"),
    ] {
      assert_eq!(state.ema_initialized, [true; 3]);
      assert!(state.psd.iter().all(|data| !data.is_empty()));
      assert!(!state.smooth_db.is_empty());
      assert!(!state.peak_db.is_empty());
      assert!(!state.peak_hold_until.is_empty());
      assert!(state.envelope_last_time > 0.0);
    }
    assert!(before_primary.output_present);
    assert!(!before_primary.smooth_db.is_empty());
    assert!(!before_primary.peak_db.is_empty());
    let lifecycle_before = pipeline.shared_runtime_lifecycle_for_test();
    assert_eq!(lifecycle_before.transition_count, 1);
    assert!(lifecycle_before.total_fft_count > 0);
    assert_eq!(lifecycle_before.sample_clock, FFT_BIG as u64);
    assert!(lifecycle_before.streams.iter().any(|stream| {
      stream.stream_id
        == TransformStreamId::Projection {
          first: 0,
          second: 1,
          kind: ProjectionKind::Combined,
        }
        && stream.all_three_ready
    }));
    assert!(lifecycle_before
      .streams
      .iter()
      .any(|stream| stream.stream_id == TransformStreamId::Physical(0) && !stream.all_three_ready));

    pipeline.clear_peak_and_history();
    pipeline.clear_peak_and_history();
    let cleared_primary = pipeline
      .shared_runtime_snapshot_for_test("combined", 0.0)
      .expect("clear retains active request configuration");
    let cleared_secondary = pipeline
      .shared_runtime_snapshot_for_test("secondary", 0.0)
      .expect("clear retains secondary request");
    assert_ne!(
      cleared_primary.state.state_epoch,
      before_primary.state.state_epoch
    );
    for state in [
      &cleared_primary.state.primary,
      cleared_secondary
        .state
        .secondary
        .as_ref()
        .expect("rebuilt L/R secondary state"),
    ] {
      assert_eq!(state.ema_initialized, [false; 3]);
      assert!(state.psd.iter().all(Vec::is_empty));
      assert!(state.smooth_db.is_empty());
      assert!(state.peak_db.is_empty());
      assert!(state.peak_hold_until.is_empty());
      assert_eq!(state.envelope_last_time, 0.0);
    }
    assert!(!cleared_primary.output_present);
    assert!(cleared_primary.smooth_db.is_empty());
    assert!(cleared_primary.peak_db.is_empty());
    let lifecycle_cleared = pipeline.shared_runtime_lifecycle_for_test();
    assert_eq!(lifecycle_cleared.transition_count, 0);
    assert_eq!(lifecycle_cleared.total_fft_count, 0);
    assert_eq!(lifecycle_cleared.sample_clock, 0);
    assert_eq!(
      lifecycle_cleared
        .streams
        .iter()
        .map(|stream| stream.stream_id)
        .collect::<Vec<_>>(),
      vec![
        TransformStreamId::Physical(0),
        TransformStreamId::Physical(1),
        TransformStreamId::Physical(2),
        TransformStreamId::Physical(3),
      ]
    );
    assert!(lifecycle_cleared
      .streams
      .iter()
      .all(|stream| !stream.all_three_ready && stream.fft_count == 0));

    pipeline.push_shared_runtime_for_test(
      &vec![0.25; (FFT_BIG - 1) * 4],
      &transition_requests,
      SpectralDspTime::from_monotonic_seconds(0.5),
    );
    for key in ["combined", "secondary", "pair-need"] {
      assert!(
        !pipeline
          .shared_runtime_snapshot_for_test(key, 0.5)
          .unwrap()
          .output_present,
        "{key} leaked stale output during rewarm"
      );
    }
    pipeline.push_shared_runtime_for_test(
      &[0.25; 4],
      &transition_requests,
      SpectralDspTime::from_monotonic_seconds(0.6),
    );
    for key in ["combined", "secondary", "pair-need"] {
      assert!(
        pipeline
          .shared_runtime_snapshot_for_test(key, 0.6)
          .unwrap()
          .output_present
      );
    }

    pipeline.push_shared_runtime_for_test(
      &[],
      &AnalysisRequests::default(),
      SpectralDspTime::from_monotonic_seconds(0.7),
    );
    pipeline.clear_peak_and_history();
    pipeline.clear_peak_and_history();
    let empty = pipeline.shared_runtime_lifecycle_for_test();
    assert!(empty.streams.is_empty());
    assert_eq!(empty.transition_count, 0);
    assert_eq!(empty.sample_clock, 0);
    assert_eq!(empty.total_fft_count, 0);
    pipeline.push_shared_runtime_for_test(
      &vec![0.25; FFT_BIG * 4],
      &AnalysisRequests::default(),
      SpectralDspTime::from_monotonic_seconds(1.0),
    );
    let empty_after_push = pipeline.shared_runtime_lifecycle_for_test();
    assert_eq!(empty_after_push.total_fft_count, 0);
    assert_eq!(empty_after_push.sample_clock, FFT_BIG as u64);
  }

  #[test]
  fn shared_runtime_rebuild_discards_old_sample_rate_grid_and_channel_state() {
    use crate::dsp::spectral_plan::{plan_spectral_requests, TransformStreamId};
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let request = SpectrumAnalysisRequest {
      key: "selected".to_string(),
      channel: SpectrumAnalysisChannel::Single { ch: 99 },
      ..combined_request("selected")
    };
    let mut runtime = SharedSpectralRuntime::new(48_000.0);
    runtime.update_plan(plan_spectral_requests(
      2,
      std::slice::from_ref(&request),
      &[],
    ));
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG, 0), 2);
    let old = runtime
      .consumer_snapshot_for_test("selected", 1.0)
      .expect("old output");
    assert!(old.output_present);
    assert!(old.centers_hz.last().copied().unwrap_or_default() > 10_000.0);

    runtime.rebuild(16_000.0);
    runtime.update_plan(plan_spectral_requests(
      1,
      std::slice::from_ref(&request),
      &[],
    ));
    assert_eq!(
      runtime.streams_for_test(),
      vec![TransformStreamId::Physical(0)]
    );
    let rebuilt = runtime
      .consumer_snapshot_for_test("selected", 0.0)
      .expect("rebuilt consumer");
    assert_ne!(rebuilt.identity, old.identity);
    assert_ne!(rebuilt.state.state_epoch, old.state.state_epoch);
    assert!(!rebuilt.output_present);
    assert_eq!(runtime.sample_clock_for_test(), 0);

    runtime.push_interleaved(&vec![0.0; FFT_BIG], 1);
    let new = runtime
      .consumer_snapshot_for_test("selected", 2.1)
      .expect("new output");
    assert!(new.output_present);
    assert_eq!(new.sample_rate, 16_000.0);
    assert_eq!(new.centers_hz.len(), new.smooth_db.len());
    assert_eq!(new.centers_hz.len(), new.peak_db.len());
  }

  #[test]
  fn topology_transition_visible_output_matches_uninterrupted_direct_reference_both_directions() {
    use crate::dsp::spectral_plan::{
      plan_spectral_requests, ConsumerInput, FuturePairNeed, ProjectionKind, TransformStreamId,
    };
    use crate::dsp::spectrum_bank::{FFT_BIG, FFT_MID, FFT_SMALL};

    let request = combined_request("combined");
    let direct_plan = plan_spectral_requests(2, std::slice::from_ref(&request), &[]);
    let physical_plan = plan_spectral_requests(
      2,
      std::slice::from_ref(&request),
      &[FuturePairNeed::new(0, 1)],
    );
    let projection = TransformStreamId::Projection {
      first: 0,
      second: 1,
      kind: ProjectionKind::Combined,
    };
    let direct_input = ConsumerInput::Single(projection);
    let physical_input = ConsumerInput::Pair {
      first: TransformStreamId::Physical(0),
      second: TransformStreamId::Physical(1),
    };
    let mut runtime = SharedSpectralRuntime::new(48_000.0);
    let mut reference = SharedSpectralRuntime::new(48_000.0);
    runtime.update_plan(direct_plan.clone());
    reference.update_plan(direct_plan.clone());
    let mut clock = 0;

    push_both_to_clock(&mut runtime, &mut reference, &mut clock, FFT_BIG as u64);
    let (identity, state_epoch, mut last_time) = assert_visible_checkpoint(
      &mut runtime,
      &mut reference,
      clock,
      None,
      None,
      0.0,
      "initial readiness",
    );

    runtime.update_plan(physical_plan.clone());
    runtime.update_plan(physical_plan);
    assert_eq!(runtime.transition_generation_for_test("combined"), Some(1));
    for checkpoint in (FFT_BIG as u64 + 2048..FFT_BIG as u64 * 2).step_by(2048) {
      push_both_to_clock(&mut runtime, &mut reference, &mut clock, checkpoint);
      (_, _, last_time) = assert_visible_checkpoint(
        &mut runtime,
        &mut reference,
        clock,
        Some(identity),
        Some(state_epoch),
        last_time,
        &format!("forward warmup {clock}"),
      );
      assert_eq!(
        runtime.consumer_active_input_for_test("combined"),
        Some(direct_input),
        "forward warmup source"
      );
    }
    let forward_boundary = FFT_BIG as u64 * 2;
    push_both_to_clock(
      &mut runtime,
      &mut reference,
      &mut clock,
      forward_boundary - 1,
    );
    (_, _, last_time) = assert_visible_checkpoint(
      &mut runtime,
      &mut reference,
      clock,
      Some(identity),
      Some(state_epoch),
      last_time,
      "forward final warmup",
    );
    let before_forward = runtime.consumer_counts_for_test("combined").unwrap();
    push_both_to_clock(&mut runtime, &mut reference, &mut clock, forward_boundary);
    (_, _, last_time) = assert_visible_checkpoint(
      &mut runtime,
      &mut reference,
      clock,
      Some(identity),
      Some(state_epoch),
      last_time,
      "forward exact handoff",
    );
    assert_eq!(
      runtime.consumer_active_input_for_test("combined"),
      Some(physical_input)
    );
    let after_forward = runtime.consumer_counts_for_test("combined").unwrap();
    assert_eq!(
      after_forward,
      [
        before_forward[0] + 1,
        before_forward[1] + 1,
        before_forward[2] + 1,
      ]
    );
    for checkpoint in [forward_boundary + 2048, forward_boundary + 4096] {
      push_both_to_clock(&mut runtime, &mut reference, &mut clock, checkpoint);
      (_, _, last_time) = assert_visible_checkpoint(
        &mut runtime,
        &mut reference,
        clock,
        Some(identity),
        Some(state_epoch),
        last_time,
        &format!("forward post-handoff {clock}"),
      );
    }

    runtime.update_plan(direct_plan.clone());
    runtime.update_plan(direct_plan);
    assert_eq!(
      runtime.transition_generation_for_test("combined"),
      Some(2),
      "inverse no-op update must not restart transition"
    );
    let inverse_boundary = (clock + FFT_BIG as u64).div_ceil(2048) * 2048;
    for checkpoint in (clock + 2048..inverse_boundary).step_by(2048) {
      push_both_to_clock(&mut runtime, &mut reference, &mut clock, checkpoint);
      (_, _, last_time) = assert_visible_checkpoint(
        &mut runtime,
        &mut reference,
        clock,
        Some(identity),
        Some(state_epoch),
        last_time,
        &format!("inverse warmup {clock}"),
      );
      assert_eq!(
        runtime.consumer_active_input_for_test("combined"),
        Some(physical_input),
        "inverse warmup source"
      );
    }
    push_both_to_clock(
      &mut runtime,
      &mut reference,
      &mut clock,
      inverse_boundary - 1,
    );
    (_, _, last_time) = assert_visible_checkpoint(
      &mut runtime,
      &mut reference,
      clock,
      Some(identity),
      Some(state_epoch),
      last_time,
      "inverse final warmup",
    );
    let before_inverse = runtime.consumer_counts_for_test("combined").unwrap();
    push_both_to_clock(&mut runtime, &mut reference, &mut clock, inverse_boundary);
    let after_inverse = runtime.consumer_counts_for_test("combined").unwrap();
    assert_eq!(
      after_inverse,
      [
        before_inverse[0] + 1,
        before_inverse[1] + 1,
        before_inverse[2] + 1,
      ],
      "inverse boundary must consume each target resolution exactly once"
    );
    (_, _, last_time) = assert_visible_checkpoint(
      &mut runtime,
      &mut reference,
      clock,
      Some(identity),
      Some(state_epoch),
      last_time,
      "inverse exact handoff",
    );
    assert_eq!(
      runtime.consumer_active_input_for_test("combined"),
      Some(direct_input)
    );
    let physical_fft_counts = [FFT_BIG, FFT_MID, FFT_SMALL].map(|fft_size| {
      [
        runtime.fft_count_for_test(TransformStreamId::Physical(0), fft_size),
        runtime.fft_count_for_test(TransformStreamId::Physical(1), fft_size),
      ]
    });
    assert!(!runtime.contains_stream_for_test(TransformStreamId::Physical(0)));
    assert!(!runtime.contains_stream_for_test(TransformStreamId::Physical(1)));
    for checkpoint in [inverse_boundary + 2048, inverse_boundary + 4096] {
      push_both_to_clock(&mut runtime, &mut reference, &mut clock, checkpoint);
      (_, _, last_time) = assert_visible_checkpoint(
        &mut runtime,
        &mut reference,
        clock,
        Some(identity),
        Some(state_epoch),
        last_time,
        &format!("inverse post-handoff {clock}"),
      );
    }
    assert_eq!(
      [FFT_BIG, FFT_MID, FFT_SMALL].map(|fft_size| {
        [
          runtime.fft_count_for_test(TransformStreamId::Physical(0), fft_size),
          runtime.fft_count_for_test(TransformStreamId::Physical(1), fft_size),
        ]
      }),
      physical_fft_counts,
      "retired physical FFT work must freeze after inverse handoff"
    );
  }

  #[test]
  fn topology_transition_overlaps_and_hands_combined_consumer_both_directions() {
    use crate::dsp::spectral_plan::{
      plan_spectral_requests, ConsumerInput, FuturePairNeed, ProjectionKind, TransformStreamId,
    };
    use crate::dsp::spectrum_bank::{FFT_BIG, FFT_MID, FFT_SMALL};

    let projection = TransformStreamId::Projection {
      first: 0,
      second: 1,
      kind: ProjectionKind::Combined,
    };
    let physical_input = ConsumerInput::Pair {
      first: TransformStreamId::Physical(0),
      second: TransformStreamId::Physical(1),
    };
    let direct_input = ConsumerInput::Single(projection);
    let request = combined_request("combined");
    let direct_plan = plan_spectral_requests(2, std::slice::from_ref(&request), &[]);
    let physical_plan = plan_spectral_requests(
      2,
      std::slice::from_ref(&request),
      &[FuturePairNeed::new(0, 1)],
    );
    let mut runtime = SharedSpectralRuntime::new(48_000.0);

    runtime.update_plan(direct_plan.clone());
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG, 0), 2);
    let initial = runtime
      .consumer_snapshot_for_test("combined", 1.0)
      .expect("warmed direct consumer");
    assert_eq!(initial.active_input, direct_input);
    assert!(initial.output_present);
    assert!(initial.peak_max.is_finite());

    runtime.update_plan(physical_plan);
    runtime.update_plan(plan_spectral_requests(
      2,
      std::slice::from_ref(&request),
      &[FuturePairNeed::new(0, 1)],
    ));
    assert_eq!(
      runtime.consumer_identity_for_test("combined"),
      Some(initial.identity),
      "no-op plan updates must not recreate the keyed consumer"
    );
    assert_eq!(runtime.transition_generation_for_test("combined"), Some(1));
    assert_eq!(
      runtime.streams_for_test(),
      vec![
        TransformStreamId::Physical(0),
        TransformStreamId::Physical(1),
        projection,
      ],
      "active projection and warming physical streams must overlap"
    );

    let add_boundary = (FFT_BIG * 2) as u64;
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG - 1, FFT_BIG as u64), 2);
    let before_add_switch = runtime
      .consumer_snapshot_for_test("combined", 1.05)
      .expect("old source remains publishable while target warms");
    assert_eq!(before_add_switch.active_input, direct_input);
    assert!(before_add_switch.output_present);
    assert!(
      runtime.consumer_counts_for_test("combined").unwrap()[1..]
        .iter()
        .any(|&count| count > initial.consume_counts[1]),
      "the unchanged consumer must keep receiving its active projection"
    );
    assert!(
      runtime.stream_all_three_ready_for_test(TransformStreamId::Physical(0)) == Some(false),
      "internal small/mid warmup is not handoff eligibility"
    );

    runtime.push_interleaved(&deterministic_stereo(1, add_boundary - 1), 2);
    let after_add_switch = runtime
      .consumer_snapshot_for_test("combined", 1.1)
      .expect("switch boundary must emit a valid output");
    assert_eq!(after_add_switch.identity, initial.identity);
    assert_eq!(after_add_switch.active_input, physical_input);
    assert_eq!(after_add_switch.last_switch_clock, Some(add_boundary));
    assert_eq!(
      after_add_switch.consume_counts,
      [
        before_add_switch.consume_counts[0] + 1,
        before_add_switch.consume_counts[1] + 1,
        before_add_switch.consume_counts[2] + 1,
      ],
      "the common boundary must consume exactly one target frame per resolution"
    );
    assert!(!runtime.contains_stream_for_test(projection));
    let projection_counts =
      [FFT_BIG, FFT_MID, FFT_SMALL].map(|size| runtime.fft_count_for_test(projection, size));
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG / 8, add_boundary), 2);
    assert_eq!(
      [FFT_BIG, FFT_MID, FFT_SMALL].map(|size| runtime.fft_count_for_test(projection, size)),
      projection_counts,
      "retired projection FFT work must stop after handoff"
    );

    runtime.update_plan(direct_plan.clone());
    assert!(runtime.contains_stream_for_test(projection));
    assert!(runtime.contains_stream_for_test(TransformStreamId::Physical(0)));
    assert!(runtime.contains_stream_for_test(TransformStreamId::Physical(1)));
    let remove_started = runtime.sample_clock_for_test();
    let remove_boundary = (remove_started + FFT_BIG as u64).div_ceil(2048) * 2048;
    runtime.push_interleaved(
      &deterministic_stereo(
        (remove_boundary - remove_started - 1) as usize,
        remove_started,
      ),
      2,
    );
    assert_eq!(
      runtime
        .consumer_snapshot_for_test("combined", 1.15)
        .unwrap()
        .active_input,
      physical_input,
      "physical source must remain active while projection warms"
    );
    runtime.push_interleaved(&deterministic_stereo(1, remove_boundary - 1), 2);
    let after_remove_switch = runtime
      .consumer_snapshot_for_test("combined", 1.2)
      .expect("inverse switch boundary output");
    assert_eq!(after_remove_switch.identity, initial.identity);
    assert_eq!(after_remove_switch.active_input, direct_input);
    assert_eq!(
      after_remove_switch.last_switch_clock,
      Some(remove_boundary),
      "inverse handoff must also use the all-resolution common boundary"
    );
    assert!(!runtime.contains_stream_for_test(TransformStreamId::Physical(0)));
    assert!(!runtime.contains_stream_for_test(TransformStreamId::Physical(1)));
  }

  #[test]
  fn topology_transition_prunes_removed_keys_but_keeps_still_needed_physical_streams() {
    use crate::dsp::spectral_plan::{plan_spectral_requests, TransformStreamId};
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let combined = combined_request("combined");
    let lr = SpectrumAnalysisRequest {
      key: "lr".to_string(),
      channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      view: "lr".to_string(),
      ..combined.clone()
    };
    let left = SpectrumAnalysisRequest {
      key: "left".to_string(),
      channel: SpectrumAnalysisChannel::Single { ch: 0 },
      ..combined.clone()
    };
    let mut runtime = SharedSpectralRuntime::new(48_000.0);
    runtime.update_plan(plan_spectral_requests(
      2,
      &[combined.clone(), lr.clone()],
      &[],
    ));
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG, 0), 2);
    let combined_identity = runtime.consumer_identity_for_test("combined");
    let lr_counts = runtime.consumer_counts_for_test("lr").unwrap();

    runtime.update_plan(plan_spectral_requests(
      2,
      &[combined.clone(), left.clone()],
      &[],
    ));
    assert_eq!(
      runtime.consumer_identity_for_test("combined"),
      combined_identity
    );
    assert_eq!(runtime.consumer_identity_for_test("lr"), None);
    runtime.push_interleaved(&deterministic_stereo(FFT_BIG, FFT_BIG as u64), 2);
    assert_eq!(
      runtime.removed_consumer_counts_for_test("lr"),
      Some(lr_counts),
      "removed keys must stop accumulation immediately"
    );
    assert!(
      runtime.contains_stream_for_test(TransformStreamId::Physical(0)),
      "a stream still needed by another consumer must survive handoff pruning"
    );
    assert!(
      !runtime.contains_stream_for_test(TransformStreamId::Physical(1)),
      "only the unneeded half of the retired pair should be pruned"
    );

    runtime.update_plan(plan_spectral_requests(2, &[combined, left, lr], &[]));
    assert!(runtime.contains_stream_for_test(TransformStreamId::Physical(0)));
    assert!(runtime.contains_stream_for_test(TransformStreamId::Physical(1)));
    assert_eq!(
      runtime.transition_generation_for_test("combined"),
      Some(2),
      "returning to a still-required physical topology starts one new transition"
    );
  }

  #[test]
  fn file_mode_frame_uses_supplied_media_time() {
    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let pcm = vec![0.1_f32; (sr as usize / 10) * channels as usize];
    let requests = AnalysisRequests::default();

    let frame = pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &pcm,
        &requests,
        None,
        false,
        VadEngineKind::default(),
        12_345,
      )
      .expect("file frame");

    assert_eq!(frame.timestamp_ms, 12_345);
    // In file mode, loudness ticks go into loudness_hist_batch, not loudness_hist_tick.
    assert!(
      frame.loudness_hist_tick.is_none(),
      "file mode uses batch, not singular tick"
    );
    // The batch carries the accumulated tick with the correct media timestamp.
    assert_eq!(
      frame.loudness_hist_batch.first().map(|e| e.timestamp_ms),
      Some(12_345)
    );
  }

  #[test]
  fn file_mode_history_ticks_track_media_time_not_wall_clock() {
    // Offline decode runs in a tight loop where wall clock barely advances. History ticks must be
    // produced at the media-time cadence and not collapsed into one or two wall-clock windows.
    // Most pushes return None (16 ms frame throttle), so ticks accumulate in the queue and are
    // drained by flush_file_batch -- exactly the real worker's path.
    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let requests = AnalysisRequests::default();
    let chunk = vec![0.1_f32; (sr as usize / 10) * channels as usize]; // 100 ms of audio

    let chunks = 20_usize;
    let mut loudness_ticks = 0_usize;
    let mut visual_ticks = 0_usize;
    let mut last_ts = 0_u64;
    let tally = |frame: &AudioFramePayload, last_ts: &mut u64| {
      for entry in &frame.loudness_hist_batch {
        assert!(
          entry.timestamp_ms >= *last_ts,
          "tick timestamps must be non-decreasing"
        );
        *last_ts = entry.timestamp_ms;
      }
    };

    for i in 1..=chunks {
      let media_time_ms = (i as u64) * 100;
      if let Some(frame) = pipeline.push_pcm_f32_with_requests_at_media_time(
        &chunk,
        &requests,
        None,
        false,
        VadEngineKind::default(),
        media_time_ms,
      ) {
        tally(&frame, &mut last_ts);
        loudness_ticks += frame.loudness_hist_batch.len();
        visual_ticks += frame.visual_hist_batch.len();
      }
    }
    if let Some(frame) = pipeline.flush_file_batch(&requests) {
      tally(&frame, &mut last_ts);
      loudness_ticks += frame.loudness_hist_batch.len();
      visual_ticks += frame.visual_hist_batch.len();
    }

    // ~one tick per 100 ms of media over a 2 s span. Wall-clock gating would yield only 1-2.
    assert!(
      loudness_ticks >= 10,
      "expected many media-time loudness ticks, got {loudness_ticks}"
    );
    assert!(
      visual_ticks >= 10,
      "expected many media-time visual ticks, got {visual_ticks}"
    );
    assert!(
      last_ts >= 1_000,
      "ticks should span most of the media timeline, last={last_ts}"
    );
  }

  #[test]
  fn file_spatial_bands_follow_each_checkpoint_in_a_batched_emission() {
    let mut pipeline = MeterPipeline::new_for_file(48000, 2);
    let requests = AnalysisRequests {
      spatial_frequency: true,
      ..AnalysisRequests::default()
    };
    for (timestamp, hz) in [(100, 1000.0), (200, 800.0)] {
      pipeline.last_frame_emit = Instant::now() + Duration::from_secs(60);
      let pcm = tone_on_channel(4800, 2, 48000.0, hz, 0);
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &pcm,
          &requests,
          None,
          false,
          VadEngineKind::default(),
          timestamp
        )
        .is_none());
    }
    let frame = pipeline.flush_file_batch(&requests).unwrap();
    assert_eq!(frame.visual_hist_batch.len(), 2);
    for (row, expected) in frame.visual_hist_batch.iter().zip([16, 15]) {
      assert_eq!(
        row.spatial_bands[..30]
          .iter()
          .enumerate()
          .max_by_key(|(_, v)| *v)
          .unwrap()
          .0,
        expected
      );
    }
  }

  #[test]
  fn file_mode_waveforms_are_captured_at_each_media_checkpoint() {
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let requests = AnalysisRequests::default();

    for (timestamp_ms, amplitude) in [(100_u64, 0.1_f32), (200, 0.8)] {
      pipeline.last_frame_emit = Instant::now()
        .checked_add(Duration::from_secs(60))
        .expect("future throttle instant");
      let pcm = vec![amplitude; 4_800 * 2];
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &pcm,
          &requests,
          None,
          false,
          VadEngineKind::default(),
          timestamp_ms,
        )
        .is_none());
    }

    let frame = pipeline
      .flush_file_batch(&requests)
      .expect("two pending media checkpoints");
    assert_eq!(frame.visual_hist_batch.len(), 2);
    assert_eq!(frame.visual_hist_batch[0].waveform_max, vec![0.1, 0.1]);
    assert_eq!(frame.visual_hist_batch[1].waveform_max, vec![0.8, 0.8]);
    assert_eq!(frame.loudness_hist_batch.len(), 2);
    assert_eq!(frame.loudness_hist_batch[0].waveform_max, vec![0.1, 0.1]);
    assert_eq!(frame.loudness_hist_batch[1].waveform_max, vec![0.8, 0.8]);
  }

  #[test]
  fn file_mode_loudness_checkpoints_keep_the_values_from_their_own_time() {
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let requests = AnalysisRequests::default();

    // 500 ms each: Integrated has no value before the first complete 400 ms gating block.
    for (timestamp_ms, amplitude) in [(500_u64, 0.02_f32), (1_000, 0.8)] {
      pipeline.last_frame_emit = Instant::now()
        .checked_add(Duration::from_secs(60))
        .expect("future throttle instant");
      let pcm = vec![amplitude; 24_000 * 2];
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &pcm,
          &requests,
          None,
          false,
          VadEngineKind::default(),
          timestamp_ms,
        )
        .is_none());
    }

    let frame = pipeline
      .flush_file_batch(&requests)
      .expect("pending checkpoints");
    let first = &frame.loudness_hist_batch[0];
    let second = &frame.loudness_hist_batch[1];
    assert!(first.integrated < second.integrated);
    assert!(first.lufs_m_max < second.lufs_m_max);
  }

  #[test]
  fn batched_file_stats_match_each_visual_correlation_including_the_partial_tail() {
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let mut requests = AnalysisRequests::default();
    let key = "vectorscope:pair:1:0";
    requests
      .vectorscope
      .push(crate::ipc::types::VectorscopeAnalysisRequest {
        key: key.into(),
        x: 1,
        y: 0,
      });
    defer_next_frame(&mut pipeline);
    for (ms, right, frames) in [(100, 0.5, 4800), (200, -0.5, 4800), (250, -0.5, 2400)] {
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &[0.5_f32, right].repeat(frames),
          &requests,
          None,
          false,
          VadEngineKind::default(),
          ms,
        )
        .is_none());
    }
    let frame = pipeline.flush_file_batch(&requests).unwrap();
    assert_eq!(frame.loudness_hist_batch.len(), 3);
    assert_eq!(frame.visual_hist_batch.len(), 3);
    for (i, expected) in [1.0, 0.0, -0.2].into_iter().enumerate() {
      let row = &frame.loudness_hist_batch[i];
      let visual = &frame.visual_hist_batch[i];
      assert_eq!(row.timestamp_ms, visual.timestamp_ms);
      assert_eq!((row.vectorscope_pair_x, row.vectorscope_pair_y), (1, 0));
      assert_eq!(row.correlation, expected);
      assert_eq!(row.correlation, visual.vectorscope_by_key[key].correlation);
      assert_eq!(row.side_to_mid_db, visual.side_to_mid_db);
    }
  }

  #[test]
  fn file_tail_after_an_already_emitted_checkpoint_preserves_the_prefix() {
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let requests = AnalysisRequests::default();
    pipeline.last_frame_emit = Instant::now() + Duration::from_secs(60);
    for (frames, level, ms) in [(4800, 0.025, 100), (3216, 0.7, 167)] {
      pipeline.push_pcm_f32_with_requests_at_media_time(
        &vec![level; frames * 2],
        &requests,
        None,
        false,
        VadEngineKind::default(),
        ms,
      );
    }
    let frame = pipeline.flush_file_batch(&requests).unwrap();
    let rows = &frame.loudness_hist_batch;
    assert_eq!(
      rows.iter().map(|r| r.timestamp_ms).collect::<Vec<_>>(),
      [100, 167]
    );
    assert!(rows[0].true_peak_max_dbtp < -25.0);
    assert!(rows[1].true_peak_max_dbtp > -5.0);
    assert!(rows[1].sample_peak_max_by_channel[0] > -5.0);
    assert!(pipeline.flush_file_batch(&requests).is_none());
  }

  #[test]
  fn file_checkpoint_includes_partial_block_in_both_true_peak_readouts() {
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let requests = AnalysisRequests::default();
    pipeline.last_frame_emit = Instant::now() + Duration::from_secs(60);
    let mut pcm = vec![0.05_f32; 6_000 * 2];
    pcm[5_200 * 2 + 1] = 0.8;
    assert!(pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &pcm,
        &requests,
        None,
        false,
        VadEngineKind::default(),
        125,
      )
      .is_none());

    let frame = pipeline
      .flush_file_batch(&requests)
      .expect("file checkpoint");
    let row = &frame.loudness_hist_batch[0];
    assert_eq!(row.timestamp_ms, 125);
    assert!(row.sample_peak_max_by_channel[0] < -20.0);
    assert!(row.sample_peak_max_by_channel[1] > -3.0);
    assert!(row.true_peak_max_by_channel[0] < -20.0);
    assert!(row.true_peak_max_by_channel[1] > -3.0);
    assert_eq!(row.true_peak_max_dbtp, row.true_peak_max_by_channel[1]);
  }

  #[test]
  fn long_files_reduce_checkpoint_density_without_losing_time_coverage() {
    let sixteen_hours_ms = 16 * 60 * 60 * 1_000;
    let mut pipeline = MeterPipeline::new_for_file_with_duration(48_000, 2, Some(sixteen_hours_ms));
    let requests = AnalysisRequests::default();
    let chunk = vec![0.1_f32; 4_800 * 2];

    for index in 1..=20_u64 {
      pipeline.last_frame_emit = Instant::now()
        .checked_add(Duration::from_secs(60))
        .expect("future throttle instant");
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &chunk,
          &requests,
          None,
          false,
          VadEngineKind::default(),
          index * 100,
        )
        .is_none());
    }

    let frame = pipeline
      .flush_file_batch(&requests)
      .expect("pending checkpoints");
    assert!(frame.loudness_hist_batch.len() <= 6);
    assert!(frame.visual_hist_batch.len() <= 11);
    assert_eq!(
      frame.loudness_hist_batch.last().map(|row| row.timestamp_ms),
      Some(2_000)
    );
    assert_eq!(
      frame.visual_hist_batch.last().map(|row| row.timestamp_ms),
      Some(2_000)
    );
    assert!(pipeline.flush_file_batch(&requests).is_none());
  }

  fn tone_on_channel(frames: usize, channels: usize, sr: f64, hz: f64, ch: usize) -> Vec<f32> {
    let mut pcm = vec![0.0_f32; frames * channels];
    for i in 0..frames {
      let s = (2.0 * std::f64::consts::PI * hz * i as f64 / sr).sin() as f32;
      pcm[i * channels + ch] = s;
    }
    pcm
  }

  fn defer_next_frame(pipeline: &mut MeterPipeline) {
    // These tests exercise peak accumulation between frames, not wall-clock scheduling.
    // Keep the gate closed even if a busy runner pauses between PCM pushes.
    pipeline.last_frame_emit = Instant::now()
      .checked_add(Duration::from_secs(60))
      .expect("future throttle instant");
  }

  fn push_pcm_no_requests(
    pipeline: &mut MeterPipeline,
    interleaved: &[f32],
    channel_selection: Option<ChannelSelection>,
    dialogue_gating: bool,
  ) -> Option<AudioFramePayload> {
    pipeline.push_pcm_f32_with_requests(
      interleaved,
      &AnalysisRequests::default(),
      channel_selection,
      dialogue_gating,
      VadEngineKind::default(),
    )
  }

  /// A frame, the visual tick nested inside it, and the loudness tick it carries all describe the
  /// same instant, so they must be stamped identically. In live mode `timestamp_ms()` is a
  /// wall-clock read, so taking it once per structure let a millisecond boundary land between two
  /// of them -- rare, load-dependent, and it made a much larger legacy-comparison test flake. The
  /// invariant now holds by construction, which is where the actual guarantee lives.
  ///
  /// Be clear about what this test is worth: against a reintroduced second reading it would only
  /// fail when a millisecond boundary happened to fall between the two, exactly as the original
  /// flake did. It states the invariant and catches a blunt regression; it does not replace
  /// reading one clock value per emit.
  #[test]
  fn a_frame_and_the_ticks_it_carries_share_one_timestamp() {
    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);

    // Enough audio for the loudness and visual cadences to have something to emit.
    let mut stamped = 0_usize;
    for _ in 0..40 {
      let pcm = tone_on_channel(4096, channels as usize, sr as f64, 1000.0, 0);
      let Some(frame) = push_pcm_no_requests(&mut pipeline, &pcm, None, false) else {
        continue;
      };
      if let Some(visual) = frame.visual_hist_tick.as_ref() {
        assert_eq!(
          visual.timestamp_ms, frame.timestamp_ms,
          "visual tick and its frame disagree"
        );
        stamped += 1;
      }
      if let Some(loudness) = frame.loudness_hist_tick.as_ref() {
        assert_eq!(
          loudness.timestamp_ms, frame.timestamp_ms,
          "loudness tick and its frame disagree"
        );
        stamped += 1;
      }
    }

    // Without this the test could pass by never producing a tick at all.
    assert!(
      stamped > 0,
      "no frame carried a tick, so nothing was checked"
    );
  }

  #[test]
  fn live_history_emits_one_row_per_loudness_block_even_when_pcm_arrives_in_a_burst() {
    // A slow (debug) build drains queued capture callbacks back to back, so loudness blocks close
    // far less than 100 ms of wall time apart. Every block is still 100 ms of audio and must
    // become one history row: the frontend maps row i to i * HIST_SAMPLE_SEC.
    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let chunk_frames = sr as usize / 100;
    let pcm = tone_on_channel(chunk_frames, channels as usize, sr as f64, 1000.0, 0);

    let mut rows = 0_usize;
    for _ in 0..100 {
      let frame = push_pcm_no_requests(&mut pipeline, &pcm, None, false);
      if frame.and_then(|f| f.loudness_hist_tick).is_some() {
        rows += 1;
      }
    }

    assert_eq!(rows, 10, "1 s of audio must yield ten 100 ms history rows");
  }

  #[test]
  fn clear_peak_and_history_resets_live_timestamp_origin() {
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.t0 = instant_ago(Duration::from_millis(200));

    assert!(pipeline.timestamp_ms() >= 100);

    pipeline.clear_peak_and_history();

    assert!(pipeline.timestamp_ms() < 1_000);
  }

  #[test]
  fn changing_spectrum_channel_resets_frequency_meter() {
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let sr = 48_000_u32;
    let channels = 6_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let pcm_lr = tone_on_channel(4096 * 8, channels as usize, sr as f64, 1000.0, 0);
    let pcm_c_short = tone_on_channel(256, channels as usize, sr as f64, 500.0, 2);
    let lr_key = "spectrum:pair:0:1:combined:sp50:smoff".to_string();
    let c_key = "spectrum:single:2:combined:sp50:smoff".to_string();
    let requests_lr = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: lr_key.clone(),
        channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
        view: "combined".to_string(),
        speed_percent: 50.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let requests_c = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: c_key.clone(),
        channel: SpectrumAnalysisChannel::Single { ch: 2 },
        view: "combined".to_string(),
        speed_percent: 50.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };

    let _ = pipeline.push_pcm_f32_with_requests(
      &pcm_lr,
      &requests_lr,
      None,
      false,
      VadEngineKind::default(),
    );
    let before_change = pipeline
      .shared_runtime_cached_snapshot_for_test(&lr_key)
      .expect("L/R spectrum consumer");
    assert!(
      before_change.output_present,
      "spectrum should produce output before the channel change"
    );

    let _ = pipeline.push_pcm_f32_with_requests(
      &pcm_c_short,
      &requests_c,
      None,
      false,
      VadEngineKind::default(),
    );
    assert!(
      pipeline
        .shared_spectral_runtime
        .consumer_identity_for_test(&lr_key)
        .is_none(),
      "inactive L/R spectrum consumer should be pruned after the request key changes"
    );
    let immediately_after_change = pipeline
      .shared_runtime_cached_snapshot_for_test(&c_key)
      .expect("C spectrum consumer");
    assert!(
      !immediately_after_change.output_present,
      "spectrum output should be reset immediately after selecting a new channel"
    );
  }

  #[test]
  fn vectorscope_pair_selects_requested_channels() {
    use crate::ipc::types::VectorscopeAnalysisRequest;

    // 3 channels, 2 frames:
    // frame0: [0.1, 0.2, 0.3]
    // frame1: [1.1, 1.2, 1.3]
    let pcm = vec![0.1_f32, 0.2, 0.3, 1.1, 1.2, 1.3];
    let mut p = MeterPipeline::new(48_000, 3);
    let key = "vectorscope:pair:2:0".to_string();
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: key.clone(),
        x: 2,
        y: 0,
      }],
      stereo_map: Vec::new(),
    };
    let _ = p.push_pcm_f32_with_requests(&pcm, &requests, None, false, VadEngineKind::default());
    let meter = p.vectorscope_by_key.get(&key).expect("vectorscope meter");
    // Last pushed sample should be from frame1 ch2 (L) and ch0 (R) in the vectorscope ring.
    assert_eq!(meter.vs_l.back().copied().unwrap_or_default(), 1.3);
    assert_eq!(meter.vs_r.back().copied().unwrap_or_default(), 1.1);
  }

  #[test]
  fn empty_analysis_requests_skip_optional_spectrum_and_vectorscope_work() {
    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let frames = sr as usize / 10;
    let pcm: Vec<f32> = (0..frames)
      .flat_map(|i| {
        let s = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr as f64).sin() as f32;
        [s, s]
      })
      .collect();

    let frame = pipeline
      .push_pcm_f32_with_requests(
        &pcm,
        &AnalysisRequests::default(),
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("100ms chunk should emit a frame");

    assert!(frame.spectrum_results_by_key.is_empty());
    assert!(frame.vectorscope_results_by_key.is_empty());
    assert_eq!(
      pipeline.shared_runtime_lifecycle_for_test().total_fft_count,
      0
    );
  }

  #[test]
  fn sample_peak_max_is_per_channel_and_independent_of_true_peak() {
    let mut meter = MeterPipeline::new(48000, 4);
    let push = |meter: &mut MeterPipeline, values: [f32; 4]| {
      meter.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      push_pcm_no_requests(meter, &values.repeat(480), None, false).unwrap()
    };
    let first = push(&mut meter, [1., 0.5, 0.25, 0.125]);
    let peaks = first.sample_peak_max_by_channel;
    assert_eq!(peaks, [1., 0.5, 0.25, 0.125].map(linear_peak_to_db));
    meter.reset_true_peak_max();
    let next = push(&mut meter, [0.01; 4]);
    assert_eq!(next.sample_peak_max_by_channel, peaks);
    let carry = meter.into_live_session_carry(48000);
    let mut meter = MeterPipeline::new(48000, 4);
    assert!(meter.resume_live_session(carry, 48000));
    let resumed = push(&mut meter, [0.; 4]);
    assert_eq!(resumed.sample_peak_max_by_channel, peaks);
    meter.reset_sample_peak_max();
    let reset = push(&mut meter, [0.; 4]);
    assert_eq!(reset.sample_peak_max_by_channel, vec![f64::NEG_INFINITY; 4]);
    assert_eq!(
      reset.true_peak_max_by_channel,
      resumed.true_peak_max_by_channel
    );
    assert!(reset.true_peak_max_by_channel[0].is_finite());
    push(&mut meter, [0.5; 4]);
    meter.clear_peak_and_history();
    assert_eq!(
      push(&mut meter, [0.; 4]).sample_peak_max_by_channel,
      vec![f64::NEG_INFINITY; 4]
    );
  }

  /// The Level Meter shows each frame's `peak_db` directly, with no peak hold. Capture buffers
  /// arrive faster than the 16 ms frame cadence, so a frame must report the largest sample of
  /// every buffer since the previous frame, not only of the buffer that happened to trigger it.
  #[test]
  fn frame_peak_covers_buffers_pushed_between_frames() {
    let sr = 48_000_u32;
    let buffer_frames = 480; // 10 ms
    let expire = |pipeline: &mut MeterPipeline| {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    };
    let quiet = vec![0.01_f32; buffer_frames * 2];
    let mut transient = quiet.clone();
    transient[100 * 2] = 1.0; // L
    transient[200 * 2 + 1] = -0.5; // R

    let mut pipeline = MeterPipeline::new(sr, 2);
    expire(&mut pipeline);
    assert!(push_pcm_no_requests(&mut pipeline, &quiet, None, false).is_some());
    defer_next_frame(&mut pipeline);
    assert!(
      push_pcm_no_requests(&mut pipeline, &transient, None, false).is_none(),
      "the transient buffer must land between frames for this test to mean anything"
    );
    expire(&mut pipeline);
    let frame = push_pcm_no_requests(&mut pipeline, &quiet, None, false).expect("frame");
    assert!(frame.peak_db[0].abs() < 1e-9, "L peak {:?}", frame.peak_db);
    assert!(
      (frame.peak_db[1] - 20.0 * 0.5_f64.log10()).abs() < 1e-9,
      "R peak {:?}",
      frame.peak_db
    );

    // The running maximum restarts with each frame.
    expire(&mut pipeline);
    let frame = push_pcm_no_requests(&mut pipeline, &quiet, None, false).expect("frame");
    let quiet_db = 20.0 * 0.01_f32.abs().log10() as f64;
    for peak in &frame.peak_db {
      assert!((peak - quiet_db).abs() < 1e-6, "peak {:?}", frame.peak_db);
    }

    // Mono takes the same path.
    let mut pipeline = MeterPipeline::new(sr, 1);
    let quiet = vec![0.01_f32; buffer_frames];
    let mut transient = quiet.clone();
    transient[100] = -1.0;
    expire(&mut pipeline);
    assert!(push_pcm_no_requests(&mut pipeline, &quiet, None, false).is_some());
    defer_next_frame(&mut pipeline);
    assert!(push_pcm_no_requests(&mut pipeline, &transient, None, false).is_none());
    expire(&mut pipeline);
    let frame = push_pcm_no_requests(&mut pipeline, &quiet, None, false).expect("frame");
    assert!(
      frame.peak_db[0].abs() < 1e-9,
      "mono peak {:?}",
      frame.peak_db
    );
  }

  #[test]
  fn file_flush_preserves_the_last_window_and_a_real_silent_tail() {
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let requests = AnalysisRequests::default();
    for (ms, level) in [(10, 1.0), (20, 0.5), (30, 0.0)] {
      if ms == 20 {
        defer_next_frame(&mut pipeline);
      }
      pipeline.push_pcm_f32_with_requests_at_media_time(
        &[level; 960],
        &requests,
        None,
        false,
        VadEngineKind::default(),
        ms,
      );
    }
    let frame = pipeline.flush_file_batch(&requests).unwrap();
    assert!((frame.peak_db[0] - linear_peak_to_db(0.5)).abs() < 1e-6);
    assert_eq!(frame.sample_l_db, f64::NEG_INFINITY);
    assert_eq!(frame.sample_r_db, f64::NEG_INFINITY);
  }

  #[test]
  fn file_mode_frame_peak_covers_buffers_decoded_between_frames() {
    let sr = 48_000_u32;
    let mut pipeline = MeterPipeline::new_for_file(sr, 2);
    let quiet = vec![0.01_f32; 480 * 2];
    let mut transient = quiet.clone();
    transient[7 * 2 + 1] = 0.9;
    assert!(push_pcm_no_requests(&mut pipeline, &quiet, None, false).is_some());
    defer_next_frame(&mut pipeline);
    assert!(push_pcm_no_requests(&mut pipeline, &transient, None, false).is_none());
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let frame = push_pcm_no_requests(&mut pipeline, &quiet, None, false).expect("frame");
    assert!(
      (frame.peak_db[1] - 20.0 * 0.9_f32.log10() as f64).abs() < 1e-6,
      "R peak {:?}",
      frame.peak_db
    );
  }

  fn push_without_requests(pipeline: &mut MeterPipeline, pcm: &[f32]) -> AudioFramePayload {
    pipeline
      .push_pcm_f32_with_requests(
        pcm,
        &AnalysisRequests::default(),
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("100ms chunk should emit a frame")
  }

  #[test]
  fn correlation_and_side_to_mid_are_measured_without_a_vectorscope_request() {
    let sr = 48_000_u32;
    let frames = sr as usize / 10;
    let tone = |i: usize| (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr as f64).sin() as f32;

    let mut pipeline = MeterPipeline::new(sr, 2);
    let in_phase: Vec<f32> = (0..frames).flat_map(|i| [tone(i), tone(i)]).collect();
    let frame = push_without_requests(&mut pipeline, &in_phase);
    assert!(
      (frame.correlation - 1.0).abs() < 1e-6,
      "{}",
      frame.correlation
    );
    assert_eq!(frame.side_to_mid_db, -48.0);

    let mut pipeline = MeterPipeline::new(sr, 2);
    let anti_phase: Vec<f32> = (0..frames).flat_map(|i| [tone(i), -tone(i)]).collect();
    let frame = push_without_requests(&mut pipeline, &anti_phase);
    assert!(
      (frame.correlation + 1.0).abs() < 1e-6,
      "{}",
      frame.correlation
    );
    assert_eq!(frame.side_to_mid_db, 48.0);
  }

  #[test]
  fn correlation_uses_the_same_last_300_ms_for_stats_scope_and_recorded_rows() {
    for rate in [44_100, 48_000, 96_000, 192_000] {
      let mut requests = AnalysisRequests::default();
      let key = "vectorscope:pair:0:1";
      requests
        .vectorscope
        .push(crate::ipc::types::VectorscopeAnalysisRequest {
          key: key.to_string(),
          x: 0,
          y: 1,
        });
      let mut scoped = MeterPipeline::new(rate, 2);
      let mut scalar = MeterPipeline::new(rate, 2);
      // Each 100 ms block has the same energy. The oldest block drops
      // out exactly as the fourth arrives, regardless of the sample rate.
      for (right, expected) in [
        (0.5, 1.0),
        (0.5, 1.0),
        (0.5, 1.0),
        (-0.5, 1.0 / 3.0),
        (-0.5, -1.0 / 3.0),
        (-0.5, -1.0),
      ] {
        let pcm = [0.5_f32, right].repeat(rate as usize / 10);
        scoped.expire_frame_throttle();
        scalar.expire_frame_throttle();
        let frame = scoped
          .push_pcm_f32_with_requests(&pcm, &requests, None, false, VadEngineKind::default())
          .unwrap();
        let visual = frame.visual_hist_tick.unwrap();
        assert_eq!(frame.correlation, expected, "rate {rate}");
        assert_eq!(frame.vectorscope_results_by_key[key].correlation, expected);
        assert_eq!(visual.vectorscope_by_key[key].correlation, expected);
        assert_eq!(
          push_without_requests(&mut scalar, &pcm).correlation,
          expected
        );
      }
    }
  }

  #[test]
  fn mono_stream_reports_no_correlation_instead_of_zero() {
    let sr = 48_000_u32;
    let mut pipeline = MeterPipeline::new(sr, 1);
    let pcm: Vec<f32> = (0..sr as usize / 10)
      .map(|i| (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr as f64).sin() as f32)
      .collect();
    let frame = push_without_requests(&mut pipeline, &pcm);
    assert_eq!(frame.correlation, f64::NEG_INFINITY);
    assert_eq!(frame.side_to_mid_db, f64::NEG_INFINITY);
  }

  #[test]
  fn inactive_keyed_analysis_meters_are_pruned() {
    use crate::ipc::types::{
      SpectrumAnalysisChannel, SpectrumAnalysisRequest, VectorscopeAnalysisRequest,
    };

    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let frames = 4096 * 2;
    let pcm = tone_on_channel(frames, channels as usize, sr as f64, 1000.0, 0);
    let requests_a = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: "spectrum:single:0:combined:sp50:smoff".to_string(),
        channel: SpectrumAnalysisChannel::Single { ch: 0 },
        view: "combined".to_string(),
        speed_percent: 50.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vectorscope:pair:0:1".to_string(),
        x: 0,
        y: 1,
      }],
      stereo_map: Vec::new(),
    };
    let requests_b = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: "spectrum:single:0:combined:sp25:smoff".to_string(),
        channel: SpectrumAnalysisChannel::Single { ch: 0 },
        view: "combined".to_string(),
        speed_percent: 25.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vectorscope:pair:1:0".to_string(),
        x: 1,
        y: 0,
      }],
      stereo_map: Vec::new(),
    };

    let _ =
      pipeline.push_pcm_f32_with_requests(&pcm, &requests_a, None, false, VadEngineKind::default());
    assert!(pipeline
      .shared_spectral_runtime
      .consumer_identity_for_test("spectrum:single:0:combined:sp50:smoff")
      .is_some());
    assert!(pipeline
      .vectorscope_by_key
      .contains_key("vectorscope:pair:0:1"));

    let _ =
      pipeline.push_pcm_f32_with_requests(&pcm, &requests_b, None, false, VadEngineKind::default());

    assert!(pipeline
      .shared_spectral_runtime
      .consumer_identity_for_test("spectrum:single:0:combined:sp25:smoff")
      .is_some());
    assert!(pipeline
      .shared_spectral_runtime
      .consumer_identity_for_test("spectrum:single:0:combined:sp50:smoff")
      .is_none());
    assert_eq!(pipeline.vectorscope_by_key.len(), 1);
    assert!(pipeline
      .vectorscope_by_key
      .contains_key("vectorscope:pair:1:0"));
    assert!(!pipeline
      .vectorscope_by_key
      .contains_key("vectorscope:pair:0:1"));
  }

  #[test]
  fn keyed_analysis_requests_emit_multiple_live_results() {
    use crate::ipc::types::{
      SpectrumAnalysisChannel, SpectrumAnalysisRequest, VectorscopeAnalysisRequest,
    };

    let sr = 48_000_u32;
    let channels = 3_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let frames = 4096 * 8;
    let pcm_a = tone_on_channel(frames, channels as usize, sr as f64, 1000.0, 0);
    let pcm_b = tone_on_channel(frames, channels as usize, sr as f64, 500.0, 1);
    let pcm: Vec<f32> = pcm_a.iter().zip(pcm_b.iter()).map(|(a, b)| a + b).collect();
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![
        SpectrumAnalysisRequest {
          key: "spectrum:single:0:combined:sp50:smoff".to_string(),
          channel: SpectrumAnalysisChannel::Single { ch: 0 },
          view: "combined".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        },
        SpectrumAnalysisRequest {
          key: "spectrum:single:1:combined:sp50:smoff".to_string(),
          channel: SpectrumAnalysisChannel::Single { ch: 1 },
          view: "combined".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        },
      ],
      vectorscope: vec![
        VectorscopeAnalysisRequest {
          key: "vectorscope:pair:0:1".to_string(),
          x: 0,
          y: 1,
        },
        VectorscopeAnalysisRequest {
          key: "vectorscope:pair:1:2".to_string(),
          x: 1,
          y: 2,
        },
      ],
      stereo_map: Vec::new(),
    };

    let mut frame = None;
    for _ in 0..4 {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      frame =
        pipeline.push_pcm_f32_with_requests(&pcm, &requests, None, false, VadEngineKind::default());
    }
    let frame = frame.expect("frame");

    assert_eq!(frame.spectrum_results_by_key.len(), 2);
    assert_eq!(frame.vectorscope_results_by_key.len(), 2);
    assert!(frame
      .spectrum_results_by_key
      .get("spectrum:single:0:combined:sp50:smoff")
      .is_some_and(|result| !result.smooth_db.is_empty()));
    assert!(frame
      .spectrum_results_by_key
      .get("spectrum:single:1:combined:sp50:smoff")
      .is_some_and(|result| !result.smooth_db.is_empty()));
    assert!(frame
      .vectorscope_results_by_key
      .get("vectorscope:pair:0:1")
      .is_some_and(|result| !result.path.is_empty()));
    assert!(frame
      .vectorscope_results_by_key
      .get("vectorscope:pair:1:2")
      .is_some_and(|result| !result.path.is_empty()));
  }

  #[test]
  fn keyed_analysis_requests_emit_request_keyed_visual_history() {
    use crate::ipc::types::{
      SpectrumAnalysisChannel, SpectrumAnalysisRequest, VectorscopeAnalysisRequest,
    };

    let sr = 48_000_u32;
    let channels = 3_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let frames = 4096 * 8;
    let pcm_a = tone_on_channel(frames, channels as usize, sr as f64, 1000.0, 0);
    let pcm_b = tone_on_channel(frames, channels as usize, sr as f64, 500.0, 1);
    let pcm: Vec<f32> = pcm_a.iter().zip(pcm_b.iter()).map(|(a, b)| a + b).collect();
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![
        SpectrumAnalysisRequest {
          key: "spectrum:single:0:combined:sp50:smoff".to_string(),
          channel: SpectrumAnalysisChannel::Single { ch: 0 },
          view: "combined".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        },
        SpectrumAnalysisRequest {
          key: "spectrum:single:1:combined:sp50:smoff".to_string(),
          channel: SpectrumAnalysisChannel::Single { ch: 1 },
          view: "combined".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        },
      ],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vectorscope:pair:0:1".to_string(),
        x: 0,
        y: 1,
      }],
      stereo_map: Vec::new(),
    };

    let mut frame = None;
    for _ in 0..6 {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      // Force a visual tick on each push so the final frame carries a visual hist entry.
      pipeline.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
      frame =
        pipeline.push_pcm_f32_with_requests(&pcm, &requests, None, false, VadEngineKind::default());
    }
    let frame = frame.expect("frame");
    let visual = frame.visual_hist_tick.expect("visual hist tick");

    assert_eq!(visual.spectrum_by_key.len(), 2);
    assert!(visual
      .spectrum_by_key
      .get("spectrum:single:0:combined:sp50:smoff")
      .is_some_and(|entry| !entry.smooth_db.is_empty()));
    assert!(visual
      .spectrum_by_key
      .get("spectrum:single:1:combined:sp50:smoff")
      .is_some_and(|entry| !entry.smooth_db.is_empty()));
    assert_eq!(visual.vectorscope_by_key.len(), 1);
    assert!(visual
      .vectorscope_by_key
      .get("vectorscope:pair:0:1")
      .is_some_and(|entry| !entry.pairs.is_empty()));
    assert_eq!(
      visual
        .vectorscope_by_key
        .get("vectorscope:pair:0:1")
        .map(|entry| entry.pairs.len()),
      Some(VS_HISTORY_POINTS * 2)
    );
  }

  #[test]
  fn file_mode_visual_batch_carries_request_keyed_history() {
    // Regression: file mode emits visual_hist_batch (not visual_hist_tick), and the flush frame must
    // pass the real requests. Request-keyed panels (Spectrogram, scrubbed Spectrum/Vectorscope) need
    // per-key samples on every batch entry; otherwise they stay blank in file mode.
    use crate::ipc::types::{
      SpectrumAnalysisChannel, SpectrumAnalysisRequest, VectorscopeAnalysisRequest,
    };

    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let frames = 4096 * 8;
    let pcm_a = tone_on_channel(frames, channels as usize, sr as f64, 1000.0, 0);
    let pcm_b = tone_on_channel(frames, channels as usize, sr as f64, 500.0, 1);
    let pcm: Vec<f32> = pcm_a.iter().zip(pcm_b.iter()).map(|(a, b)| a + b).collect();
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: "spectrum:single:0:combined:sp50:smoff".to_string(),
        channel: SpectrumAnalysisChannel::Single { ch: 0 },
        view: "combined".to_string(),
        speed_percent: 50.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vectorscope:pair:0:1".to_string(),
        x: 0,
        y: 1,
      }],
      stereo_map: Vec::new(),
    };

    let chunk_ms = ((frames as f64 / sr as f64) * 1000.0) as u64;
    let mut spectrum_entries = 0_usize;
    let mut vectorscope_entries = 0_usize;
    let tally = |frame: &AudioFramePayload, sp: &mut usize, vs: &mut usize| {
      for entry in &frame.visual_hist_batch {
        if entry
          .spectrum_by_key
          .get("spectrum:single:0:combined:sp50:smoff")
          .is_some_and(|e| !e.smooth_db.is_empty())
        {
          *sp += 1;
        }
        if entry
          .vectorscope_by_key
          .get("vectorscope:pair:0:1")
          .is_some_and(|e| !e.pairs.is_empty())
        {
          *vs += 1;
        }
      }
    };

    for i in 1..=6 {
      if let Some(frame) = pipeline.push_pcm_f32_with_requests_at_media_time(
        &pcm,
        &requests,
        None,
        false,
        VadEngineKind::default(),
        (i as u64) * chunk_ms,
      ) {
        tally(&frame, &mut spectrum_entries, &mut vectorscope_entries);
      }
    }
    if let Some(frame) = pipeline.flush_file_batch(&requests) {
      tally(&frame, &mut spectrum_entries, &mut vectorscope_entries);
    }

    assert!(
      spectrum_entries > 0,
      "visual batch entries should carry per-key spectrum"
    );
    assert!(
      vectorscope_entries > 0,
      "visual batch entries should carry per-key vectorscope"
    );
  }

  fn spectrum_request(
    key: &str,
    channel: crate::ipc::types::SpectrumAnalysisChannel,
    view: &str,
  ) -> crate::ipc::types::SpectrumAnalysisRequest {
    crate::ipc::types::SpectrumAnalysisRequest {
      key: key.to_string(),
      channel,
      view: view.to_string(),
      speed_percent: 50.0,
      octave_smoothing: "1/6".to_string(),
    }
  }

  fn legacy_spectrum_result(
    request: &crate::ipc::types::SpectrumAnalysisRequest,
    sample_rate: f64,
    channels: u16,
    pcm: &[f32],
    now_sec: f64,
  ) -> (SpectrumFrameResult, SpectrumVisualEntry) {
    let mut meter = legacy_meter_for_request(request, sample_rate);
    push_legacy_meter(&mut meter, request, channels, pcm, now_sec);
    legacy_payload_from_meter(&meter)
  }

  fn legacy_meter_for_request(
    request: &crate::ipc::types::SpectrumAnalysisRequest,
    sample_rate: f64,
  ) -> crate::dsp::SpectrumMeter {
    use crate::dsp::{OctaveSmoothing, SpectrumMeter};

    let mut meter = SpectrumMeter::new(sample_rate);
    let smoothing = match request.octave_smoothing.as_str() {
      "1/12" => OctaveSmoothing::OneTwelfth,
      "1/6" => OctaveSmoothing::OneSixth,
      "1/3" => OctaveSmoothing::OneThird,
      _ => OctaveSmoothing::Off,
    };
    meter.set_display_controls(request.speed_percent, smoothing);
    meter
  }

  fn push_legacy_meter(
    meter: &mut crate::dsp::SpectrumMeter,
    request: &crate::ipc::types::SpectrumAnalysisRequest,
    channels: u16,
    pcm: &[f32],
    now_sec: f64,
  ) {
    use crate::ipc::types::SpectrumAnalysisChannel;

    let selection = match request.channel {
      SpectrumAnalysisChannel::Pair { x, y } => SpectrumChannelSel::Pair(x, y),
      SpectrumAnalysisChannel::Single { ch } => SpectrumChannelSel::Single(ch),
    };
    let view = match request.view.as_str() {
      "lr" => SpectrumView::Lr,
      "ms" => SpectrumView::Ms,
      _ => SpectrumView::Combined,
    };
    meter.push_pair(pcm, channels, now_sec, selection, view);
  }

  fn legacy_payload_from_meter(
    meter: &crate::dsp::SpectrumMeter,
  ) -> (SpectrumFrameResult, SpectrumVisualEntry) {
    let (_centers, smooth, peak) = meter.last_output();
    let (smooth_db_b, peak_db_b) = meter
      .last_output_secondary()
      .map(|(smooth_b, peak_b)| (narrowed(smooth_b), narrowed(peak_b)))
      .unwrap_or_default();
    let result = SpectrumFrameResult {
      smooth_db: narrowed(smooth),
      peak_db: narrowed(peak),
      smooth_db_b,
      peak_db_b,
    };
    let visual = SpectrumVisualEntry {
      smooth_db: result.smooth_db.clone(),
      smooth_db_b: result.smooth_db_b.clone(),
    };
    (result, visual)
  }

  /// P-7 in `https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/notes/perf/protocol.md`: the payload narrows the DSP's `f64` dB to `f32`, which
  /// halves what the wire carries. This is the pairing that says the narrowing is invisible.
  ///
  /// The frontend's only destination for these values is an Int16 centi-dB slab, so 0.01 dB is the
  /// finest step anything downstream can represent, and the panel displays 0.1 dB. The bound below
  /// is 0.0001 dB -- two orders under storage, three under display -- swept across the widest range
  /// the meter can hand out, including the extremes where an `f32` mantissa is worth least.
  #[test]
  fn spectrum_db_narrowing_stays_far_below_display_precision() {
    const CENTI_DB_STEP: f64 = 0.01;
    const BOUND_DB: f64 = 0.0001;

    let mut worst = 0.0_f64;
    let mut worst_at = 0.0_f64;
    for step in 0..=20_000 {
      let db = -200.0 + (step as f64) * 0.02;
      let error = (db - db as f32 as f64).abs();
      if error > worst {
        worst = error;
        worst_at = db;
      }
    }

    println!("f64 -> f32 dB narrowing: worst {worst:e} dB at {worst_at} dB");
    assert!(
      worst < BOUND_DB,
      "narrowing error {worst:e} dB at {worst_at} dB is not far below the {CENTI_DB_STEP} dB step        the history slab stores"
    );
    // The claim in `SpectrumFrameResult`'s comment is three orders below storage; hold it to that.
    assert!(worst * 1000.0 < CENTI_DB_STEP);
  }

  /// Narrowing must not be able to reorder two values the display would draw apart. Anything the
  /// panel can distinguish is at least a centi-dB apart, and `f32` cannot close that gap.
  #[test]
  fn narrowing_preserves_the_order_of_values_the_display_can_tell_apart() {
    for step in 0..20_000 {
      let db = -200.0 + (step as f64) * 0.02;
      let higher = db + 0.01;
      assert!(
        (db as f32) < (higher as f32),
        "narrowing collapsed {db} dB and {higher} dB onto the same f32"
      );
    }
  }

  fn assert_rows_with_route_tolerance(
    actual: &[f32],
    expected: &[f32],
    tolerance_db: f64,
    label: &str,
  ) {
    assert_eq!(actual.len(), expected.len(), "{label} length");
    if tolerance_db == 0.0 {
      // Both sides are narrowed the same way, so an exact comparison stays exact.
      assert_eq!(actual, expected, "{label} exact rows");
      return;
    }
    for (index, (&actual, &expected)) in actual.iter().zip(expected).enumerate() {
      assert!(
        (actual as f64 - expected as f64).abs() <= tolerance_db,
        "{label}[{index}]: actual={actual}, expected={expected}, tolerance={tolerance_db}"
      );
    }
  }

  fn assert_result_matches_legacy(
    actual: &SpectrumFrameResult,
    legacy: &SpectrumFrameResult,
    tolerance_db: f64,
    label: &str,
  ) {
    // The grid itself is compared once per frame, not per row: it left the row payload and now
    // rides on the frame. See `frame_carries_the_band_grid_on_change_and_then_periodically`.
    assert_eq!(
      actual.smooth_db.len(),
      legacy.smooth_db.len(),
      "{label} row length"
    );
    assert_eq!(
      actual.peak_db.len(),
      legacy.peak_db.len(),
      "{label} peak length"
    );
    assert_eq!(actual.smooth_db_b.len(), legacy.smooth_db_b.len());
    assert_eq!(actual.peak_db_b.len(), legacy.peak_db_b.len());
    assert_rows_with_route_tolerance(
      &actual.smooth_db,
      &legacy.smooth_db,
      tolerance_db,
      &format!("{label} smooth"),
    );
    assert_rows_with_route_tolerance(
      &actual.peak_db,
      &legacy.peak_db,
      tolerance_db,
      &format!("{label} peak"),
    );
    assert_rows_with_route_tolerance(
      &actual.smooth_db_b,
      &legacy.smooth_db_b,
      tolerance_db,
      &format!("{label} smooth-b"),
    );
    assert_rows_with_route_tolerance(
      &actual.peak_db_b,
      &legacy.peak_db_b,
      tolerance_db,
      &format!("{label} peak-b"),
    );
  }

  fn assert_visual_matches_legacy(
    actual: &SpectrumVisualEntry,
    legacy: &SpectrumVisualEntry,
    tolerance_db: f64,
    label: &str,
  ) {
    assert_rows_with_route_tolerance(
      &actual.smooth_db,
      &legacy.smooth_db,
      tolerance_db,
      &format!("{label} visual smooth"),
    );
    assert_rows_with_route_tolerance(
      &actual.smooth_db_b,
      &legacy.smooth_db_b,
      tolerance_db,
      &format!("{label} visual smooth-b"),
    );
  }

  fn assert_legacy_payload_map(
    frame: &AudioFramePayload,
    legacy: &HashMap<String, (SpectrumFrameResult, SpectrumVisualEntry, f64)>,
  ) {
    let mut actual_keys: Vec<_> = frame
      .spectrum_results_by_key
      .keys()
      .map(String::as_str)
      .collect();
    actual_keys.sort_unstable();
    let mut expected_keys: Vec<_> = legacy.keys().map(String::as_str).collect();
    expected_keys.sort_unstable();
    assert_eq!(actual_keys, expected_keys, "exact result-key membership");

    for key in expected_keys {
      let result = &frame.spectrum_results_by_key[key];
      let (legacy_result, _, tolerance_db) = &legacy[key];
      assert_result_matches_legacy(result, legacy_result, *tolerance_db, key);
    }
  }

  fn payload_parity_sample_rates() -> &'static [u32] {
    &[16_000, 22_050, 44_100, 48_000, 96_000]
  }

  #[test]
  fn production_payload_parity_matrix_covers_representative_sample_rates() {
    assert_eq!(
      payload_parity_sample_rates(),
      &[16_000, 22_050, 44_100, 48_000, 96_000]
    );
  }

  #[test]
  fn production_spectrum_payload_matches_legacy_single_direct_physical_lr_and_ms() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::dsp::SpectrumMeter;
    use crate::ipc::types::SpectrumAnalysisChannel;

    for &sample_rate in payload_parity_sample_rates() {
      let window = FFT_BIG * crate::dsp::spectrum_bank::fft_scale(sample_rate as f64);
      let fixture_frames = ((sample_rate as f64 * 1.1).ceil() as usize).max(window);
      let pcm = deterministic_stereo(fixture_frames, 0);
      let readiness_split = (window - 1) * 2;
      let cases = [
        AnalysisRequests {
          spatial_frequency: false,
          spectral_waveform: false,
          spectrum: vec![spectrum_request(
            "direct",
            SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
            "combined",
          )],
          vectorscope: vec![],
          stereo_map: Vec::new(),
        },
        AnalysisRequests {
          spatial_frequency: false,
          spectral_waveform: false,
          spectrum: vec![
            spectrum_request(
              "single",
              SpectrumAnalysisChannel::Single { ch: 0 },
              "combined",
            ),
            spectrum_request(
              "physical-combined",
              SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
              "combined",
            ),
            spectrum_request("lr", SpectrumAnalysisChannel::Pair { x: 0, y: 1 }, "lr"),
            spectrum_request("ms", SpectrumAnalysisChannel::Pair { x: 0, y: 1 }, "ms"),
          ],
          vectorscope: vec![],
          stereo_map: Vec::new(),
        },
      ];

      for requests in cases {
        let mut pipeline = MeterPipeline::new(sample_rate, 2);
        let mut legacy_meters: HashMap<String, (SpectrumMeter, f64)> = requests
          .spectrum
          .iter()
          .map(|request| {
            let tolerance = if matches!(request.key.as_str(), "physical-combined" | "ms") {
              0.0225
            } else {
              0.0
            };
            (
              request.key.clone(),
              (
                legacy_meter_for_request(request, sample_rate as f64),
                tolerance,
              ),
            )
          })
          .collect();

        pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(0.9));
        for request in &requests.spectrum {
          push_legacy_meter(
            &mut legacy_meters.get_mut(&request.key).unwrap().0,
            request,
            2,
            &pcm[..readiness_split],
            0.9,
          );
        }
        pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
        let pending = pipeline
          .push_pcm_f32_with_requests(
            &pcm[..readiness_split],
            &requests,
            None,
            false,
            VadEngineKind::default(),
          )
          .expect("pending spectrum frame");
        let pending_legacy: HashMap<_, _> = legacy_meters
          .iter()
          .map(|(key, (meter, tolerance))| {
            let (result, visual) = legacy_payload_from_meter(meter);
            (key.clone(), (result, visual, *tolerance))
          })
          .collect();
        assert_legacy_payload_map(&pending, &pending_legacy);

        pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(1.0));
        for request in &requests.spectrum {
          push_legacy_meter(
            &mut legacy_meters.get_mut(&request.key).unwrap().0,
            request,
            2,
            &pcm[readiness_split..],
            1.0,
          );
        }
        pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
        pipeline.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
        let frame = pipeline
          .push_pcm_f32_with_requests(
            &pcm[readiness_split..],
            &requests,
            None,
            false,
            VadEngineKind::default(),
          )
          .expect("warmed spectrum frame");
        let legacy: HashMap<_, _> = legacy_meters
          .iter()
          .map(|(key, (meter, tolerance))| {
            let (result, visual) = legacy_payload_from_meter(meter);
            (key.clone(), (result, visual, *tolerance))
          })
          .collect();

        assert_legacy_payload_map(&frame, &legacy);
        let visual = frame.visual_hist_tick.as_ref().expect("live visual tick");
        let mut visual_keys: Vec<_> = visual.spectrum_by_key.keys().map(String::as_str).collect();
        visual_keys.sort_unstable();
        let mut sorted_expected: Vec<_> = legacy.keys().map(String::as_str).collect();
        sorted_expected.sort_unstable();
        assert_eq!(visual_keys, sorted_expected, "exact visual-key membership");
        assert_eq!(visual.timestamp_ms, frame.timestamp_ms);
        for key in sorted_expected {
          let (_, legacy_visual, tolerance_db) = &legacy[key];
          assert_visual_matches_legacy(
            &visual.spectrum_by_key[key],
            legacy_visual,
            *tolerance_db,
            &format!("{sample_rate} Hz {key}"),
          );
        }
      }
    }
  }

  #[test]
  fn legacy_payload_comparison_rejects_row_and_visual_mutations() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::SpectrumAnalysisChannel;

    let request = spectrum_request(
      "single",
      SpectrumAnalysisChannel::Single { ch: 0 },
      "combined",
    );
    let pcm = deterministic_stereo(FFT_BIG, 0);
    let (legacy_result, legacy_visual) = legacy_spectrum_result(&request, 48_000.0, 2, &pcm, 1.0);

    let mut altered_row = legacy_result.clone();
    altered_row.smooth_db[0] += 1.0;
    assert!(
      std::panic::catch_unwind(|| {
        assert_result_matches_legacy(&altered_row, &legacy_result, 0.0, "row mutation");
      })
      .is_err(),
      "an altered legacy row must be rejected"
    );

    let mut altered_visual = legacy_visual.clone();
    altered_visual.smooth_db[0] += 1.0;
    assert!(
      std::panic::catch_unwind(|| {
        assert_visual_matches_legacy(&altered_visual, &legacy_visual, 0.0, "visual mutation");
      })
      .is_err(),
      "an altered legacy visual row must be rejected"
    );
  }

  #[test]
  fn production_and_legacy_readiness_match_at_low_rate_window_boundary() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::dsp::{OctaveSmoothing, SpectrumMeter};
    use crate::ipc::types::SpectrumAnalysisChannel;

    let sample_rate = 16_000_u32;
    let request = spectrum_request(
      "single",
      SpectrumAnalysisChannel::Single { ch: 0 },
      "combined",
    );
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![request],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let pcm = deterministic_stereo(FFT_BIG, 0);
    let split = (FFT_BIG - 1) * 2;
    let mut legacy = SpectrumMeter::new(sample_rate as f64);
    legacy.set_display_controls(50.0, OctaveSmoothing::OneSixth);
    let mut pipeline = MeterPipeline::new(sample_rate, 2);
    pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(1.0));

    legacy.push_pair(
      &pcm[..split],
      2,
      1.0,
      SpectrumChannelSel::Single(0),
      SpectrumView::Combined,
    );
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let pending = pipeline
      .push_pcm_f32_with_requests(
        &pcm[..split],
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("pending frame");
    assert!(legacy.last_output().0.is_empty());
    assert!(pending.spectrum_results_by_key["single"]
      .smooth_db
      .is_empty());

    legacy.push_pair(
      &pcm[split..],
      2,
      1.1,
      SpectrumChannelSel::Single(0),
      SpectrumView::Combined,
    );
    pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(1.1));
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let ready = pipeline
      .push_pcm_f32_with_requests(
        &pcm[split..],
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("ready frame");
    let (legacy_centers, legacy_smooth, legacy_peak) = legacy.last_output();
    let actual = &ready.spectrum_results_by_key["single"];
    // The grid rides on the first frame of the session, not on every one; the rows below are
    // sampled on it either way.
    assert_eq!(pending.band_grid_centers_hz, legacy_centers);
    assert!(ready.band_grid_centers_hz.is_empty());
    // The payload narrows to f32 at its boundary, so the legacy f64 rows narrow the same way
    // before comparison -- still exact, just at the width the payload carries.
    assert_eq!(actual.smooth_db, narrowed(legacy_smooth));
    assert_eq!(actual.peak_db, narrowed(legacy_peak));
  }

  #[test]
  fn file_visual_batch_matches_legacy_rows_timestamps_and_cadence() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::dsp::{OctaveSmoothing, SpectrumMeter};
    use crate::ipc::types::{SpectrumAnalysisChannel, VectorscopeAnalysisRequest};

    let request = spectrum_request(
      "direct",
      SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      "combined",
    );
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![request.clone()],
      vectorscope: vec![VectorscopeAnalysisRequest {
        key: "vector".to_string(),
        x: 0,
        y: 1,
      }],
      stereo_map: Vec::new(),
    };
    let chunk_frames = FFT_BIG / 4;
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
    let mut legacy = SpectrumMeter::new(48_000.0);
    legacy.set_display_controls(50.0, OctaveSmoothing::OneSixth);
    let mut expected_spectrum = Vec::new();
    let mut clock = 0_u64;

    for chunk_index in 1..=6_u64 {
      let mut pcm = deterministic_stereo(chunk_frames, clock);
      // Keep each chunk's first pair distinct and exactly representable.
      pcm[0] = chunk_index as f32 / 8.0;
      pcm[1] = -pcm[0];
      clock += chunk_frames as u64;
      let now_sec = (chunk_index * 100) as f64 / 1000.0;
      legacy.push_pair(
        &pcm,
        2,
        now_sec,
        SpectrumChannelSel::Pair(0, 1),
        SpectrumView::Combined,
      );
      let (_, legacy_visual) = legacy_payload_from_meter(&legacy);
      expected_spectrum.push(legacy_visual);
      // Exercise the production File clock with a deliberately unrelated host clock.
      pipeline.t0 = Instant::now() - Duration::from_secs(10 + chunk_index);
      pipeline.last_frame_emit = Instant::now() + Duration::from_secs(60);
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &pcm,
          &requests,
          None,
          false,
          VadEngineKind::default(),
          chunk_index * 100,
        )
        .is_none());
    }

    let flush = pipeline
      .flush_file_batch(&requests)
      .expect("buffered file checkpoints");
    let batch = flush.visual_hist_batch;
    assert_eq!(batch.len(), 6);
    for (index, (entry, expected)) in batch.iter().zip(&expected_spectrum).enumerate() {
      assert_eq!(entry.timestamp_ms, (index as u64 + 1) * 100);
      assert_visual_matches_legacy(
        &entry.spectrum_by_key["direct"],
        expected,
        0.0,
        "file visual",
      );
      let first = (index + 1) as f32 / 8.0;
      assert_eq!(
        &entry.vectorscope_by_key["vector"].pairs[..2],
        &[first, -first]
      );
    }
    assert!(pipeline.flush_file_batch(&requests).is_none());

    // A 20 ms tail is below the normal visual checkpoint interval.
    pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(0.62));
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let partial = pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &vec![0.0; 960 * 2],
        &requests,
        None,
        false,
        VadEngineKind::default(),
        620,
      )
      .expect("forced frame for last PCM");
    assert!(partial.visual_hist_batch.is_empty());
    let last_spectrum = &partial.spectrum_results_by_key["direct"].smooth_db;
    assert!(!last_spectrum.is_empty());

    pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(1.62));
    let flush = pipeline
      .flush_file_batch(&requests)
      .expect("final partial checkpoint");
    assert_eq!(flush.visual_hist_batch.len(), 1);
    let entry = &flush.visual_hist_batch[0];
    assert_eq!(entry.timestamp_ms, 620);
    assert_eq!(&entry.spectrum_by_key["direct"].smooth_db, last_spectrum);
    assert!(pipeline.flush_file_batch(&requests).is_none());
  }

  #[test]
  fn file_stereo_map_batch_preserves_each_checkpoint_snapshot_without_future_backfill() {
    let mut request = stereo_map_request("batched");
    request.speed_percent = 0.0;
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: Vec::new(),
      vectorscope: Vec::new(),
      stereo_map: vec![request],
    };
    let chunk_frames = 4_800_usize;
    let mut pipeline = MeterPipeline::new_for_file(48_000, 2);

    for checkpoint in 1..=5_u64 {
      let pcm = if checkpoint < 5 {
        deterministic_stereo(chunk_frames, (checkpoint - 1) * chunk_frames as u64)
      } else {
        vec![0.0_f32; chunk_frames * 2]
      };
      // Deterministically hold every checkpoint in one pending batch, independent of machine speed.
      pipeline.last_frame_emit = Instant::now()
        .checked_add(Duration::from_secs(60))
        .expect("future throttle instant");
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &pcm,
          &requests,
          None,
          false,
          VadEngineKind::default(),
          checkpoint * 100,
        )
        .is_none());
    }

    let batch = pipeline
      .flush_file_batch(&requests)
      .expect("forced drain of five visual checkpoints")
      .visual_hist_batch;
    assert_eq!(
      batch
        .iter()
        .map(|entry| entry.timestamp_ms)
        .collect::<Vec<_>>(),
      vec![100, 200, 300, 400, 500]
    );
    assert!(
      batch[..3]
        .iter()
        .all(|entry| !entry.stereo_map_by_key.contains_key("batched")),
      "warmup checkpoints must not receive a future ready row"
    );
    let early = &batch[3].stereo_map_by_key["batched"];
    let later = &batch[4].stereo_map_by_key["batched"];
    // The grid these rows sit on rides on the frame, not on the row; the row's own arrays still
    // have to agree with each other.
    assert!(!early.pl.is_empty());
    assert_eq!(early.pl.len(), early.pr.len());
    assert_eq!(early.pr.len(), early.c.len());
    assert_ne!(
      early.pl, later.pl,
      "each timestamp must retain the row captured at that checkpoint"
    );

    pipeline.last_frame_emit = Instant::now()
      .checked_add(Duration::from_secs(60))
      .expect("future throttle instant");
    assert!(pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &deterministic_stereo(chunk_frames, chunk_frames as u64 * 5),
        &requests,
        None,
        false,
        VadEngineKind::default(),
        600,
      )
      .is_none());
    pipeline.clear_peak_and_history();

    for checkpoint in 7..=10_u64 {
      pipeline.last_frame_emit = Instant::now()
        .checked_add(Duration::from_secs(60))
        .expect("future throttle instant");
      assert!(pipeline
        .push_pcm_f32_with_requests_at_media_time(
          &deterministic_stereo(chunk_frames, (checkpoint - 1) * chunk_frames as u64,),
          &requests,
          None,
          false,
          VadEngineKind::default(),
          checkpoint * 100,
        )
        .is_none());
    }
    let after_clear = pipeline
      .flush_file_batch(&requests)
      .expect("post-Clear visual checkpoints")
      .visual_hist_batch;
    assert_eq!(
      after_clear
        .iter()
        .map(|entry| entry.timestamp_ms)
        .collect::<Vec<_>>(),
      vec![700, 800, 900, 1_000],
      "Clear must discard every pre-Clear pending checkpoint"
    );
    assert!(after_clear[..3]
      .iter()
      .all(|entry| entry.stereo_map_by_key.is_empty()));
    assert!(after_clear[3].stereo_map_by_key.contains_key("batched"));

    pipeline.last_frame_emit = Instant::now()
      .checked_add(Duration::from_secs(60))
      .expect("future throttle instant");
    assert!(pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &deterministic_stereo(chunk_frames, chunk_frames as u64 * 10),
        &requests,
        None,
        false,
        VadEngineKind::default(),
        1_100,
      )
      .is_none());
    let inactive = AnalysisRequests::default();
    pipeline.last_frame_emit = Instant::now()
      .checked_add(Duration::from_secs(60))
      .expect("future throttle instant");
    assert!(pipeline
      .push_pcm_f32_with_requests_at_media_time(
        &deterministic_stereo(chunk_frames, chunk_frames as u64 * 11),
        &inactive,
        None,
        false,
        VadEngineKind::default(),
        1_200,
      )
      .is_none());
    let after_remove = pipeline
      .flush_file_batch(&inactive)
      .expect("active then removed checkpoints")
      .visual_hist_batch;
    assert!(after_remove[0].stereo_map_by_key.contains_key("batched"));
    assert!(
      after_remove[1].stereo_map_by_key.is_empty(),
      "removed key must be absent from its own checkpoint without erasing earlier rows"
    );
  }

  #[test]
  fn production_spectrum_grid_matches_legacy_at_every_supported_rate() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::SpectrumAnalysisChannel;

    for &sample_rate in payload_parity_sample_rates() {
      let window = FFT_BIG * crate::dsp::spectrum_bank::fft_scale(sample_rate as f64);
      let request = spectrum_request(
        "single",
        SpectrumAnalysisChannel::Single { ch: 0 },
        "combined",
      );
      let requests = AnalysisRequests {
        spatial_frequency: false,
        spectral_waveform: false,
        spectrum: vec![request.clone()],
        vectorscope: vec![],
        stereo_map: Vec::new(),
      };
      let pcm = deterministic_stereo(window, 0);
      let (_, legacy_visual) = legacy_spectrum_result(&request, sample_rate as f64, 2, &pcm, 1.0);
      let mut pipeline = MeterPipeline::new(sample_rate, 2);
      pipeline.set_dsp_time_for_test(SpectralDspTime::from_monotonic_seconds(1.0));
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      let frame = pipeline
        .push_pcm_f32_with_requests(&pcm, &requests, None, false, VadEngineKind::default())
        .expect("low-rate production frame");
      let actual = &frame.spectrum_results_by_key["single"];

      assert_eq!(
        actual.smooth_db.len(),
        legacy_visual.smooth_db.len(),
        "{sample_rate} Hz row length"
      );
      // The grid now rides on the frame, once, for every row on it.
      assert_eq!(
        frame.band_grid_centers_hz.len(),
        actual.smooth_db.len(),
        "{sample_rate} Hz grid length"
      );
      let expected_max = 20_000.0_f64.min(sample_rate as f64 * 0.499);
      assert!(
        (frame.band_grid_centers_hz.last().copied().unwrap() - expected_max).abs()
          <= expected_max * f64::EPSILON,
        "{sample_rate} Hz upper grid bound"
      );
    }
  }

  #[test]
  fn production_spectrum_prunes_old_key_without_stale_payload() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::SpectrumAnalysisChannel;

    let old = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![spectrum_request(
        "old",
        SpectrumAnalysisChannel::Single { ch: 0 },
        "combined",
      )],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let new = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![spectrum_request(
        "new",
        SpectrumAnalysisChannel::Single { ch: 1 },
        "combined",
      )],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let warmed = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG, 0),
        &old,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("old frame");
    assert!(!warmed.spectrum_results_by_key["old"].smooth_db.is_empty());

    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let pending = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG - 1, FFT_BIG as u64),
        &new,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("new pending frame");
    assert_eq!(
      pending.spectrum_results_by_key.keys().collect::<Vec<_>>(),
      vec![&"new".to_string()]
    );
    let pending_result = &pending.spectrum_results_by_key["new"];
    assert!(pending_result.smooth_db.is_empty());
    assert!(pending_result.peak_db.is_empty());
    assert!(pending_result.smooth_db_b.is_empty());
    assert!(pending_result.peak_db_b.is_empty());
  }

  #[test]
  fn frame_carries_the_band_grid_on_first_rows_and_then_once_a_second() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::SpectrumAnalysisChannel;

    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![spectrum_request(
        "single",
        SpectrumAnalysisChannel::Single { ch: 0 },
        "combined",
      )],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let mut pipeline = MeterPipeline::new(48_000, 2);
    let push = |pipeline: &mut MeterPipeline, offset: u64| {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      pipeline
        .push_pcm_f32_with_requests(
          &deterministic_stereo(FFT_BIG, offset),
          &requests,
          None,
          false,
          VadEngineKind::default(),
        )
        .expect("frame")
    };

    let first = push(&mut pipeline, 0);
    let expected = crate::dsp::spectrum_band_centers(48_000.0);
    assert_eq!(first.band_grid_centers_hz, expected, "first frame grid");
    assert_ne!(first.band_grid_id, 0, "zero means no grid on the wire");

    // Every frame identifies the grid; only the periodic one repeats it. Count the frames from
    // the first send to the next: they must sit exactly one period apart.
    let mut frames_until_resend = 0;
    for index in 1..=(BAND_GRID_RESEND_FRAMES as u64 * 2) {
      let frame = push(&mut pipeline, index * FFT_BIG as u64);
      assert_eq!(
        frame.band_grid_id, first.band_grid_id,
        "the grid did not change, so neither may its id"
      );
      frames_until_resend += 1;
      if !frame.band_grid_centers_hz.is_empty() {
        assert_eq!(frame.band_grid_centers_hz, expected, "resent grid");
        break;
      }
    }
    assert_eq!(
      frames_until_resend, BAND_GRID_RESEND_FRAMES as u64,
      "resend period"
    );
  }

  #[test]
  fn production_pipeline_has_no_per_key_spectrum_fft_owner() {
    let source = include_str!("meter_pipeline.rs");
    let legacy_field = ["spectrum_by_key:", " HashMap<String, SpectrumMeter>"].concat();
    assert!(
      !source.contains(&legacy_field),
      "production MeterPipeline still owns one legacy FFT bank per request key"
    );
    assert!(
      source.contains("shared_spectral_runtime: SharedSpectralRuntime,")
        && !source.contains("#[cfg(test)]\n  shared_spectral_runtime: SharedSpectralRuntime,"),
      "the real MeterPipeline path must unconditionally own SharedSpectralRuntime"
    );
  }

  #[test]
  fn production_spectral_consumer_does_not_depend_on_legacy_meter() {
    let source = include_str!("../dsp/spectrum_consumer.rs");
    let production_source = source
      .split("#[cfg(test)]\nmod tests")
      .next()
      .expect("production source");
    let legacy_type = ["Spectrum", "Meter"].concat();
    assert!(
      !production_source.contains(&legacy_type),
      "production SpectralConsumer still imports or calls the legacy meter"
    );
  }

  #[test]
  fn production_pipeline_transforms_each_planned_stream_once_not_per_request() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::SpectrumAnalysisChannel;

    let first = spectrum_request(
      "first",
      SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      "combined",
    );
    let second = spectrum_request(
      "second",
      SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
      "combined",
    );
    let single = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![first.clone()],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let duplicate = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![first, second],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let pcm = deterministic_stereo(FFT_BIG * 2, 0);
    let mut one_request = MeterPipeline::new(48_000, 2);
    let mut two_requests = MeterPipeline::new(48_000, 2);

    let _ =
      one_request.push_pcm_f32_with_requests(&pcm, &single, None, false, VadEngineKind::default());
    let _ = two_requests.push_pcm_f32_with_requests(
      &pcm,
      &duplicate,
      None,
      false,
      VadEngineKind::default(),
    );

    let one = one_request.shared_runtime_lifecycle_for_test();
    let two = two_requests.shared_runtime_lifecycle_for_test();
    assert_eq!(one.streams.len(), 1);
    assert_eq!(two.streams.len(), 1);
    assert!(one.total_fft_count > 0);
    assert_eq!(two.total_fft_count, one.total_fft_count);
    assert_eq!(two.streams[0].fft_count, one.streams[0].fft_count);
  }

  #[test]
  fn production_request_control_update_preserves_shared_consumer_state() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::SpectrumAnalysisChannel;

    let mut request = spectrum_request(
      "stable-key",
      SpectrumAnalysisChannel::Single { ch: 0 },
      "combined",
    );
    let mut pipeline = MeterPipeline::new(48_000, 2);
    let initial = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![request.clone()],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let _ = pipeline.push_pcm_f32_with_requests(
      &deterministic_stereo(FFT_BIG, 0),
      &initial,
      None,
      false,
      VadEngineKind::default(),
    );
    let before = pipeline
      .shared_runtime_snapshot_for_test("stable-key", 1.0)
      .expect("warmed shared consumer");

    request.speed_percent = 75.0;
    request.octave_smoothing = "1/3".to_string();
    let updated = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![request],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let _ = pipeline.push_pcm_f32_with_requests(
      &deterministic_stereo(2048, FFT_BIG as u64),
      &updated,
      None,
      false,
      VadEngineKind::default(),
    );
    let after = pipeline
      .shared_runtime_snapshot_for_test("stable-key", 1.1)
      .expect("updated shared consumer");

    assert_eq!(after.identity, before.identity);
    assert_eq!(after.state.state_epoch, before.state.state_epoch);
    assert!(after
      .consume_counts
      .iter()
      .zip(before.consume_counts)
      .all(|(after, before)| after >= &before));
  }

  #[test]
  fn a_non_standard_selection_reports_the_custom_layout() {
    let sr = 48_000_u32;
    let channels = 3_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let frames = 4_800usize;
    let pcm = vec![0.1_f32; frames * channels as usize];
    let selection =
      ChannelSelection::from_roles(["L", "R", "LFE"].iter().map(|s| s.to_string()).collect())
        .expect("roles");
    assert_eq!(selection.weights, vec![1.0, 1.0, 0.0]);
    let frame = push_pcm_no_requests(&mut pipeline, &pcm, Some(selection), false);
    let frame = frame.expect("100ms chunk should emit a frame");
    assert_eq!(frame.loudness_layout, "custom");
    assert!(frame.loudness_layout_known);
  }

  #[test]
  fn frame_payload_carries_loudness_maxima() {
    let sr = 48_000_u32;
    let channels = 2_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);
    let frames = 4_800usize;
    let sine = |amp: f32| -> Vec<f32> {
      (0..frames)
        .flat_map(|i| {
          let s = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr as f64).sin() as f32 * amp;
          [s, s]
        })
        .collect()
    };
    let quiet = sine(0.05);
    let louder = sine(0.2);

    let mut quiet_frame = None;
    for _ in 0..40 {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      if let Some(frame) = push_pcm_no_requests(&mut pipeline, &quiet, None, false) {
        quiet_frame = Some(frame);
      }
    }
    let quiet_frame = quiet_frame.expect("quiet frame");
    assert!(quiet_frame.lufs_m_max.is_finite());
    assert!(quiet_frame.lufs_st_max.is_finite());

    let mut louder_frame = None;
    for _ in 0..40 {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      if let Some(frame) = push_pcm_no_requests(&mut pipeline, &louder, None, false) {
        louder_frame = Some(frame);
      }
    }

    let frame = louder_frame.expect("louder frame");
    assert!(
      frame.lufs_m_max.is_finite(),
      "momentary max should be present on frame"
    );
    assert!(
      frame.lufs_st_max.is_finite(),
      "short-term max should be present on frame"
    );
    assert_eq!(frame.lufs_m_max, pipeline.m_max);
    assert_eq!(frame.lufs_st_max, pipeline.st_max);
    assert!(frame.lufs_m_max > quiet_frame.lufs_m_max);
    assert!(frame.lufs_st_max > quiet_frame.lufs_st_max);
  }

  #[test]
  fn a_selected_layout_is_reported_by_name() {
    let roles: Vec<String> = [
      "L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs", "Ltf", "Rtf", "Ltr", "Rtr",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let selection =
      crate::dsp::channel_layouts::ChannelSelection::from_roles(roles).expect("roles");
    assert_eq!(
      loudness_layout_meta(12, Some(&selection)),
      ("7.1.4".to_string(), true)
    );
  }

  #[test]
  fn a_selection_of_the_wrong_length_falls_back_to_auto_detection() {
    let selection = crate::dsp::channel_layouts::ChannelSelection::from_roles(vec![
      "L".to_string(),
      "R".to_string(),
    ])
    .expect("roles");
    assert_eq!(
      loudness_layout_meta(12, Some(&selection)),
      ("unknown".to_string(), false)
    );
    assert_eq!(
      loudness_layout_meta(8, Some(&selection)),
      ("7.1".to_string(), true)
    );
  }

  #[test]
  fn partial_native_layout_keeps_all_tracks_and_the_safe_loudness_scope() {
    let mut pipeline = MeterPipeline::new(48_000, 16);
    let mut roles = vec!["generic".to_string(); 16];
    roles[0] = "L".to_string();
    roles[1] = "R".to_string();
    pipeline.set_source_channel_roles(Some(roles.clone()));
    let selection = pipeline.source_selection().unwrap();
    assert_eq!(
      loudness_layout_meta(16, Some(&selection)),
      ("unknown".to_string(), false)
    );
    assert_eq!(&selection.weights[..2], &[1.0, 1.0]);
    assert!(selection.weights[2..].iter().all(|w| *w == 0.0));
    let pcm: Vec<f32> = (0..4_800)
      .flat_map(|_| {
        let mut frame = [0.0; 16];
        frame[2] = 0.5;
        frame
      })
      .collect();
    let frame = push_without_requests(&mut pipeline, &pcm);
    assert_eq!(frame.peak_db.len(), 16);
    assert!(frame.peak_db[2] > -7.0);
    assert!(frame.true_peak_max_dbtp > -7.0);
    assert_eq!(frame.auto_channel_roles.as_ref(), Some(&roles));
    assert!(!frame.loudness_layout_known);
    assert!(!frame.lufs_momentary.is_finite());
    if let Some(history) = frame.loudness_hist_tick {
      assert_eq!(history.auto_channel_roles, Some(roles));
    }
  }

  #[test]
  fn native_layout_preserves_channel_order_and_user_selection_wins() {
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.set_source_channel_roles(Some(vec!["R".into(), "L".into()]));
    assert_eq!(pipeline.source_selection().unwrap().roles, ["R", "L"]);
    let manual = ChannelSelection::from_roles(vec!["L".into(), "R".into()]).unwrap();
    push_pcm_no_requests(
      &mut pipeline,
      &vec![0.0; 9_600],
      Some(manual.clone()),
      false,
    );
    assert_eq!(pipeline.last_channel_selection, Some(manual));
    pipeline.set_source_channel_roles(Some(vec!["C".into()]));
    assert!(pipeline.source_selection().is_none());
    pipeline.set_source_channel_roles(Some(vec!["invalid".into(), "L".into()]));
    assert!(pipeline.source_selection().is_none());
  }

  fn stereo_tone(frames: usize, gain: f32) -> Vec<f32> {
    (0..frames)
      .flat_map(|i| {
        let sample = (2.0 * std::f64::consts::PI * 1_000.0 * i as f64 / 48_000.0).sin() as f32;
        [sample * gain, sample * gain]
      })
      .collect()
  }

  #[test]
  fn resumed_live_session_continues_statistics_but_restarts_windows() {
    let mut stopped = MeterPipeline::new(48_000, 2);
    stopped.enable_live();
    let tone = stereo_tone(4_800, 0.25);
    for _ in 0..40 {
      push_pcm_no_requests(&mut stopped, &tone, None, false);
    }
    let quieter = stereo_tone(4_800, 0.1);
    for _ in 0..40 {
      push_pcm_no_requests(&mut stopped, &quieter, None, false);
    }
    let before = stopped.summary_metrics();
    assert!(before.integrated_lufs.is_finite());
    assert!(before.lra > 0.0);
    let carry = stopped.into_live_session_carry(48_000);

    let mut resumed = MeterPipeline::new(48_000, 2);
    resumed.enable_live();
    assert!(resumed.resume_live_session(carry, 48_000));
    let silence = vec![0.0_f32; 9_600];
    // Frames can reach Stats before the first 100 ms block is complete.
    resumed.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let first = push_pcm_no_requests(&mut resumed, &silence[..960], None, false).unwrap();
    assert_eq!(first.integrated, before.integrated_lufs);
    assert_eq!(first.lra, before.lra);
    assert!(first.lufs_momentary.is_finite() && first.lufs_short_term.is_finite());
    assert!(first.loudness_hist_tick.is_none());
    let fresh = push_pcm_no_requests(&mut resumed, &silence[960..], None, false).unwrap();
    assert!(fresh.loudness_hist_tick.is_some());
    assert!(!fresh.lufs_momentary.is_finite());
    for _ in 1..10 {
      push_pcm_no_requests(&mut resumed, &silence, None, false);
    }
    let after = resumed.summary_metrics();
    // Silence is below the absolute gate, so the continued Integrated and maxima are unchanged.
    assert!((after.integrated_lufs - before.integrated_lufs).abs() < 1e-9);
    assert!((after.m_max_lufs - before.m_max_lufs).abs() < 1e-9);
    assert!((after.st_max_lufs - before.st_max_lufs).abs() < 1e-9);
    assert!((after.true_peak_max_dbtp - before.true_peak_max_dbtp).abs() < 1e-9);
    // Momentary covers only the new session: two seconds of silence, not the tone before the gap.
    let momentary = resumed
      .last_loudness
      .as_ref()
      .map(|block| block.momentary)
      .unwrap();
    assert!(!momentary.is_finite() || momentary < -70.0);
  }

  #[test]
  fn resumed_live_session_drops_dialogue_readings_when_disabled_before_the_first_block() {
    let mut stopped = MeterPipeline::new(48_000, 2);
    let tone = stereo_tone(4_800, 0.25);
    for _ in 0..10 {
      push_pcm_no_requests(&mut stopped, &tone, None, false);
    }
    assert!(stopped.summary_metrics().integrated_lufs.is_finite());
    stopped.last_dialogue_gating = true;
    let block = stopped.last_loudness.as_mut().unwrap();
    block.dialogue_integrated = -18.0;
    block.dialogue_percent = 50.0;
    block.dialogue_lra = 3.0;
    block.precision_limited = 7;
    let mut resumed = MeterPipeline::new(48_000, 2);
    assert!(resumed.resume_live_session(stopped.into_live_session_carry(48_000), 48_000));
    resumed.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let first = push_pcm_no_requests(&mut resumed, &[0.0; 960], None, false).unwrap();
    assert!(first.integrated.is_finite());
    assert_eq!(first.precision_limited, 3);
    assert!(!first.dialogue_integrated.is_finite());
    assert!(!first.dialogue_percent.is_finite());
    assert!(!first.dialogue_lra.is_finite());
    resumed.clear_peak_and_history();
    assert!(resumed.last_loudness.is_none());
  }

  #[test]
  fn resumed_live_session_keeps_rules_so_an_unchanged_selection_does_not_clear() {
    let selection = ChannelSelection::from_roles(vec!["L".into(), "R".into()]).unwrap();
    let mut stopped = MeterPipeline::new(48_000, 2);
    let tone = stereo_tone(4_800, 0.25);
    for _ in 0..40 {
      push_pcm_no_requests(&mut stopped, &tone, Some(selection.clone()), false);
    }
    let before = stopped.summary_metrics().integrated_lufs;
    let carry = stopped.into_live_session_carry(48_000);

    let mut resumed = MeterPipeline::new(48_000, 2);
    assert!(resumed.resume_live_session(carry, 48_000));
    for _ in 0..5 {
      push_pcm_no_requests(
        &mut resumed,
        &vec![0.0; 9_600],
        Some(selection.clone()),
        false,
      );
    }
    assert!((resumed.summary_metrics().integrated_lufs - before).abs() < 1e-9);

    // A selection that changed while stopped clears exactly as it would while running.
    let mut stopped = resumed;
    let carry = std::mem::replace(&mut stopped, MeterPipeline::new(48_000, 2))
      .into_live_session_carry(48_000);
    let mut changed = MeterPipeline::new(48_000, 2);
    assert!(changed.resume_live_session(carry, 48_000));
    let swapped = ChannelSelection::from_roles(vec!["R".into(), "L".into()]).unwrap();
    push_pcm_no_requests(&mut changed, &vec![0.0; 9_600], Some(swapped), false);
    assert_eq!(changed.m_max, f64::NEG_INFINITY);
    assert!(!changed.summary_metrics().integrated_lufs.is_finite());
  }

  #[test]
  fn live_session_carry_refuses_a_different_source_format() {
    let tone = stereo_tone(4_800, 0.25);
    for (sample_rate, channels, roles) in [
      (44_100, 2, None),
      (48_000, 1, None),
      (48_000, 2, Some(vec!["R".to_string(), "L".to_string()])),
    ] {
      let mut stopped = MeterPipeline::new(48_000, 2);
      for _ in 0..20 {
        push_pcm_no_requests(&mut stopped, &tone, None, false);
      }
      let carry = stopped.into_live_session_carry(48_000);
      let mut next = MeterPipeline::new(sample_rate, channels);
      next.set_source_channel_roles(roles);
      assert!(!next.resume_live_session(carry, sample_rate));
      assert_eq!(next.m_max, f64::NEG_INFINITY);
    }
  }

  #[test]
  fn native_stereo_metadata_preserves_loudness_and_true_peak() {
    let mut automatic = MeterPipeline::new(48_000, 2);
    let mut native = MeterPipeline::new(48_000, 2);
    native.set_source_channel_roles(Some(vec!["L".into(), "R".into()]));
    let pcm: Vec<f32> = (0..4_800)
      .flat_map(|i| {
        let sample = (2.0 * std::f64::consts::PI * 1_000.0 * i as f64 / 48_000.0).sin() as f32;
        [sample * 0.125, sample * 0.0625]
      })
      .collect();
    for _ in 0..40 {
      push_pcm_no_requests(&mut automatic, &pcm, None, false);
      push_pcm_no_requests(&mut native, &pcm, None, false);
    }
    let expected = automatic.summary_metrics();
    let actual = native.summary_metrics();
    assert!((actual.integrated_lufs - expected.integrated_lufs).abs() < 1e-9);
    assert!((actual.true_peak_max_dbtp - expected.true_peak_max_dbtp).abs() < 1e-9);
    assert_eq!(actual.loudness_layout, "stereo");
    assert!(actual.loudness_layout_known);
  }

  #[test]
  fn complete_native_layout_uses_roles_instead_of_channel_count_weights() {
    let mut pipeline = MeterPipeline::new(48_000, 4);
    pipeline.set_source_channel_roles(Some(vec!["LFE".into(), "R".into(), "L".into(), "C".into()]));
    let selection = pipeline.source_selection().unwrap();
    assert_eq!(selection.weights, [0.0, 1.0, 1.0, 1.0]);
    assert_eq!(
      loudness_layout_meta(4, Some(&selection)),
      ("custom".into(), true)
    );
    assert!(resolved_dialogue_roles(16, None).is_none());
    assert_eq!(
      resolved_dialogue_roles(4, Some(&selection)),
      Some(selection.roles.as_slice())
    );
  }

  #[test]
  fn auto_detection_is_unchanged_without_a_selection() {
    assert_eq!(loudness_layout_meta(8, None), ("7.1".to_string(), true));
    assert_eq!(loudness_layout_meta(6, None), ("5.1".to_string(), true));
    assert_eq!(
      loudness_layout_meta(12, None),
      ("unknown".to_string(), false)
    );
    assert_eq!(
      loudness_layout_meta(16, None),
      ("unknown".to_string(), false)
    );
  }

  #[test]
  fn auto_layout_meta_1ch_is_mono() {
    assert_eq!(loudness_layout_meta(1, None), ("mono".to_string(), true));
  }

  #[test]
  fn auto_layout_meta_2ch_is_stereo() {
    assert_eq!(loudness_layout_meta(2, None), ("stereo".to_string(), true));
  }

  #[test]
  fn auto_layout_meta_6ch_is_51() {
    assert_eq!(loudness_layout_meta(6, None), ("5.1".to_string(), true));
  }

  #[test]
  fn auto_layout_meta_5ch_is_50() {
    assert_eq!(loudness_layout_meta(5, None), ("5.0".to_string(), true));
  }

  #[test]
  fn auto_layout_meta_7ch_is_70() {
    assert_eq!(loudness_layout_meta(7, None), ("7.0".to_string(), true));
  }

  #[test]
  fn auto_layout_meta_8ch_is_71() {
    assert_eq!(loudness_layout_meta(8, None), ("7.1".to_string(), true));
  }

  #[test]
  fn loudness_layout_meta_names_lcr_and_quad() {
    assert_eq!(loudness_layout_meta(3, None), ("lcr".to_string(), true));
    assert_eq!(loudness_layout_meta(4, None), ("quad".to_string(), true));
  }

  #[test]
  fn loudness_layout_meta_reports_unknown_above_eight_channels() {
    for channels in [9_u16, 10, 12, 16] {
      assert_eq!(
        loudness_layout_meta(channels, None),
        ("unknown".to_string(), false),
        "{channels} channels"
      );
    }
  }

  #[test]
  fn live_emits_only_complete_waveform_blocks_outside_meter_history() {
    let mut pipeline = MeterPipeline::new(48_000, 2);
    let pcm: Vec<f32> = (0..4800)
      .flat_map(|sample| {
        let amplitude = if sample % 2 == 0 { -0.25 } else { 0.5 };
        [amplitude, -amplitude]
      })
      .collect();

    let frame = push_pcm_no_requests(&mut pipeline, &pcm, None, false).expect("live frame");
    let batch = &frame.waveform_blocks[0];
    assert_eq!(batch.channels, 2);
    assert_eq!(batch.block_ms, 256.0 * (1000.0 / 48_000.0));
    assert_eq!(batch.pairs, [-0.25, 0.5, -0.5, 0.25].repeat(4800 / 256));
    let visual = frame.visual_hist_tick.expect("visual history tick");
    assert!(visual.waveform_min.is_empty());
    assert!(visual.waveform_sub_pairs.is_empty());
    let meter = frame.loudness_hist_tick.expect("loudness history tick");
    assert!(meter.waveform_min.is_empty());
    assert!(meter.waveform_sub_pairs.is_empty());
  }

  #[test]
  fn live_waveform_drains_complete_blocks_between_visual_ticks() {
    let mut pipeline = MeterPipeline::new(48_000, 1);
    let mut emit = |pcm: &[f32]| {
      pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
      pipeline.last_visual_emit = Instant::now();
      let frame = push_pcm_no_requests(&mut pipeline, pcm, None, false).expect("meter frame");
      assert!(frame.visual_hist_tick.is_none());
      frame.waveform_blocks
    };
    let first = emit(&[0.5; 320]);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].pairs, [0.5, 0.5]);
    assert!(emit(&[-0.25; 191]).is_empty());
    let next = emit(&[1.0]);
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].pairs, [-0.25, 1.0]);
    assert_eq!(next[0].start_ms, first[0].start_ms + first[0].block_ms);
  }

  #[test]
  fn live_waveform_and_loudness_are_independent_of_linux_read_batching() {
    for rate in [44_100u32, 48_000] {
      let pcm = deterministic_stereo(rate as usize * 2, 0);
      let replay = |reads: usize| {
        let mut pipeline = MeterPipeline::new(rate, 2);
        let mut pairs = Vec::new();
        let mut loudness = Vec::new();
        let mut frames = 0;
        for packet in pcm.chunks(2 * (rate as usize / 50) * reads) {
          frames += packet.len() / 2;
          let arrived = pipeline.t0 + Duration::from_secs_f64(frames as f64 / rate as f64);
          pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
          let frame = pipeline
            .push_pcm_arrived_at(
              packet,
              &AnalysisRequests::default(),
              None,
              false,
              VadEngineKind::default(),
              arrived,
            )
            .expect("meter frame");
          for batch in frame.waveform_blocks {
            let expected = (pairs.len() / 4) as f64 * 256_000.0 / rate as f64;
            assert!((batch.start_ms - expected).abs() < 1e-5);
            pairs.extend(batch.pairs);
          }
          if let Some(tick) = frame.loudness_hist_tick {
            loudness.push(tick.lufs_momentary.to_bits());
          }
        }
        assert_eq!(pairs.len(), frames / 256 * 4);
        assert_eq!(loudness.len(), 20);
        (pairs, loudness)
      };
      let reference = replay(5);
      assert!(replay(2) == reference);
      assert!(replay(1) == reference);
    }
  }

  #[test]
  fn live_waveform_keeps_pcm_that_arrived_before_t0() {
    let mut pipeline = MeterPipeline::new(48_000, 1);
    let pcm = vec![0.5_f32; 4800];
    let arrived_at = pipeline.t0.checked_sub(Duration::from_millis(50));
    let Some(arrived_at) = arrived_at else { return };
    let frame = pipeline
      .push_pcm_arrived_at(
        &pcm,
        &AnalysisRequests::default(),
        None,
        false,
        VadEngineKind::default(),
        arrived_at,
      )
      .expect("live frame");
    let batch = &frame.waveform_blocks[0];
    assert_eq!(batch.pairs.len(), 2 * (4800 / 256));
    // 4800 samples at 48 kHz end 50 ms before t0.
    assert!((batch.start_ms - -150.0).abs() < 1.0, "{}", batch.start_ms);
  }

  #[test]
  fn dialogue_percent_resets_when_gating_toggles_off_then_on() {
    let sr = 48_000_u32;
    let mut p = MeterPipeline::new(sr, 2);
    let frames = sr as usize / 10;
    let tone: Vec<f32> = (0..frames)
      .flat_map(|i| {
        let s = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr as f64).sin() as f32 * 0.5;
        [s, s]
      })
      .collect();
    let _ = push_pcm_no_requests(&mut p, &tone, None, true);
    let _ = push_pcm_no_requests(&mut p, &tone, None, false);
    p.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let frame = push_pcm_no_requests(&mut p, &tone, None, true);
    let block = frame.expect("frame");
    assert_eq!(block.dialogue_percent, 0.0);
    assert!(!block.dialogue_integrated.is_finite());
  }

  #[test]
  fn frame_payload_has_dialogue_active_now_default_false_on_silence() {
    let sr = 48_000_u32;
    let mut p = MeterPipeline::new(sr, 2);
    let frames = sr as usize / 10;
    let silence = vec![0.0_f32; frames * 2];
    let mut seen = false;
    for _ in 0..3 {
      if let Some(f) = push_pcm_no_requests(&mut p, &silence, None, true) {
        assert!(!f.dialogue_active_now, "silence must not be active speech");
        assert!(
          !f.dialogue_lra.is_finite(),
          "no complete dialogue observation means range is unavailable"
        );
        seen = true;
      }
    }
    assert!(seen, "a frame should be emitted");
  }

  #[test]
  fn auto_mode_6ch_uses_51_loudness_layout() {
    let sr = 48000_u32;
    let channels = 6_u16;
    let mut pipeline = MeterPipeline::new(sr, channels);

    // Feed enough PCM to guarantee a frame is emitted (~400ms at 16ms per frame = ~25 frames)
    let frames_per_chunk = sr as usize / 10; // 100ms chunks
    let channels_usize = channels as usize;
    let mut pcm = vec![0.0_f32; frames_per_chunk * channels_usize];
    for i in 0..frames_per_chunk {
      let s = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr as f64).sin() as f32;
      for c in 0..channels_usize {
        pcm[i * channels_usize + c] = s;
      }
    }

    let mut loudness_layout_seen = None;
    for _ in 0..5 {
      if let Some(f) = push_pcm_no_requests(&mut pipeline, &pcm, None, false) {
        loudness_layout_seen = Some(f.loudness_layout.clone());
        break;
      }
    }

    assert_eq!(
      loudness_layout_seen.as_deref(),
      Some("5.1"),
      "auto mode with 6ch should report 5.1 loudness layout"
    );
  }

  #[test]
  fn active_stereo_map_keys_emit_one_finite_equal_length_live_result_each() {
    use crate::dsp::spectrum_bank::FFT_BIG;
    use crate::ipc::types::{StereoMapAnalysisPair, StereoMapAnalysisRequest};

    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: Vec::new(),
      vectorscope: Vec::new(),
      stereo_map: ["first", "second"]
        .into_iter()
        .map(|key| StereoMapAnalysisRequest {
          key: key.to_string(),
          pair: StereoMapAnalysisPair {
            first: 0,
            second: 1,
          },
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        })
        .collect(),
    };
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let frame = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG, 0),
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("warmed Stereo Map frame");

    assert_eq!(frame.stereo_map_results_by_key.len(), 2);
    for key in ["first", "second"] {
      let row = &frame.stereo_map_results_by_key[key];
      assert!(!row.pl.is_empty());
      assert_eq!(
        row.pl.len(),
        frame.band_grid_centers_hz.len(),
        "row sits on the frame's grid"
      );
      assert_eq!(row.pl.len(), row.pr.len());
      assert_eq!(row.pr.len(), row.c.len());
      assert!(row.pl.iter().all(|value| value.is_finite()));
      assert!(row.pr.iter().all(|value| value.is_finite()));
      assert!(row.c.iter().all(|value| value.is_finite()));
    }
  }

  #[test]
  fn stereo_map_one_deduplicated_key_owns_one_consumer_and_removed_key_stops_immediately() {
    use crate::dsp::spectrum_bank::FFT_BIG;

    let active = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: Vec::new(),
      vectorscope: Vec::new(),
      // Duplicate frontend instances have already collapsed to this one keyed request.
      stereo_map: vec![stereo_map_request("shared-key")],
    };
    let inactive = AnalysisRequests::default();
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    pipeline.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
    let initial_warmup = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG - 1, 0),
        &active,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("initial warmup frame");
    assert!(!initial_warmup
      .stereo_map_results_by_key
      .contains_key("shared-key"));
    assert!(!initial_warmup
      .visual_hist_tick
      .expect("initial warmup visual")
      .stereo_map_by_key
      .contains_key("shared-key"));

    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let warmed = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(1, (FFT_BIG - 1) as u64),
        &active,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("warmed frame");
    assert_eq!(warmed.stereo_map_results_by_key.len(), 1);
    let consumed = pipeline
      .stereo_map_consume_counts_for_test("shared-key")
      .expect("one keyed consumer");
    assert!(consumed.iter().all(|count| *count > 0));

    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let removed = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG, FFT_BIG as u64),
        &inactive,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("frame after removal");
    assert!(removed.stereo_map_results_by_key.is_empty());
    assert_eq!(
      pipeline.stereo_map_consume_counts_for_test("shared-key"),
      None,
      "removed key must be pruned before the next PCM push"
    );

    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    pipeline.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
    let reactivated = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG - 1, (FFT_BIG * 2) as u64),
        &active,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("reactivated frame");
    assert!(!reactivated
      .stereo_map_results_by_key
      .contains_key("shared-key"));
    assert!(!reactivated
      .visual_hist_tick
      .expect("reactivation warmup visual")
      .stereo_map_by_key
      .contains_key("shared-key"));
  }

  #[test]
  fn stereo_map_visual_rows_follow_live_forty_ms_gate() {
    use crate::dsp::spectrum_bank::FFT_BIG;

    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: Vec::new(),
      vectorscope: Vec::new(),
      stereo_map: vec![stereo_map_request("visual")],
    };
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    pipeline.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
    let first = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG, 0),
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("first live frame");
    let visual = first.visual_hist_tick.expect("40 ms visual checkpoint");
    assert_eq!(visual.stereo_map_by_key.len(), 1);
    assert!(!visual.stereo_map_by_key["visual"].pl.is_empty());

    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let before_gate = pipeline
      .push_pcm_f32_with_requests(&[], &requests, None, false, VadEngineKind::default())
      .expect("forced live frame");
    assert!(
      before_gate.visual_hist_tick.is_none(),
      "frame cadence must not bypass the existing 40 ms visual gate"
    );
  }

  #[test]
  fn clear_resets_stereo_map_pair_accumulators_and_restarts_warmup() {
    use crate::dsp::spectrum_bank::FFT_BIG;

    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: Vec::new(),
      vectorscope: Vec::new(),
      stereo_map: vec![stereo_map_request("clearable")],
    };
    let mut pipeline = MeterPipeline::new(48_000, 2);
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let warmed = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG, 0),
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("warmed frame");
    assert!(!warmed.stereo_map_results_by_key["clearable"].pl.is_empty());

    pipeline.clear_peak_and_history();
    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    let warming = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(FFT_BIG - 1, FFT_BIG as u64),
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("post-clear frame");
    assert!(!warming.stereo_map_results_by_key.contains_key("clearable"));
    assert!(!warming
      .visual_hist_tick
      .expect("post-Clear warmup visual")
      .stereo_map_by_key
      .contains_key("clearable"));

    pipeline.last_frame_emit = instant_ago(Duration::from_millis(FRAME_EMIT_MS as u64 + 1));
    pipeline.last_visual_emit = instant_ago(Duration::from_millis(VISUAL_EMIT_MS as u64 + 1));
    let rewarmed = pipeline
      .push_pcm_f32_with_requests(
        &deterministic_stereo(1, (FFT_BIG * 2 - 1) as u64),
        &requests,
        None,
        false,
        VadEngineKind::default(),
      )
      .expect("rewarmed frame");
    let ready = &rewarmed.stereo_map_results_by_key["clearable"];
    assert!(!ready.pl.is_empty());
    assert_eq!(ready.pl.len(), ready.pr.len());
    assert_eq!(ready.pr.len(), ready.c.len());
    let visual = &rewarmed
      .visual_hist_tick
      .expect("ready post-Clear visual")
      .stereo_map_by_key["clearable"];
    assert!(!visual.pl.is_empty());
    assert_eq!(visual.pl.len(), visual.pr.len());
  }

  #[test]
  fn summary_metrics_report_the_frame_layout() {
    for (channels, expected) in [(8_u16, ("7.1", true)), (10, ("unknown", false))] {
      let mut pipeline = MeterPipeline::new(48_000, channels);
      let pcm = vec![0.1_f32; 4_800 * channels as usize];
      let frame = push_pcm_no_requests(&mut pipeline, &pcm, None, false)
        .expect("100ms chunk should emit a frame");
      assert_eq!(
        (frame.loudness_layout.as_str(), frame.loudness_layout_known),
        expected
      );
      let summary = pipeline.summary_metrics();
      assert_eq!(
        (
          summary.loudness_layout.as_str(),
          summary.loudness_layout_known
        ),
        expected
      );
    }
  }

  /// A stereo selection on wider input no longer covers every channel, so the reported layout
  /// falls back to auto detection for that channel count.
  #[test]
  fn a_stereo_selection_on_wider_input_falls_back_to_auto_detection() {
    let selection =
      ChannelSelection::from_roles(vec!["L".to_string(), "R".to_string()]).expect("roles");
    assert_eq!(
      loudness_layout_meta(6, Some(&selection)),
      ("5.1".to_string(), true)
    );
  }
}

#[cfg(test)]
mod file_location_mode_tests {
  use super::*;

  #[test]
  fn live_never_enables_locations_and_file_resets_preserve_opt_in() {
    let mut live = MeterPipeline::new(48_000, 2);
    let mut file = MeterPipeline::new_for_file(48_000, 2);
    assert!(live.summary_metrics().maxima_locations.is_none());
    assert!(file.summary_metrics().maxima_locations.is_some());
    live.clear_peak_and_history();
    file.clear_peak_and_history();
    assert!(live.summary_metrics().maxima_locations.is_none());
    assert!(file.summary_metrics().maxima_locations.is_some());
  }
}

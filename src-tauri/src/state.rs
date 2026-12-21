//! Global application state (engine, device selection, etc.).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::audio::capture::{AudioCaptureSession, MeasuredPcmSubscriptions};
use crate::dsp::speech::VadEngineKind;
use crate::engine::live_session::LiveSession;
use crate::file_analysis::session::FileAnalysisSession;

/// Session-local counters for the native-to-WebView frame bridge. These are diagnostic only: they
/// observe the existing backpressure policy without changing when a frame is sent or dropped.
#[derive(Default)]
pub struct UiFrameDiagnosticsCounters {
  sent_frames: AtomicU64,
  dropped_frames: AtomicU64,
  audio_dropped_chunks: AtomicU64,
  max_inflight_frames: AtomicU64,
  mix_active: AtomicBool,
  mix_drops: [AtomicU64; 5],
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum MixDropStage {
  InvalidTimestamp,
  IngressQueue,
  TimelineOverflow,
  LateFrames,
  AnalysisQueue,
}

impl UiFrameDiagnosticsCounters {
  pub fn reset(&self) {
    self.sent_frames.store(0, Ordering::Relaxed);
    self.dropped_frames.store(0, Ordering::Relaxed);
    self.audio_dropped_chunks.store(0, Ordering::Relaxed);
    self.max_inflight_frames.store(0, Ordering::Relaxed);
    self.mix_active.store(false, Ordering::Relaxed);
    for counter in &self.mix_drops {
      counter.store(0, Ordering::Relaxed);
    }
  }

  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
  pub(crate) fn begin_mix(&self) {
    self.mix_active.store(true, Ordering::Relaxed);
  }

  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
  pub(crate) fn record_mix_drop(&self, stage: MixDropStage, count: u64) {
    self.mix_drops[stage as usize].fetch_add(count, Ordering::Relaxed);
  }

  pub fn record_sent(&self, sent_frames: u64, acked_frames: u64) {
    // A reload restarts delivery sequence numbers within the same capture.
    self.sent_frames.fetch_add(1, Ordering::Relaxed);
    self
      .max_inflight_frames
      .fetch_max(sent_frames.saturating_sub(acked_frames), Ordering::Relaxed);
  }

  pub fn record_dropped(&self) {
    self.dropped_frames.fetch_add(1, Ordering::Relaxed);
  }

  pub fn record_audio_dropped_chunks(&self, count: u64) {
    self
      .audio_dropped_chunks
      .fetch_add(count, Ordering::Relaxed);
  }

  pub fn snapshot(
    &self,
    current_inflight_frames: u64,
    inflight_limit: u64,
  ) -> crate::ipc::types::UiFrameDiagnostics {
    let sent_frames = self.sent_frames.load(Ordering::Relaxed);
    crate::ipc::types::UiFrameDiagnostics {
      sent_frames,
      dropped_frames: self.dropped_frames.load(Ordering::Relaxed),
      audio_dropped_chunks: self.audio_dropped_chunks.load(Ordering::Relaxed),
      current_inflight_frames,
      max_inflight_frames: self.max_inflight_frames.load(Ordering::Relaxed),
      inflight_limit,
      mix_drops: self.mix_active.load(Ordering::Relaxed).then(|| {
        let [invalid_timestamps, ingress_queue_rejected, timeline_overflow, late_frames, analysis_queue_rejected] =
          self.mix_drops.each_ref().map(|counter| counter.load(Ordering::Relaxed));
        crate::ipc::types::MixDropDiagnostics {
          invalid_timestamps,
          ingress_queue_rejected,
          timeline_overflow,
          late_frames,
          analysis_queue_rejected,
        }
      }),
    }
  }
}

/// The single active engine source. PLVS runs at most one of these at a time; switching sources
/// replaces this value, which stops the previous source through its `Drop`. Modeling the source as
/// one enum (instead of two independent `Option`s) makes the "only one active source" invariant
/// hold by construction rather than by remembering to clear the other slot.
#[derive(Default)]
pub enum EngineSource {
  #[default]
  Stopped,
  Live {
    id: u32,
    session: Box<dyn AudioCaptureSession>,
  },
  // The session is held only so its `Drop` stops the file-analysis worker when the source is
  // replaced; it is never read back out, hence the `dead_code` allow on the field.
  File(#[allow(dead_code)] FileAnalysisSession),
}

pub struct AppState {
  pub source: Mutex<EngineSource>,
  pub(crate) live: LiveSession,
  // Reject competing source changes while the old worker joins or a device opens.
  // The worker never acquires this guard.
  transition: AtomicBool,
  /// Diagnostic-only counters for frames successfully sent to or dropped before the primary UI.
  pub ui_frame_diagnostics: Arc<UiFrameDiagnosticsCounters>,
  /// The user's channel-role selection, with its weights and layout id derived when it arrives.
  pub channel_selection: Arc<Mutex<Option<crate::dsp::channel_layouts::ChannelSelection>>>,
  /// Dialogue gating enabled flag. Updated by UI.
  pub dialogue_gating_enabled: Arc<Mutex<bool>>,
  /// VAD engine used by dialogue-gated stats.
  pub dialogue_vad_engine: Arc<Mutex<VadEngineKind>>,
  /// Worker-side fan-out for bounded consumers of the current Live source PCM. File analysis never
  /// publishes here.
  pub measured_pcm: Arc<MeasuredPcmSubscriptions>,
}

#[derive(serde::Serialize)]
pub struct StoppedLive {
  pub(crate) history: Option<crate::engine::meter_pipeline::StoppedHistory>,
  #[serde(flatten)]
  pub boundary: crate::engine::live_session::Boundary,
  pub continuable: bool,
}

pub(crate) struct Transition<'a>(&'a AtomicBool);
impl Drop for Transition<'_> {
  fn drop(&mut self) {
    self.0.store(false, Ordering::Release);
  }
}

impl AppState {
  pub(crate) fn begin_transition(&self) -> Result<Transition<'_>, String> {
    self
      .transition
      .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
      .map_err(|_| "Another source change is in progress")?;
    Ok(Transition(&self.transition))
  }

  pub(crate) fn stop_live(
    &self,
    stream_id: u32,
    continuable: bool,
  ) -> Result<Option<StoppedLive>, String> {
    let _transition = self.begin_transition()?;
    if !self
      .retire_source(|source| matches!(source, EngineSource::Live { id, .. } if stream_id == *id))?
    {
      return Ok(None);
    }
    // Joining the worker can publish carry even on failure. Invalidate it
    // under the same guard, and only for the stream we actually retired.
    let mut identity = self
      .live
      .identity
      .lock()
      .map_err(|_| "source identity unavailable")?;
    let mut carry = self
      .live
      .carry
      .lock()
      .map_err(|_| "Live carry unavailable")?;
    // An App can supply its first PCM between reload inspection and Stop.
    // Evaluate the retired worker, after both DSP and delivery have joined.
    let application = cfg!(target_os = "linux")
      && identity
        .as_ref()
        .is_some_and(|(id, _)| id.starts_with("app-"));
    let continuable = continuable
      && carry.is_some()
      && (!application || self.live.has_measurement(Some(stream_id)));
    let history = carry.as_ref().and_then(|session| session.stopped_history());
    if !continuable {
      carry.take();
      identity.take();
    }
    Ok(Some(StoppedLive {
      history,
      boundary: self
        .live
        .control
        .lock()
        .map_err(|_| "Live state unavailable")?
        .inspect(),
      continuable,
    }))
  }

  // Drop the old handle outside the mutex. Dropping can join the meter worker.
  pub(crate) fn retire_source(
    &self,
    matches: impl FnOnce(&EngineSource) -> bool,
  ) -> Result<bool, String> {
    let previous = {
      let mut source = self.source.lock().map_err(|_| "source unavailable")?;
      if !matches(&source) {
        return Ok(false);
      }
      std::mem::take(&mut *source)
    };
    drop(previous);
    Ok(true)
  }
}

impl Default for AppState {
  fn default() -> Self {
    Self {
      source: Mutex::new(EngineSource::Stopped),
      live: LiveSession::default(),
      transition: AtomicBool::new(false),
      ui_frame_diagnostics: Arc::new(UiFrameDiagnosticsCounters::default()),
      channel_selection: Arc::new(Mutex::new(None)),
      dialogue_gating_enabled: Arc::new(Mutex::new(false)),
      dialogue_vad_engine: Arc::new(Mutex::new(VadEngineKind::default())),
      measured_pcm: Arc::new(MeasuredPcmSubscriptions::default()),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::UiFrameDiagnosticsCounters;

  #[cfg(target_os = "windows")]
  #[test]
  fn mix_diagnostics_keep_loss_stages_separate_until_next_source_start() {
    use super::MixDropStage;
    let counters = UiFrameDiagnosticsCounters::default();
    assert!(counters.snapshot(0, 120).mix_drops.is_none());
    counters.begin_mix();
    counters.record_mix_drop(MixDropStage::InvalidTimestamp, 1);
    counters.record_mix_drop(MixDropStage::IngressQueue, 2);
    counters.record_mix_drop(MixDropStage::TimelineOverflow, 3);
    counters.record_mix_drop(MixDropStage::LateFrames, 47);
    counters.record_mix_drop(MixDropStage::AnalysisQueue, 4);
    let drops = counters.snapshot(0, 120).mix_drops.unwrap();
    assert_eq!(drops.invalid_timestamps, 1);
    assert_eq!(drops.ingress_queue_rejected, 2);
    assert_eq!(drops.timeline_overflow, 3);
    assert_eq!(drops.late_frames, 47);
    assert_eq!(drops.analysis_queue_rejected, 4);
    counters.reset();
    assert!(counters.snapshot(0, 120).mix_drops.is_none());
    counters.begin_mix();
    assert_eq!(counters.snapshot(0, 120).mix_drops.unwrap().late_frames, 0);
  }

  #[test]
  fn diagnostics_distinguish_sent_dropped_and_acknowledged_frames() {
    let counters = UiFrameDiagnosticsCounters::default();
    for seq in 1..=120 {
      counters.record_sent(seq, 0);
    }
    counters.record_dropped();
    counters.record_dropped();
    counters.record_audio_dropped_chunks(3);

    let stalled = counters.snapshot(120, 120);
    assert_eq!(stalled.sent_frames, 120);
    assert_eq!(stalled.dropped_frames, 2);
    assert_eq!(stalled.audio_dropped_chunks, 3);
    assert_eq!(stalled.current_inflight_frames, 120);
    assert_eq!(stalled.max_inflight_frames, 120);
    assert_eq!(stalled.inflight_limit, 120);

    let caught_up = counters.snapshot(0, 120);
    assert_eq!(caught_up.current_inflight_frames, 0);
    assert_eq!(caught_up.max_inflight_frames, 120);
    counters.record_sent(1, 0);
    let reloaded = counters.snapshot(1, 120);
    assert_eq!(reloaded.sent_frames, 121);
    assert_eq!(reloaded.current_inflight_frames, 1);
  }

  #[test]
  fn diagnostics_reset_for_a_fresh_session() {
    let counters = UiFrameDiagnosticsCounters::default();
    counters.record_sent(12, 3);
    counters.record_dropped();
    counters.reset();

    assert_eq!(
      counters.snapshot(0, 120),
      crate::ipc::types::UiFrameDiagnostics {
        sent_frames: 0,
        dropped_frames: 0,
        audio_dropped_chunks: 0,
        current_inflight_frames: 0,
        max_inflight_frames: 0,
        inflight_limit: 120,
        mix_drops: None,
      }
    );
  }
}

#[cfg(test)]
mod source_tests {
  use super::*;
  use crate::audio::capture::MeterResetRequest;

  struct TestStream(tauri::async_runtime::Sender<MeterResetRequest>);
  impl AudioCaptureSession for TestStream {
    fn meter_resets(&self) -> &tauri::async_runtime::Sender<MeterResetRequest> {
      &self.0
    }
  }

  #[test]
  fn an_old_stop_cannot_retire_a_replacement_or_race_a_transition() {
    let state = AppState::default();
    let (tx, rx) = tauri::async_runtime::channel(1);
    *state.source.lock().unwrap() = EngineSource::Live {
      id: 2,
      session: Box::new(TestStream(tx)),
    };
    let opening = state.begin_transition().unwrap();
    assert!(state.stop_live(2, false).is_err());
    assert!(state.begin_transition().is_err());
    drop(opening);
    *state.live.identity.lock().unwrap() = Some(("default".into(), "stereo".into()));
    assert!(state.stop_live(1, false).unwrap().is_none());
    assert!(state.live.identity.lock().unwrap().is_some());
    assert!(!rx.is_closed());
    assert!(state.stop_live(2, false).unwrap().is_some());
    assert!(state.live.identity.lock().unwrap().is_none());
    assert!(rx.is_closed());
    assert!(state.stop_live(2, true).unwrap().is_none());
  }
}

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use super::process::FileProcess;
use crate::dsp::channel_layouts::ChannelSelection;
use crate::dsp::speech::VadEngineKind;
use crate::engine::MeterPipeline;
use crate::file_analysis::ffmpeg::decode::{
  build_decode_args, bytes_to_f32_le_into, decode_failure_message, parse_missing_decoder,
  parse_out_time_us, DECODE_FAILURE,
};
use crate::file_analysis::ffmpeg::locate::locate_sidecar;
use crate::file_analysis::probe::{probe_file_with_process, probe_identified_media_file};
use crate::file_analysis::summary::FileAnalysisSummaryRun;
use crate::file_analysis::types::{
  FileAnalysisProbeResult, FileAnalysisRunSettings, FileAnalysisSummaryMetrics,
};
use crate::ipc::types::{
  AnalysisRequests, AudioFramePayload, FileAnalysisCompletedPayload, FileAnalysisErrorPayload,
  FileAnalysisProgressPayload,
};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Config read once at worker start. Mid-analysis chip changes do not retune the current run.
pub(crate) struct WorkerConfig {
  pub(crate) requests: AnalysisRequests,
  pub(crate) channel_selection: Option<ChannelSelection>,
  pub(crate) dialogue_gating: bool,
  pub(crate) dialogue_vad_engine: VadEngineKind,
  pub(crate) fixed_fixture_cadence: bool,
}

#[cfg(test)]
fn default_file_worker_config() -> WorkerConfig {
  WorkerConfig {
    requests: AnalysisRequests::default(),
    channel_selection: None,
    dialogue_gating: false,
    dialogue_vad_engine: VadEngineKind::default(),
    fixed_fixture_cadence: false,
  }
}

fn file_pipeline_chunk_frames(sample_rate: u32) -> usize {
  (sample_rate as usize / 10).max(1)
}

struct FilePcmHistoryChunker {
  channels: usize,
  sample_rate: u32,
  chunk_samples: usize,
  pending: Vec<f32>,
  decoded_frames: u64,
}

impl FilePcmHistoryChunker {
  fn new(sample_rate: u32, channels: u16) -> Self {
    let channels = channels.max(1) as usize;
    Self {
      channels,
      sample_rate,
      chunk_samples: file_pipeline_chunk_frames(sample_rate) * channels,
      pending: Vec::new(),
      decoded_frames: 0,
    }
  }

  fn decoded_frames(&self) -> u64 {
    self.decoded_frames
  }

  #[allow(clippy::too_many_arguments)]
  fn push_pcm(
    &mut self,
    pipeline: &mut MeterPipeline,
    pcm: &[f32],
    config: &WorkerConfig,
    on_frame: &mut impl FnMut(AudioFramePayload) -> Result<(), String>,
  ) -> Result<(), String> {
    self.pending.extend_from_slice(pcm);
    self.drain_ready_chunks(pipeline, config, on_frame)
  }

  fn flush(
    &mut self,
    pipeline: &mut MeterPipeline,
    config: &WorkerConfig,
    on_frame: &mut impl FnMut(AudioFramePayload) -> Result<(), String>,
  ) -> Result<(), String> {
    if self.pending.is_empty() {
      return Ok(());
    }
    let usable_samples = self.pending.len() - (self.pending.len() % self.channels);
    if usable_samples == 0 {
      self.pending.clear();
      return Ok(());
    }
    let chunk = self.pending[..usable_samples].to_vec();
    self.pending.clear();
    self.push_chunk(pipeline, &chunk, config, on_frame)
  }

  fn media_time_ms(&self, frames: u64) -> u64 {
    ((frames as f64 / self.sample_rate as f64) * 1000.0).round() as u64
  }

  fn drain_ready_chunks(
    &mut self,
    pipeline: &mut MeterPipeline,
    config: &WorkerConfig,
    on_frame: &mut impl FnMut(AudioFramePayload) -> Result<(), String>,
  ) -> Result<(), String> {
    let mut consumed = 0_usize;
    while self.pending.len().saturating_sub(consumed) >= self.chunk_samples {
      let end = consumed + self.chunk_samples;
      // Wait until a later millisecond is known before publishing a boundary.
      // At EOF, flush folds a tied tail into this chunk, even across decoder reads.
      let boundary = self.decoded_frames + (self.chunk_samples / self.channels) as u64;
      let available =
        self.decoded_frames + ((self.pending.len() - consumed) / self.channels) as u64;
      if self.media_time_ms(boundary) == self.media_time_ms(available) {
        break;
      }
      let chunk = self.pending[consumed..end].to_vec();
      self.push_chunk(pipeline, &chunk, config, on_frame)?;
      consumed = end;
    }
    if consumed > 0 {
      self.pending.drain(..consumed);
    }
    Ok(())
  }

  fn push_chunk(
    &mut self,
    pipeline: &mut MeterPipeline,
    chunk: &[f32],
    config: &WorkerConfig,
    on_frame: &mut impl FnMut(AudioFramePayload) -> Result<(), String>,
  ) -> Result<(), String> {
    self.decoded_frames += (chunk.len() / self.channels) as u64;
    let media_time_ms = self.media_time_ms(self.decoded_frames);
    if let Some(frame) = pipeline.push_pcm_f32_with_requests_at_media_time(
      chunk,
      &config.requests,
      config.channel_selection.clone(),
      config.dialogue_gating,
      config.dialogue_vad_engine,
      media_time_ms,
    ) {
      on_frame(frame)?;
    }
    Ok(())
  }
}

pub struct FileAnalysisSession {
  pub(crate) run_id: String,
  process: Arc<FileProcess>,
  worker: Option<JoinHandle<()>>,
}

// Freeze the file's own inputs before touching the current source. Live readers may
// join or leave while decoding and must never contribute requests to this job.
pub(crate) fn file_config(settings: FileAnalysisRunSettings) -> Result<WorkerConfig, String> {
  let engine = settings.dialogue.engine.as_deref().unwrap_or("firered");
  let dialogue_vad_engine =
    VadEngineKind::from_key(engine).ok_or_else(|| format!("unknown VAD engine: {engine}"))?;
  Ok(WorkerConfig {
    requests: settings.requests,
    channel_selection: None,
    dialogue_gating: settings.dialogue.enabled,
    dialogue_vad_engine,
    fixed_fixture_cadence: false,
  })
}

impl FileAnalysisSession {
  pub(crate) fn start(
    path: String,
    probe: Option<FileAnalysisProbeResult>,
    run_id: String,
    config: WorkerConfig,
    on_frame: Channel<InvokeResponseBody>,
    app: AppHandle,
  ) -> Result<Self, String> {
    // The frontend normally passes the just-probed metadata so the worker can start ffmpeg without
    // launching ffprobe a second time. If unavailable or stale, the worker falls back internally.
    let process = Arc::new(FileProcess::default());
    let worker_process = Arc::clone(&process);
    let worker_path = path.clone();
    let token = run_id.clone();
    let worker = thread::Builder::new()
      .name("file-analysis-worker".into())
      .spawn(move || {
        let run_id = Some(run_id);
        let result = run_file_worker(
          worker_path.clone(),
          probe,
          on_frame,
          app.clone(),
          &worker_process,
          run_id.clone(),
          config,
        );
        if worker_process.is_cancelled() {
          return;
        }
        if let Err(message) = result {
          let _ = app.emit(
            "file-analysis-error",
            FileAnalysisErrorPayload {
              run_id,
              path: worker_path,
              message,
            },
          );
        }
      })
      .map_err(|err| format!("Unable to start file analysis worker: {err}"))?;

    Ok(Self {
      run_id: token,
      process,
      worker: Some(worker),
    })
  }
}

impl Drop for FileAnalysisSession {
  fn drop(&mut self) {
    self.process.cancel();
    if let Some(worker) = self.worker.take() {
      let _ = worker.join();
    }
  }
}

fn send_frame(
  on_frame: &Channel<InvokeResponseBody>,
  frame: AudioFramePayload,
) -> Result<(), String> {
  let message = crate::ipc::frame_encode::encode_audio_frame(&frame)
    .map_err(|e| format!("file analysis frame could not be encoded: {e}"))?;
  on_frame
    .send(InvokeResponseBody::Raw(message))
    .map_err(|_| "file analysis frame subscriber disconnected".to_string())
}

/// Headless file analysis with dialogue gating (CLI / automation). Uses the same
/// `MeterPipeline` path as the desktop file session, without Tauri.
pub fn analyze_file_track_with_dialogue_and_layout(
  path: &str,
  track_index: Option<u32>,
  vad_engine: VadEngineKind,
  layout_id: Option<&str>,
) -> Result<FileAnalysisSummaryRun, String> {
  let media_probe = probe_identified_media_file(Path::new(path))?;
  let selected_track = match track_index {
    Some(index) => media_probe
      .audio_tracks
      .iter()
      .find(|track| track.index == index)
      .cloned()
      .ok_or_else(|| format!("Audio track index {index} was not found in media file"))?,
    None => media_probe
      .audio_tracks
      .first()
      .cloned()
      .ok_or_else(|| "No audio track found in media file".to_string())?,
  };
  let probe = FileAnalysisProbeResult {
    path: media_probe.path,
    file_name: media_probe.file_name,
    container: media_probe.container,
    duration_ms: media_probe.duration_ms,
    selected_track,
    audio_tracks: media_probe.audio_tracks,
    source_version: media_probe.source_version,
  };
  let channel_selection = match layout_id {
    Some(layout_id) => {
      let roles = crate::dsp::channel_layouts::roles_for_layout(layout_id)
        .ok_or_else(|| format!("unknown layout: {layout_id}"))?;
      let channels = probe
        .selected_track
        .channels
        .ok_or_else(|| "Selected audio track has no channel count".to_string())?;
      if roles.len() != channels as usize {
        return Err(format!(
          "layout {layout_id} has {} channels, the source has {channels}",
          roles.len()
        ));
      }
      Some(
        ChannelSelection::from_roles(roles.to_vec())
          .ok_or_else(|| format!("layout {layout_id} has an unknown role"))?,
      )
    }
    None => None,
  };
  let config = WorkerConfig {
    requests: AnalysisRequests::default(),
    channel_selection,
    dialogue_gating: true,
    dialogue_vad_engine: vad_engine,
    fixed_fixture_cadence: false,
  };
  let outcome = analyze_file_core(
    path,
    Some(&probe),
    &config,
    |_frame| Ok(()),
    |_progress| {},
    || false,
  )?;
  let (decoded_frames, summary) =
    outcome.ok_or_else(|| "File analysis was cancelled before completion".to_string())?;
  Ok(FileAnalysisSummaryRun {
    probe,
    decoded_frames,
    summary,
  })
}

/// Decode `path` via the ffmpeg sidecar and feed PCM to the metering pipeline. Returns `Ok(None)`
/// when cancelled before completion, `Ok(Some((decoded_frames, summary)))` at end of stream.
pub(crate) fn analyze_file_core(
  path: &str,
  probe: Option<&FileAnalysisProbeResult>,
  config: &WorkerConfig,
  on_frame: impl FnMut(AudioFramePayload) -> Result<(), String>,
  on_progress: impl FnMut(FileAnalysisProgressPayload),
  should_stop: impl Fn() -> bool,
) -> Result<Option<(u64, FileAnalysisSummaryMetrics)>, String> {
  analyze_file_with_process(
    path,
    probe,
    config,
    on_frame,
    on_progress,
    should_stop,
    &FileProcess::default(),
  )
}

fn analyze_file_with_process(
  path: &str,
  probe: Option<&FileAnalysisProbeResult>,
  config: &WorkerConfig,
  mut on_frame: impl FnMut(AudioFramePayload) -> Result<(), String>,
  mut on_progress: impl FnMut(FileAnalysisProgressPayload),
  should_stop: impl Fn() -> bool,
  process: &FileProcess,
) -> Result<Option<(u64, FileAnalysisSummaryMetrics)>, String> {
  if should_stop() {
    return Ok(None);
  }
  let probe = match probe {
    Some(probe) if probe.path == path => probe.clone(),
    _ => match probe_file_with_process(Path::new(path), &should_stop, process)? {
      Some(probe) => probe,
      None => return Ok(None),
    },
  };
  // The fingerprint is checked once, after decoding, against the probe's. A source replaced
  // between probe and decode fails there; a second full read up front adds no protection.
  let track = &probe.selected_track;
  let sample_rate = track
    .sample_rate_hz
    .ok_or_else(|| "Selected audio track has no sample rate".to_string())?;
  let channels = track
    .channels
    .ok_or_else(|| "Selected audio track has no channel count".to_string())?;
  let duration_ms = probe.duration_ms;

  let ffmpeg = locate_sidecar("ffmpeg");
  let args = build_decode_args(
    path,
    track.index,
    channels,
    track.channel_layout.as_deref(),
    sample_rate,
  );
  let mut command = Command::new(&ffmpeg);
  command
    .args(&args)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .stdin(Stdio::null());
  #[cfg(windows)]
  command.creation_flags(CREATE_NO_WINDOW);

  let mut child = process
    .spawn(&mut command)
    .map_err(|err| format!("FFmpeg component missing or unrunnable: {err}"))?;

  let mut stdout = child.stdout.take().ok_or("ffmpeg stdout unavailable")?;
  let stderr = child.stderr.take().ok_or("ffmpeg stderr unavailable")?;

  // Progress: a reader thread parses `-progress` lines (out_time_us) off stderr and posts the
  // latest media-time microseconds. The main loop reads it without blocking decode.
  let latest_us = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
  let progress_us = latest_us.clone();
  let stderr_thread = thread::spawn(move || {
    use std::io::BufRead;
    let reader = std::io::BufReader::new(stderr);
    let mut missing_decoder = None;
    for line in reader.lines().map_while(Result::ok) {
      if let Some(us) = parse_out_time_us(&line) {
        progress_us.store(us, std::sync::atomic::Ordering::Relaxed);
      } else if missing_decoder.is_none() {
        missing_decoder = parse_missing_decoder(&line);
      }
    }
    missing_decoder
  });

  // Preview fixtures have fixed checkpoint spacing even for long input.
  // Spectrum Speed uses media time in both paths.
  let mut pipeline = if config.fixed_fixture_cadence {
    MeterPipeline::new_for_file(sample_rate, channels)
  } else {
    MeterPipeline::new_for_file_with_duration(sample_rate, channels, duration_ms)
  };
  // The selected track supplies its own speaker mapping. The headless analyzer can
  // explicitly override it for a single run.
  let file_roles = crate::file_analysis::ffmpeg::layout::roles_for_layout(
    track.channel_layout.as_deref(),
    channels,
  );
  pipeline.set_source_channel_roles(file_roles.clone());
  // Mirrors the pipeline's precedence: a full manual selection, then the file's own layout.
  let measured_roles = config
    .channel_selection
    .as_ref()
    .filter(|selection| selection.roles.len() == usize::from(channels))
    .map(|selection| selection.roles.clone())
    .or(file_roles);
  let mut last_progress_emit_frames = 0_u64;
  let mut pcm_chunker = FilePcmHistoryChunker::new(sample_rate, channels);
  let mut carry: Vec<u8> = Vec::new();
  let mut pcm: Vec<f32> = Vec::new();
  let mut read_buf = [0_u8; 64 * 1024];

  let decode = (|| -> Result<bool, String> {
    loop {
      if should_stop() {
        return Ok(false);
      }
      let n = stdout
        .read(&mut read_buf)
        .map_err(|err| format!("Unable to read decoded audio: {err}"))?;
      if n == 0 {
        break;
      }

      // Stitch any byte that straddles two reads onto the front of this chunk.
      carry.extend_from_slice(&read_buf[..n]);
      let usable = carry.len() - (carry.len() % 4);
      bytes_to_f32_le_into(&carry[..usable], &mut pcm);
      carry.drain(..usable);
      if pcm.is_empty() {
        continue;
      }

      pcm_chunker.push_pcm(&mut pipeline, &pcm, config, &mut on_frame)?;

      if pcm_chunker.decoded_frames() - last_progress_emit_frames >= sample_rate as u64 {
        last_progress_emit_frames = pcm_chunker.decoded_frames();
        let out_us = latest_us.load(std::sync::atomic::Ordering::Relaxed);
        let progress = duration_ms
          .filter(|d| *d > 0)
          .map(|d| ((out_us as f64 / 1000.0) / d as f64).clamp(0.0, 1.0));
        on_progress(FileAnalysisProgressPayload {
          run_id: None,
          path: path.to_string(),
          decoded_frames: pcm_chunker.decoded_frames(),
          total_frames: None,
          progress,
        });
      }
    }

    let status = child
      .wait()
      .map_err(|err| format!("ffmpeg did not exit cleanly: {err}"))?;
    if should_stop() {
      return Ok(false);
    }
    if !status.success() {
      return Err(DECODE_FAILURE.to_string());
    }
    Ok(true)
  })();
  drop(child);
  let missing_decoder = stderr_thread.join().ok().flatten();
  let decode = decode.map_err(|err| {
    if err == DECODE_FAILURE {
      decode_failure_message(missing_decoder.as_deref())
    } else {
      err
    }
  });
  if !decode? {
    return Ok(None);
  }

  pcm_chunker.flush(&mut pipeline, config, &mut on_frame)?;

  if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
    on_frame(frame)?;
  }

  let metrics = pipeline.summary_metrics();
  if !super::source_identity::verify_source_until(
    path,
    probe.source_version.as_ref(),
    &should_stop,
  )? {
    return Ok(None);
  }
  let summary = FileAnalysisSummaryMetrics {
    duration_ms: Some(
      ((pcm_chunker.decoded_frames() as f64 / sample_rate as f64) * 1000.0).round() as u64,
    ),
    sample_rate_hz: sample_rate,
    channels,
    integrated_lufs: metrics.integrated_lufs,
    lra: metrics.lra,
    m_max_lufs: metrics.m_max_lufs,
    st_max_lufs: metrics.st_max_lufs,
    true_peak_max_dbtp: metrics.true_peak_max_dbtp,
    sample_peak_max_db: metrics.sample_peak_max_db,
    channel_peaks: metrics.channel_peaks,
    maxima_locations: metrics.maxima_locations,
    sample_peak_max_l_db: metrics.sample_peak_max_l_db,
    sample_peak_max_r_db: metrics.sample_peak_max_r_db,
    loudness_layout: metrics.loudness_layout,
    loudness_layout_known: metrics.loudness_layout_known,
    channel_roles: measured_roles,
    dialogue_integrated: metrics.dialogue_integrated,
    dialogue_lra: metrics.dialogue_lra,
    dialogue_percent: metrics.dialogue_percent,
    dialogue_detection_error: metrics.dialogue_detection_error,
  };
  Ok(Some((pcm_chunker.decoded_frames(), summary)))
}

fn run_file_worker(
  path: String,
  probe: Option<FileAnalysisProbeResult>,
  on_frame: Channel<InvokeResponseBody>,
  app: AppHandle,
  process: &FileProcess,
  run_id: Option<String>,
  config: WorkerConfig,
) -> Result<(), String> {
  let mut seq = 0_u64;
  let outcome = analyze_file_with_process(
    &path,
    probe.as_ref(),
    &config,
    |mut frame| {
      seq += 1;
      frame.seq = seq;
      send_frame(&on_frame, frame)
    },
    |mut progress| {
      progress.run_id = run_id.clone();
      let _ = app.emit("file-analysis-progress", progress);
    },
    || process.is_cancelled(),
    process,
  )?;

  if let Some((decoded_frames, summary)) = outcome.filter(|_| !process.is_cancelled()) {
    let _ = app.emit(
      "file-analysis-completed",
      FileAnalysisCompletedPayload {
        run_id,
        final_sequence: seq,
        path,
        decoded_frames,
        summary,
      },
    );
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn validates_frozen_file_conditions_before_starting_a_worker() {
    let mut settings: FileAnalysisRunSettings = serde_json::from_value(serde_json::json!({
      "dialogue": {"enabled": true, "engine": "firered"}
    }))
    .unwrap();
    assert!(file_config(settings.clone()).is_ok());
    settings.dialogue.engine = Some("unsupported".into());
    assert!(file_config(settings.clone()).is_err());
    settings.dialogue.engine = Some("silero".into());
    settings.requests.spectral_waveform = true;
    let config = file_config(settings.clone()).unwrap();
    settings.requests.spectral_waveform = false;
    assert!(config.requests.spectral_waveform);
    assert_ne!(config.requests, settings.requests);
    assert!(config.dialogue_gating);
  }
  use crate::file_analysis::probe::probe_file;
  use crate::file_analysis::summary::analyze_file_track_to_summary_with_layout;
  use std::f64::consts::PI;
  use std::sync::atomic::{AtomicU32, Ordering};

  /// Write a minimal PCM16 little-endian WAV so ffmpeg can probe/decode a deterministic fixture
  /// without checking a binary asset into the repo.
  fn write_pcm16_wav(
    path: &Path,
    sample_rate: u32,
    channels: u16,
    samples: &[i16],
    channel_mask: Option<u32>,
  ) {
    let bytes_per_sample = 2_u32;
    let block_align = channels as u32 * bytes_per_sample;
    let byte_rate = sample_rate * block_align;
    let data_len = samples.len() as u32 * bytes_per_sample;
    let (format_size, format_tag) = match channel_mask {
      Some(_) => (40_u32, 0xfffe_u16),
      None => (16_u32, 1_u16),
    };
    let riff_size = 20 + format_size + data_len;
    let mut buf = Vec::with_capacity((8 + riff_size) as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&riff_size.to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&format_size.to_le_bytes());
    buf.extend_from_slice(&format_tag.to_le_bytes());
    buf.extend_from_slice(&channels.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&(block_align as u16).to_le_bytes());
    buf.extend_from_slice(&16_u16.to_le_bytes());
    if let Some(channel_mask) = channel_mask {
      buf.extend_from_slice(&22_u16.to_le_bytes()); // Extension size.
      buf.extend_from_slice(&16_u16.to_le_bytes()); // Valid bits per sample.
      buf.extend_from_slice(&channel_mask.to_le_bytes());
      // KSDATAFORMAT_SUBTYPE_PCM in the WAV GUID byte order.
      buf.extend_from_slice(&[
        1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71,
      ]);
    }
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
      buf.extend_from_slice(&sample.to_le_bytes());
    }
    std::fs::write(path, buf).expect("write wav fixture");
  }

  /// Temp WAV fixture that cleans itself up on drop.
  struct TempWav {
    path: std::path::PathBuf,
  }

  impl TempWav {
    fn new(name: &str, sample_rate: u32, channels: u16, samples: &[i16]) -> Self {
      Self::with_channel_mask(name, sample_rate, channels, samples, None)
    }

    fn with_channel_mask(
      name: &str,
      sample_rate: u32,
      channels: u16,
      samples: &[i16],
      channel_mask: Option<u32>,
    ) -> Self {
      static COUNTER: AtomicU32 = AtomicU32::new(0);
      let id = COUNTER.fetch_add(1, Ordering::Relaxed);
      let mut path = std::env::temp_dir();
      path.push(format!("plvs_{}_{}_{}.wav", name, std::process::id(), id));
      write_pcm16_wav(&path, sample_rate, channels, samples, channel_mask);
      Self { path }
    }

    fn path_str(&self) -> String {
      self.path.to_string_lossy().to_string()
    }
  }

  impl Drop for TempWav {
    fn drop(&mut self) {
      let _ = std::fs::remove_file(&self.path);
    }
  }

  fn default_config() -> WorkerConfig {
    default_file_worker_config()
  }

  fn sine_stereo(sample_rate: u32, frames: usize, amplitude: f64, hz: f64) -> Vec<i16> {
    let mut samples = Vec::with_capacity(frames * 2);
    for n in 0..frames {
      let phase = 2.0 * PI * hz * n as f64 / sample_rate as f64;
      let value = (amplitude * phase.sin() * i16::MAX as f64) as i16;
      samples.push(value);
      samples.push(value);
    }
    samples
  }

  fn sine_stereo_f32(sample_rate: u32, frames: usize, amplitude: f64, hz: f64) -> Vec<f32> {
    let mut samples = Vec::with_capacity(frames * 2);
    for n in 0..frames {
      let phase = 2.0 * PI * hz * n as f64 / sample_rate as f64;
      let value = (amplitude * phase.sin()) as f32;
      samples.push(value);
      samples.push(value);
    }
    samples
  }

  #[test]
  fn file_pcm_chunker_keeps_history_at_ten_hz_for_ffmpeg_read_chunks() {
    let sr = 48_000_u32;
    let channels = 2_u16;
    let frames = sr as usize * 2;
    let pcm = sine_stereo_f32(sr, frames, 0.25, 440.0);
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let mut chunker = FilePcmHistoryChunker::new(sr, channels);
    let config = default_config();
    let mut loudness_ticks = 0_usize;
    let mut visual_ticks = 0_usize;
    let mut last_ts = 0_u64;
    let mut on_frame = |frame: AudioFramePayload| {
      for entry in &frame.loudness_hist_batch {
        assert!(
          entry.timestamp_ms >= last_ts,
          "history timestamps must be non-decreasing"
        );
        last_ts = entry.timestamp_ms;
      }
      loudness_ticks += frame.loudness_hist_batch.len();
      visual_ticks += frame.visual_hist_batch.len();
      Ok(())
    };

    // Matches the worker's 64 KiB stdout reads: 16,384 f32 samples = ~170 ms stereo @ 48 kHz.
    for chunk in pcm.chunks((64 * 1024) / 4) {
      chunker
        .push_pcm(&mut pipeline, chunk, &config, &mut on_frame)
        .expect("push pcm");
    }
    chunker
      .flush(&mut pipeline, &config, &mut on_frame)
      .expect("flush pcm");
    if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
      on_frame(frame).expect("flush frame");
    }

    assert_eq!(chunker.decoded_frames(), frames as u64);
    assert!(
      loudness_ticks >= 19,
      "2s file-mode history should be ~20 loudness ticks, got {loudness_ticks}"
    );
    assert!(
      visual_ticks >= 19,
      "2s file-mode history should be ~20 visual ticks, got {visual_ticks}"
    );
    assert!(
      last_ts >= 1_900,
      "ticks should span the full media timeline, last={last_ts}"
    );
  }

  #[test]
  fn file_chunker_drives_shared_runtime_with_media_time_without_raising_visual_cadence() {
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let sr = 48_000_u32;
    let channels = 2_u16;
    let pipeline_chunk_frames = file_pipeline_chunk_frames(sr);
    let pipeline_chunk_ms = (pipeline_chunk_frames as u64 * 1000).div_ceil(sr as u64);
    let chunk_count = 20_usize;
    let request_key = "file-spectrum".to_string();
    let config = WorkerConfig {
      requests: AnalysisRequests {
        spatial_frequency: false,
        spectral_waveform: false,
        spectrum: vec![SpectrumAnalysisRequest {
          key: request_key.clone(),
          channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
          view: "combined".to_string(),
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        }],
        vectorscope: vec![],
        stereo_map: Vec::new(),
      },
      ..default_config()
    };
    let frames = pipeline_chunk_frames * chunk_count;
    let pcm = sine_stereo_f32(sr, frames, 0.25, 440.0);
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let mut chunker = FilePcmHistoryChunker::new(sr, channels);
    let mut visual_timestamps = Vec::new();
    let mut on_frame = |frame: AudioFramePayload| {
      visual_timestamps.extend(
        frame
          .visual_hist_batch
          .iter()
          .map(|entry| entry.timestamp_ms),
      );
      Ok(())
    };

    for source_chunk in pcm.chunks(777) {
      chunker
        .push_pcm(&mut pipeline, source_chunk, &config, &mut on_frame)
        .expect("push file PCM");
    }
    chunker
      .flush(&mut pipeline, &config, &mut on_frame)
      .expect("flush file PCM");
    if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
      on_frame(frame).expect("flush frame");
    }

    let shared = pipeline
      .shared_runtime_cached_snapshot_for_test(&request_key)
      .expect("file request must use MeterPipeline's shared runtime");
    assert!(shared.output_present);
    assert_eq!(
      pipeline.shared_runtime_sample_clock_for_test(),
      frames as u64
    );
    let expected_visual_timestamps: Vec<u64> = (1..=chunk_count as u64)
      .map(|chunk| chunk * pipeline_chunk_ms)
      .collect();
    assert_eq!(
      visual_timestamps, expected_visual_timestamps,
      "file visual cadence must remain one checkpoint per existing 100 ms pipeline chunk"
    );
    let attempts = pipeline.shared_runtime_file_attempts_for_test(&request_key);
    let expected_attempts: Vec<(u64, bool)> = expected_visual_timestamps
      .iter()
      .copied()
      .enumerate()
      .map(|(index, timestamp)| (timestamp, index >= 3))
      .collect();
    assert_eq!(
      attempts, expected_attempts,
      "FFT_BIG=16384 first fits after four 4800-frame chunks, never on wall time"
    );
    let expected_output_checkpoints: Vec<u64> =
      expected_visual_timestamps.iter().copied().skip(3).collect();
    assert_eq!(
      pipeline.shared_runtime_output_checkpoints_for_test(&request_key),
      expected_output_checkpoints,
      "a one-checkpoint file result must fail; every post-warmup chunk is observable"
    );
    assert_eq!(
      pipeline.shared_runtime_last_output_dsp_time_for_test(&request_key),
      Some(shared.state.primary.envelope_last_time)
    );
    assert_eq!(expected_output_checkpoints.len(), 17);
    assert_eq!(expected_output_checkpoints.first(), Some(&400));
    assert_eq!(expected_output_checkpoints.last(), Some(&2_000));
  }

  #[test]
  fn file_stereo_map_visual_rows_follow_existing_hundred_ms_chunk_cadence() {
    use crate::ipc::types::{StereoMapAnalysisPair, StereoMapAnalysisRequest};

    let sr = 48_000_u32;
    let channels = 2_u16;
    let chunk_count = 8_usize;
    let key = "file-stereo-map".to_string();
    let config = WorkerConfig {
      requests: AnalysisRequests {
        spatial_frequency: false,
        spectral_waveform: false,
        spectrum: Vec::new(),
        vectorscope: Vec::new(),
        stereo_map: vec![StereoMapAnalysisRequest {
          key: key.clone(),
          pair: StereoMapAnalysisPair {
            first: 0,
            second: 1,
          },
          speed_percent: 50.0,
          octave_smoothing: "off".to_string(),
        }],
      },
      ..default_config()
    };
    let chunk_frames = file_pipeline_chunk_frames(sr);
    let pcm = sine_stereo_f32(sr, chunk_frames * chunk_count, 0.25, 440.0);
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let mut chunker = FilePcmHistoryChunker::new(sr, channels);
    let mut visual_rows = Vec::new();
    let mut on_frame = |frame: AudioFramePayload| {
      visual_rows.extend(frame.visual_hist_batch.into_iter().map(|entry| {
        (
          entry.timestamp_ms,
          entry.stereo_map_by_key.get(&key).cloned(),
        )
      }));
      Ok(())
    };

    for source_chunk in pcm.chunks(777) {
      chunker
        .push_pcm(&mut pipeline, source_chunk, &config, &mut on_frame)
        .expect("push file PCM");
    }
    chunker
      .flush(&mut pipeline, &config, &mut on_frame)
      .expect("flush file PCM");
    if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
      on_frame(frame).expect("flush frame");
    }

    assert_eq!(
      visual_rows
        .iter()
        .map(|(timestamp, _)| *timestamp)
        .collect::<Vec<_>>(),
      (1..=chunk_count as u64)
        .map(|chunk| chunk * 100)
        .collect::<Vec<_>>(),
      "file history must stay on media-time chunk checkpoints, not the live 40 ms wall gate"
    );
    assert!(
      visual_rows.iter().take(3).all(|(_, row)| row.is_none()),
      "file warmup rows must omit an unavailable Stereo Map key"
    );
    assert!(
      visual_rows
        .iter()
        .skip(3)
        .all(|(_, row)| row.as_ref().is_some_and(|row| !row.pl.is_empty())),
      "rows become publishable after the shared FFT warmup"
    );
  }

  #[test]
  fn file_shared_ballistics_use_dsp_time_while_checkpoints_use_media_time() {
    use crate::dsp::shared_spectral_engine::SpectralDspTime;
    use crate::dsp::{OctaveSmoothing, SpectrumChannelSel, SpectrumMeter, SpectrumView};
    use crate::ipc::types::{SpectrumAnalysisChannel, SpectrumAnalysisRequest};

    let sr = 48_000_u32;
    let channels = 2_u16;
    let chunk_frames = file_pipeline_chunk_frames(sr);
    let request_key = "divergent-timelines".to_string();
    let requests = AnalysisRequests {
      spatial_frequency: false,
      spectral_waveform: false,
      spectrum: vec![SpectrumAnalysisRequest {
        key: request_key.clone(),
        channel: SpectrumAnalysisChannel::Pair { x: 0, y: 1 },
        view: "combined".to_string(),
        speed_percent: 100.0,
        octave_smoothing: "off".to_string(),
      }],
      vectorscope: vec![],
      stereo_map: Vec::new(),
    };
    let loud = sine_stereo_f32(sr, chunk_frames, 0.8, 440.0);
    let silence = vec![0.0_f32; chunk_frames * channels as usize];
    let held_dsp_time = SpectralDspTime::from_monotonic_seconds(1.0);
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let mut legacy = SpectrumMeter::new(sr as f64);
    legacy.set_display_controls(100.0, OctaveSmoothing::Off);
    let mut visual_timestamps = Vec::new();

    for chunk in 1..=20_u64 {
      pipeline.set_dsp_time_for_test(held_dsp_time);
      let pcm = if chunk <= 10 { &loud } else { &silence };
      legacy.push_pair(
        pcm,
        channels,
        held_dsp_time.as_seconds(),
        SpectrumChannelSel::Pair(0, 1),
        SpectrumView::Combined,
      );
      if let Some(frame) = pipeline.push_pcm_f32_with_requests_at_media_time(
        pcm,
        &requests,
        None,
        false,
        VadEngineKind::default(),
        chunk * 100,
      ) {
        visual_timestamps.extend(
          frame
            .visual_hist_batch
            .iter()
            .map(|entry| entry.timestamp_ms),
        );
      }
    }
    if let Some(frame) = pipeline.flush_file_batch(&requests) {
      visual_timestamps.extend(
        frame
          .visual_hist_batch
          .iter()
          .map(|entry| entry.timestamp_ms),
      );
    }

    let expected_media_times: Vec<u64> = (1..=20).map(|chunk| chunk * 100).collect();
    assert_eq!(visual_timestamps, expected_media_times);
    assert_eq!(
      pipeline.shared_runtime_output_checkpoints_for_test(&request_key),
      (4..=20).map(|chunk| chunk * 100).collect::<Vec<_>>()
    );
    let before_seek = pipeline
      .shared_runtime_cached_snapshot_for_test(&request_key)
      .expect("shared output after warmup");
    let (_, legacy_smooth, legacy_peak) = legacy.last_output();
    let legacy_before_seek = (legacy_smooth.to_vec(), legacy_peak.to_vec());
    assert_eq!(
      before_seek.state.primary.envelope_last_time,
      held_dsp_time.as_seconds()
    );
    assert_rows_match_legacy(
      &before_seek.smooth_db,
      &legacy_before_seek.0,
      "held-time smooth",
    );
    assert_rows_match_legacy(
      &before_seek.peak_db,
      &legacy_before_seek.1,
      "held-time peak",
    );

    pipeline.set_file_media_time_for_test(9_000);
    let after_media_seek = pipeline
      .shared_runtime_cached_snapshot_for_test(&request_key)
      .expect("shared output after media seek");
    assert_eq!(
      after_media_seek.state.primary.envelope_last_time,
      held_dsp_time.as_seconds()
    );
    assert_eq!(
      after_media_seek.peak_db, before_seek.peak_db,
      "media time alone must not advance peak hold/decay"
    );
    assert_eq!(
      pipeline.shared_runtime_output_checkpoints_for_test(&request_key),
      (4..=20).map(|chunk| chunk * 100).collect::<Vec<_>>(),
      "empty seek must not create a visual checkpoint"
    );

    let advanced_dsp_time = SpectralDspTime::from_monotonic_seconds(4.0);
    pipeline.set_dsp_time_for_test(advanced_dsp_time);
    legacy.push_pair(
      &[],
      channels,
      advanced_dsp_time.as_seconds(),
      SpectrumChannelSel::Pair(0, 1),
      SpectrumView::Combined,
    );
    let frame = pipeline.push_pcm_f32_with_requests_at_media_time(
      &[],
      &requests,
      None,
      false,
      VadEngineKind::default(),
      9_000,
    );
    assert!(frame.is_none_or(|frame| frame.visual_hist_batch.is_empty()));
    assert!(pipeline.flush_file_batch(&requests).is_none());
    let after_dsp_advance = pipeline
      .shared_runtime_cached_snapshot_for_test(&request_key)
      .expect("shared output after DSP time advance");
    let (_, legacy_smooth, legacy_peak) = legacy.last_output();
    let legacy_after_dsp = (legacy_smooth.to_vec(), legacy_peak.to_vec());
    assert_eq!(
      after_dsp_advance.state.primary.envelope_last_time,
      advanced_dsp_time.as_seconds()
    );
    assert!(
      after_dsp_advance
        .peak_db
        .iter()
        .zip(&after_media_seek.peak_db)
        .any(|(advanced, held)| advanced < &(held - 0.1)),
      "advancing DSP time must release at least one held peak"
    );
    assert_rows_match_legacy(
      &after_dsp_advance.smooth_db,
      &legacy_after_dsp.0,
      "advanced-time smooth",
    );
    assert_rows_match_legacy(
      &after_dsp_advance.peak_db,
      &legacy_after_dsp.1,
      "advanced-time peak",
    );
  }

  fn assert_rows_match_legacy(actual: &[f64], legacy: &[f64], label: &str) {
    const DIRECT_ROUTE_TOLERANCE_DB: f64 = 0.0225;
    assert_eq!(actual.len(), legacy.len(), "{label} length");
    for (index, (&actual, &legacy)) in actual.iter().zip(legacy).enumerate() {
      assert!(
        (actual - legacy).abs() <= DIRECT_ROUTE_TOLERANCE_DB,
        "{label}[{index}]: shared={actual}, legacy={legacy}"
      );
    }
  }

  /// Drive the chunker over `pcm` split into `chunk_samples`-sized source reads, then flush.
  /// Returns (decoded_frames, loudness_ticks, visual_ticks, last_timestamp_ms).
  fn run_chunker(
    pcm: &[f32],
    sr: u32,
    channels: u16,
    chunk_samples: usize,
  ) -> (u64, usize, usize, u64) {
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let mut chunker = FilePcmHistoryChunker::new(sr, channels);
    let config = default_config();
    let mut loudness_ticks = 0_usize;
    let mut visual_ticks = 0_usize;
    let mut last_ts = 0_u64;
    {
      let mut on_frame = |frame: AudioFramePayload| {
        loudness_ticks += frame.loudness_hist_batch.len();
        visual_ticks += frame.visual_hist_batch.len();
        if let Some(entry) = frame.loudness_hist_batch.last() {
          last_ts = entry.timestamp_ms;
        }
        Ok(())
      };
      for chunk in pcm.chunks(chunk_samples.max(1)) {
        chunker
          .push_pcm(&mut pipeline, chunk, &config, &mut on_frame)
          .expect("push pcm");
      }
      chunker
        .flush(&mut pipeline, &config, &mut on_frame)
        .expect("flush pcm");
      if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
        on_frame(frame).expect("flush frame");
      }
    }
    (
      chunker.decoded_frames(),
      loudness_ticks,
      visual_ticks,
      last_ts,
    )
  }

  #[test]
  fn file_pcm_chunker_history_row_count_is_chunk_size_invariant() {
    // The cadence contract: source read size may change CPU batching, never history duration.
    let sr = 48_000_u32;
    let channels = 2_u16;
    let frames = sr as usize * 2; // exactly 2 s
    let pcm = sine_stereo_f32(sr, frames, 0.25, 440.0);

    // 64 KiB ffmpeg-style reads (~170 ms) vs tiny 32-frame reads (~0.67 ms).
    let big = run_chunker(&pcm, sr, channels, (64 * 1024) / 4);
    let small = run_chunker(&pcm, sr, channels, 32 * channels as usize);

    assert_eq!(big.0, frames as u64, "big-chunk decoded frame count");
    assert_eq!(
      big.0, small.0,
      "decoded frame count must not depend on source chunk size"
    );
    assert_eq!(
      big.1, small.1,
      "main history row count must not depend on source chunk size ({} vs {})",
      big.1, small.1
    );
    assert_eq!(
      big.2, small.2,
      "visual history row count must not depend on source chunk size"
    );
  }

  #[test]
  fn file_pcm_chunker_preserves_terminal_peaks_at_rounded_boundaries() {
    for (frames, expected) in [
      (2400, vec![50]),
      (4801, vec![100]),
      (4823, vec![100]),
      (4850, vec![100, 101]),
      (9601, vec![100, 200]),
    ] {
      for read in [9600, 777, 32768] {
        let mut pcm = vec![0.01; frames * 2];
        pcm[frames * 2 - 1] = 0.875;
        let mut pipeline = MeterPipeline::new_for_file(48_000, 2);
        let mut chunker = FilePcmHistoryChunker::new(48_000, 2);
        let config = default_config();
        let mut rows = Vec::new();
        let mut last_reading = None;
        let mut collect = |frame: AudioFramePayload| {
          last_reading = Some((frame.peak_db[1], frame.sample_r_db));
          rows.extend(frame.loudness_hist_batch);
          Ok(())
        };
        for samples in pcm.chunks(read) {
          chunker
            .push_pcm(&mut pipeline, samples, &config, &mut collect)
            .unwrap();
        }
        chunker.flush(&mut pipeline, &config, &mut collect).unwrap();
        if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
          collect(frame).unwrap();
        }
        assert!(pipeline.flush_file_batch(&config.requests).is_none());
        let (peak, sample) = last_reading.unwrap();
        assert!(
          peak > -2.0 && sample > -2.0,
          "{frames} frames, read {read}: {peak} / {sample}"
        );
        assert_eq!(chunker.decoded_frames(), frames as u64);
        assert_eq!(
          rows.iter().map(|row| row.timestamp_ms).collect::<Vec<_>>(),
          expected
        );
        let (last, prefix) = rows.split_last().unwrap();
        assert!(last.sample_peak_max_by_channel[1] > -2.0, "{frames} frames");
        assert!(last.sample_peak_max_by_channel[0] < -39.0);
        assert!(prefix
          .iter()
          .all(|row| row.sample_peak_max_by_channel[1] < -39.0));
        assert!(last.sample_r_db > -2.0);
        assert!(prefix.iter().all(|row| row.sample_r_db < -39.0));
        for row in &rows {
          assert_eq!(row.sample_peak_max_l, row.sample_peak_max_by_channel[0]);
          assert_eq!(row.sample_peak_max_r, row.sample_peak_max_by_channel[1]);
        }
        if frames < 4800 {
          assert!(!last.integrated.is_finite());
          assert!(!last.lufs_momentary.is_finite());
        }
      }
    }
  }

  #[test]
  fn file_pcm_chunker_partial_tail_preserves_decoded_duration() {
    // The terminal checkpoint carries maxima without closing another main block.
    let sr = 48_000_u32;
    let channels = 2_u16;
    let period = sr as usize / 10; // 4800 frames = 100 ms
    let frames = sr as usize * 2 + period / 2; // 2 s + 50 ms tail
    let pcm = sine_stereo_f32(sr, frames, 0.25, 440.0);

    let (decoded, loudness_ticks, _visual_ticks, last_ts) =
      run_chunker(&pcm, sr, channels, (64 * 1024) / 4);

    assert_eq!(
      decoded, frames as u64,
      "tail must be counted in decoded frames"
    );
    assert_eq!(
      loudness_ticks, 21,
      "20 main observations plus the end checkpoint"
    );
    assert_eq!(last_ts, 2050);
  }

  /// Level-stepped sine: distinct short-term levels so LRA and the gates are actually exercised
  /// instead of collapsing to a single-level signal where any two meters trivially agree.
  fn stepped_sine_stereo_f32(sample_rate: u32, seconds: usize) -> Vec<f32> {
    const LEVELS: [f64; 4] = [0.5, 0.05, 0.25, 0.5];
    let mut samples = Vec::with_capacity(seconds * sample_rate as usize * 2);
    for n in 0..seconds * sample_rate as usize {
      let second = n / sample_rate as usize;
      let amplitude = LEVELS[(second / 3) % LEVELS.len()];
      let phase = 2.0 * PI * 1_000.0 * n as f64 / sample_rate as f64;
      let value = (amplitude * phase.sin()) as f32;
      samples.push(value);
      samples.push(value);
    }
    samples
  }

  /// Drive the `plvs-cli analyze` orchestration (SummaryPcmChunker + SummaryMeter) over `pcm`,
  /// split into ffmpeg-sized source reads exactly like `analyze_file_to_summary` does.
  fn run_summary_path(
    pcm: &[f32],
    sr: u32,
    channels: u16,
    read_samples: usize,
  ) -> FileAnalysisSummaryMetrics {
    use crate::dsp::summary_meter::SummaryMeter;
    use crate::file_analysis::summary::SummaryPcmChunker;

    let mut meter = SummaryMeter::new(sr, channels);
    meter.enable_file_locations();
    let mut chunker = SummaryPcmChunker::new(sr, channels);
    for chunk in pcm.chunks(read_samples.max(1)) {
      chunker.push_pcm(&mut meter, chunk);
    }
    chunker.flush(&mut meter);
    let metrics = meter.finish();
    FileAnalysisSummaryMetrics {
      duration_ms: None,
      sample_rate_hz: sr,
      channels,
      integrated_lufs: metrics.integrated_lufs,
      lra: metrics.lra,
      m_max_lufs: metrics.m_max_lufs,
      st_max_lufs: metrics.st_max_lufs,
      true_peak_max_dbtp: metrics.true_peak_max_dbtp,
      sample_peak_max_db: metrics.sample_peak_max_db,
      channel_peaks: metrics.channel_peaks,
      maxima_locations: metrics.maxima_locations,
      sample_peak_max_l_db: metrics.sample_peak_max_l_db,
      sample_peak_max_r_db: metrics.sample_peak_max_r_db,
      loudness_layout: metrics.loudness_layout.to_string(),
      loudness_layout_known: metrics.loudness_layout_known,
      channel_roles: None,
      dialogue_integrated: f64::NEG_INFINITY,
      dialogue_lra: f64::NEG_INFINITY,
      dialogue_percent: 0.0,
      dialogue_detection_error: None,
    }
  }

  /// Drive the GUI orchestration (FilePcmHistoryChunker + MeterPipeline) over the same `pcm`.
  fn run_session_path(
    pcm: &[f32],
    sr: u32,
    channels: u16,
    read_samples: usize,
  ) -> FileAnalysisSummaryMetrics {
    let config = default_config();
    let mut pipeline = MeterPipeline::new_for_file(sr, channels);
    let mut chunker = FilePcmHistoryChunker::new(sr, channels);
    {
      let mut on_frame = |_frame: AudioFramePayload| Ok(());
      for chunk in pcm.chunks(read_samples.max(1)) {
        chunker
          .push_pcm(&mut pipeline, chunk, &config, &mut on_frame)
          .expect("push pcm");
      }
      chunker
        .flush(&mut pipeline, &config, &mut on_frame)
        .expect("flush pcm");
      if let Some(frame) = pipeline.flush_file_batch(&config.requests) {
        on_frame(frame).expect("flush frame");
      }
    }
    let metrics = pipeline.summary_metrics();
    FileAnalysisSummaryMetrics {
      duration_ms: None,
      sample_rate_hz: sr,
      channels,
      integrated_lufs: metrics.integrated_lufs,
      lra: metrics.lra,
      m_max_lufs: metrics.m_max_lufs,
      st_max_lufs: metrics.st_max_lufs,
      true_peak_max_dbtp: metrics.true_peak_max_dbtp,
      sample_peak_max_db: metrics.sample_peak_max_db,
      channel_peaks: metrics.channel_peaks,
      maxima_locations: metrics.maxima_locations,
      sample_peak_max_l_db: metrics.sample_peak_max_l_db,
      sample_peak_max_r_db: metrics.sample_peak_max_r_db,
      loudness_layout: metrics.loudness_layout,
      loudness_layout_known: metrics.loudness_layout_known,
      channel_roles: None,
      dialogue_integrated: metrics.dialogue_integrated,
      dialogue_lra: metrics.dialogue_lra,
      dialogue_percent: metrics.dialogue_percent,
      dialogue_detection_error: metrics.dialogue_detection_error,
    }
  }

  /// `plvs-cli analyze` and dragging the same file into the GUI must report the same delivery
  /// numbers. The two paths share the DSP primitives and the decode helpers, but each drives its
  /// own meter (`SummaryMeter` vs `MeterPipeline`) behind its own read loop and PCM chunker, and
  /// nothing else pins the two meters to the same answer.
  ///
  /// Tolerance is exact equality, and that is measured rather than assumed: both meters accumulate
  /// their own 100 ms loudness blocks internally, so a chunker only decides how work is batched,
  /// never where a block boundary falls. Feeding the GUI path a deliberately different source read
  /// size below pins that down — if a future change makes either path's block boundaries follow
  /// its chunker, the numbers separate and this test fails instead of silently shipping two
  /// different answers for one file.
  #[test]
  fn summary_and_session_paths_agree_on_delivery_metrics() {
    const TOLERANCE_DB: f64 = 0.0;
    // Matches the worker's 64 KiB stdout reads: 16,384 f32 samples.
    const FFMPEG_READ_SAMPLES: usize = (64 * 1024) / 4;

    let sr = 48_000_u32;
    let channels = 2_u16;
    // 12 s spans four 3 s level steps: long enough for short-term blocks, LRA and the -10 LU
    // relative gate to have something to chew on.
    let pcm = stepped_sine_stereo_f32(sr, 12);

    let cli = run_summary_path(&pcm, sr, channels, FFMPEG_READ_SAMPLES);
    let gui = run_session_path(&pcm, sr, channels, FFMPEG_READ_SAMPLES);
    // Same GUI path, tiny reads: agreement must not depend on how ffmpeg happens to hand over PCM.
    let gui_small = run_session_path(&pcm, sr, channels, 32 * channels as usize);

    let checks: [(&str, f64, f64, f64); 7] = [
      (
        "integrated_lufs",
        cli.integrated_lufs,
        gui.integrated_lufs,
        gui_small.integrated_lufs,
      ),
      ("lra", cli.lra, gui.lra, gui_small.lra),
      (
        "m_max_lufs",
        cli.m_max_lufs,
        gui.m_max_lufs,
        gui_small.m_max_lufs,
      ),
      (
        "st_max_lufs",
        cli.st_max_lufs,
        gui.st_max_lufs,
        gui_small.st_max_lufs,
      ),
      (
        "true_peak_max_dbtp",
        cli.true_peak_max_dbtp,
        gui.true_peak_max_dbtp,
        gui_small.true_peak_max_dbtp,
      ),
      (
        "sample_peak_max_l_db",
        cli.sample_peak_max_l_db,
        gui.sample_peak_max_l_db,
        gui_small.sample_peak_max_l_db,
      ),
      (
        "sample_peak_max_r_db",
        cli.sample_peak_max_r_db,
        gui.sample_peak_max_r_db,
        gui_small.sample_peak_max_r_db,
      ),
    ];

    for (name, cli_value, gui_value, gui_small_value) in checks {
      assert!(
        cli_value.is_finite(),
        "{name}: fixture must produce a finite value, got {cli_value}"
      );
      assert!(
        (cli_value - gui_value).abs() <= TOLERANCE_DB,
        "{name} disagrees between plvs-cli and GUI paths: cli={cli_value} gui={gui_value} \
         (delta={})",
        (cli_value - gui_value).abs()
      );
      assert!(
        (cli_value - gui_small_value).abs() <= TOLERANCE_DB,
        "{name} disagrees once the GUI path reads PCM in small chunks: cli={cli_value} \
         gui={gui_small_value} (delta={})",
        (cli_value - gui_small_value).abs()
      );
    }

    assert!(
      cli.lra > 1.0,
      "fixture must exercise a non-trivial LRA, got {}",
      cli.lra
    );
  }

  /// The weight table and True Peak are shared by name, not by code path: `SummaryMeter` and
  /// `LoudnessMeter` each implement the sum. Pin them together for every standard multichannel
  /// count and for an unknown one.
  /// A file rarely ends on a 100 ms boundary. Its loudest moment here sits in the final, partial
  /// block, which closes no meter block: True Peak Max must still see it, on both paths.
  #[test]
  fn true_peak_in_the_final_partial_block_counts_on_both_paths() {
    const FFMPEG_READ_SAMPLES: usize = (64 * 1024) / 4;
    let sr = 48_000_u32;
    let frames = 50_400; // 1.05 s: the last 50 ms belong to no complete block
    let burst_from = 49_200;
    let pcm: Vec<f32> = (0..frames)
      .flat_map(|n| {
        let amplitude = if n >= burst_from { 0.9 } else { 0.1 };
        let value = (amplitude * (2.0 * PI * 1_000.0 * n as f64 / sr as f64).sin()) as f32;
        [value, value]
      })
      .collect();
    let cli = run_summary_path(&pcm, sr, 2, FFMPEG_READ_SAMPLES);
    let gui = run_session_path(&pcm, sr, 2, FFMPEG_READ_SAMPLES);
    let burst_db = 20.0 * 0.9_f64.log10();
    for (path, tp) in [
      ("cli", cli.true_peak_max_dbtp),
      ("gui", gui.true_peak_max_dbtp),
    ] {
      assert!(
        (tp - burst_db).abs() < 0.1,
        "{path} True Peak Max {tp} should reach the final burst at {burst_db}"
      );
    }
  }

  #[test]
  fn channel_peaks_cover_mono_silence_and_multichannel_tail_on_both_paths() {
    for channels in [1_u16, 2, 8, 10] {
      for silent in [true, false] {
        // The only signal is on the final channel, in an incomplete 100 ms block.
        let mut pcm = vec![0.0_f32; 50_401 * usize::from(channels)];
        if !silent {
          let start = 49_200 * usize::from(channels);
          for (i, frame) in pcm[start..]
            .chunks_exact_mut(usize::from(channels))
            .enumerate()
          {
            frame[usize::from(channels) - 1] =
              (0.75 * (PI * i as f64 / 2.0 + PI / 4.0).sin()) as f32;
          }
        }
        let cli = run_summary_path(&pcm, 48_000, channels, 16_384);
        let gui = run_session_path(&pcm, 48_000, channels, 997);
        assert_eq!(cli.channel_peaks, gui.channel_peaks);
        assert_eq!(cli.maxima_locations, gui.maxima_locations);
        assert_eq!(cli.sample_peak_max_db, gui.sample_peak_max_db);
        assert_eq!(cli.channel_peaks.len(), usize::from(channels));
        for (index, peak) in cli.channel_peaks.iter().enumerate() {
          assert_eq!(usize::from(peak.channel_index), index);
          if silent || index + 1 < usize::from(channels) {
            assert_eq!(peak.sample_peak_max_db, None);
            assert_eq!(peak.true_peak_max_dbtp, None);
          } else {
            assert_eq!(peak.sample_peak_max_db, Some(cli.sample_peak_max_db));
            assert_eq!(peak.true_peak_max_dbtp, Some(cli.true_peak_max_dbtp));
            assert!(
              (peak.sample_peak_max_db.unwrap() - 20.0 * (0.75_f64 / 2.0_f64.sqrt()).log10()).abs()
                < 0.001
            );
            assert!((peak.true_peak_max_dbtp.unwrap() - 20.0 * 0.75_f64.log10()).abs() < 0.25);
          }
        }
        let json = serde_json::to_value(&cli).unwrap();
        assert_eq!(
          json["channelPeaks"].as_array().unwrap().len(),
          usize::from(channels)
        );
        if silent {
          assert!(json["samplePeakMaxDb"].is_null());
        }
      }
    }
  }

  /// BS.1770 discards an incomplete gating block, so a file shorter than 400 ms has no Integrated.
  #[test]
  fn a_file_shorter_than_one_gating_block_has_no_integrated_loudness() {
    let sr = 48_000_u32;
    let pcm = sine_stereo_f32(sr, 14_400, 0.5, 1_000.0); // 300 ms
    let cli = run_summary_path(&pcm, sr, 2, 16_384);
    let gui = run_session_path(&pcm, sr, 2, 16_384);
    assert_eq!(cli.integrated_lufs, f64::NEG_INFINITY);
    assert_eq!(gui.integrated_lufs, f64::NEG_INFINITY);
  }

  #[test]
  fn summary_and_session_paths_agree_for_multichannel_layouts() {
    const FFMPEG_READ_SAMPLES: usize = (64 * 1024) / 4;
    let sr = 48_000_u32;
    let stereo = stepped_sine_stereo_f32(sr, 12);
    for channels in [3_u16, 4, 5, 6, 7, 8, 10] {
      let pcm: Vec<f32> = stereo
        .chunks(2)
        .flat_map(|frame| (0..channels).map(move |ci| frame[0] / (ci as f32 + 1.0)))
        .collect();
      let cli = run_summary_path(&pcm, sr, channels, FFMPEG_READ_SAMPLES);
      let gui = run_session_path(&pcm, sr, channels, FFMPEG_READ_SAMPLES);
      for (name, a, b) in [
        ("integrated_lufs", cli.integrated_lufs, gui.integrated_lufs),
        ("lra", cli.lra, gui.lra),
        ("m_max_lufs", cli.m_max_lufs, gui.m_max_lufs),
        ("st_max_lufs", cli.st_max_lufs, gui.st_max_lufs),
        (
          "true_peak_max_dbtp",
          cli.true_peak_max_dbtp,
          gui.true_peak_max_dbtp,
        ),
        (
          "sample_peak_max_l_db",
          cli.sample_peak_max_l_db,
          gui.sample_peak_max_l_db,
        ),
        (
          "sample_peak_max_r_db",
          cli.sample_peak_max_r_db,
          gui.sample_peak_max_r_db,
        ),
      ] {
        assert!(
          a == b || (a - b).abs() < 1e-9,
          "{channels} ch {name}: cli {a} vs gui {b}"
        );
      }
      assert_eq!(cli.channel_peaks, gui.channel_peaks, "{channels} ch peaks");
      assert_eq!(
        cli.maxima_locations, gui.maxima_locations,
        "{channels} ch locations"
      );
      assert_eq!(cli.sample_peak_max_db, gui.sample_peak_max_db);
      assert_eq!(cli.loudness_layout, gui.loudness_layout, "{channels} ch");
      assert_eq!(
        cli.loudness_layout_known, gui.loudness_layout_known,
        "{channels} ch"
      );
    }
  }

  fn require_file_sidecars() {
    for stem in ["ffmpeg", "ffprobe"] {
      let path = locate_sidecar(stem);
      assert!(
        path.is_file(),
        "Missing {}. Run npm run ffmpeg:fetch or set PLVS_FFMPEG_DIR",
        path.display()
      );
    }
  }

  #[test]
  fn analyzes_wav_fixture_end_to_end() {
    require_file_sidecars();

    let sr = 48_000_u32;
    let frames = sr as usize; // one second
    let fixture = TempWav::new("sine", sr, 2, &sine_stereo(sr, frames, 0.5, 1_000.0));

    let mut frames_emitted = 0_u32;
    let outcome = analyze_file_core(
      &fixture.path_str(),
      None,
      &default_config(),
      |_frame| {
        frames_emitted += 1;
        Ok(())
      },
      |_progress| {},
      || false,
    )
    .expect("analysis should succeed");

    let (decoded_frames, summary) = outcome.expect("completed run, not cancelled");
    assert_eq!(decoded_frames, frames as u64);
    assert_eq!(summary.sample_rate_hz, sr);
    assert_eq!(summary.channels, 2);
    assert_eq!(summary.duration_ms, Some(1_000));
    assert!(frames_emitted > 0, "should emit at least one UI frame");
    // A 0.5 linear-amplitude signal peaks near -6 dBFS.
    assert!(
      summary.sample_peak_max_l_db > -7.0 && summary.sample_peak_max_l_db < -5.0,
      "unexpected sample peak {}",
      summary.sample_peak_max_l_db
    );
    assert!(summary.integrated_lufs.is_finite());
    assert!(summary.m_max_lufs.is_finite());
    assert!(summary.st_max_lufs.is_finite());
    assert!(!summary.dialogue_lra.is_finite());
  }

  #[test]
  fn completed_duration_uses_decoded_audio_instead_of_declared_container_duration() {
    require_file_sidecars();
    let fixture = TempWav::new(
      "declared-duration",
      48_000,
      2,
      &sine_stereo(48_000, 50_401, 0.5, 1_000.0),
    );
    let mut probe = probe_file(&fixture.path).unwrap();
    probe.duration_ms = Some(99_000);
    let (frames, summary) = analyze_file_core(
      &fixture.path_str(),
      Some(&probe),
      &default_config(),
      |_| Ok(()),
      |_| {},
      || false,
    )
    .unwrap()
    .unwrap();
    assert_eq!(frames, 50_401);
    assert_eq!(summary.duration_ms, Some(1_050));
  }

  #[test]
  fn analyzes_wav_fixture_to_summary() {
    require_file_sidecars();

    let sr = 48_000_u32;
    let frames = sr as usize; // one second
    let fixture = TempWav::new("summary", sr, 2, &sine_stereo(sr, frames, 0.5, 1_000.0));

    let result = analyze_file_track_to_summary_with_layout(&fixture.path_str(), None, None)
      .expect("analysis should succeed");

    assert_eq!(
      result.probe.file_name,
      fixture.path.file_name().unwrap().to_string_lossy()
    );
    assert_eq!(result.decoded_frames, frames as u64);
    assert_eq!(result.summary.sample_rate_hz, sr);
    assert_eq!(result.summary.channels, 2);
    assert_eq!(result.summary.duration_ms, Some(1_000));
  }

  #[test]
  fn multichannel_wav_completion_preserves_channel_peaks_on_both_decode_paths() {
    require_file_sidecars();
    let channels = 8_u16;
    let mut pcm = vec![0_i16; 50_401 * usize::from(channels)];
    // A late final-channel impulse must survive decoding and both completion mappings.
    *pcm.last_mut().unwrap() = 16_384;
    let fixture = TempWav::new("channel-peaks", 48_000, channels, &pcm);
    let (_, gui) = analyze_file_core(
      &fixture.path_str(),
      None,
      &default_config(),
      |_| Ok(()),
      |_| {},
      || false,
    )
    .unwrap()
    .unwrap();
    let cli = analyze_file_track_to_summary_with_layout(&fixture.path_str(), None, None)
      .unwrap()
      .summary;
    assert_eq!(gui.channel_peaks, cli.channel_peaks);
    assert_eq!(gui.maxima_locations, cli.maxima_locations);
    assert_eq!(
      gui
        .maxima_locations
        .as_ref()
        .unwrap()
        .sample_peak_max
        .as_ref()
        .unwrap()
        .location
        .frame_position,
      50_400.0
    );
    assert_eq!(gui.sample_peak_max_db, cli.sample_peak_max_db);
    assert_eq!(gui.channel_peaks.len(), 8);
    assert!(gui.channel_peaks[..7]
      .iter()
      .all(|peak| peak.sample_peak_max_db.is_none() && peak.true_peak_max_dbtp.is_none()));
    assert!((gui.sample_peak_max_db - 20.0 * 0.5_f64.log10()).abs() < 1e-9);
    assert_eq!(
      gui.channel_peaks[7].sample_peak_max_db,
      Some(gui.sample_peak_max_db)
    );
    assert_eq!(
      gui.channel_peaks[7].true_peak_max_dbtp,
      Some(gui.true_peak_max_dbtp)
    );
  }

  #[test]
  fn mono_wav_loudness_is_independent_of_channel_mask_and_layout_selection() {
    require_file_sidecars();
    let pcm: Vec<_> = sine_stereo(48_000, 48_000, 0.5, 997.0)
      .into_iter()
      .step_by(2)
      .collect();
    for (mask, selection) in [(None, None), (Some(0x4), None), (None, Some("mono"))] {
      let fixture = TempWav::with_channel_mask("mono", 48_000, 1, &pcm, mask);
      let path = fixture.path_str();
      let mut config = default_config();
      if selection.is_some() {
        config.channel_selection = Some(ChannelSelection::from_roles(vec!["M".into()]).unwrap());
      }
      let (_, full) = analyze_file_core(&path, None, &config, |_| Ok(()), |_| {}, || false)
        .unwrap()
        .unwrap();
      let quick = analyze_file_track_to_summary_with_layout(&path, None, selection)
        .unwrap()
        .summary;
      for result in [&full, &quick] {
        assert_eq!(result.loudness_layout, "mono");
        assert_eq!(result.channel_peaks.len(), 1);
        // Half-scale 997 Hz on one channel, allowing PCM16 truncation and filter startup.
        for level in [result.integrated_lufs, result.m_max_lufs] {
          assert!(
            (level + 9.03).abs() < 0.02,
            "{mask:?} {selection:?} mono {level}"
          );
        }
      }
      assert_eq!(full.channel_peaks, quick.channel_peaks);
      assert_eq!(full.maxima_locations, quick.maxima_locations);
    }
  }

  #[test]
  fn wav_layouts_preserve_speaker_roles_and_channel_peaks_on_both_decode_paths() {
    require_file_sidecars();

    // Native masks in WAVEFORMATEXTENSIBLE order, plus a 16-channel file with an explicit
    // PLVS selection. The WAV mask cannot express the complete 9.1.6 speaker set.
    let cases = [
      (
        "5.1",
        Some(0x3f),
        None,
        ["L", "R", "C", "LFE", "Ls", "Rs"].as_slice(),
      ),
      (
        "5.1",
        Some(0x60f),
        None,
        ["L", "R", "C", "LFE", "Ls", "Rs"].as_slice(),
      ),
      (
        "7.1",
        Some(0x63f),
        None,
        ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"].as_slice(),
      ),
      (
        "7.1-wide",
        Some(0xff),
        None,
        ["L", "R", "C", "LFE", "Ls", "Rs", "Lc", "Rc"].as_slice(),
      ),
      (
        "7.1.4",
        Some(0x2d63f),
        None,
        [
          "L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs", "Ltf", "Rtf", "Ltr", "Rtr",
        ]
        .as_slice(),
      ),
      ("unknown", None, None, [].as_slice()),
      (
        "9.1.6",
        None,
        Some("9.1.6"),
        [
          "L", "R", "C", "LFE", "Lb", "Rb", "Lw", "Rw", "Ls", "Rs", "Ltf", "Rtf", "Ltr", "Rtr",
          "Ltm", "Rtm",
        ]
        .as_slice(),
      ),
    ];
    for (layout, mask, selection, roles) in cases {
      let known = !roles.is_empty();
      let channels = if known { roles.len() } else { 12 };
      let mut pcm = vec![0_i16; 4096 * channels];
      let amplitudes: Vec<i16> = (1..=channels as i16)
        .map(|channel| channel * 1024)
        .collect();
      for (channel, &amplitude) in amplitudes.iter().enumerate() {
        // Distinct peaks reveal any channel swaps even when every channel survives the decode.
        pcm[(1024 + channel) * channels + channel] = amplitude;
      }
      let expected_roles = known.then(|| {
        roles
          .iter()
          .map(|role| (*role).to_owned())
          .collect::<Vec<_>>()
      });
      let mut config = default_config();
      if let Some(selection) = selection {
        config.channel_selection = Some(
          ChannelSelection::from_roles(
            crate::dsp::channel_layouts::roles_for_layout(selection)
              .unwrap()
              .to_vec(),
          )
          .unwrap(),
        );
      }
      let fixture = TempWav::with_channel_mask(layout, 48_000, channels as u16, &pcm, mask);
      let path = fixture.path_str();
      let (_, gui) = analyze_file_core(&path, None, &config, |_| Ok(()), |_| {}, || false)
        .unwrap()
        .unwrap();
      let cli = analyze_file_track_to_summary_with_layout(&path, None, selection)
        .unwrap()
        .summary;

      for (entry_point, summary) in [("GUI", gui), ("CLI", cli)] {
        let case = format!("{entry_point} {layout} mask {mask:?}");
        assert_eq!(summary.channels as usize, channels, "{case}");
        assert_eq!(summary.loudness_layout, layout, "{case}");
        assert_eq!(summary.loudness_layout_known, known, "{case}");
        assert_eq!(summary.channel_roles, expected_roles, "{case}");
        assert_eq!(summary.channel_peaks.len(), channels, "{case}");
        for (channel, (peak, amplitude)) in
          summary.channel_peaks.iter().zip(&amplitudes).enumerate()
        {
          let expected_db = 20.0 * (f64::from(*amplitude) / 32768.0).log10();
          let actual_db = peak.sample_peak_max_db.expect("channel peak");
          assert!(
            (actual_db - expected_db).abs() < 1e-9,
            "{case} channel {}: expected {expected_db}, got {actual_db}",
            channel + 1
          );
        }
      }
    }
  }

  #[test]
  fn a_stop_during_source_identity_cancels_without_decoding() {
    let fixture = TempWav::new(
      "identity-stop",
      48_000,
      2,
      &sine_stereo(48_000, 4_800, 0.5, 1_000.0),
    );
    let mut frames = 0;
    let outcome = analyze_file_core(
      &fixture.path_str(),
      None,
      &default_config(),
      |_| {
        frames += 1;
        Ok(())
      },
      |_| {},
      || true,
    )
    .unwrap();
    assert!(outcome.is_none());
    assert_eq!(frames, 0);
  }

  #[test]
  fn cancellation_returns_without_summary() {
    require_file_sidecars();

    let sr = 48_000_u32;
    let fixture = TempWav::new("cancel", sr, 2, &sine_stereo(sr, sr as usize, 0.5, 1_000.0));

    let outcome = analyze_file_core(
      &fixture.path_str(),
      None,
      &default_config(),
      |_frame| Ok(()),
      |_progress| {},
      || true, // cancel before the first packet
    )
    .expect("analysis should succeed");

    assert!(
      outcome.is_none(),
      "a cancelled run must not produce a summary"
    );
  }

  #[test]
  fn missing_file_reports_visible_error() {
    require_file_sidecars();

    let err = analyze_file_core(
      "definitely/not/a/real/path.wav",
      None,
      &default_config(),
      |_frame| Ok(()),
      |_progress| {},
      || false,
    )
    .expect_err("missing file should error");
    assert!(err.starts_with("Source file unavailable:"), "got: {err}");
  }
}

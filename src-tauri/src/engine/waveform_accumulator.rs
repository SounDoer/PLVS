//! PCM envelopes for live capture and existing file-analysis checkpoints.

use crate::ipc::types::WaveformBlockBatch;

/// PCM samples per waveform sub-block. ~19 sub-blocks per ~100 ms tick at 48 kHz.
const SUBBLOCK_SAMPLES: usize = 256;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct HistoryWaveform {
  pub min: Vec<f32>,
  pub max: Vec<f32>,
  pub sub_pairs: Vec<f32>,
  pub sub_count: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct VisualWaveform {
  pub min: Vec<f32>,
  pub max: Vec<f32>,
}

/// Retains the established checkpoint layout and end-of-file behavior for offline analysis.
pub(super) struct FileWaveformAccumulator {
  channels: usize,
  history_min: Vec<f32>,
  history_max: Vec<f32>,
  history_sub: SubBlocks,
  visual_min: Vec<f32>,
  visual_max: Vec<f32>,
}

struct SubBlocks {
  pairs: Vec<f32>,
  current: Vec<f32>,
  filled: usize,
}

impl SubBlocks {
  fn new(channels: usize) -> Self {
    let mut current = vec![0.0; channels * 2];
    reset_pairs(&mut current);
    Self {
      pairs: Vec::new(),
      current,
      filled: 0,
    }
  }

  fn push(&mut self, frame: &[f32]) {
    for (pair, sample) in self.current.as_chunks_mut::<2>().0.iter_mut().zip(frame) {
      pair[0] = pair[0].min(*sample);
      pair[1] = pair[1].max(*sample);
    }
    self.filled += 1;
    if self.filled == SUBBLOCK_SAMPLES {
      self.finish_block();
    }
  }

  fn finish_block(&mut self) {
    self.pairs.extend_from_slice(&self.current);
    reset_pairs(&mut self.current);
    self.filled = 0;
  }

  fn reset(&mut self) {
    self.pairs.clear();
    self.filled = 0;
    reset_pairs(&mut self.current);
  }

  fn take(&mut self) -> Vec<f32> {
    if self.filled > 0 {
      self.finish_block();
    }
    let mut pairs = std::mem::take(&mut self.pairs);
    sanitize(&mut pairs);
    pairs
  }
}

impl FileWaveformAccumulator {
  pub(super) fn new(channels: u16) -> Self {
    let channels = channels.max(1) as usize;
    Self {
      channels,
      history_min: vec![f32::INFINITY; channels],
      history_max: vec![f32::NEG_INFINITY; channels],
      history_sub: SubBlocks::new(channels),
      visual_min: vec![f32::INFINITY; channels],
      visual_max: vec![f32::NEG_INFINITY; channels],
    }
  }

  /// Runs on the metering worker after PCM leaves the capture ring.
  pub(super) fn push_interleaved(&mut self, interleaved: &[f32]) {
    for frame in interleaved.chunks_exact(self.channels) {
      for (channel, &sample) in frame.iter().enumerate() {
        self.history_min[channel] = self.history_min[channel].min(sample);
        self.history_max[channel] = self.history_max[channel].max(sample);
        self.visual_min[channel] = self.visual_min[channel].min(sample);
        self.visual_max[channel] = self.visual_max[channel].max(sample);
      }
      self.history_sub.push(frame);
    }
  }

  pub(super) fn take_history(&mut self) -> HistoryWaveform {
    let min = take_extrema(&mut self.history_min, f32::INFINITY);
    let max = take_extrema(&mut self.history_max, f32::NEG_INFINITY);
    let sub_pairs = self.history_sub.take();
    let sub_count = (sub_pairs.len() / (self.channels * 2)) as u32;

    HistoryWaveform {
      min,
      max,
      sub_pairs,
      sub_count,
    }
  }

  pub(super) fn take_visual(&mut self) -> VisualWaveform {
    VisualWaveform {
      min: take_extrema(&mut self.visual_min, f32::INFINITY),
      max: take_extrema(&mut self.visual_max, f32::NEG_INFINITY),
    }
  }

  pub(super) fn reset(&mut self) {
    self.history_min.fill(f32::INFINITY);
    self.history_max.fill(f32::NEG_INFINITY);
    self.history_sub.reset();
    self.visual_min.fill(f32::INFINITY);
    self.visual_max.fill(f32::NEG_INFINITY);
  }
}

/// Anchor each contiguous run to the capture callback clock. Within a run, block positions
/// advance by samples even if a callback or the WebView delivers several blocks together.
pub(super) struct LiveWaveformAccumulator {
  channels: u16,
  sample_ms: f64,
  blocks: SubBlocks,
  queued: Vec<WaveformBlockBatch>,
  origin_ms: f64,
  samples: u64,
  drained_samples: u64,
  arrival_ms: Option<f64>,
}

impl LiveWaveformAccumulator {
  pub(super) fn new(channels: u16, sample_rate: u32) -> Self {
    let channels = channels.max(1);
    Self {
      channels,
      sample_ms: 1000.0 / f64::from(sample_rate.max(1)),
      blocks: SubBlocks::new(usize::from(channels)),
      queued: Vec::new(),
      origin_ms: 0.0,
      samples: 0,
      drained_samples: 0,
      arrival_ms: None,
    }
  }

  pub(super) fn push(&mut self, pcm: &[f32], arrival_ms: f64) {
    let frames = pcm.len() / usize::from(self.channels);
    if frames == 0 {
      return;
    }
    let duration_ms = frames as f64 * self.sample_ms;
    // A callback gap larger than ordinary scheduling jitter begins a new run. Compare adjacent
    // callbacks so small differences between the device and monotonic clocks do not create gaps.
    if self
      .arrival_ms
      .is_none_or(|previous| arrival_ms - previous - duration_ms > 40.0)
    {
      let previous_end = self.origin_ms + self.samples as f64 * self.sample_ms;
      self.queue_completed();
      self.blocks.reset();
      self.origin_ms = if self.arrival_ms.is_some() {
        (arrival_ms - duration_ms).max(previous_end)
      } else {
        arrival_ms - duration_ms
      };
      self.samples = 0;
      self.drained_samples = 0;
    }
    self.arrival_ms = Some(arrival_ms);
    for frame in pcm.chunks_exact(usize::from(self.channels)) {
      self.blocks.push(frame);
    }
    self.samples += frames as u64;
  }

  fn queue_completed(&mut self) {
    if self.blocks.pairs.is_empty() {
      return;
    }
    let mut pairs = std::mem::take(&mut self.blocks.pairs);
    sanitize(&mut pairs);
    self.queued.push(WaveformBlockBatch {
      start_ms: self.origin_ms + self.drained_samples as f64 * self.sample_ms,
      block_ms: SUBBLOCK_SAMPLES as f64 * self.sample_ms,
      channels: self.channels,
      pairs,
    });
    self.drained_samples = self.samples - self.blocks.filled as u64;
  }

  pub(super) fn take_batches(&mut self) -> Vec<WaveformBlockBatch> {
    self.queue_completed();
    std::mem::take(&mut self.queued)
  }

  pub(super) fn reset(&mut self) {
    self.blocks.reset();
    self.queued.clear();
    self.arrival_ms = None;
    self.samples = 0;
    self.drained_samples = 0;
  }
}

fn reset_pairs(pairs: &mut [f32]) {
  for pair in pairs.as_chunks_mut::<2>().0 {
    pair[0] = f32::INFINITY;
    pair[1] = f32::NEG_INFINITY;
  }
}

fn take_extrema(values: &mut [f32], sentinel: f32) -> Vec<f32> {
  let result = values
    .iter()
    .map(|&value| if value.is_finite() { value } else { 0.0 })
    .collect();
  values.fill(sentinel);
  result
}

fn sanitize(values: &mut [f32]) {
  for value in values {
    if !value.is_finite() {
      *value = 0.0;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[cfg(not(debug_assertions))]
  fn measure_one_audio_second(sample_rate: usize, channels: u16, repeats: usize) -> f64 {
    // Ten milliseconds matches the normal order of magnitude of capture deliveries. The
    // accumulator's cost is sample-bound, but retaining chunk boundaries here also prices the
    // periodic drains and partial history sub-blocks that production performs.
    let chunk_frames = sample_rate / 100;
    let channel_count = channels as usize;
    let mut pcm = Vec::with_capacity(chunk_frames * channel_count);
    for frame in 0..chunk_frames {
      for channel in 0..channel_count {
        let phase = ((frame * 17 + channel * 31) & 1023) as f32 / 512.0 - 1.0;
        pcm.push(phase);
      }
    }

    let mut accumulator = FileWaveformAccumulator::new(channels);
    let started = std::time::Instant::now();
    for _ in 0..repeats {
      for chunk in 1..=100 {
        accumulator.push_interleaved(std::hint::black_box(&pcm));
        if chunk % 4 == 0 {
          std::hint::black_box(accumulator.take_visual());
        }
        if chunk % 10 == 0 {
          std::hint::black_box(accumulator.take_history());
        }
      }
    }
    started.elapsed().as_secs_f64() * 1_000.0 / repeats as f64
  }

  #[test]
  fn captures_channel_extrema_without_the_meter_pipeline() {
    let mut accumulator = FileWaveformAccumulator::new(2);
    accumulator.push_interleaved(&[-0.2, 0.7, 0.5, -0.4, 0.1, 0.3]);

    let history = accumulator.take_history();
    assert_eq!(history.min, vec![-0.2, -0.4]);
    assert_eq!(history.max, vec![0.5, 0.7]);
    assert_eq!(history.sub_count, 1);
    assert_eq!(history.sub_pairs, vec![-0.2, 0.5, -0.4, 0.7]);
  }

  #[test]
  fn sub_block_boundary_survives_multiple_pushes() {
    let mut accumulator = FileWaveformAccumulator::new(1);
    accumulator.push_interleaved(&vec![0.25; SUBBLOCK_SAMPLES - 1]);
    accumulator.push_interleaved(&[-0.5, 0.75]);

    let history = accumulator.take_history();
    assert_eq!(history.sub_count, 2);
    assert_eq!(history.sub_pairs, vec![-0.5, 0.25, 0.75, 0.75]);
  }

  #[test]
  fn history_and_visual_windows_reset_independently() {
    let mut accumulator = FileWaveformAccumulator::new(1);
    accumulator.push_interleaved(&[-0.5, 0.25]);
    assert_eq!(accumulator.take_history().min, vec![-0.5]);

    accumulator.push_interleaved(&[0.75]);
    assert_eq!(accumulator.take_history().min, vec![0.75]);
    assert_eq!(
      accumulator.take_visual(),
      VisualWaveform {
        min: vec![-0.5],
        max: vec![0.75],
      }
    );
    assert_eq!(accumulator.take_visual().min, vec![0.0]);
  }

  #[test]
  fn live_drains_only_complete_blocks_and_keeps_sample_positions() {
    let mut accumulator = LiveWaveformAccumulator::new(1, 48_000);
    let sample_ms = 1000.0 / 48_000.0;
    accumulator.push(&[0.125; SUBBLOCK_SAMPLES - 1], 40.0);
    assert!(accumulator.take_batches().is_empty());
    accumulator.push(&[-0.875, 0.75], 42.0);
    let batch = accumulator.take_batches().pop().unwrap();
    assert_eq!(batch.pairs, vec![-0.875, 0.125]);
    assert_eq!(batch.start_ms, 40.0 - 255.0 * sample_ms);
    accumulator.push(&[0.5; SUBBLOCK_SAMPLES - 1], 47.0);
    let next = accumulator.take_batches().pop().unwrap();
    assert_eq!(next.pairs, vec![0.5, 0.75]);
    assert_eq!(next.start_ms, batch.start_ms + batch.block_ms);
  }

  #[test]
  fn live_discontinuity_preserves_completed_blocks_and_discards_partial_pcm() {
    let mut accumulator = LiveWaveformAccumulator::new(1, 48_000);
    accumulator.push(&[-0.5; SUBBLOCK_SAMPLES + 1], 20.0);
    accumulator.push(&[0.5; SUBBLOCK_SAMPLES], 2000.0);
    let batches = accumulator.take_batches();
    assert_eq!(batches.len(), 2);
    assert_eq!(batches[0].pairs, vec![-0.5, -0.5]);
    assert_eq!(batches[1].pairs, vec![0.5, 0.5]);
    assert_eq!(batches[1].start_ms, 2000.0 - batches[1].block_ms);
    accumulator.reset();
    assert!(accumulator.take_batches().is_empty());
  }

  /// Diagnostic only: report the shipping-profile CPU cost without turning machine timing into a
  /// flaky test gate. Run this test by name with a release profile, `--ignored`, and `--nocapture`.
  #[test]
  #[ignore]
  #[cfg(not(debug_assertions))]
  fn measure_waveform_accumulator_cost() {
    for (sample_rate, channels) in [(48_000, 2), (192_000, 2), (192_000, 8)] {
      // Keep the amount of PCM work comparable across scenarios while retaining enough repeated
      // one-second windows to smooth timer noise.
      let samples_per_second = sample_rate * channels as usize;
      let repeats = (20_000_000usize / samples_per_second).max(10);
      let milliseconds = measure_one_audio_second(sample_rate, channels, repeats);
      let nanoseconds_per_sample = milliseconds * 1_000_000.0 / samples_per_second as f64;
      println!(
        "waveform accumulator: {sample_rate} Hz, {channels} ch: {milliseconds:.3} ms/audio-s, \
         {:.4}% of one core, {nanoseconds_per_sample:.2} ns/interleaved-sample ({repeats} rounds)",
        milliseconds / 10.0
      );
    }
  }
}

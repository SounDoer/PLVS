//! ITU-R BS.1770 / EBU R128 style loudness (ported from `loudness-meter.js`).

use super::channel_weights::standard_loudness_weights;
use super::dialogue::DialogueIntegrator;
use super::dialogue_worker::{
  DialogueOutcome, DialogueSession, DialogueWorker, DETECTOR_OVERLOADED,
};
use super::filters::{init_true_peak_filters, KWeightMono, KWeightStereo};
use super::gating::{lufs_from_mean_squares, Programme};
use super::meter::{Meter, PcmContext};
use super::sliding_window::{SlidingWindowMax, M_BLOCKS, S_BLOCKS};
use super::speech::VadEngineKind;

pub struct LoudnessMeter {
  sample_rate: f64,
  kf: KWeightStereo,
  kf_mc: Vec<KWeightMono>,
  bsz: usize,
  ba: [f64; 2],
  bn: usize,
  rn: usize,
  ring: Vec<f64>,
  rh: usize,
  rc: usize,
  programme: Programme,
  last_mean_square: [f64; 2],
  tp_block: f64,
  tp_block_ch: [f64; 2],
  /// Sample-accurate M/S maxima between the 100 ms readings.
  sliding: SlidingWindowMax,
  tp_t: usize,
  tp_p: usize,
  tp_ph: Vec<Vec<f64>>,
  /// Oversampling history per channel. Grows on the first block with more channels; never
  /// resized per sample.
  tp_h: Vec<Vec<f64>>,
  tp_wp: Vec<usize>,
  sample_peaks: Vec<f64>,
  true_peaks: Vec<f64>,
  file_locations: Option<Box<super::max_locations::PeakLocationTracker>>,
  pending_block: Option<LoudnessBlock>,
  /// Detector and dialogue integrator, run inline; lazily built on the first gated push.
  dialogue: Option<DialogueSession>,
  /// Live only: the same work on its own thread (see `dialogue_worker`).
  dialogue_worker: Option<DialogueWorker>,
  async_dialogue: bool,
  speech_kind: VadEngineKind,
  /// Stable machine-readable failure for the current dialogue measurement, reported once by the
  /// UI while programme loudness continues normally.
  dialogue_detection_error: Option<&'static str>,
  /// The latest settled dialogue values; `None` keeps a block's dialogue-off values.
  dialogue_values: Option<(f64, f64, f64, u8)>,
  /// Whether the most recently settled 100ms block was classified as speech.
  speech_now: bool,
}

/// Session statistics a stopped Live meter hands to the next Start of the same Source: Integrated
/// and LRA gating, per-channel peak maxima, and the dialogue worker with its accumulators.
/// Window state (K-weighting, the M/S rings, true-peak history) is not carried, so Momentary and
/// Short-term restart after the gap instead of spanning it.
pub(crate) struct LoudnessSessionCarry {
  programme: Programme,
  sample_peaks: Vec<f64>,
  true_peaks: Vec<f64>,
  dialogue_worker: Option<DialogueWorker>,
  speech_kind: VadEngineKind,
  dialogue_detection_error: Option<&'static str>,
  dialogue_values: Option<(f64, f64, f64, u8)>,
}

impl LoudnessMeter {
  /// Move the session statistics out, leaving this meter as a fresh one would start.
  pub(crate) fn take_session_carry(&mut self) -> LoudnessSessionCarry {
    let fresh = self.programme.fresh();
    LoudnessSessionCarry {
      programme: std::mem::replace(&mut self.programme, fresh),
      sample_peaks: std::mem::replace(&mut self.sample_peaks, vec![0.0; 2]),
      true_peaks: std::mem::replace(&mut self.true_peaks, vec![0.0; 2]),
      dialogue_worker: self.dialogue_worker.take(),
      speech_kind: self.speech_kind,
      dialogue_detection_error: self.dialogue_detection_error.take(),
      dialogue_values: self.dialogue_values.replace(empty_dialogue_values()),
    }
  }

  /// Continue the statistics of a previous Live session on this freshly built meter. Live uses
  /// the asynchronous dialogue path, so the inline detector is never part of a carry.
  pub(crate) fn resume_session(&mut self, carry: LoudnessSessionCarry) {
    self.programme = carry.programme;
    if let Programme::Exact(integrated, _) = &mut self.programme {
      integrated.restart_window();
    }
    self.sample_peaks = carry.sample_peaks;
    self.true_peaks = carry.true_peaks;
    self.dialogue = None;
    self.dialogue_worker = carry.dialogue_worker;
    if let Some(worker) = self.dialogue_worker.as_mut() {
      worker.mark_capture_gap();
    }
    self.speech_kind = carry.speech_kind;
    self.dialogue_detection_error = carry.dialogue_detection_error;
    self.dialogue_values = carry.dialogue_values;
    self.speech_now = false;
  }

  pub fn new(sample_rate: f64) -> Self {
    let sr = sample_rate;
    let bsz = (sr * 0.1).round() as usize;
    let rn = 60;
    let (tp_t, tp_p, tp_ph) = init_true_peak_filters();
    let tp_h = vec![vec![0.0_f64; tp_t]; 2];
    Self {
      sample_rate: sr,
      kf: KWeightStereo::new(sr),
      kf_mc: Vec::new(),
      bsz: bsz.max(1),
      ba: [0.0, 0.0],
      bn: 0,
      rn,
      ring: vec![0.0_f64; rn * 2],
      rh: 0,
      rc: 0,
      programme: Programme::exact(),
      last_mean_square: [0.0, 0.0],
      tp_block: 0.0,
      tp_block_ch: [0.0, 0.0],
      sliding: SlidingWindowMax::new(bsz.max(1)),
      tp_t,
      tp_p,
      tp_ph,
      tp_h,
      tp_wp: vec![0; 2],
      sample_peaks: vec![0.0; 2],
      true_peaks: vec![0.0; 2],
      file_locations: None,
      pending_block: None,
      dialogue: None,
      dialogue_worker: None,
      async_dialogue: false,
      speech_kind: VadEngineKind::default(),
      dialogue_detection_error: None,
      dialogue_values: Some(empty_dialogue_values()),
      speech_now: false,
    }
  }

  /// Runs dialogue detection on its own thread, for Live capture. Results can arrive
  /// a block or two later. File and CLI analysis stay inline.
  pub fn enable_async_dialogue(&mut self) {
    if !self.async_dialogue {
      self.async_dialogue = true;
      self.reset_dialogue();
    }
  }

  /// Takes and returns the most recent [`LoudnessBlock`] produced since the last call.
  pub fn take_block(&mut self) -> Option<LoudnessBlock> {
    self.pending_block.take()
  }

  /// Full meter state reset (UI Clear): K-weighting blocks, gating buffers, true-peak accumulators.
  pub fn reset(&mut self) {
    let sr = self.sample_rate;
    let programme = self.programme.fresh();
    let async_dialogue = self.async_dialogue;
    let file_channels = self
      .file_locations
      .as_ref()
      .map(|locations| locations.channels());
    *self = LoudnessMeter::new(sr);
    if let Some(channels) = file_channels {
      self.enable_file_locations(channels);
    }
    self.programme = programme;
    self.async_dialogue = async_dialogue;
  }

  /// Loudness channel selection preserves both session peak measurements.
  pub(crate) fn reset_for_channel_selection(&mut self) {
    let sample_peaks = std::mem::take(&mut self.sample_peaks);
    let true_peaks = std::mem::take(&mut self.true_peaks);
    self.reset();
    self.true_peaks = true_peaks;
    self.sample_peaks = sample_peaks;
  }

  /// Reset only the dialogue accumulators + speech detector (gating toggle), not main loudness.
  pub fn reset_dialogue(&mut self) {
    self.dialogue = None;
    self.dialogue_worker = None;
    self.dialogue_detection_error = None;
    self.dialogue_values = Some(empty_dialogue_values());
    self.speech_now = false;
  }

  fn tp_sample<const TRACK: bool>(&mut self, x: f64, ch: usize) -> f64 {
    let t = self.tp_t;
    let wp = self.tp_wp[ch];
    self.tp_h[ch][wp] = x;
    self.tp_wp[ch] = if wp + 1 == t { 0 } else { wp + 1 };
    if TRACK {
      if let Some(locations) = self.file_locations.as_mut() {
        locations.sample(ch, x);
      }
    }
    let mut mx = x.abs();
    for p in 1..self.tp_p {
      let ph = &self.tp_ph[p];
      let mut y = 0.0;
      for (tt, coeff) in ph.iter().enumerate().take(t) {
        // A branch, not `%`: the runtime-divisor modulo dominated this loop at 8–16 channels.
        let idx = if tt <= wp { wp - tt } else { wp + t - tt };
        y += coeff * self.tp_h[ch][idx];
      }
      if TRACK {
        if let Some(locations) = self.file_locations.as_mut() {
          locations.interpolated(ch, y, p, self.tp_t, self.tp_p);
        }
      }
      let ay = y.abs();
      if ay > mx {
        mx = ay;
      }
    }
    self.sample_peaks[ch] = self.sample_peaks[ch].max(x.abs());
    self.true_peaks[ch] = self.true_peaks[ch].max(mx);
    mx
  }

  pub(crate) fn sample_peak_max_by_channel(&self, channels: u16) -> Vec<f64> {
    Self::peak_db_by_channel(&self.sample_peaks, channels)
  }

  pub(crate) fn reset_sample_peak_max(&mut self) {
    self.sample_peaks.fill(0.0);
  }

  pub(crate) fn true_peak_max_by_channel(&self, channels: u16) -> Vec<f64> {
    Self::peak_db_by_channel(&self.true_peaks, channels)
  }

  fn peak_db_by_channel(peaks: &[f64], channels: u16) -> Vec<f64> {
    let count = usize::from(channels.max(1));
    peaks
      .iter()
      .copied()
      .chain(std::iter::repeat(0.0))
      .take(count)
      .map(super::peak::linear_peak_to_db)
      .collect()
  }

  pub(crate) fn channel_peaks(&self, channels: u16) -> Vec<super::summary_meter::ChannelPeakMax> {
    let count = usize::from(channels.max(1));
    let mut samples = self.sample_peaks.clone();
    let mut peaks = self.true_peaks.clone();
    samples.resize(count, 0.0);
    peaks.resize(count, 0.0);
    let mut peaks = super::summary_meter::channel_peak_maxima(&samples, &peaks);
    if let Some(locations) = self.file_locations.as_ref() {
      locations.annotate(&mut peaks, self.sample_rate);
    }
    peaks
  }

  pub(crate) fn enable_file_locations(&mut self, channels: u16) {
    self.file_locations = Some(Box::new(super::max_locations::PeakLocationTracker::new(
      channels,
    )));
    self.sliding.enable_locations();
  }

  pub(crate) fn maxima_locations(&self) -> Option<super::max_locations::MaximaLocations> {
    self
      .file_locations
      .as_ref()
      .map(|locations| locations.maxima(self.sample_rate, self.sliding.maximum_locations()))
  }

  fn ensure_true_peak_channels(&mut self, channels: usize) {
    if self.tp_h.len() < channels {
      self.tp_h.resize(channels, vec![0.0_f64; self.tp_t]);
      self.tp_wp.resize(channels, 0);
      self.sample_peaks.resize(channels, 0.0);
      self.true_peaks.resize(channels, 0.0);
    }
  }

  /// Loudness of the window of the last `blocks` blocks. A window is always its full length: before
  /// the meter has seen that much input, the time before it started counts as silence.
  fn window_lufs(&self, blocks: usize) -> f64 {
    let mut a0 = 0.0;
    let mut a1 = 0.0;
    for b in 0..blocks.min(self.rc) {
      let idx = ((self.rh + self.rn - 1 - b) % self.rn) * 2;
      a0 += self.ring[idx];
      a1 += self.ring[idx + 1];
    }
    lufs_from_mean_squares(a0 / blocks as f64, a1 / blocks as f64)
  }

  pub(crate) fn enable_live_statistics(&mut self) {
    self.programme = Programme::Live(None);
  }

  fn programme(&mut self, block: [f64; 2], m: f64, s: f64) -> (f64, f64, u8) {
    self.programme.push(
      block,
      (self.rc >= M_BLOCKS).then_some(m),
      (self.rc >= S_BLOCKS).then_some(s),
    );
    self.programme.read()
  }

  /// Stereo samples interleaved L,R,... Returns `Some` each ~100ms with block loudness.
  pub fn push_interleaved(&mut self, interleaved_lr: &[f32]) -> Option<LoudnessBlock> {
    if self.file_locations.is_some() {
      self.push_interleaved_mode::<true>(interleaved_lr)
    } else {
      self.push_interleaved_mode::<false>(interleaved_lr)
    }
  }

  fn push_interleaved_mode<const TRACK: bool>(
    &mut self,
    interleaved_lr: &[f32],
  ) -> Option<LoudnessBlock> {
    let mut out = None;
    let frames = interleaved_lr.len() / 2;
    for i in 0..frames {
      let xl = interleaved_lr[i * 2] as f64;
      let xr = interleaved_lr[i * 2 + 1] as f64;
      let (kwl, kwr) = self.kf.tick_lr(xl, xr);
      self.ba[0] += kwl * kwl;
      self.ba[1] += kwr * kwr;
      self.sliding.push_mode::<TRACK>(kwl * kwl + kwr * kwr);
      let tp0 = self.tp_sample::<TRACK>(xl, 0);
      let tp1 = self.tp_sample::<TRACK>(xr, 1);
      if tp0 > self.tp_block {
        self.tp_block = tp0;
      }
      if tp1 > self.tp_block {
        self.tp_block = tp1;
      }
      if tp0 > self.tp_block_ch[0] {
        self.tp_block_ch[0] = tp0;
      }
      if tp1 > self.tp_block_ch[1] {
        self.tp_block_ch[1] = tp1;
      }
      if TRACK {
        if let Some(locations) = self.file_locations.as_mut() {
          locations.end_frame();
        }
      }
      self.bn += 1;
      if self.bn >= self.bsz {
        let m0 = self.ba[0] / self.bn as f64;
        let m1 = self.ba[1] / self.bn as f64;
        self.last_mean_square = [m0, m1];
        let idx = self.rh * 2;
        self.ring[idx] = m0;
        self.ring[idx + 1] = m1;
        self.rh = (self.rh + 1) % self.rn;
        self.rc = (self.rc + 1).min(self.rn);
        let momentary = self.window_lufs(M_BLOCKS);
        let short_term = self.window_lufs(S_BLOCKS);
        let (integrated, lra, precision_limited) = self.programme([m0, m1], momentary, short_term);
        let tp_now = if self.tp_block > 0.0 {
          20.0 * self.tp_block.log10()
        } else {
          f64::NEG_INFINITY
        };
        let tp_now_l = if self.tp_block_ch[0] > 0.0 {
          20.0 * self.tp_block_ch[0].log10()
        } else {
          f64::NEG_INFINITY
        };
        let tp_now_r = if self.tp_block_ch[1] > 0.0 {
          20.0 * self.tp_block_ch[1].log10()
        } else {
          f64::NEG_INFINITY
        };
        let (momentary_max, short_term_max) = self.sliding.take_block_max();
        out = Some(LoudnessBlock {
          momentary,
          short_term,
          momentary_max,
          short_term_max,
          integrated,
          lra,
          precision_limited,
          true_peak: tp_now,
          true_peak_l: tp_now_l,
          true_peak_r: tp_now_r,
          dialogue_integrated: LoudnessBlock::DIALOGUE_OFF.0,
          dialogue_lra: LoudnessBlock::DIALOGUE_OFF.1,
          dialogue_percent: LoudnessBlock::DIALOGUE_OFF.2,
        });
        self.ba = [0.0, 0.0];
        self.bn = 0;
        self.tp_block = 0.0;
        self.tp_block_ch = [0.0, 0.0];
      }
    }
    out
  }

  pub fn push_interleaved_weighted(
    &mut self,
    interleaved: &[f32],
    channels: u16,
    weights: &[f64],
  ) -> Option<LoudnessBlock> {
    if self.file_locations.is_some() {
      self.push_interleaved_weighted_mode::<true>(interleaved, channels, weights)
    } else {
      self.push_interleaved_weighted_mode::<false>(interleaved, channels, weights)
    }
  }

  fn push_interleaved_weighted_mode<const TRACK: bool>(
    &mut self,
    interleaved: &[f32],
    channels: u16,
    weights: &[f64],
  ) -> Option<LoudnessBlock> {
    let ch = channels.max(1) as usize;
    if weights.len() != ch {
      return self.push_interleaved_multichannel(interleaved, channels);
    }
    if self.kf_mc.len() != ch {
      self.kf_mc = (0..ch)
        .map(|_| KWeightMono::new(self.sample_rate))
        .collect();
    }
    self.ensure_true_peak_channels(ch);
    let mut out = None;
    let frames = interleaved.len() / ch;
    for i in 0..frames {
      let base = i * ch;
      let mut sum_ms = 0.0_f64;
      for (ci, weight) in weights.iter().copied().enumerate() {
        if weight == 0.0 {
          continue;
        }
        let x = interleaved[base + ci] as f64;
        let kw = self.kf_mc[ci].tick(x);
        sum_ms += weight * kw * kw;
      }
      self.ba[0] += sum_ms;
      self.ba[1] += 0.0;
      self.sliding.push_mode::<TRACK>(sum_ms);

      // Weights affect loudness only. Always meter peaks on the original samples.
      for ci in 0..ch {
        let tp = self.tp_sample::<TRACK>(interleaved[base + ci] as f64, ci);
        if tp > self.tp_block {
          self.tp_block = tp;
        }
        if ci < 2 && tp > self.tp_block_ch[ci] {
          self.tp_block_ch[ci] = tp;
        }
      }
      if TRACK {
        if let Some(locations) = self.file_locations.as_mut() {
          locations.end_frame();
        }
      }
      self.bn += 1;
      if self.bn >= self.bsz {
        let m0 = self.ba[0] / self.bn as f64;
        let m1 = 0.0_f64;
        self.last_mean_square = [m0, m1];
        let idx = self.rh * 2;
        self.ring[idx] = m0;
        self.ring[idx + 1] = m1;
        self.rh = (self.rh + 1) % self.rn;
        self.rc = (self.rc + 1).min(self.rn);
        let momentary = self.window_lufs(M_BLOCKS);
        let short_term = self.window_lufs(S_BLOCKS);
        let (integrated, lra, precision_limited) = self.programme([m0, m1], momentary, short_term);
        let tp_now = if self.tp_block > 0.0 {
          20.0 * self.tp_block.log10()
        } else {
          f64::NEG_INFINITY
        };
        let tp_now_l = if self.tp_block_ch[0] > 0.0 {
          20.0 * self.tp_block_ch[0].log10()
        } else {
          f64::NEG_INFINITY
        };
        let tp_now_r = if self.tp_block_ch[1] > 0.0 {
          20.0 * self.tp_block_ch[1].log10()
        } else {
          f64::NEG_INFINITY
        };
        let (momentary_max, short_term_max) = self.sliding.take_block_max();
        out = Some(LoudnessBlock {
          momentary,
          short_term,
          momentary_max,
          short_term_max,
          integrated,
          lra,
          precision_limited,
          true_peak: tp_now,
          true_peak_l: tp_now_l,
          // Mirror mono only in the legacy L/R display fields.
          true_peak_r: if ch == 1 { tp_now_l } else { tp_now_r },
          dialogue_integrated: LoudnessBlock::DIALOGUE_OFF.0,
          dialogue_lra: LoudnessBlock::DIALOGUE_OFF.1,
          dialogue_percent: LoudnessBlock::DIALOGUE_OFF.2,
        });
        self.ba = [0.0, 0.0];
        self.bn = 0;
        self.tp_block = 0.0;
        self.tp_block_ch = [0.0, 0.0];
      }
    }
    out
  }

  /// Multichannel intake without a user selection. Counts with a standard layout
  /// (`channel_weights`) are summed with BS.1770-5 weights, including a single M channel for mono.
  /// An unknown count measures the loudness of Ch1/Ch2 through the weighted path (so True
  /// Peak still sees every channel) and is reported as an unknown layout by `loudness_layout_meta`.
  pub fn push_interleaved_multichannel(
    &mut self,
    interleaved: &[f32],
    channels: u16,
  ) -> Option<LoudnessBlock> {
    let ch = channels.max(1);
    if ch == 2 {
      return self.push_interleaved(interleaved);
    }

    if let Some(weights) = standard_loudness_weights(ch) {
      return self.push_interleaved_weighted(interleaved, ch, weights);
    }

    // Unrecognized layout: Ch1/Ch2 loudness only. Built per call on the DSP consumer thread, like
    // the stereo copy this replaces.
    let mut ch1_ch2 = vec![0.0_f64; ch as usize];
    ch1_ch2[0] = 1.0;
    ch1_ch2[1] = 1.0;
    self.push_interleaved_weighted(interleaved, ch, &ch1_ch2)
  }
}

#[derive(Clone, Debug)]
pub struct LoudnessBlock {
  pub momentary: f64,
  pub short_term: f64,
  /// Largest M over the 400 ms windows ending at every frame of this block (sample-accurate,
  /// unlike `momentary`, which is only the window ending on the block boundary); `-inf` for
  /// silence.
  pub momentary_max: f64,
  /// As `momentary_max`, for the 3 s window.
  pub short_term_max: f64,
  pub integrated: f64,
  pub precision_limited: u8,
  pub lra: f64,
  pub true_peak: f64,
  pub true_peak_l: f64,
  pub true_peak_r: f64,
  /// Dialogue Loudness (LUFS); non-finite until detector evidence exists.
  pub dialogue_integrated: f64,
  /// PLVS Dialogue Range (LU); non-finite until one complete masked observation exists.
  pub dialogue_lra: f64,
  /// Percentage of valid measurement time classified as dialogue; non-finite before evidence.
  pub dialogue_percent: f64,
}

impl LoudnessBlock {
  pub(crate) fn clear_dialogue(&mut self) {
    (
      self.dialogue_integrated,
      self.dialogue_lra,
      self.dialogue_percent,
    ) = Self::DIALOGUE_OFF;
    self.precision_limited &= !super::bounded_loudness::DIALOGUE;
  }

  /// Default dialogue fields for blocks produced with gating off.
  const DIALOGUE_OFF: (f64, f64, f64) = (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
}

/// Dialogue values of a measurement that has not settled a block yet.
fn empty_dialogue_values() -> (f64, f64, f64, u8) {
  let empty = DialogueIntegrator::new();
  (empty.integrated(), empty.lra(), empty.percent(), 0)
}

impl Meter for LoudnessMeter {
  fn push_pcm(&mut self, ctx: &PcmContext<'_>) {
    if ctx.dialogue_gating {
      if ctx.dialogue_vad_engine != self.speech_kind {
        self.reset_dialogue();
        self.speech_kind = ctx.dialogue_vad_engine;
      }
      if self.dialogue_detection_error.is_none() {
        self.start_dialogue(ctx);
      }
    }

    // Never let callback/decode packet boundaries define dialogue blocks. Split every intake at
    // the meter's exact 100 ms boundary, feed the matching slice to the detector, and settle the
    // decision before advancing to the next block. This also keeps accumulation correct if one
    // intake happens to contain several blocks; `pending_block` remains the latest UI snapshot.
    let channels = ctx.channels.max(1) as usize;
    let frames = ctx.interleaved.len() / channels;
    let mut frame_offset = 0_usize;
    while frame_offset < frames {
      let frames_to_boundary = self.bsz - self.bn;
      let segment_frames = frames_to_boundary.min(frames - frame_offset);
      let sample_start = frame_offset * channels;
      let sample_end = (frame_offset + segment_frames) * channels;
      let segment = &ctx.interleaved[sample_start..sample_end];

      if ctx.dialogue_gating {
        if let Some(worker) = self.dialogue_worker.as_mut() {
          worker.push_interleaved(segment);
        } else if let Some(session) = self.dialogue.as_mut() {
          session.push_interleaved(segment, ctx.channels);
        }
      }

      let block =
        self.push_loudness_segment(segment, ctx.channels, ctx.loudness_weights.as_deref());
      if let Some(block) = block {
        self.settle_dialogue_block(block, ctx.dialogue_gating, ctx.channels);
      }
      frame_offset += segment_frames;
    }
  }

  fn reset(&mut self) {
    let sr = self.sample_rate;
    let file_channels = self
      .file_locations
      .as_ref()
      .map(|locations| locations.channels());
    *self = LoudnessMeter::new(sr);
    if let Some(channels) = file_channels {
      self.enable_file_locations(channels);
    }
  }
}

impl LoudnessMeter {
  fn push_loudness_segment(
    &mut self,
    interleaved: &[f32],
    channels: u16,
    weights: Option<&[f64]>,
  ) -> Option<LoudnessBlock> {
    if let Some(weights) = weights {
      self.push_interleaved_weighted(interleaved, channels, weights)
    } else {
      self.push_interleaved_multichannel(interleaved, channels)
    }
  }

  fn start_dialogue(&mut self, ctx: &PcmContext<'_>) {
    if self.async_dialogue {
      if self.dialogue_worker.is_none() {
        self.dialogue_worker = DialogueWorker::spawn(
          self.sample_rate,
          self.speech_kind,
          ctx.channels,
          ctx.dialogue_channel_roles.map(<[String]>::to_vec),
          matches!(self.programme, Programme::Live(_)),
        );
        if self.dialogue_worker.is_none() {
          self.fail_dialogue("initializationFailed");
        }
      }
    } else if self.dialogue.is_none() {
      let session = DialogueSession::new(
        self.sample_rate,
        self.speech_kind,
        ctx.channels,
        ctx.dialogue_channel_roles,
      );
      if let Some(error) = session.error() {
        self.fail_dialogue(error);
      }
      self.dialogue = Some(session);
    }
  }

  fn fail_dialogue(&mut self, error: &'static str) {
    self.dialogue_detection_error = Some(error);
    self.dialogue_values = None;
    self.speech_now = false;
  }

  fn settle_dialogue_block(
    &mut self,
    mut block: LoudnessBlock,
    dialogue_gating: bool,
    channels: u16,
  ) {
    if !dialogue_gating {
      self.speech_now = false;
      self.pending_block = Some(block);
      return;
    }
    let ms = self.last_mean_square;
    let mut outcomes = Vec::new();
    if let Some(worker) = self.dialogue_worker.as_mut() {
      if worker.submit_block(channels, ms) {
        outcomes = worker.drain();
      } else {
        // Never skip a block: a gap would silently change every dialogue value.
        self.dialogue_worker = None;
        self.fail_dialogue(DETECTOR_OVERLOADED);
      }
    } else if let Some(session) = self.dialogue.as_mut() {
      outcomes.push(session.settle_block(ms));
    }
    for outcome in outcomes {
      self.apply_dialogue_outcome(outcome);
    }
    if self.dialogue_detection_error.is_none() {
      if let Some((integrated, lra, percent, precision)) = self.dialogue_values {
        block.precision_limited |= precision;
        block.dialogue_integrated = integrated;
        block.dialogue_lra = lra;
        block.dialogue_percent = percent;
      }
    }
    self.pending_block = Some(block);
  }

  fn apply_dialogue_outcome(&mut self, outcome: DialogueOutcome) {
    if self.dialogue_detection_error.is_some() {
      return;
    }
    if let Some(error) = outcome.error {
      self.fail_dialogue(error);
      return;
    }
    self.dialogue_values = outcome.values;
    self.speech_now = outcome.speech_now;
  }

  /// `(max M, max S)` over the windows that ended in the block still being filled, for a stream
  /// that ends before that block completes.
  pub fn partial_block_max(&self) -> (f64, f64) {
    self.sliding.peek_block_max()
  }

  /// On a hold reset, only new samples can contribute to the next block's overall maximum.
  /// The per-channel block readings still describe the entire block.
  pub(crate) fn reset_true_peak_max(&mut self) {
    self.tp_block = 0.0;
    self.true_peaks.fill(0.0);
  }

  /// The session's highest True Peak, including all samples in the current partial block.
  pub(crate) fn true_peak_max(&self) -> f64 {
    super::peak::linear_peak_to_db(self.true_peaks.iter().copied().fold(0.0, f64::max))
  }

  /// Waits for the dialogue worker to settle every block handed to it. Tests only.
  #[cfg(test)]
  fn wait_for_dialogue_for_test(&mut self) {
    let outcomes = self
      .dialogue_worker
      .as_mut()
      .map(DialogueWorker::wait_for_outstanding)
      .unwrap_or_default();
    for outcome in outcomes {
      self.apply_dialogue_outcome(outcome);
    }
  }

  pub fn speech_now(&self) -> bool {
    self.speech_now
  }

  pub fn dialogue_detection_error(&self) -> Option<&'static str> {
    self.dialogue_detection_error
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::dsp::channel_layouts::role_weight;
  use crate::dsp::channel_sel::SpectrumChannelSel;

  /// Diagnostic (run with `--ignored --nocapture`): measure integrated/LRA of the bit-perfect
  /// reference PCM in `dialogue-test-audio/*.f32` (48k stereo f32le), bypassing the capture path.
  /// Compares the meter math directly against ffmpeg's EBU R128 values.
  #[test]
  #[ignore]
  fn measure_reference_files() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../dialogue-test-audio/");
    for name in ["speech_pure", "noise_pure", "mix_5050", "mix_2080"] {
      let path = format!("{dir}{name}.f32");
      let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) => {
          println!("{name}: SKIP ({e})");
          continue;
        }
      };
      let samples: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
      let mut m = LoudnessMeter::new(48_000.0);
      let mut last = None;
      for chunk in samples.chunks(9600) {
        if let Some(b) = m.push_interleaved(chunk) {
          last = Some(b);
        }
      }
      let b = last.expect("at least one block");
      println!(
        "{name}: integrated={:.2} LUFS, lra={:.2} LU",
        b.integrated, b.lra
      );
    }
  }

  fn dialogue_ctx<'a>(interleaved: &'a [f32], channels: u16) -> PcmContext<'a> {
    PcmContext {
      interleaved,
      channels,
      now_sec: 0.0,
      loudness_weights: None,
      dialogue_channel_roles: None,
      vectorscope_pair: (0, 1),
      spectrum_channel: SpectrumChannelSel::default(),
      spectrum_view: crate::dsp::SpectrumView::default(),
      dialogue_gating: true,
      dialogue_vad_engine: VadEngineKind::default(),
    }
  }

  #[test]
  fn mono_counts_one_channel_and_keeps_unweighted_peaks() {
    // BS.1770-5 Annex 1 calibrates a full-scale 997 Hz sine on one front channel
    // at -3.01 LKFS. Allow 0.02 LU for filter startup and finite windows.
    let pcm: Vec<_> = (0..3 * 48_000)
      .map(|n| (0.5 * (std::f64::consts::TAU * 997.0 * f64::from(n) / 48_000.0).sin()) as f32)
      .collect();
    for weights in [None, Some(vec![1.0]), Some(vec![0.0])] {
      let excluded = weights.as_deref() == Some(&[0.0][..]);
      let mut meter = LoudnessMeter::new(48_000.0);
      meter.enable_live_statistics();
      let mut ctx = dialogue_ctx(&pcm, 1);
      ctx.dialogue_gating = false;
      ctx.loudness_weights = weights;
      meter.push_pcm(&ctx);
      let block = meter.take_block().unwrap();
      for level in [block.integrated, block.momentary, block.short_term] {
        if excluded {
          assert_eq!(level, f64::NEG_INFINITY);
        } else {
          assert!((level + 9.03).abs() < 0.02, "mono loudness {level}");
        }
      }
      assert_eq!(
        meter.sample_peak_max_by_channel(1),
        vec![20.0 * 0.5_f64.log10()]
      );
      assert!((block.true_peak + 6.02).abs() < 0.1);
      assert_eq!(block.true_peak, block.true_peak_l);
      assert_eq!(block.true_peak, block.true_peak_r);
    }
  }

  #[test]
  fn detector_initialization_failure_is_explicit_and_clears_with_dialogue_state() {
    let pcm = vec![0.0_f32; 4_800];
    let roles = ["LFE".to_string()];
    let mut ctx = dialogue_ctx(&pcm, 1);
    ctx.dialogue_channel_roles = Some(&roles);
    let mut meter = LoudnessMeter::new(48_000.0);

    meter.push_pcm(&ctx);

    assert_eq!(
      meter.dialogue_detection_error(),
      Some("initializationFailed")
    );
    assert!(!meter.speech_now());
    meter.reset_dialogue();
    assert_eq!(meter.dialogue_detection_error(), None);
  }

  /// Pushes a second of a fs/4 sine at the given phase and amplitude, and reports the loudest
  /// true peak any block saw -- overall and for the right channel -- alongside the sample peak
  /// that went in.
  fn true_peak_of_quarter_rate_sine(
    phase: f64,
    amplitude: f64,
    right_scale: f64,
  ) -> (f64, f64, f64) {
    let sr = 48_000.0_f64;
    let mut meter = LoudnessMeter::new(sr);
    let mut worst = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut sample_peak = 0.0_f64;
    let mut buf = Vec::with_capacity(9600);
    for n in 0..(sr as usize) {
      let x = amplitude * (std::f64::consts::PI * n as f64 / 2.0 + phase).sin();
      sample_peak = sample_peak.max(x.abs());
      buf.push(x as f32);
      buf.push((x * right_scale) as f32);
      if buf.len() >= 9600 {
        if let Some(block) = meter.push_interleaved(&buf) {
          worst = (worst.0.max(block.true_peak), worst.1.max(block.true_peak_r));
        }
        buf.clear();
      }
    }
    (20.0 * sample_peak.log10(), worst.0, worst.1)
  }

  /// A sine at a quarter of the sample rate, offset by an eighth of a cycle, lands every sample on
  /// +/-1/sqrt(2) while the waveform between them reaches full scale. It is the signal true-peak
  /// metering exists for: a sample-peak meter reads -3 dBFS and a recorder downstream still clips.
  ///
  /// Nothing covered this. The only assertions on true peak were a CLI `None` case and a JSON
  /// passthrough of a hardcoded number, so the BS.1770 oversampling filter -- the part that can
  /// actually be wrong -- was measured by no test at all, on a value the Level Meter displays.
  #[test]
  fn true_peak_catches_the_peak_between_two_samples() {
    let (sample_peak_db, true_peak_db, _) =
      true_peak_of_quarter_rate_sine(std::f64::consts::FRAC_PI_4, 1.0, 1.0);

    assert!(
      (sample_peak_db - -3.0103).abs() < 0.01,
      "the fixture must hide its peak between samples, got {sample_peak_db} dBFS"
    );
    // The continuous waveform reaches full scale; a 4x oversampling filter recovers it to within a
    // fraction of a dB. The bound is loose enough for the filter and far tighter than the 3 dB the
    // sample peak misses by.
    assert!(
      (true_peak_db - 0.0).abs() < 0.25,
      "true peak should recover full scale, got {true_peak_db} dBTP"
    );
    assert!(
      true_peak_db - sample_peak_db > 2.5,
      "true peak {true_peak_db} must sit well above sample peak {sample_peak_db}"
    );
  }

  /// The control for the case above: the same sine aligned so that its peaks land *on* samples.
  /// True peak and sample peak now agree, which is what separates a working oversampler from one
  /// that simply adds gain to everything.
  #[test]
  fn resetting_true_peak_hold_mid_block_excludes_earlier_samples() {
    let mut meter = LoudnessMeter::new(48_000.0);
    let mut before_reset = vec![0.0; 4800];
    before_reset[0] = 0.75;
    assert!(meter.push_interleaved(&before_reset).is_none());
    assert!(meter.true_peak_max() > -3.0);

    assert!(meter.true_peak_max_by_channel(2)[0] > -3.0);
    meter.reset_true_peak_max();
    assert_eq!(
      meter.true_peak_max_by_channel(2),
      vec![f64::NEG_INFINITY; 2]
    );
    let block = meter
      .push_interleaved(&vec![0.0; 4800])
      .expect("completed 100 ms block");

    assert_eq!(block.true_peak, f64::NEG_INFINITY);
    assert!(block.true_peak_l > -3.0);
    assert_eq!(
      meter.true_peak_max_by_channel(2),
      vec![f64::NEG_INFINITY; 2]
    );
  }

  #[test]
  fn changing_loudness_selection_preserves_channel_true_peak_holds() {
    let mut meter = LoudnessMeter::new(48_000.0);
    meter.push_interleaved(&[0.75, 0.25]);
    let peaks = meter.true_peak_max_by_channel(2);
    assert!(peaks[0] > -3.0);
    assert!(peaks[1] < -10.0);
    meter.reset_for_channel_selection();
    assert_eq!(meter.true_peak_max_by_channel(2), peaks);
    meter.reset_true_peak_max();
    assert_eq!(
      meter.true_peak_max_by_channel(2),
      vec![f64::NEG_INFINITY; 2]
    );
  }

  #[test]
  fn true_peak_matches_sample_peak_when_the_peak_lands_on_a_sample() {
    let (sample_peak_db, true_peak_db, _) = true_peak_of_quarter_rate_sine(0.0, 1.0, 1.0);

    assert!(
      (sample_peak_db - 0.0).abs() < 0.01,
      "aligned fixture should hit full scale, got {sample_peak_db} dBFS"
    );
    assert!(
      (true_peak_db - sample_peak_db).abs() < 0.25,
      "true peak {true_peak_db} should agree with sample peak {sample_peak_db}"
    );
  }

  /// The Level Meter shows a per-channel true peak, so a quieter right channel has to read quieter
  /// rather than inheriting the loudest channel's value.
  #[test]
  fn true_peak_is_reported_per_channel() {
    let (_, overall_db, right_db) =
      true_peak_of_quarter_rate_sine(std::f64::consts::FRAC_PI_4, 1.0, 0.5);
    assert!(
      (overall_db - 0.0).abs() < 0.25,
      "the louder channel still sets the overall reading, got {overall_db} dBTP"
    );
    assert!(
      (right_db - -6.02).abs() < 0.25,
      "a half-amplitude right channel should read about -6 dBTP, got {right_db}"
    );
  }

  /// BS.1770 True Peak is the maximum over every channel. An inter-sample peak on channel 8 alone
  /// must reach the overall reading while the Ch1/Ch2 readouts stay silent.
  #[test]
  fn true_peak_covers_every_channel_while_left_right_stay_ch1_ch2() {
    let sr = 48_000.0_f64;
    let channels = 8_usize;
    let mut meter = LoudnessMeter::new(sr);
    let mut overall = f64::NEG_INFINITY;
    let mut left = f64::NEG_INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut buf = Vec::with_capacity(4_800 * channels);
    for n in 0..(sr as usize) {
      let x = (std::f64::consts::PI * n as f64 / 2.0 + std::f64::consts::FRAC_PI_4).sin();
      for ch in 0..channels {
        buf.push(if ch == 7 { x as f32 } else { 0.0 });
      }
      if buf.len() >= 4_800 * channels {
        if let Some(block) = meter.push_interleaved_multichannel(&buf, channels as u16) {
          overall = overall.max(block.true_peak);
          left = left.max(block.true_peak_l);
          right = right.max(block.true_peak_r);
        }
        buf.clear();
      }
    }
    assert!(
      overall.abs() < 0.25,
      "channel 8 peak should reach 0 dBTP, got {overall}"
    );
    assert!(!left.is_finite(), "Ch1 is silent, got {left}");
    assert!(!right.is_finite(), "Ch2 is silent, got {right}");
  }

  /// Unrecognized layouts measure Ch1/Ch2 loudness, but True Peak still covers every channel.
  #[test]
  fn true_peak_covers_every_channel_of_an_unknown_layout() {
    let sr = 48_000.0_f64;
    let channels = 10_usize;
    let mut meter = LoudnessMeter::new(sr);
    let mut overall = f64::NEG_INFINITY;
    let mut buf = Vec::with_capacity(4_800 * channels);
    for n in 0..(sr as usize) {
      let x = (std::f64::consts::PI * n as f64 / 2.0 + std::f64::consts::FRAC_PI_4).sin();
      for ch in 0..channels {
        buf.push(if ch == 9 { x as f32 } else { 0.0 });
      }
      if buf.len() >= 4_800 * channels {
        if let Some(block) = meter.push_interleaved_multichannel(&buf, channels as u16) {
          overall = overall.max(block.true_peak);
        }
        buf.clear();
      }
    }
    assert!(
      overall.abs() < 0.25,
      "channel 10 peak should reach 0 dBTP, got {overall}"
    );
  }

  #[test]
  fn live_and_file_use_distinct_session_storage_through_clear() {
    let mut live = LoudnessMeter::new(48000.0);
    live.enable_live_statistics();
    let mut file = LoudnessMeter::new(48000.0);
    for j in 0..100 {
      let pcm: Vec<_> = (0..4800)
        .flat_map(|k| {
          let x = (k as f32 * 0.12).sin() * (j % 17 + 1) as f32 / 20.0;
          [x, x]
        })
        .collect();
      let a = live.push_interleaved(&pcm).unwrap();
      let b = file.push_interleaved(&pcm).unwrap();
      assert_eq!((a.precision_limited, b.precision_limited), (0, 0));
      assert!(a.integrated == b.integrated || (a.integrated - b.integrated).abs() < 0.01);
      assert!((a.lra - b.lra).abs() < 0.01);
    }
    assert!(matches!(live.programme, super::Programme::Live(Some(_))));
    assert!(matches!(file.programme, super::Programme::Exact(..)));
    live.reset();
    assert!(matches!(live.programme, super::Programme::Live(None)));
    assert!(!live
      .push_interleaved(&vec![0.0; 9600])
      .unwrap()
      .integrated
      .is_finite());
  }

  /// Integrated loudness of a steady 1 kHz sine, `amp` in the left channel and optionally the
  /// same in the right.
  fn integrated_of_1k_sine(amp: f64, stereo: bool) -> f64 {
    let sr = 48_000.0_f64;
    let mut meter = LoudnessMeter::new(sr);
    let mut last = f64::NEG_INFINITY;
    let mut buf = Vec::with_capacity(9600);
    for n in 0..(sr as usize * 4) {
      let x = (amp * (2.0 * std::f64::consts::PI * 1000.0 * n as f64 / sr).sin()) as f32;
      buf.push(x);
      buf.push(if stereo { x } else { 0.0 });
      if buf.len() >= 9600 {
        if let Some(block) = meter.push_interleaved(&buf) {
          last = block.integrated;
        }
        buf.clear();
      }
    }
    last
  }

  /// The loudness numbers had no assertion anywhere. `measure_reference_files` looks like coverage
  /// and is not: it skips silently when the audio is absent, and when the audio is present it only
  /// prints. So this pins the three things BS.1770 fixes exactly, which between them exercise the
  /// K-weighting, the channel sum, and the -0.691 offset.
  #[test]
  fn integrated_loudness_matches_bs1770_for_a_known_tone() {
    let stereo_minus20 = integrated_of_1k_sine(0.1, true);
    let stereo_minus14 = integrated_of_1k_sine(0.2, true);
    let left_only_minus20 = integrated_of_1k_sine(0.1, false);

    // LKFS = -0.691 + 10 log10(sum of K-weighted channel mean squares). Two channels of a 0.1
    // amplitude sine give 2 * 0.005 * |H(1k)|^2, so the reading pins the K-weight gain at 1 kHz to
    // +0.698 dB -- which is what makes a -20 dBFS tone read -20 LUFS, the offset and the shelf
    // very nearly cancelling.
    assert!(
      (stereo_minus20 - -19.9933).abs() < 0.01,
      "a -20 dBFS stereo 1 kHz sine should read about -19.99 LUFS, got {stereo_minus20}"
    );
    // Doubling amplitude is exactly 20 log10 2, with no filter or gate detail involved.
    assert!(
      ((stereo_minus14 - stereo_minus20) - 6.0206).abs() < 0.001,
      "doubling amplitude should add 6.02 LU, got {}",
      stereo_minus14 - stereo_minus20
    );
    // Summing an identical channel is exactly 10 log10 2: the channels sum in power, not amplitude.
    assert!(
      ((stereo_minus20 - left_only_minus20) - 3.0103).abs() < 0.001,
      "a second identical channel should add 3.01 LU, got {}",
      stereo_minus20 - left_only_minus20
    );
  }

  // End-to-end wiring smoke test: with gating on, a non-speech tone flows through
  // downmix→resample→Silero→vote→dialogue integrator without panicking and is not counted
  // as dialogue (a pure tone is not speech). The speech-positive path is verified manually.
  #[test]
  fn gated_push_pcm_runs_and_tone_is_not_dialogue() {
    let sr = 48_000.0;
    let frames = 4_800usize; // one 100ms block
    let stereo: Vec<f32> = (0..frames)
      .flat_map(|i| {
        let s = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr).sin() as f32 * 0.5;
        [s, s]
      })
      .collect();

    let mut m = LoudnessMeter::new(sr);
    m.push_pcm(&dialogue_ctx(&stereo, 2));
    let block = m.take_block().expect("a 100ms block should close");

    assert!(
      block.momentary.is_finite(),
      "tone should yield finite momentary"
    );
    assert_eq!(
      block.dialogue_percent, 0.0,
      "a pure tone must not register as dialogue"
    );
    assert!(
      !block.dialogue_integrated.is_finite(),
      "no speech blocks → dialogue integrated stays -inf, got {}",
      block.dialogue_integrated
    );
  }

  #[test]
  fn one_large_intake_settles_every_dialogue_block() {
    let sr = 48_000.0;
    let frames = 4_800usize * 3;
    let stereo: Vec<f32> = (0..frames)
      .flat_map(|i| {
        let sample = (2.0 * std::f64::consts::PI * 1_000.0 * i as f64 / sr).sin() as f32 * 0.5;
        [sample, sample]
      })
      .collect();
    let mut meter = LoudnessMeter::new(sr);

    meter.push_pcm(&dialogue_ctx(&stereo, 2));

    assert_eq!(meter.dialogue.as_ref().unwrap().valid_blocks_for_test(), 3);
    assert!(meter.take_block().is_some());
  }

  #[test]
  fn arbitrary_packet_boundaries_do_not_move_dialogue_blocks() {
    let sr = 48_000.0;
    let frames = 4_800usize * 3;
    let stereo: Vec<f32> = (0..frames)
      .flat_map(|i| {
        let sample = (2.0 * std::f64::consts::PI * 1_000.0 * i as f64 / sr).sin() as f32 * 0.5;
        [sample, sample]
      })
      .collect();
    let mut whole = LoudnessMeter::new(sr);
    let mut fragmented = LoudnessMeter::new(sr);

    whole.push_pcm(&dialogue_ctx(&stereo, 2));
    for packet in stereo.chunks(1_738) {
      fragmented.push_pcm(&dialogue_ctx(packet, 2));
    }

    let whole_block = whole.take_block().expect("whole-input block");
    let fragmented_block = fragmented.take_block().expect("fragmented-input block");
    assert_eq!(whole.dialogue.as_ref().unwrap().valid_blocks_for_test(), 3);
    assert_eq!(
      fragmented
        .dialogue
        .as_ref()
        .unwrap()
        .valid_blocks_for_test(),
      3
    );
    assert_eq!(whole_block.integrated, fragmented_block.integrated);
    assert_eq!(
      whole_block.dialogue_percent,
      fragmented_block.dialogue_percent
    );
  }

  /// Six channels: a voiced, syllable-modulated harmonic source in the centre (index 2) with
  /// pauses, quieter noise in the others, and a tone in the LFE.
  fn voice_like_5_1(seconds: f64) -> Vec<f32> {
    let sr = 48_000.0;
    let frames = (sr * seconds) as usize;
    let mut seed = 0x2468_ace1_u32;
    let mut noise = move || {
      seed ^= seed << 13;
      seed ^= seed >> 17;
      seed ^= seed << 5;
      seed as f32 / u32::MAX as f32 - 0.5
    };
    let mut phase = 0.0_f64;
    (0..frames)
      .flat_map(|i| {
        let t = i as f64 / sr;
        let pitch = 120.0 + 25.0 * (2.0 * std::f64::consts::PI * 0.7 * t).sin();
        phase += 2.0 * std::f64::consts::PI * pitch / sr;
        let syllables = (0.5 - 0.5 * (2.0 * std::f64::consts::PI * 4.0 * t).cos()).powi(2);
        let talking = if (t % 2.0) < 1.4 { 1.0 } else { 0.0 };
        let voice: f64 = (1..=20)
          .map(|h| {
            let f = pitch * h as f64;
            let formants = (-((f - 700.0) / 300.0).powi(2)).exp()
              + 0.6 * (-((f - 1_200.0) / 400.0).powi(2)).exp()
              + 0.3 * (-((f - 2_600.0) / 500.0).powi(2)).exp();
            formants * (phase * h as f64).sin() / h as f64
          })
          .sum();
        let centre = (voice * syllables * talking * 0.5) as f32;
        let lfe = (0.2 * (2.0 * std::f64::consts::PI * 50.0 * t).sin()) as f32;
        [
          noise() * 0.02,
          noise() * 0.02,
          centre + noise() * 0.005,
          lfe,
          noise() * 0.01,
          noise() * 0.01,
        ]
      })
      .collect()
  }

  fn roles_5_1() -> Vec<String> {
    ["L", "R", "C", "LFE", "Ls", "Rs"]
      .map(str::to_string)
      .to_vec()
  }

  #[test]
  fn async_dialogue_settles_every_block_exactly_as_inline() {
    let pcm = voice_like_5_1(6.0);
    let roles = roles_5_1();
    let mut inline = LoudnessMeter::new(48_000.0);
    let mut worker = LoudnessMeter::new(48_000.0);
    worker.enable_async_dialogue();

    let mut blocks = 0;
    let mut speech_blocks = 0;
    // 10 ms packets, as Live capture delivers them; each meter settles a block every tenth.
    for packet in pcm.chunks(480 * 6) {
      let mut ctx = dialogue_ctx(packet, 6);
      ctx.dialogue_channel_roles = Some(&roles);
      inline.push_pcm(&ctx);
      worker.push_pcm(&ctx);
      let Some(expected) = inline.take_block() else {
        continue;
      };
      worker.wait_for_dialogue_for_test();
      blocks += 1;
      speech_blocks += usize::from(inline.speech_now());
      let expected = (
        expected.dialogue_integrated,
        expected.dialogue_lra,
        expected.dialogue_percent,
      );
      let actual = worker.dialogue_values.expect("worker values");
      // Bit-for-bit, NaN-safe: the worker must reproduce the inline arithmetic exactly.
      assert_eq!(
        [actual.0.to_bits(), actual.1.to_bits(), actual.2.to_bits()],
        [
          expected.0.to_bits(),
          expected.1.to_bits(),
          expected.2.to_bits()
        ],
        "block {blocks}: worker {actual:?} vs inline {expected:?}"
      );
      assert_eq!(worker.speech_now(), inline.speech_now(), "block {blocks}");
    }
    assert_eq!(blocks, 60);
    assert_eq!(worker.dialogue_detection_error(), None);
    assert!(
      speech_blocks > 0 && speech_blocks < blocks,
      "the signal should exercise both decisions, got {speech_blocks} of {blocks} speech blocks"
    );
  }

  #[test]
  fn async_dialogue_stops_explicitly_when_the_worker_falls_behind() {
    let pcm = voice_like_5_1(0.1);
    let mut meter = LoudnessMeter::new(48_000.0);
    meter.enable_async_dialogue();
    let (worker, release) =
      DialogueWorker::spawn_paused(48_000.0, VadEngineKind::default(), 6).expect("worker");
    meter.dialogue_worker = Some(worker);

    // The worker holds every job: thirty blocks wait, the thirty-first finds no room.
    for _ in 0..crate::dsp::dialogue_worker::DIALOGUE_WORKER_BACKLOG_BLOCKS {
      meter.push_pcm(&dialogue_ctx(&pcm, 6));
      let block = meter.take_block().expect("block");
      assert!(block.momentary.is_finite());
      assert_eq!(meter.dialogue_detection_error(), None);
    }
    meter.push_pcm(&dialogue_ctx(&pcm, 6));
    let block = meter.take_block().expect("programme loudness continues");

    assert_eq!(meter.dialogue_detection_error(), Some("detectorOverloaded"));
    assert!(block.momentary.is_finite());
    assert!(!block.dialogue_integrated.is_finite());
    assert!(!block.dialogue_percent.is_finite());
    assert!(!meter.speech_now());

    // The stop holds until a coherent dialogue reset, which starts a fresh worker.
    drop(release);
    meter.push_pcm(&dialogue_ctx(&pcm, 6));
    assert_eq!(meter.dialogue_detection_error(), Some("detectorOverloaded"));
    meter.reset_dialogue();
    meter.push_pcm(&dialogue_ctx(&pcm, 6));
    meter.wait_for_dialogue_for_test();
    assert_eq!(meter.dialogue_detection_error(), None);
  }

  #[test]
  fn async_dialogue_survives_a_full_meter_reset() {
    let mut meter = LoudnessMeter::new(48_000.0);
    meter.enable_async_dialogue();
    meter.reset();
    let pcm = voice_like_5_1(0.1);
    meter.push_pcm(&dialogue_ctx(&pcm, 6));
    assert!(meter.dialogue_worker.is_some());
    assert!(meter.dialogue.is_none());
  }

  fn run_once_100ms(m: &mut LoudnessMeter, interleaved: &[f32], channels: u16) -> LoudnessBlock {
    m.push_interleaved_multichannel(interleaved, channels)
      .expect("expected a 100ms loudness block")
  }

  #[test]
  fn dynamic_weights_ignore_lfe_channel() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 3usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base] = 0.1;
      pcm[base + 1] = 0.1;
      pcm[base + 2] = 0.8;
    }

    let weights_without_lfe = vec![1.0, 1.0, 0.0];
    let weights_with_lfe = vec![1.0, 1.0, 1.0];

    let mut a = LoudnessMeter::new(sr);
    let mut b = LoudnessMeter::new(sr);
    let block_a = a
      .push_interleaved_weighted(&pcm, ch as u16, &weights_without_lfe)
      .expect("weighted block");
    let block_b = b
      .push_interleaved_weighted(&pcm, ch as u16, &weights_with_lfe)
      .expect("weighted block");

    assert!(
      block_b.momentary > block_a.momentary + 3.0,
      "including LFE channel should be much louder than zero-weighting it: {} vs {}",
      block_b.momentary,
      block_a.momentary
    );
  }

  #[test]
  fn dynamic_surround_weight_increases_loudness_against_unity() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 1usize;
    let pcm = vec![0.1_f32; frames * ch];
    let surround_weight = 10_f64.powf(1.5 / 10.0);

    let mut unity = LoudnessMeter::new(sr);
    let mut surround = LoudnessMeter::new(sr);
    let block_unity = unity
      .push_interleaved_weighted(&pcm, ch as u16, &[1.0])
      .expect("unity weighted block");
    let block_surround = surround
      .push_interleaved_weighted(&pcm, ch as u16, &[surround_weight])
      .expect("surround weighted block");

    assert!(
      (block_surround.momentary - block_unity.momentary - 1.5).abs() < 0.2,
      "surround gain should be about +1.5 dB: {} vs {}",
      block_surround.momentary,
      block_unity.momentary
    );
  }

  #[test]
  fn auto_50_matches_standard_surround_weights() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 5usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base + 3] = 0.1;
      pcm[base + 4] = 0.1;
    }
    let surround_weight = 10_f64.powf(1.5 / 10.0);

    let mut auto = LoudnessMeter::new(sr);
    let mut standard = LoudnessMeter::new(sr);
    let auto_block = auto
      .push_interleaved_multichannel(&pcm, ch as u16)
      .expect("5.0 auto block");
    let standard_block = standard
      .push_interleaved_weighted(
        &pcm,
        ch as u16,
        &[1.0, 1.0, 1.0, surround_weight, surround_weight],
      )
      .expect("5.0 standard block");

    assert!(
      (auto_block.momentary - standard_block.momentary).abs() < 0.15,
      "5.0 auto should use standard surround weights: {} vs {}",
      auto_block.momentary,
      standard_block.momentary
    );
  }

  #[test]
  fn hardcoded_51_matches_standard_surround_weights() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 6usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base + 4] = 0.1;
      pcm[base + 5] = 0.1;
    }
    let surround_weight = 10_f64.powf(1.5 / 10.0);

    let mut hardcoded = LoudnessMeter::new(sr);
    let mut standard = LoudnessMeter::new(sr);
    let hardcoded_block = hardcoded
      .push_interleaved_multichannel(&pcm, ch as u16)
      .expect("5.1 hardcoded block");
    let standard_block = standard
      .push_interleaved_weighted(
        &pcm,
        ch as u16,
        &[1.0, 1.0, 1.0, 0.0, surround_weight, surround_weight],
      )
      .expect("5.1 standard block");

    assert!(
      (hardcoded_block.momentary - standard_block.momentary).abs() < 0.15,
      "5.1 hardcoded should use standard surround weights: {} vs {}",
      hardcoded_block.momentary,
      standard_block.momentary
    );
  }

  #[test]
  fn auto_70_matches_bs1770_5_weights() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 7usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base + 3] = 0.1;
      pcm[base + 4] = 0.1;
      pcm[base + 5] = 0.1;
      pcm[base + 6] = 0.1;
    }
    let surround_weight = 10_f64.powf(1.5 / 10.0);

    let mut auto = LoudnessMeter::new(sr);
    let mut standard = LoudnessMeter::new(sr);
    let auto_block = auto
      .push_interleaved_multichannel(&pcm, ch as u16)
      .expect("7.0 auto block");
    let standard_block = standard
      .push_interleaved_weighted(
        &pcm,
        ch as u16,
        &[1.0, 1.0, 1.0, 1.0, 1.0, surround_weight, surround_weight],
      )
      .expect("7.0 standard block");

    assert!(
      (auto_block.momentary - standard_block.momentary).abs() < 0.15,
      "7.0 auto should use BS.1770-5 weights: {} vs {}",
      auto_block.momentary,
      standard_block.momentary
    );
  }

  #[test]
  fn manual_71_matches_bs1770_5_weights() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 8usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base + 4] = 0.1;
      pcm[base + 5] = 0.1;
      pcm[base + 6] = 0.1;
      pcm[base + 7] = 0.1;
    }
    let surround_weight = 10_f64.powf(1.5 / 10.0);

    let mut manual = LoudnessMeter::new(sr);
    let mut standard = LoudnessMeter::new(sr);
    let manual_block = manual
      .push_interleaved_multichannel(&pcm, ch as u16)
      .expect("7.1 manual block");
    let standard_block = standard
      .push_interleaved_weighted(
        &pcm,
        ch as u16,
        &[
          1.0,
          1.0,
          1.0,
          0.0,
          1.0,
          1.0,
          surround_weight,
          surround_weight,
        ],
      )
      .expect("7.1 standard block");

    assert!(
      (manual_block.momentary - standard_block.momentary).abs() < 0.15,
      "7.1 manual should use BS.1770-5 weights: {} vs {}",
      manual_block.momentary,
      standard_block.momentary
    );
  }

  #[test]
  fn auto_50_uses_surround_channels_for_loudness() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 5usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base + 3] = 0.1;
      pcm[base + 4] = 0.1;
    }

    let mut meter = LoudnessMeter::new(sr);
    let block = meter
      .push_interleaved_multichannel(&pcm, ch as u16)
      .expect("5.0 block");

    assert!(
      block.momentary.is_finite() && block.momentary > -70.0,
      "5.0 auto loudness should include surround channels, got {}",
      block.momentary
    );
  }

  #[test]
  fn auto_70_uses_back_channels_for_loudness() {
    let sr = 48_000.0;
    let frames = 4_800usize;
    let ch = 7usize;
    let mut pcm = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      pcm[base + 5] = 0.1;
      pcm[base + 6] = 0.1;
    }

    let mut meter = LoudnessMeter::new(sr);
    let block = meter
      .push_interleaved_multichannel(&pcm, ch as u16)
      .expect("7.0 block");

    assert!(
      block.momentary.is_finite() && block.momentary > -70.0,
      "7.0 auto loudness should include back channels, got {}",
      block.momentary
    );
  }

  #[test]
  fn manual_51_ignores_lfe_for_loudness() {
    let sr = 48_000.0;
    let frames = 4_800usize; // ~100ms
    let ch = 6usize;
    let mut pcm0 = vec![0.0_f32; frames * ch];
    let mut pcm1 = vec![0.0_f32; frames * ch];
    for f in 0..frames {
      let base = f * ch;
      // FL FR C LFE SL SR
      for (ci, v) in [
        (0, 0.1_f32),
        (1, 0.1),
        (2, 0.1),
        (3, 0.0),
        (4, 0.1),
        (5, 0.1),
      ] {
        pcm0[base + ci] = v;
      }
      for (ci, v) in [
        (0, 0.1_f32),
        (1, 0.1),
        (2, 0.1),
        (3, 0.8),
        (4, 0.1),
        (5, 0.1),
      ] {
        pcm1[base + ci] = v;
      }
    }
    let mut m0 = LoudnessMeter::new(sr);
    let mut m1 = LoudnessMeter::new(sr);
    let b0 = run_once_100ms(&mut m0, &pcm0, 6);
    let b1 = run_once_100ms(&mut m1, &pcm1, 6);
    assert!(
      (b0.momentary - b1.momentary).abs() < 0.15,
      "LFE must not change 5.1 loudness: {} vs {}",
      b0.momentary,
      b1.momentary
    );
  }

  #[test]
  fn surround71_lufs_uses_all_channels_except_lfe() {
    // 7.1 in WAVE order: FL FR C LFE BL BR SL SR. LFE (ch index 3) should have 0 weight.
    let sr = 48000.0_f64;
    let frames = (sr * 0.4) as usize;
    let channels = 8_usize;
    let hz = 1000.0_f64;
    let mut pcm = vec![0.0_f32; frames * channels];
    for i in 0..frames {
      let s = (2.0 * std::f64::consts::PI * hz * i as f64 / sr).sin() as f32;
      for ch in 0..channels {
        pcm[i * channels + ch] = s;
      }
    }
    let mut m71 = LoudnessMeter::new(sr);
    let b71 = m71
      .push_interleaved_multichannel(&pcm, 8)
      .expect("should produce a block in 0.4s");
    let mut mst = LoudnessMeter::new(sr);
    let stereo_pcm: Vec<f32> = (0..frames)
      .flat_map(|i| {
        let s = (2.0 * std::f64::consts::PI * hz * i as f64 / sr).sin() as f32;
        [s, s]
      })
      .collect();
    let bst = mst.push_interleaved(&stereo_pcm).expect("stereo block");
    assert!(b71.momentary.is_finite(), "7.1 momentary should be finite");
    assert!(
      b71.momentary > bst.momentary,
      "7.1 with 7 active channels should be louder than stereo: {} vs {}",
      b71.momentary,
      bst.momentary
    );
  }

  #[test]
  fn surround71_lfe_has_zero_weight() {
    let sr = 48000.0_f64;
    let frames = (sr * 0.4) as usize;
    let channels = 8_usize;
    let mut pcm = vec![0.0_f32; frames * channels];
    for i in 0..frames {
      let s = (2.0 * std::f64::consts::PI * 60.0 * i as f64 / sr).sin() as f32;
      pcm[i * channels + 3] = s;
    }
    let mut m = LoudnessMeter::new(sr);
    let b = m
      .push_interleaved_multichannel(&pcm, 8)
      .expect("should produce a block");
    assert!(
      !b.momentary.is_finite() || b.momentary < -70.0,
      "LFE-only 7.1 should be near silence: {}",
      b.momentary
    );
  }

  #[test]
  fn manual_51_matches_stereo_when_only_fl_fr_present() {
    let sr = 48_000.0;
    let frames = 4_800usize; // ~100ms
    let ch = 6usize;
    let mut pcm51 = vec![0.0_f32; frames * ch];
    let mut pcm2 = vec![0.0_f32; frames * 2];
    for f in 0..frames {
      let base = f * ch;
      pcm51[base] = 0.1;
      pcm51[base + 1] = -0.1;
      // other channels are silent
      pcm2[f * 2] = 0.1;
      pcm2[f * 2 + 1] = -0.1;
    }
    let mut m_st = LoudnessMeter::new(sr);
    let mut m_51 = LoudnessMeter::new(sr);
    let b_st = m_st.push_interleaved(&pcm2).expect("stereo block");
    let b_51 = run_once_100ms(&mut m_51, &pcm51, 6);
    assert!(
      (b_st.momentary - b_51.momentary).abs() < 0.15,
      "5.1 should match stereo when only FL/FR carry signal: {} vs {}",
      b_st.momentary,
      b_51.momentary
    );
  }

  /// 400 ms of a 1 kHz sine at `amp` on the listed channel indices only.
  fn sine_on_channels(channels: usize, active: &[usize], amp: f32) -> Vec<f32> {
    let sr = 48_000.0_f64;
    let frames = (sr * 0.4) as usize;
    let mut pcm = vec![0.0_f32; frames * channels];
    for i in 0..frames {
      let s = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / sr).sin() as f32 * amp;
      for &ch in active {
        pcm[i * channels + ch] = s;
      }
    }
    pcm
  }

  /// BS.1770-5 Table 5: side surrounds (±90°) weigh 1.41, back surrounds (±135°) 1.00. The same
  /// signal on the back pair must therefore read exactly 1.5 LU below the side pair.
  #[test]
  fn auto_71_weights_back_surrounds_below_side_surrounds() {
    let back = sine_on_channels(8, &[4, 5], 0.1);
    let side = sine_on_channels(8, &[6, 7], 0.1);
    let mut back_meter = LoudnessMeter::new(48_000.0);
    let mut side_meter = LoudnessMeter::new(48_000.0);
    let back_block = back_meter
      .push_interleaved_multichannel(&back, 8)
      .expect("back block");
    let side_block = side_meter
      .push_interleaved_multichannel(&side, 8)
      .expect("side block");
    assert!(
      (side_block.momentary - back_block.momentary - 1.5).abs() < 0.01,
      "side {} vs back {}",
      side_block.momentary,
      back_block.momentary
    );
  }

  #[test]
  fn auto_lcr_and_quad_use_standard_weights() {
    let surround_weight = role_weight("Ls").expect("Ls role");
    for (channels, weights) in [
      (3_u16, vec![1.0, 1.0, 1.0]),
      (4_u16, vec![1.0, 1.0, surround_weight, surround_weight]),
    ] {
      let all: Vec<usize> = (0..channels as usize).collect();
      let pcm = sine_on_channels(channels as usize, &all, 0.1);
      let mut auto = LoudnessMeter::new(48_000.0);
      let mut weighted = LoudnessMeter::new(48_000.0);
      let auto_block = auto
        .push_interleaved_multichannel(&pcm, channels)
        .expect("auto block");
      let weighted_block = weighted
        .push_interleaved_weighted(&pcm, channels, &weights)
        .expect("weighted block");
      assert_eq!(
        auto_block.momentary, weighted_block.momentary,
        "{channels} channels"
      );
    }
  }

  /// Counts without a standard layout measure the loudness of Ch1/Ch2 and ignore every other
  /// channel, however loud.
  #[test]
  fn unknown_layout_measures_only_the_first_two_channels() {
    let channels = 10_usize;
    let mut pcm = sine_on_channels(channels, &[0, 1], 0.1);
    for frame in pcm.chunks_exact_mut(channels) {
      for sample in &mut frame[2..] {
        *sample = 0.5;
      }
    }
    let stereo: Vec<f32> = pcm
      .chunks_exact(channels)
      .flat_map(|frame| [frame[0], frame[1]])
      .collect();
    let mut wide = LoudnessMeter::new(48_000.0);
    let mut two = LoudnessMeter::new(48_000.0);
    let wide_block = wide
      .push_interleaved_multichannel(&pcm, channels as u16)
      .expect("10ch block");
    let two_block = two
      .push_interleaved_weighted(&stereo, 2, &[1.0, 1.0])
      .expect("Ch1/Ch2 block");
    assert_eq!(wide_block.momentary, two_block.momentary);
    // The same reading as the dedicated stereo path, to well within display precision.
    let mut stereo_path = LoudnessMeter::new(48_000.0);
    let stereo_block = stereo_path.push_interleaved(&stereo).expect("stereo block");
    assert!((wide_block.momentary - stereo_block.momentary).abs() < 1e-9);
  }
}

#[cfg(test)]
mod file_location_tests {
  use super::*;

  #[test]
  fn live_blocks_remain_bit_identical_with_file_location_tracking_enabled() {
    for channels in [1_u16, 2, 8, 10] {
      let mut live = LoudnessMeter::new(48_000.0);
      let mut file = LoudnessMeter::new(48_000.0);
      file.enable_file_locations(channels);
      for block in 0..4 {
        let pcm: Vec<f32> = (0..4_800)
          .flat_map(|n| {
            (0..channels).map(move |ch| {
              ((n as f64 * 0.13 + f64::from(ch)).sin() * (block + 1) as f64 * 0.125) as f32
            })
          })
          .collect();
        let a = live.push_interleaved_multichannel(&pcm, channels).unwrap();
        let b = file.push_interleaved_multichannel(&pcm, channels).unwrap();
        for (a, b) in [
          (a.integrated, b.integrated),
          (a.lra, b.lra),
          (a.momentary, b.momentary),
          (a.short_term, b.short_term),
          (a.momentary_max, b.momentary_max),
          (a.short_term_max, b.short_term_max),
          (a.true_peak, b.true_peak),
          (a.true_peak_l, b.true_peak_l),
          (a.true_peak_r, b.true_peak_r),
        ] {
          assert_eq!(a.to_bits(), b.to_bits());
        }
      }
      assert!(live.file_locations.is_none());
      assert!(live.maxima_locations().is_none());
      file.reset();
      let empty = file.maxima_locations().unwrap();
      assert_eq!(empty.sample_peak_max, None);
      assert_eq!(empty.m_max_window_end, None);
      Meter::reset(&mut file);
      assert!(file.maxima_locations().is_some());
    }
  }
}

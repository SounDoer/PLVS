//! Vectorscope geometry and full-band stereo correlation on independent time bases.

use std::collections::VecDeque;
use std::fmt::Write as _;

use super::meter::{Meter, PcmContext};

const VS_CAP: usize = 4096;

fn append_svg_path_point(path: &mut String, index: usize, x: f64, y: f64) {
  if index == 0 {
    path.push_str("M ");
  } else {
    path.push_str(" L ");
  }
  write!(path, "{x:.2} {y:.2}").expect("writing to a String cannot fail");
}

#[derive(Debug, Clone, Copy, Default)]
pub struct VectorscopeMetrics {
  pub correlation: f64,
  pub side_to_mid_db: f64,
  pub mid_energy: f64,
  pub side_energy: f64,
}

// Sum every PCM pair before any display subsampling. Rebuild the running
// totals incrementally each revolution to bound round-off on long captures.
struct CorrelationWindow {
  pairs: VecDeque<[f32; 2]>,
  frames: usize,
  sums: [f64; 3],
  fresh: [f64; 3],
  count: usize,
}

impl CorrelationWindow {
  fn new(sample_rate: u32) -> Self {
    let frames = ((sample_rate as f64 * 0.300).round() as usize).max(1);
    Self {
      pairs: VecDeque::with_capacity(frames),
      frames,
      sums: [0.0; 3],
      fresh: [0.0; 3],
      count: 0,
    }
  }

  fn push(&mut self, l: f32, r: f32) {
    if self.pairs.len() == self.frames {
      let [x, y] = self.pairs.pop_front().unwrap().map(f64::from);
      self.sums[0] -= x * x;
      self.sums[1] -= y * y;
      self.sums[2] -= x * y;
    }
    let pair = [l, r].map(|v| {
      if v.is_finite() {
        v.clamp(-1.0, 1.0)
      } else {
        0.0
      }
    });
    self.pairs.push_back(pair);
    let [x, y] = pair.map(f64::from);
    for (i, value) in [x * x, y * y, x * y].into_iter().enumerate() {
      self.sums[i] += value;
      self.fresh[i] += value;
    }
    self.count += 1;
    if self.count == self.frames {
      self.sums = self.fresh;
      self.fresh = [0.0; 3];
      self.count = 0;
    }
  }

  fn value(&self) -> f64 {
    let [left, right, cross] = self.sums;
    let denominator = (left.max(0.0) * right.max(0.0)).sqrt();
    if denominator > 1e-9 {
      (cross / denominator).clamp(-1.0, 1.0)
    } else {
      0.0
    }
  }

  fn reset(&mut self) {
    self.pairs.clear();
    self.sums = [0.0; 3];
    self.fresh = [0.0; 3];
    self.count = 0;
  }
}

pub struct VectorscopeMeter {
  correlation: CorrelationWindow,
  extent_hold: f64,
  pub(crate) vs_l: VecDeque<f32>,
  pub(crate) vs_r: VecDeque<f32>,
  vs_flat_l: Vec<f32>,
  vs_flat_r: Vec<f32>,
}

impl VectorscopeMeter {
  pub fn new(sample_rate: u32) -> Self {
    Self {
      correlation: CorrelationWindow::new(sample_rate),
      extent_hold: 0.02,
      vs_l: VecDeque::with_capacity(VS_CAP),
      vs_r: VecDeque::with_capacity(VS_CAP),
      vs_flat_l: Vec::with_capacity(VS_CAP),
      vs_flat_r: Vec::with_capacity(VS_CAP),
    }
  }

  fn push_pair(&mut self, l: f32, r: f32) {
    self.correlation.push(l, r);
    self.vs_l.push_back(l);
    self.vs_r.push_back(r);
    while self.vs_l.len() > VS_CAP {
      self.vs_l.pop_front();
      self.vs_r.pop_front();
    }
  }

  fn feed_mono(&mut self, mono: &[f32]) {
    for &s in mono {
      self.push_pair(s, s);
    }
  }

  fn feed_interleaved(&mut self, interleaved: &[f32], channels: u16, pair_x: u16, pair_y: u16) {
    let ch = channels.max(1) as usize;
    let frames = interleaved.len() / ch;
    let x = (pair_x as usize).min(ch.saturating_sub(1));
    let y = (pair_y as usize).min(ch.saturating_sub(1));
    for i in 0..frames {
      let l = interleaved[i * ch + x];
      let r = interleaved[i * ch + y];
      self.push_pair(l, r);
    }
  }

  /// Flatten the ring buffers and compute `(metrics, svg_path_d)`.
  pub fn get_output(&mut self) -> (VectorscopeMetrics, String) {
    if self.vs_l.is_empty() {
      return (VectorscopeMetrics::default(), String::new());
    }
    self.vs_flat_l.clear();
    self.vs_flat_r.clear();
    self.vs_flat_l.extend(self.vs_l.iter().copied());
    self.vs_flat_r.extend(self.vs_r.iter().copied());
    self.process(&self.vs_flat_l.clone(), &self.vs_flat_r.clone())
  }

  /// The metrics `get_output` would report, without building the SVG path.
  pub fn metrics(&self) -> VectorscopeMetrics {
    let inv_sqrt2 = std::f64::consts::FRAC_1_SQRT_2;
    let mut sum_mid = 0.0_f64;
    let mut sum_side = 0.0_f64;
    let mut point_count = 0usize;
    for (&l, &r) in self.vs_l.iter().zip(self.vs_r.iter()).step_by(6) {
      let lf = l.clamp(-1.0, 1.0) as f64;
      let rf = r.clamp(-1.0, 1.0) as f64;
      let side = (rf - lf) * inv_sqrt2;
      let mid = (lf + rf) * inv_sqrt2;
      sum_mid += mid * mid;
      sum_side += side * side;
      point_count += 1;
    }
    if point_count == 0 {
      return VectorscopeMetrics::default();
    }
    metrics_from_sums(self.correlation.value(), sum_mid, sum_side, point_count)
  }

  /// Returns interleaved [L0, R0, L1, R1, …] subsampled to `n` points,
  /// with the same full-rate correlation as the current meter.
  /// Used for visual history storage (no SVG allocation).
  pub fn get_history_pairs(&mut self, n: usize) -> (VectorscopeMetrics, Vec<f32>) {
    if self.vs_l.is_empty() || n == 0 {
      return (VectorscopeMetrics::default(), Vec::new());
    }
    self.vs_flat_l.clear();
    self.vs_flat_r.clear();
    self.vs_flat_l.extend(self.vs_l.iter().copied());
    self.vs_flat_r.extend(self.vs_r.iter().copied());

    let len = self.vs_flat_l.len().min(self.vs_flat_r.len());
    let step = (len as f64 / n as f64).max(1.0);

    let mut sum_mid = 0.0_f64;
    let mut sum_side = 0.0_f64;
    let mut pairs = Vec::with_capacity(n * 2);
    let inv_sqrt2 = std::f64::consts::FRAC_1_SQRT_2;

    for i in 0..n {
      let idx = ((i as f64 * step) as usize).min(len - 1);
      let l = self.vs_flat_l[idx] as f64;
      let r = self.vs_flat_r[idx] as f64;
      let side = (r - l) * inv_sqrt2;
      let mid = (l + r) * inv_sqrt2;
      sum_mid += mid * mid;
      sum_side += side * side;
      pairs.push(self.vs_flat_l[idx]);
      pairs.push(self.vs_flat_r[idx]);
    }

    (
      metrics_from_sums(self.correlation.value(), sum_mid, sum_side, n),
      pairs,
    )
  }

  /// Returns `(metrics, svg_path_d)` using the same geometry as the browser tick.
  fn process(&mut self, l: &[f32], r: &[f32]) -> (VectorscopeMetrics, String) {
    if l.is_empty() || r.is_empty() {
      return (VectorscopeMetrics::default(), String::new());
    }
    let n = l.len().min(r.len());
    let inv_sqrt2 = std::f64::consts::FRAC_1_SQRT_2;
    let vs_half = 130.0_f64;
    let vs_safe_inset = 8.0_f64;
    let vs_extent_floor = 0.02_f64;
    let vs_extent_release = 0.965_f64;
    let base_plot_radius = vs_half - vs_safe_inset;
    let mut max_cheb = 0.0_f64;
    let mut i = 0;
    while i < n {
      let lf = l[i].clamp(-1.0, 1.0) as f64;
      let rf = r[i].clamp(-1.0, 1.0) as f64;
      let side = (rf - lf) * inv_sqrt2;
      let mid = (lf + rf) * inv_sqrt2;
      let e = side.abs().max(mid.abs());
      if e > max_cheb {
        max_cheb = e;
      }
      i += 6;
    }
    self.extent_hold *= vs_extent_release;
    if max_cheb > self.extent_hold {
      self.extent_hold = max_cheb;
    }
    self.extent_hold = self.extent_hold.max(vs_extent_floor);
    let eff_plot_radius = base_plot_radius.min((vs_half - vs_safe_inset) / self.extent_hold);
    let mut sum_mid = 0.0_f64;
    let mut sum_side = 0.0_f64;
    let mut path = String::with_capacity(n.div_ceil(6) * 16);
    let mut point_count = 0usize;
    i = 0;
    while i < n {
      let lf = l[i].clamp(-1.0, 1.0) as f64;
      let rf = r[i].clamp(-1.0, 1.0) as f64;
      let side = (rf - lf) * inv_sqrt2;
      let mid = (lf + rf) * inv_sqrt2;
      sum_mid += mid * mid;
      sum_side += side * side;
      let x = vs_half + side * eff_plot_radius;
      let y = vs_half - mid * eff_plot_radius;
      append_svg_path_point(&mut path, point_count, x, y);
      point_count += 1;
      i += 6;
    }
    let metrics = metrics_from_sums(self.correlation.value(), sum_mid, sum_side, point_count);
    (metrics, path)
  }
}

fn metrics_from_sums(
  correlation: f64,
  sum_mid: f64,
  sum_side: f64,
  n: usize,
) -> VectorscopeMetrics {
  let denom = n.max(1) as f64;
  let mid_energy = (sum_mid / denom).sqrt();
  let side_energy = (sum_side / denom).sqrt();
  let side_to_mid_db = if mid_energy > 1e-9 && side_energy > 1e-9 {
    (20.0 * (side_energy / mid_energy).log10()).clamp(-48.0, 48.0)
  } else if side_energy > 1e-9 {
    48.0
  } else if mid_energy > 1e-9 {
    -48.0
  } else {
    f64::NEG_INFINITY
  };
  VectorscopeMetrics {
    correlation,
    side_to_mid_db,
    mid_energy,
    side_energy,
  }
}

impl Meter for VectorscopeMeter {
  fn push_pcm(&mut self, ctx: &PcmContext<'_>) {
    let (pair_x, pair_y) = ctx.vectorscope_pair;
    if ctx.channels == 1 {
      self.feed_mono(ctx.interleaved);
    } else {
      self.feed_interleaved(ctx.interleaved, ctx.channels, pair_x, pair_y);
    }
  }

  fn reset(&mut self) {
    self.extent_hold = 0.02;
    self.correlation.reset();
    self.vs_l.clear();
    self.vs_r.clear();
    self.vs_flat_l.clear();
    self.vs_flat_r.clear();
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn legacy_svg_path(points: &[(f64, f64)]) -> String {
    let points = points
      .iter()
      .map(|(x, y)| format!("{x:.2} {y:.2}"))
      .collect::<Vec<_>>();
    if points.is_empty() {
      String::new()
    } else {
      format!("M {}", points.join(" L "))
    }
  }

  #[test]
  fn direct_svg_writer_matches_legacy_bytes_at_formatting_boundaries() {
    let cases = [
      vec![],
      vec![(130.0, 8.0)],
      vec![(-0.0049, -0.005), (-1.2349, 252.005), (8.0, 130.0)],
      vec![(f64::from(f32::MIN_POSITIVE), f64::from(f32::EPSILON))],
    ];

    for points in cases {
      let mut direct = String::new();
      for (index, (x, y)) in points.iter().copied().enumerate() {
        append_svg_path_point(&mut direct, index, x, y);
      }
      assert_eq!(direct, legacy_svg_path(&points));
    }
  }

  #[test]
  fn empty_gives_zero_corr_and_empty_path() {
    let mut vs = VectorscopeMeter::new(48_000);
    let (metrics, path) = vs.get_output();
    assert_eq!(metrics.correlation, 0.0);
    assert!(path.is_empty());
  }

  #[test]
  fn in_phase_gives_correlation_one() {
    let signal: Vec<f32> = (0..48).map(|i| (i as f32 * 0.02).sin() * 0.5).collect();
    let mut vs = VectorscopeMeter::new(48_000);
    vs.feed_mono(&signal); // mono uses same signal for both channels
    let (metrics, path) = vs.get_output();
    assert!(
      (metrics.correlation - 1.0).abs() < 1e-6,
      "expected corr near 1.0, got {}",
      metrics.correlation
    );
    assert!(
      path.starts_with('M'),
      "expected SVG path starting with M, got: {path}"
    );
  }

  #[test]
  fn out_of_phase_gives_correlation_minus_one() {
    let l: Vec<f32> = (0..48).map(|i| (i as f32 * 0.02).sin() * 0.5).collect();
    let r: Vec<f32> = l.iter().map(|&x| -x).collect();
    // Feed as interleaved stereo
    let interleaved: Vec<f32> = l.iter().zip(r.iter()).flat_map(|(&a, &b)| [a, b]).collect();
    let mut vs = VectorscopeMeter::new(48_000);
    vs.feed_interleaved(&interleaved, 2, 0, 1);
    let (metrics, _) = vs.get_output();
    assert!(
      (metrics.correlation + 1.0).abs() < 1e-6,
      "expected corr near -1.0, got {}",
      metrics.correlation
    );
  }

  #[test]
  fn unity_mid_content_uses_safe_inset() {
    let sample = std::f32::consts::FRAC_1_SQRT_2;
    let interleaved: Vec<f32> = [sample, sample].repeat(6);
    let mut vs = VectorscopeMeter::new(48_000);
    vs.feed_interleaved(&interleaved, 2, 0, 1);
    let (_metrics, path) = vs.get_output();

    assert_eq!(path, "M 130.00 8.00");
  }

  #[test]
  fn low_level_content_uses_true_display_scale() {
    let interleaved: Vec<f32> = [0.1, 0.1].repeat(6);
    let mut vs = VectorscopeMeter::new(48_000);
    vs.feed_interleaved(&interleaved, 2, 0, 1);
    let (_metrics, path) = vs.get_output();

    assert_eq!(path, "M 130.00 112.75");
  }

  #[test]
  fn reset_clears_ring_and_extent() {
    let loud: Vec<f32> = vec![0.9; 12];
    let mut vs = VectorscopeMeter::new(48_000);
    vs.feed_mono(&loud);
    vs.reset();
    let (metrics, path) = vs.get_output();
    assert_eq!(metrics.correlation, 0.0);
    assert!(path.is_empty());
  }

  #[test]
  fn get_history_pairs_returns_n_pairs() {
    let mut vm = VectorscopeMeter::new(48_000);
    // Feed 1000 stereo frames using interleaved samples
    let l: Vec<f32> = (0..1000).map(|i| (i as f32 * 0.001).sin()).collect();
    let r: Vec<f32> = (0..1000).map(|i| (i as f32 * 0.001).cos()).collect();
    let interleaved: Vec<f32> = l.iter().zip(r.iter()).flat_map(|(&a, &b)| [a, b]).collect();
    vm.feed_interleaved(&interleaved, 2, 0, 1);
    let (_metrics, pairs) = vm.get_history_pairs(200);
    assert_eq!(pairs.len(), 400, "200 pairs = 400 f32 values");
  }

  #[test]
  fn metrics_match_get_output_without_building_a_path() {
    let interleaved: Vec<f32> = (0..5000)
      .flat_map(|i| {
        let t = i as f32 * 0.013;
        [t.sin() * 0.7, (t * 1.3).sin() * 0.4 + t.sin() * 0.3]
      })
      .collect();
    let mut vm = VectorscopeMeter::new(48_000);
    vm.feed_interleaved(&interleaved, 2, 0, 1);

    let direct = vm.metrics();
    let (expected, _) = vm.get_output();

    assert_eq!(direct.correlation, expected.correlation);
    assert_eq!(direct.side_to_mid_db, expected.side_to_mid_db);
    assert_eq!(direct.mid_energy, expected.mid_energy);
    assert_eq!(direct.side_energy, expected.side_energy);
  }

  #[test]
  fn history_metrics_match_known_mid_only_signal() {
    let interleaved = [0.5_f32, 0.5_f32].repeat(100);
    let mut vm = VectorscopeMeter::new(48_000);
    vm.feed_interleaved(&interleaved, 2, 0, 1);

    let (metrics, pairs) = vm.get_history_pairs(100);

    assert_eq!(pairs, interleaved);
    assert!((metrics.correlation - 1.0).abs() < 1e-12);
    assert!((metrics.mid_energy - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-12);
    assert_eq!(metrics.side_energy, 0.0);
    assert_eq!(metrics.side_to_mid_db, -48.0);
  }

  #[test]
  fn history_metrics_match_known_side_only_signal() {
    let interleaved = [0.5_f32, -0.5_f32].repeat(100);
    let mut vm = VectorscopeMeter::new(48_000);
    vm.feed_interleaved(&interleaved, 2, 0, 1);

    let (metrics, pairs) = vm.get_history_pairs(100);

    assert_eq!(pairs, interleaved);
    assert!((metrics.correlation + 1.0).abs() < 1e-12);
    assert_eq!(metrics.mid_energy, 0.0);
    assert!((metrics.side_energy - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-12);
    assert_eq!(metrics.side_to_mid_db, 48.0);
  }
}

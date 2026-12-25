//! Desktop Live archive only. Match stereoMapMath.js, packedHistoryCodecs.js
//! and stereoMapOpacityCodec.js at the same Float32 input boundary. The writer
//! runs outside capture, before taking the history view lock.
use crate::dsp::spectrum_bank::CAL_OFFSET_DB;
use crate::ipc::types::StereoMapVisualEntry;

// WebView and native log10 implementations can differ by a few ulps. Preserve
// the original row for JS when the last bits could decide a code or a gate.
const GUARD: f64 = 1e-9;

fn energy(left: f64, right: f64) -> f64 {
  let scale = left.max(right);
  let log = if scale == 0. {
    -20.
  } else {
    (scale.log10() + (left / scale + right / scale).log10()).max(-20.)
  };
  10. * log + CAL_OFFSET_DB
}

fn normalized(value: f64) -> u16 {
  1 + (((value.clamp(-1., 1.) + 1.) / 2.) * 4094.).round() as u16
}

fn db(value: f64) -> Option<u16> {
  if value == f64::NEG_INFINITY {
    return Some(1);
  }
  if value == f64::INFINITY {
    return Some(4095);
  }
  let step = (value.clamp(-128., 64.) + 128.) / 192. * 4092.;
  if !step.is_finite() || (step.fract() - 0.5).abs() < GUARD {
    return None;
  }
  Some(2 + step.round() as u16)
}

fn modes(left: f64, right: f64, cross: f64) -> Option<[u16; 4]> {
  let scale = left.max(right);
  let mean = left.min(right).sqrt() / scale.sqrt();
  let c = (cross / scale).clamp(-mean, mean);
  let (l, r) = (left / scale, right / scale);
  let sum = l + r;
  let mid = sum + 2. * c;
  let side = sum - 2. * c;
  // Negative residuals require the frontend's roundoff classification.
  if mid < 0. || side < 0. {
    return None;
  }
  let position = normalized((l - r) / sum);
  let correlation = if mean == 0. { 0 } else { normalized(c / mean) };
  // Zero Mid or Side maps to a signed infinity, distinct from the
  // outermost finite code even when both project to the same pixel.
  let mono = db(10. * (mid / (sum + 2. * mean)).min(1.).log10())?;
  let ratio = db(10. * (side / mid).log10())?;
  Some([position, correlation, mono, ratio])
}

// packedV1 stores two little-endian 12-bit pairs per band, then two
// opacity nibbles per byte (even band low). Align to the following F32
// section so mixed packed and fallback keys need no interleaved padding.
pub(super) fn pack(row: &StereoMapVisualEntry) -> Option<Vec<u8>> {
  let n = row.pl.len();
  if n == 0 || row.pr.len() != n || row.c.len() != n {
    return None;
  }
  let mut levels = Vec::with_capacity(n);
  let mut peak = f64::NEG_INFINITY;
  for i in 0..n {
    if !row.pl[i].is_finite() || !row.pr[i].is_finite() || !row.c[i].is_finite() {
      return None;
    }
    let level = energy(f64::from(row.pl[i]).max(0.), f64::from(row.pr[i]).max(0.));
    peak = peak.max(level);
    levels.push(level);
  }
  let gate = (peak - 60.).max(-96.);
  let mut out = vec![0; (6 * n + n.div_ceil(2)).next_multiple_of(4)];
  for (i, level) in levels.into_iter().enumerate() {
    let ramp = (level - gate) / 12. * 13.;
    if (ramp - ramp.round()).abs() < GUARD && (-GUARD..=13. + GUARD).contains(&ramp) {
      return None;
    }
    if level < gate {
      continue;
    }
    let opacity = if level >= gate + 12. {
      14
    } else {
      1 + ramp.floor() as u8
    };
    out[6 * n + i / 2] |= opacity << (4 * (i % 2));
    let [position, correlation, mono, ratio] = modes(
      f64::from(row.pl[i]).max(0.),
      f64::from(row.pr[i]).max(0.),
      f64::from(row.c[i]),
    )?;
    let word = u64::from(position)
      | (u64::from(correlation) << 12)
      | (u64::from(mono) << 24)
      | (u64::from(ratio) << 36);
    out[6 * i..6 * i + 6].copy_from_slice(&word.to_le_bytes()[..6]);
  }
  Some(out)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn opposite_channels_keep_distinct_infinities_and_a_hidden_band() {
    let row = StereoMapVisualEntry {
      pl: vec![1., 1., 0.],
      pr: vec![1., 1., 0.],
      c: vec![1., -1., 0.],
    };
    // Position zero, correlation +1/-1, Mono Loss 0/-inf, M/S -inf/+inf.
    assert_eq!(
      pack(&row).unwrap(),
      [0, 0xf8, 0xff, 0xaa, 0x1a, 0, 0, 0x18, 0, 1, 0xf0, 0xff, 0, 0, 0, 0, 0, 0, 0xee, 0]
    );
  }

  #[test]
  fn keep_primitives_when_gate_or_rounding_depends_on_log_precision() {
    let row = StereoMapVisualEntry {
      pl: vec![1_000_000., 1.],
      pr: vec![0., 0.],
      c: vec![0., 0.],
    };
    assert!(pack(&row).is_none()); // exactly 60 dB below the row peak
    assert!(db(1000.5 / 4092. * 192. - 128.).is_none());
  }

  #[test]
  fn near_cancellation_stays_finite_at_the_original_history_precision() {
    let row = StereoMapVisualEntry {
      pl: vec![2.2493646e-8; 911],
      pr: vec![2.2496282e-8; 911],
      c: vec![2.249_483e-8; 911],
    };
    let bytes = pack(&row).unwrap();
    assert_eq!(bytes.len(), 5924);
    let ratio = u16::from_le_bytes([bytes[4], bytes[5]]) >> 4;
    // Reference band at 16,781.25 Hz reads -55.2727 dB in history.
    assert_eq!(ratio, 1552);
    assert_eq!(bytes[6 * 911 + 455], 14);
  }
}

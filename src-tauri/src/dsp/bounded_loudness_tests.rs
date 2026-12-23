use super::*;
use crate::dsp::dialogue::DialogueIntegrator;
use crate::dsp::gating::{IntegratedAccumulator, LraAccumulator};

fn compare(bounds: Option<Bounds>, reference: f64) {
  if !reference.is_finite() {
    assert!(bounds.is_none());
    return;
  }
  let b = bounds.expect("available reference");
  assert!(
    b.lo - 1e-7 <= reference && reference <= b.hi + 1e-7,
    "{reference} outside {b:?}"
  );
  let value = b.estimate().expect("uncertain result on ordinary input");
  assert!((value - reference).abs() <= 0.01, "{value} vs {reference}");
}

// Both paths receive identical post-weighting 100 ms programme powers. The
// exact accumulators are outside the storage budget, as are input fixtures.
fn replay(ticks: &[f64], speech: Option<&[bool]>) {
  let mut integrated = Gated::new(true, SLOTS);
  let mut range = Gated::new(false, SLOTS);
  let mut dialogue = Dialogue::new();
  let mut exact_i = IntegratedAccumulator::new();
  let mut exact_l = LraAccumulator::new();
  let mut exact_d = DialogueIntegrator::new();
  let mut recent = [0.0; 4];
  for (index, &e) in ticks.iter().enumerate() {
    let t = index + 1;
    recent[index % 4] = e;
    exact_i.push([e, 0.0]);
    exact_d.push_block([e, 0.0], speech.is_some_and(|m| m[index]));
    if t >= 4 {
      let mean = recent.iter().sum::<f64>() / 4.0;
      integrated.push(level(mean), mean, 1);
    }
    if t >= 30 {
      let win = &ticks[t - 30..t];
      let mean = win.iter().rev().sum::<f64>() / 30.0;
      let st = level(mean);
      exact_l.push(st);
      range.push(st, mean, 1);
      if t.is_multiple_of(10) {
        if let Some(mask) = speech {
          let mut count = 0;
          let mut sum = 0.0;
          for j in t - 30..t {
            if mask[j] && level(ticks[j]) > -70.0 {
              sum += ticks[j];
              count += 1;
            }
          }
          if count > 0 {
            dialogue.push(level(sum / count as f64), count);
          }
        }
      }
    }
    compare(integrated.read(), exact_i.value());
    compare(Some(range.read().unwrap_or_default()), exact_l.value());
    compare(dialogue.read(), exact_d.lra());
  }
}

#[test]
fn live_gate_preserves_the_exact_result_near_the_threshold() {
  let floor = -70.0_f64;
  let mut absolute = Gated::new(true, 4);
  for x in [floor.next_down(), floor, floor.next_up()] {
    absolute.push(x, power(x), 1);
  }
  assert_eq!(absolute.total, 1);
  // The quiet block's level straddles the relative gate. Within the rounding
  // uncertainty the Live interval must contain either possible exact result.
  let gate = -10.691_f64;
  for x in [gate.next_down(), gate, gate.next_up()] {
    let mut live = Gated::new(true, 4);
    live.push(x, 0.1, 1);
    live.push(level(1.9), 1.9, 1);
    let bounds = live.read().unwrap();
    assert!(bounds.lo <= level(1.0) + 1e-8 && bounds.hi >= level(1.9) - 1e-8);
    assert!(bounds.estimate().is_none());
  }
}

#[test]
fn every_tick_matches_exact_during_silence_and_level_changes() {
  let ticks: Vec<_> = (0..900)
    .map(|i| {
      if i < 40 || (340..490).contains(&i) {
        0.0
      } else {
        power(-35.0 + 13.0 * (i as f64 * 0.047).sin())
      }
    })
    .collect();
  let mask: Vec<_> = (0..ticks.len()).map(|i| i % 7 != 0).collect();
  replay(&ticks, Some(&mask));
}

#[test]
fn tiny_pool_reclaims_lists_and_preserves_weighted_ranks() {
  let mut range = Gated::new(false, 4);
  let mut exact = LraAccumulator::new();
  for j in 0..48 {
    for fraction in [0.0, 0.0001, 0.0002] {
      let x = -25.0 + j as f64 * 0.001 + fraction;
      range.push(x, power(x), 1);
      exact.push(x);
      compare(range.read(), exact.value());
    }
  }
  assert!(range.pool.evictions > 0);
  assert!(range.pool.available <= 4);
}

#[test]
fn compressed_intervals_flag_a_distant_percentile_jump() {
  let quiet: Vec<_> = (0..4096)
    .map(|i| power(-43.0 + (i as f64 / 4095.0 - 0.5) * 0.0006))
    .collect();
  let lows: Vec<_> = quiet
    .windows(30)
    .map(|w| w.iter().sum::<f64>() / 30.0)
    .collect();
  let pivot = lows.len() - 1 - 4096 / 9;
  let mut answers = Vec::new();
  for delta in [-0.45, 0.45] {
    let gate = level(lows[pivot]) + delta * (level(lows[pivot + 1]) - level(lows[pivot]));
    let mut base = lows.iter().sum::<f64>();
    let mut coeff = 4096.0 - 29.0;
    for j in 1..30 {
      base += quiet[4096 - 30 + j..].iter().sum::<f64>() / 30.0;
      coeff += j as f64 / 30.0;
    }
    let loud = (power(gate + 20.0) * 8163.0 - base) / coeff;
    let mut input = quiet.clone();
    input.resize(8192, loud);
    let mut candidate = Gated::new(false, SLOTS);
    let mut exact = LraAccumulator::new();
    for win in input.windows(30) {
      let e = win.iter().sum::<f64>() / 30.0;
      candidate.push(level(e), e, 1);
      exact.push(level(e));
    }
    let b = candidate.read().unwrap();
    let answer = exact.value();
    assert!(candidate.pool.merges > 0);
    assert!(b.lo <= answer + 1e-7 && b.hi >= answer - 1e-7);
    assert!(b.estimate().is_none(), "{b:?}");
    answers.push(answer);
  }
  assert!((answers[0] - answers[1]).abs() > 8.0);
}

#[test]
fn fixed_storage_stays_under_budget_with_thirty_days_of_counts() {
  let mut integrated = Gated::new(true, SLOTS);
  let mut range = Gated::new(false, SLOTS);
  let mut dialogue = Dialogue::new();
  let bytes =
    integrated.bytes() + range.bytes() + size_of::<Dialogue>() + size_of_val(&*dialogue.counts);
  assert!(bytes <= 16 * 1024 * 1024, "{bytes}");
  // The synthetic grids in the offline experiment, with repeated observations
  // represented by weights. This checks storage and arithmetic, not elapsed time.
  for (base, days, expected) in [
    (-63.0, 1, [-39.333164725080465, 24.138125, 25.5]),
    (
      -53.0,
      6,
      [-29.73014684649582, 24.630625, 26.679166666666667],
    ),
    (-44.0, 23, [-20.99508213822946, 24.952083333333334, 27.475]),
  ] {
    for j in 0usize..144000 {
      let x = base + ((j * 7919) % 144000) as f64 / 4800.0;
      let e = power(x);
      integrated.push(x, e, 6 * days);
      range.push(x, e, 6 * days);
      if j.is_multiple_of(10) {
        dialogue.push(x, 6 * days * 15);
      }
    }
    compare(integrated.read(), expected[0]);
    compare(range.read(), expected[1]);
    compare(dialogue.read(), expected[2]);
  }
  assert_eq!(integrated.total, 25_920_000);
  assert_eq!(range.total, 25_920_000);
  assert!(integrated.pool.evictions > 0 && range.pool.evictions > 0);
  eprintln!(
    "candidate bytes={bytes} evictions I={} LRA={}",
    integrated.pool.evictions, range.pool.evictions
  );
}

#[test]
#[ignore = "optional 78-file offline energy stream from the Notebook corpus"]
fn official_and_programme_inputs() {
  let path =
    std::env::var_os("PLVS_LOUDNESS_TICKS").expect("set PLVS_LOUDNESS_TICKS to the JSONL input");
  let data = std::fs::read_to_string(path).unwrap();
  let mut files = 0;
  for line in data.trim_start_matches('\u{feff}').lines() {
    let (_, name, ticks, mask): (String, String, Vec<f64>, Option<Vec<bool>>) =
      serde_json::from_str(line).unwrap();
    eprintln!("checking {name}");
    replay(&ticks, mask.as_deref());
    files += 1;
  }
  assert_eq!(files, 78);
}

// Opt-in because timings are machine-dependent. Each path gets the same
// 100 ms powers. Keep the timing samples and oracle outside the candidate.
#[test]
#[ignore = "offline timing comparison, run alone after capture"]
fn update_and_query_cost() {
  use std::hint::black_box;
  use std::time::Instant;
  let mut candidate_i = Gated::new(true, SLOTS);
  let mut candidate_l = Gated::new(false, SLOTS);
  let mut candidate_d = Dialogue::new();
  let mut exact_i = IntegratedAccumulator::new();
  let mut exact_l = LraAccumulator::new();
  let mut exact_d = DialogueIntegrator::new();
  let mut times: [Vec<u128>; 3] = std::array::from_fn(|_| Vec::with_capacity(180_000));
  let mut ring = [0.0; 30];
  let mut recent = [0.0; 4];
  for j in 0usize..180_000 {
    let e = power(-48.0 + (j * 7919 % 180_000) as f64 / 6000.0);
    ring[j % 30] = e;
    let st = ring.iter().sum::<f64>() / 30.0;
    let short = level(st);
    let start = Instant::now();
    exact_i.push([e, 0.0]);
    if j >= 29 {
      exact_l.push(short);
    }
    exact_d.push_block([e, 0.0], true);
    black_box((exact_i.value(), exact_l.value(), exact_d.lra()));
    times[0].push(start.elapsed().as_nanos());
    let before = candidate_i.pool.evictions + candidate_l.pool.evictions;
    let start = Instant::now();
    recent[j % 4] = e;
    if j >= 3 {
      let mean = recent.iter().sum::<f64>() / 4.0;
      candidate_i.push(level(mean), mean, 1);
    }
    if j >= 29 {
      candidate_l.push(short, st, 1);
      if (j + 1).is_multiple_of(10) {
        candidate_d.push(short, 30);
      }
    }
    black_box((candidate_i.read(), candidate_l.read(), candidate_d.read()));
    let duration = start.elapsed().as_nanos();
    let reclaimed = candidate_i.pool.evictions + candidate_l.pool.evictions > before;
    times[1 + usize::from(reclaimed)].push(duration);
  }
  for (name, mut data) in ["exact", "bounded", "bounded with eviction"]
    .into_iter()
    .zip(times)
  {
    data.sort_unstable();
    let n = data.len();
    if n > 0 {
      eprintln!(
        "{name}: n={n} median={} ns p99={} ns max={} ns",
        data[n / 2],
        data[n * 99 / 100],
        data[n - 1]
      );
    } else {
      eprintln!("{name}: no samples");
    }
  }
}

#[test]
fn precision_flags_follow_the_current_interval() {
  let check = |lo, hi| reading(Some(Bounds { lo, hi }), 0.0, LRA);
  assert_eq!(check(3.041, 3.059).1, 0);
  assert_eq!(check(3.01, 3.04).1, 0);
  assert_eq!(check(3.01, 3.09).1, LRA);
  assert_eq!(check(3.01, 3.13), (f64::NEG_INFINITY, LRA));
  assert_eq!(check(3.11, 3.12).1, 0);
  assert_eq!(reading(None, 0.0, LRA), (0.0, 0));
}

#[test]
fn overflow_preserves_extrema_without_indexing_outside_storage() {
  let mut dialogue = Dialogue::new();
  dialogue.push(-23.0, 30);
  dialogue.push(95.0, 30);
  assert_eq!(dialogue.value(), (f64::NEG_INFINITY, DIALOGUE));
  let mut integrated = Gated::new(true, 0);
  for x in [31.0, 60.0] {
    integrated.push(x, power(x), 1);
  }
  assert_eq!(reading(integrated.read(), 0.0, INTEGRATED).1, INTEGRATED);
}

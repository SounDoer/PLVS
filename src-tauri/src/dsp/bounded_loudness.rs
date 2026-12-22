//! Fixed-storage Live session statistics. File analysis keeps the exact order trees.
//! Counts use Fenwick trees. A bin keeps its extrema even if its sorted list of
//! intervals is reclaimed. Disjoint pools let I and LRA run without shared state.
use super::gating::lufs_from_mean_squares;
#[cfg(test)]
use std::mem::{size_of, size_of_val};

const BINS: usize = 100_001;
const SLOTS: usize = 95_000;
const MAX_DETAIL: usize = 512;
const HALF: f64 = 0.0005;
const EPS: f64 = 1e-9;
const LOST: u32 = u32::MAX;

fn bin(x: f64) -> usize {
  ((x.clamp(-70.0, 30.0) * 1000.0).round() as i32 + 70_000) as usize
}

fn add<T: Copy + std::ops::AddAssign>(tree: &mut [T], mut i: usize, delta: T) {
  while i < tree.len() {
    tree[i] += delta;
    i |= i + 1;
  }
}

fn prefix<T: Copy + Default + std::ops::AddAssign>(tree: &[T], mut end: usize) -> T {
  let mut sum = T::default();
  while end > 0 {
    sum += tree[end - 1];
    end &= end - 1;
  }
  sum
}

// Return the bin and the zero-based rank within it.
fn select(tree: &[u64], mut rank: u64) -> (usize, u64) {
  let mut start = 0;
  let mut step = tree.len().next_power_of_two();
  while step != 0 {
    let end = start + step;
    if end <= tree.len() && tree[end - 1] <= rank {
      start = end;
      rank -= tree[end - 1];
    }
    step >>= 1;
  }
  assert!(start < tree.len());
  (start, rank)
}

#[derive(Clone, Copy, Default, Debug)]
struct Bounds {
  lo: f64,
  hi: f64,
}

impl Bounds {
  fn point(x: f64) -> Self {
    Self { lo: x, hi: x }
  }

  #[cfg(test)]
  fn estimate(self) -> Option<f64> {
    (self.lo <= self.hi && self.hi - self.lo <= 0.02).then_some((self.lo + self.hi) * 0.5)
  }
}

#[derive(Clone, Copy, Default)]
struct Bin {
  span: Bounds,
  count: u64,
}

#[derive(Clone, Copy, Default)]
struct Detail {
  span: Bounds,
  weight: u64,
  next: u32,
}

// Slot zero terminates lists. Storage is allocated once, including the free list.
struct Pool {
  entries: Box<[Detail]>,
  heads: Box<[u32]>,
  active: Box<[u64]>,
  cursor: usize,
  free: u32,
  available: usize,
  merges: usize,
  evictions: usize,
}

impl Pool {
  fn new(slots: usize) -> Self {
    let mut entries = vec![Detail::default(); slots + 1].into_boxed_slice();
    for (i, d) in entries.iter_mut().enumerate().skip(1) {
      d.next = (i - 1) as u32;
    }
    Self {
      entries,
      heads: vec![0; BINS].into_boxed_slice(),
      active: vec![0; BINS.div_ceil(64)].into_boxed_slice(),
      cursor: 0,
      free: slots as u32,
      available: slots,
      merges: 0,
      evictions: 0,
    }
  }

  fn recycle(&mut self, p: u32) {
    self.entries[p as usize].next = self.free;
    self.free = p;
    self.available += 1;
  }

  fn reserve(&mut self, i: usize, needed: usize) -> bool {
    if self.available >= needed {
      return true;
    }
    // Bound the search cost. Each active list owns at least two entries.
    for _ in 0..32 {
      let word = self.cursor;
      self.cursor = (word + 1) % self.active.len();
      let mut mask = self.active[word];
      if word == i / 64 {
        mask &= !(1u64 << (i % 64));
      }
      if mask == 0 {
        continue;
      }
      let victim = word * 64 + mask.trailing_zeros() as usize;
      let mut p = self.heads[victim];
      while p != 0 {
        let next = self.entries[p as usize].next;
        self.recycle(p);
        p = next;
      }
      self.active[word] &= !(1u64 << (victim % 64));
      self.heads[victim] = LOST;
      self.evictions += 1;
      return true;
    }
    false
  }

  fn insert(&mut self, i: usize, x: f64, w: u64) {
    let id = self.free;
    assert_ne!(id, 0);
    self.free = self.entries[id as usize].next;
    self.available -= 1;
    let mut prev = 0;
    let mut p = self.heads[i];
    while p != 0 && self.entries[p as usize].span.lo < x {
      prev = p;
      p = self.entries[p as usize].next;
    }
    self.entries[id as usize] = Detail {
      span: Bounds::point(x),
      weight: w,
      next: p,
    };
    if prev == 0 {
      self.heads[i] = id;
    } else {
      self.entries[prev as usize].next = id;
    }
    self.active[i / 64] |= 1u64 << (i % 64);
  }

  fn observe(&mut self, i: usize, prior: Bin, x: f64, w: u64) {
    let mut p = self.heads[i];
    if prior.count == 0 || p == LOST {
      return;
    }
    if p == 0 {
      if prior.span.lo == x {
        return;
      }
      if !self.reserve(i, 2) {
        self.heads[i] = LOST;
        return;
      }
      self.insert(i, prior.span.lo, prior.count);
      self.insert(i, x, w);
      return;
    }
    let mut best = 0;
    let mut cost = u64::MAX;
    let mut len = 0;
    while p != 0 {
      let a = self.entries[p as usize];
      if a.span.lo == x && a.span.hi == x {
        self.entries[p as usize].weight += w;
        return;
      }
      if a.next != 0 {
        let pair = a.weight + self.entries[a.next as usize].weight;
        if pair < cost {
          cost = pair;
          best = p;
        }
      }
      len += 1;
      p = a.next;
    }
    if len >= MAX_DETAIL || !self.reserve(i, 1) {
      assert_ne!(best, 0);
      let b = self.entries[best as usize].next;
      let other = self.entries[b as usize];
      let a = &mut self.entries[best as usize];
      a.span.hi = a.span.hi.max(other.span.hi);
      a.weight += other.weight;
      a.next = other.next;
      self.recycle(b);
      self.merges += 1;
    }
    self.insert(i, x, w);
  }

  fn rank(&self, i: usize, mut rank: u64, fallback: Bounds) -> Bounds {
    let mut p = self.heads[i];
    if p == LOST || p == 0 {
      return fallback;
    }
    // Lower endpoints are sorted. Overlap means the upper bound must cover
    // every interval up to this rank.
    let mut hi = f64::NEG_INFINITY;
    while p != 0 {
      let a = self.entries[p as usize];
      hi = hi.max(a.span.hi);
      if rank < a.weight {
        return Bounds { lo: a.span.lo, hi };
      }
      rank -= a.weight;
      p = a.next;
    }
    unreachable!("rank outside detail list")
  }
}

// Internal energy units are linear, with the K-weighting offset removed
// when converting programme energy to LUFS.
fn level(power: f64) -> f64 {
  lufs_from_mean_squares(power, 0.0)
}
fn power(x: f64) -> f64 {
  10.0_f64.powf((x + 0.691) / 10.0)
}

struct Gated {
  bins: Box<[Bin]>,
  counts: Box<[u64]>,
  powers: Box<[f64]>,
  pool: Pool,
  total: u64,
  sum: f64,
}

#[derive(Default)]
struct Accepted {
  n: u64,
  uncertain: u64,
  energy: Bounds,
}

impl Accepted {
  fn include(&mut self, span: Bounds, weight: u64, energy: Bounds, gate: f64) {
    if span.lo > gate + EPS {
      self.n += weight;
      self.energy.lo += energy.lo;
      self.energy.hi += energy.hi;
    } else if span.hi >= gate - EPS {
      self.uncertain += weight;
    }
  }
}

impl Gated {
  fn new(integrated: bool, slots: usize) -> Self {
    Self {
      bins: vec![Bin::default(); BINS].into_boxed_slice(),
      counts: vec![0; BINS].into_boxed_slice(),
      powers: vec![0.0; if integrated { BINS } else { 0 }].into_boxed_slice(),
      pool: Pool::new(slots),
      total: 0,
      sum: 0.0,
    }
  }

  #[cfg(test)]
  fn bytes(&self) -> usize {
    size_of::<Self>()
      + size_of_val(&*self.bins)
      + size_of_val(&*self.counts)
      + size_of_val(&*self.powers)
      + size_of_val(&*self.pool.heads)
      + size_of_val(&*self.pool.entries)
      + size_of_val(&*self.pool.active)
  }

  fn push(&mut self, x: f64, e: f64, w: u64) {
    if !x.is_finite() || x <= -70.0 || w == 0 {
      return;
    }
    let i = bin(x);
    let b = &mut self.bins[i];
    self.pool.observe(i, *b, x, w);
    if b.count == 0 {
      b.span = Bounds::point(x);
    }
    b.span.lo = b.span.lo.min(x);
    b.span.hi = b.span.hi.max(x);
    b.count += w;
    let energy = e * w as f64;
    self.sum += energy;
    self.total += w;
    add(&mut self.counts, i, w);
    add(&mut self.powers, i, energy);
  }

  fn read(&self) -> Option<Bounds> {
    if self.total == 0 {
      return None;
    }
    let integrated = !self.powers.is_empty();
    let gate = level(self.sum / self.total as f64) - if integrated { 10.0 } else { 20.0 };
    let first = bin((gate - EPS).max(-70.0));
    let end = bin((gate + EPS).max(-70.0)) + 1;
    let mut accepted = Accepted {
      n: self.total - prefix(&self.counts, end),
      energy: Bounds::point(if integrated {
        self.sum - prefix(&self.powers, end)
      } else {
        0.0
      }),
      uncertain: 0,
    };
    for i in first..end {
      let b = self.bins[i];
      if b.count == 0 {
        continue;
      }
      let mut p = self.pool.heads[i];
      if p == 0 || p == LOST || b.span.lo > gate + EPS || b.span.hi < gate - EPS {
        accepted.include(
          b.span,
          b.count,
          Bounds::point(if integrated {
            prefix(&self.powers, i + 1) - prefix(&self.powers, i)
          } else {
            0.0
          }),
          gate,
        );
      } else {
        while p != 0 {
          let d = self.pool.entries[p as usize];
          let e = if integrated {
            Bounds {
              lo: power(d.span.lo) * d.weight as f64,
              hi: power(d.span.hi) * d.weight as f64,
            }
          } else {
            Bounds::default()
          };
          accepted.include(d.span, d.weight, e, gate);
          p = d.next;
        }
      }
    }
    let n = accepted.n;
    let m = n + accepted.uncertain;
    // A saturated overflow bin can straddle the gate after detail reclamation.
    if n == 0 {
      return Some(Bounds {
        lo: 0.0,
        hi: f64::INFINITY,
      });
    }
    if integrated {
      return Some(Bounds {
        lo: level((accepted.energy.lo + accepted.uncertain as f64 * power(gate - EPS)) / m as f64),
        hi: level(accepted.energy.hi / n as f64),
      });
    }
    if m < 2 {
      return Some(Bounds::point(0.0));
    }
    // The global rank of either percentile decreases as more quiet
    // observations qualify. Evaluate both extremes of the possible count.
    let q = |p: f64, count: u64| {
      let (i, r) = select(
        &self.counts,
        self.total - count + (p * count as f64).floor() as u64,
      );
      self.pool.rank(i, r, self.bins[i].span)
    };
    Some(Bounds {
      lo: (q(0.95, m).lo - q(0.1, n).hi).max(0.0),
      hi: (q(0.95, n).hi - q(0.1, m).lo).max(0.0),
    })
  }
}

// Bits shared with the Live history and frame wire format. A flagged finite
// value is approximate. A flagged non-finite value has no reliable reading.
pub(super) const INTEGRATED: u8 = 1;
pub(super) const LRA: u8 = 2;
pub(super) const DIALOGUE: u8 = 4;

fn reading(bounds: Option<Bounds>, empty: f64, bit: u8) -> (f64, u8) {
  let Some(Bounds { lo, hi }) = bounds else {
    return (empty, 0);
  };
  let width = hi - lo;
  let midpoint = (lo + hi) * 0.5;
  let tenth = |x: f64| (x * 10.0 + 0.5).floor();
  if !midpoint.is_finite() || !(0.0..=0.1 + 1e-12).contains(&width) {
    (f64::NEG_INFINITY, bit)
  } else if width <= 0.02 + 1e-12 || tenth(lo) == tenth(hi) {
    (midpoint, 0)
  } else {
    (midpoint, bit)
  }
}

pub(super) struct Programme {
  integrated: Gated,
  range: Gated,
}

impl Programme {
  pub(super) fn new() -> Self {
    Self {
      integrated: Gated::new(true, SLOTS),
      range: Gated::new(false, SLOTS),
    }
  }

  pub(super) fn push(&mut self, m: Option<f64>, s: Option<f64>) {
    if let Some(x) = m {
      self.integrated.push(x, power(x), 1);
    }
    if let Some(x) = s {
      self.range.push(x, power(x), 1);
    }
  }

  pub(super) fn read(&self) -> (f64, f64, u8) {
    let (i, a) = reading(self.integrated.read(), f64::NEG_INFINITY, INTEGRATED);
    let (r, b) = reading(self.range.read(), 0.0, LRA);
    (i, r, a | b)
  }
}

// Dialogue blocks already passed the absolute gate. Preserve extrema outside the
// grid so an outlier never silently clips a weighted percentile.
const OFFSET: i32 = 70_000;
const D_BINS: usize = 150_001;
pub(super) struct Dialogue {
  counts: Box<[u64]>,
  total: u64,
  min: f64,
  max: f64,
}
impl Dialogue {
  pub(super) fn new() -> Self {
    Self {
      counts: vec![0; D_BINS].into_boxed_slice(),
      total: 0,
      min: f64::INFINITY,
      max: f64::NEG_INFINITY,
    }
  }
  pub(super) fn push(&mut self, x: f64, w: u64) {
    if !x.is_finite() || w == 0 {
      return;
    }
    self.min = self.min.min(x);
    self.max = self.max.max(x);
    let i = ((x * 1000.0).round() + OFFSET as f64) as usize;
    add(&mut self.counts, i.min(D_BINS - 1), w);
    self.total += w;
  }
  fn read(&self) -> Option<Bounds> {
    if self.total == 0 {
      return None;
    }
    if self.min == self.max {
      return Some(Bounds::point(0.0));
    }
    let q = |p: f64| {
      let i = select(&self.counts, (p * self.total as f64).floor() as u64).0;
      let x = (i as i32 - OFFSET) as f64 / 1000.0;
      Bounds {
        lo: if i == 0 { self.min } else { x - HALF },
        hi: if i == D_BINS - 1 { self.max } else { x + HALF },
      }
    };
    let a = q(0.1);
    let b = q(0.95);
    Some(Bounds {
      lo: (b.lo - a.hi).max(0.0),
      hi: (b.hi - a.lo).max(0.0),
    })
  }
  pub(super) fn value(&self) -> (f64, u8) {
    reading(self.read(), f64::NEG_INFINITY, DIALOGUE)
  }
}

#[cfg(test)]
#[path = "bounded_loudness_tests.rs"]
mod tests;

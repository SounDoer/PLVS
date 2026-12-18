//! Fixed storage on the consumer thread. Sort only when the bridge reports a loss.
pub(super) const WINDOW: usize = 480;

pub(super) struct MeterWindow {
  dsp_us: [u64; WINDOW],
  count: usize,
  peak_queue: usize,
  max_age_us: u64,
}

impl Default for MeterWindow {
  fn default() -> Self {
    Self {
      dsp_us: [0; WINDOW],
      count: 0,
      peak_queue: 0,
      max_age_us: 0,
    }
  }
}

impl MeterWindow {
  pub(super) fn observe_queue(&mut self, depth: usize, age_us: u64) {
    self.peak_queue = self.peak_queue.max(depth);
    self.max_age_us = self.max_age_us.max(age_us);
  }

  pub(super) fn record(&mut self, dsp_us: u64) -> bool {
    self.dsp_us[self.count] = dsp_us;
    self.count += 1;
    self.count == WINDOW
  }

  // Losses can also end a window before it fills, even before the first valid callback.
  pub(super) fn finish(&mut self, lost: bool) -> Option<(usize, u64, usize, u64, u64, u64)> {
    let count = std::mem::take(&mut self.count);
    let depth = std::mem::take(&mut self.peak_queue);
    let age = std::mem::take(&mut self.max_age_us);
    lost.then(|| {
      let samples = &mut self.dsp_us[..count];
      samples.sort_unstable();
      let percentile = |p: usize| {
        if count == 0 {
          0
        } else {
          samples[(count * p).div_ceil(100) - 1]
        }
      };
      (
        depth,
        age,
        count,
        percentile(95),
        percentile(99),
        percentile(100),
      )
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn partial_and_empty_loss_windows_ignore_previous_samples() {
    let mut stats = MeterWindow::default();
    for _ in 0..WINDOW {
      stats.record(999);
    }
    assert_eq!(stats.finish(false), None);
    stats.observe_queue(2, 45);
    stats.record(23);
    stats.record(10);
    assert_eq!(stats.finish(true), Some((2, 45, 2, 23, 23, 23)));
    assert_eq!(stats.finish(true), Some((0, 0, 0, 0, 0, 0)));
  }

  #[test]
  fn reports_only_the_affected_window() {
    let mut stats = MeterWindow::default();
    for (depth, lost) in [(61, false), (4, true), (2, true)] {
      for n in 1..=WINDOW {
        stats.observe_queue(if n == 1 { depth } else { 1 }, depth as u64 * 100);
        assert_eq!(stats.record((WINDOW + 1 - n) as u64), n == WINDOW);
      }
      assert_eq!(
        stats.finish(lost),
        lost.then_some((depth, depth as u64 * 100, WINDOW, 456, 476, 480))
      );
    }
  }
}

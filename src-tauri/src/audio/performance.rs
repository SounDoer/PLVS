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

  pub(super) fn finish(&mut self, lost: bool) -> Option<(usize, u64, u64, u64, u64)> {
    if self.count != WINDOW {
      return None;
    }
    self.count = 0;
    let depth = std::mem::take(&mut self.peak_queue);
    let age = std::mem::take(&mut self.max_age_us);
    lost.then(|| {
      self.dsp_us.sort_unstable();
      (
        depth,
        age,
        self.dsp_us[(WINDOW * 95).div_ceil(100) - 1],
        self.dsp_us[(WINDOW * 99).div_ceil(100) - 1],
        self.dsp_us[WINDOW - 1],
      )
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn reports_only_the_affected_window() {
    let mut stats = MeterWindow::default();
    for (depth, lost) in [(61, false), (4, true), (2, true)] {
      for n in 1..=WINDOW {
        stats.observe_queue(if n == 1 { depth } else { 1 }, depth as u64 * 100);
        assert_eq!(stats.record((WINDOW + 1 - n) as u64), n == WINDOW);
        if n < WINDOW {
          assert!(stats.finish(lost).is_none());
        }
      }
      assert_eq!(
        stats.finish(lost),
        lost.then_some((depth, depth as u64 * 100, 456, 476, 480))
      );
    }
  }
}

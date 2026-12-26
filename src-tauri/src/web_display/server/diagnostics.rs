//! Optional per-socket timings. Never log peer data or arbitrary browser text.
use super::{Arc, Duration, Instant, Ordering, PageCounters};

#[derive(serde::Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Report {
  #[serde(rename = "stats")]
  Stats {
    window_ms: u32,
    frames: u32,
    bytes: u32,
    late_arrivals: u32,
    max_arrival_gap_ms: u32,
    processing_ms: u32,
    max_processing_ms: u32,
    paints: u32,
    long_paints: u32,
    max_paint_gap_ms: u32,
    updates: u32,
    max_update_gap_ms: u32,
  },
}

pub(super) struct Reports {
  number: u64,
  counters: Arc<PageCounters>,
  last: Option<Instant>,
}

impl Reports {
  pub(super) fn new(number: u64, counters: Arc<PageCounters>) -> Self {
    Self {
      number,
      counters,
      last: None,
    }
  }

  pub(super) fn receive(&mut self, payload: &[u8], now: Instant) -> Option<String> {
    if payload.len() > 768
      || self
        .last
        .is_some_and(|last| now.duration_since(last) < Duration::from_secs(4))
    {
      return None;
    }
    let Report::Stats {
      window_ms,
      frames,
      bytes,
      late_arrivals,
      max_arrival_gap_ms,
      processing_ms,
      max_processing_ms,
      paints,
      long_paints,
      max_paint_gap_ms,
      updates,
      max_update_gap_ms,
    } = serde_json::from_slice(payload).ok()?;
    if !(4000..=60000).contains(&window_ms) {
      return None;
    }
    self.last = Some(now);
    // Host totals stay cumulative across hidden tabs and skipped reports.
    let queued = self.counters.queued.load(Ordering::Relaxed);
    let deferred = self.counters.deferred.load(Ordering::Relaxed);
    let number = self.number;
    Some(format!(
      "Web Display page={number} window_ms={window_ms} queued_total={queued} deferred_total={deferred} received={frames} bytes={bytes} late_arrivals={late_arrivals} max_arrival_ms={max_arrival_gap_ms} processing_ms={processing_ms} max_processing_ms={max_processing_ms} raf={paints} long_raf={long_paints} max_raf_ms={max_paint_gap_ms} updates={updates} max_update_ms={max_update_gap_ms}"
    ))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_bounded_numeric_reports_reach_the_log_at_most_once_per_interval() {
    let mut reports = Reports::new(3, Arc::new(PageCounters::default()));
    let now = Instant::now();
    let stats = serde_json::json!({
      "type":"stats","windowMs":5000,"frames":240,"bytes":5000000,"lateArrivals":2,
      "maxArrivalGapMs":180,"processingMs":120,"maxProcessingMs":12,"paints":300,
      "longPaints":1,"maxPaintGapMs":67,"updates":201,"maxUpdateGapMs":110
    });
    for invalid in [
      serde_json::json!({"peer":"private"}),
      serde_json::json!({"type":"hello"}),
      serde_json::json!({"frames":"private"}),
      serde_json::json!({"windowMs":0}),
    ] {
      let mut bad = stats.clone();
      bad
        .as_object_mut()
        .unwrap()
        .extend(invalid.as_object().unwrap().clone());
      assert!(reports.receive(bad.to_string().as_bytes(), now).is_none());
    }
    assert!(reports.receive(b"not json", now).is_none());
    assert!(reports.receive(&[b' '; 769], now).is_none());
    reports.counters.queued.store(250, Ordering::Relaxed);
    reports.counters.deferred.store(10, Ordering::Relaxed);
    let payload = stats.to_string();
    let line = reports.receive(payload.as_bytes(), now).unwrap();
    assert_eq!(line, "Web Display page=3 window_ms=5000 queued_total=250 deferred_total=10 received=240 bytes=5000000 late_arrivals=2 max_arrival_ms=180 processing_ms=120 max_processing_ms=12 raf=300 long_raf=1 max_raf_ms=67 updates=201 max_update_ms=110");
    assert!(reports.receive(payload.as_bytes(), now).is_none());
    assert!(reports
      .receive(payload.as_bytes(), now + Duration::from_secs(5))
      .is_some());
  }
}

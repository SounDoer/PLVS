//! Opt-in desktop comparison. Keep the ordinary JS intake as an independent oracle.
//! One short capture epoch, with only the Spectrum family mirrored to a private file.
use super::{
  history_blocks::{Blocks, Series, CAP},
  history_handoff::{self, Cursor, Producer, Sink},
};
use crate::ipc::types::{SpectrumVisualEntry, VisualHistEntry};
use std::{
  collections::{HashMap, HashSet},
  fs::File,
  sync::{Arc, Mutex},
  time::Instant,
};

type Rows = HashMap<String, SpectrumVisualEntry>;
type Index = HashMap<String, Series>;

struct Cut {
  file: Arc<File>,
  keys: Index,
  sequence: u64,
}

#[derive(Default)]
struct Views {
  live: Option<Arc<Cut>>,
  frozen: Option<(u32, Arc<Cut>)>,
}

#[derive(Default)]
pub(crate) struct Probe {
  views: Mutex<Arc<Mutex<Views>>>,
  retention: Arc<Mutex<Option<Retention>>>,
}

struct Retention {
  keys: HashSet<String>,
  grace_ms: u64,
  window_ms: u64,
}

// Retention belongs to the union of open panels, even if the current
// channel layout or Dock suppresses computation of some keys.
#[tauri::command]
pub(crate) fn history_probe_retention(
  probe: tauri::State<'_, Probe>,
  keys: HashSet<String>,
  grace_ms: u64,
  window_ms: u64,
) -> Result<(), String> {
  *probe.retention.lock().map_err(|_| "history unavailable")? = Some(Retention {
    keys,
    grace_ms,
    window_ms,
  });
  Ok(())
}

struct Writer {
  file: Blocks,
  reader: Arc<File>,
  grid: Vec<f64>,
  index: Index,
  retention: Arc<Mutex<Option<Retention>>>,
  views: Arc<Mutex<Views>>,
  capacity: usize,
  lost: u64,
  count: u64,
}

pub(crate) struct Capture(Producer<(u64, Rows)>);

impl Probe {
  pub(crate) fn start(&self, sample_rate: u32) -> Option<Capture> {
    let file = tempfile::tempfile().ok()?;
    let reader = Arc::new(file.try_clone().ok()?);
    let views = Arc::new(Mutex::new(Views::default()));
    *self.views.lock().ok()? = views.clone();
    let writer = Writer {
      file: Blocks::from_file(file),
      reader,
      grid: crate::dsp::spectrum_band_centers(sample_rate as f64),
      index: Index::new(),
      retention: self.retention.clone(),
      views,
      capacity: std::env::var("PLVS_HISTORY_ROWS")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|n| *n > 0)
        .unwrap_or(CAP),
      lost: 0,
      count: 0,
    };
    let (producer, _worker) = history_handoff::start(64, 2 * 1024 * 1024, writer);
    Some(Capture(producer))
  }
}

impl Capture {
  pub(crate) fn offer(&mut self, tick: &VisualHistEntry) {
    let bytes = tick
      .spectrum_by_key
      .iter()
      .map(|(key, s)| key.len() + 4 * (s.smooth_db.len() + s.smooth_db_b.len()))
      .sum();
    self
      .0
      .offer(bytes, || (tick.timestamp_ms, tick.spectrum_by_key.clone()));
  }
  pub(crate) fn clear(&mut self) {
    self.0.clear();
  }
}

impl Sink<(u64, Rows)> for Writer {
  fn reset(&mut self, _: u64) {
    self.index.clear();
    if let Ok(mut state) = self.views.lock() {
      *state = Views::default();
    }
  }
  fn append(&mut self, at: Cursor, (time, rows): (u64, Rows)) -> bool {
    for (key, row) in rows {
      if row.smooth_db.is_empty() {
        continue;
      }
      if row.smooth_db.len() != self.grid.len()
        || (!row.smooth_db_b.is_empty() && row.smooth_db_b.len() != self.grid.len())
      {
        return false;
      }
      if !self.index.contains_key(&key) && self.index.len() >= 8 {
        return false;
      }
      if self
        .index
        .entry(key)
        .or_default()
        .append_bounded(&mut self.file, time, &self.grid, &row, self.capacity)
        .is_err()
      {
        return false;
      }
    }
    {
      let Ok(policy) = self.retention.lock() else {
        return false;
      };
      if let Some(policy) = policy.as_ref() {
        self.index.retain(|key, series| {
          series.keep(
            time,
            policy.keys.contains(key),
            policy.grace_ms,
            policy.window_ms,
          )
        });
      }
    }
    self.count += 1;
    let cut = Arc::new(Cut {
      file: self.reader.clone(),
      keys: self.index.clone(),
      sequence: at.sequence,
    });
    let Ok(mut state) = self.views.lock() else {
      return false;
    };
    state.live = Some(cut);
    true
  }
  fn gap(&mut self, first: u64, last: u64) {
    self.lost += last - first + 1;
  }
}

impl Drop for Writer {
  fn drop(&mut self) {
    eprintln!(
      "HISTORY_WRITER rows={} lost={} bytes={} keys={}",
      self.count,
      self.lost,
      self.reader.metadata().map_or(0, |m| m.len()),
      self.index.len()
    );
  }
}

#[derive(serde::Serialize)]
struct Sample {
  key: String,
  time: u64,
  values: Vec<i16>,
  peak: Vec<i16>,
  bands: usize,
  from_file: bool,
}

#[tauri::command]
pub(crate) async fn history_probe(
  app: tauri::AppHandle,
  token: u32,
  time: Option<u64>,
  through: Option<f64>,
  report: Option<String>,
  page: Option<bool>,
  viewport: Option<[f64; 2]>,
) -> Result<tauri::ipc::InvokeResponseBody, String> {
  use tauri::Manager;
  let probe = app.try_state::<Probe>().ok_or("probe disabled")?;
  if let Some(line) = report {
    if line.len() <= 512 {
      eprintln!("HISTORY_VIEW {}", line.escape_default());
    }
    return Ok(tauri::ipc::InvokeResponseBody::Json("null".into()));
  }
  let views = probe.views.lock().map_err(|_| "probe unavailable")?.clone();
  let cut = {
    let mut state = views.lock().map_err(|_| "history unavailable")?;
    if time.is_none() {
      if state.frozen.as_ref().is_some_and(|(id, _)| *id == token) {
        state.frozen = None;
      }
      return Ok(tauri::ipc::InvokeResponseBody::Json("null".into()));
    }
    if state.frozen.as_ref().is_none_or(|(id, _)| *id != token) {
      let live = state.live.clone().ok_or("no history")?;
      state.frozen = Some((token, live));
    }
    state.frozen.as_ref().ok_or("no cut")?.1.clone()
  };
  let stamp = time.ok_or("missing time")?;
  tauri::async_runtime::spawn_blocking(move ||{
    let started=Instant::now();
    if page == Some(true) {
      let bounds=viewport.filter(|_|std::env::var_os("PLVS_HISTORY_VIEWPORT").as_deref()==Some(std::ffi::OsStr::new("1")));
      return encode_page(&cut,stamp,bounds).map(tauri::ipc::InvokeResponseBody::Raw);
    }
    let mut samples=vec![];
    for (key,series) in &cut.keys {
      let stop=series.times.partition_point(|t|*t<=stamp);
      if stop==0 || series.times[stop-1]!=stamp {continue;}
      let mut rows=series.range(&cut.file,stop-1,stop).map_err(|e|e.to_string())?;
      let prefix=series.times.partition_point(|t|*t as f64<=through.unwrap_or(stamp as f64));
      let peak=series.peak_through(&cut.file,prefix).map_err(|e|e.to_string())?;
      samples.push(Sample{key:key.clone(),time:stamp,values:rows.remove(0),peak,bands:series.bands(),from_file:series.sealed_at(stop-1)});
    }
    Ok(tauri::ipc::InvokeResponseBody::Json(serde_json::json!({"samples":samples,"sequence":cut.sequence,"readUs":started.elapsed().as_micros()}).to_string()))
  }).await.map_err(|e|e.to_string())?
}

// Reuse live frame transport. Rows and prefix peaks stay in packed centi-dB.
fn encode_page(cut: &Cut, stamp: u64, viewport: Option<[f64; 2]>) -> Result<Vec<u8>, String> {
  let started = Instant::now();
  let mut pages = vec![];
  use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
  let mut data = vec![];
  let width: usize = cut.keys.values().map(|s| s.max_row_bytes).sum();
  // Experimental per-view payload budget, independent of retention duration.
  let limit = (8 * 1024 * 1024 / width.max(1)).clamp(1, 2048);
  for (key, series) in &cut.keys {
    let times = &series.times;
    let (start, end) = page_bounds(times, stamp, viewport, limit);
    let rows = series
      .range(&cut.file, start, end)
      .map_err(|e| e.to_string())?;
    let before = series
      .peak_through(&cut.file, start)
      .map_err(|e| e.to_string())?;
    data.push((key, series, start, end, rows, before));
  }
  let mut wire = FrameWire::new();
  for (key, series, start, end, rows, before) in &data {
    let times = &series.times;
    let (start, end) = (*start, *end);
    let prefix = wire.push(WireSection::I16(before));
    let descriptors = rows
      .iter()
      .map(|row| wire.push(WireSection::I16(row)))
      .collect::<Vec<_>>();
    pages.push(serde_json::json!({
      "key": key, "bands": series.bands(), "rows": descriptors, "before": prefix,
      "times": times.range(start..end).copied().collect::<Vec<_>>(),
      "previous": start.checked_sub(1).map(|i| times[i]), "next": times.get(end),
      "sealed": (start..end).take_while(|&i| series.sealed_at(i)).count()
    }));
  }
  let metadata = serde_json::json!({"wireVersion":FRAME_WIRE_VERSION,"pages":pages,"sequence":cut.sequence,"readUs":started.elapsed().as_micros(),"viewport":viewport});
  Ok(wire.encode(&metadata.to_string()))
}

fn page_bounds(
  times: &std::collections::VecDeque<u64>,
  stamp: u64,
  viewport: Option<[f64; 2]>,
  limit: usize,
) -> (usize, usize) {
  let center = times.partition_point(|t| *t < stamp);
  let mut count = 128.min(limit);
  if let Some([left, right]) = viewport.filter(|[a, b]| *a <= stamp as f64 && stamp as f64 <= *b) {
    // Include adjacent ticks so nearest-row and prefix selection agree at both edges.
    let start = times
      .partition_point(|t| (*t as f64) < left)
      .saturating_sub(1);
    let end = (times.partition_point(|t| (*t as f64) <= right) + 1).min(times.len());
    if end - start <= limit {
      return (start, end);
    }
    count = limit;
  }
  let end = (center + count / 2).max(count).min(times.len());
  (end.saturating_sub(count), end)
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn packed_minute_uses_observed_plane_counts_and_retains_prefix_after_rollover() {
    let mut file = Blocks::new();
    let grid = vec![100.; 911];
    let mut keys = Index::new();
    let mut entry = SpectrumVisualEntry {
      smooth_db: vec![-20.; 911],
      smooth_db_b: vec![],
    };
    for i in 0..3200u64 {
      entry.smooth_db.fill(if i == 0 {
        -1.
      } else if i == 1000 {
        -5.
      } else {
        -20.
      });
      entry.smooth_db_b.clear();
      keys
        .entry("combined".into())
        .or_default()
        .append_bounded(&mut file, i * 40, &grid, &entry, 3000)
        .unwrap();
      entry.smooth_db_b.resize(911, -30.);
      keys
        .entry("ms".into())
        .or_default()
        .append_bounded(&mut file, i * 40, &grid, &entry, 3000)
        .unwrap();
    }
    let cut = Cut {
      file: Arc::new(file.file.try_clone().unwrap()),
      keys,
      sequence: 3200,
    };
    assert_eq!(cut.keys["ms"].times.len(), 3000);
    let bytes = encode_page(&cut, 126000, Some([67960., 127960.])).unwrap();
    let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&bytes[4..4 + len]).unwrap();
    let mut offset = (len + 4).next_multiple_of(8);
    for page in meta["pages"].as_array().unwrap() {
      assert_eq!(page["times"].as_array().unwrap().len(), 1502);
      assert_eq!(page["times"][0], 67920);
      assert_eq!(
        i16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap()),
        -500
      );
      offset += page["before"]["len"].as_u64().unwrap() as usize * 2 * 1503;
    }
    assert_eq!(offset, bytes.len());
    assert!(bytes.len() < 9 * 1024 * 1024);
  }

  #[test]
  fn viewport_covers_edges_and_bounds_wide_or_offscreen_requests() {
    let times = (0..5000).map(|i| i * 40).collect();
    assert_eq!(page_bounds(&times, 4000, None, 512), (36, 164));
    assert_eq!(
      page_bounds(&times, 4000, Some([2000., 8000.]), 512),
      (49, 202)
    );
    assert_eq!(
      page_bounds(&times, 40000, Some([0., 199000.]), 512),
      (744, 1256)
    );
    assert_eq!(page_bounds(&times, 4000, Some([0., 100.]), 512), (36, 164));
    assert_eq!(page_bounds(&times, 0, Some([-100., 0.]), 512), (0, 2));
    assert_eq!(
      page_bounds(&times, 200000, Some([199980., 200001.]), 512),
      (4999, 5000)
    );
  }
}

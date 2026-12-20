//! Fill an observed gap in a desktop reader's append-only indexes. Match
//! Spectrum to general rows by observation sequence even at tied timestamps.
use super::{Cut, Session};
use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
use serde_json::json;
use std::collections::HashSet;

#[tauri::command]
pub(crate) async fn live_history_gap(
  session: tauri::State<'_, Session>,
  generation: u64,
  after: u64,
  before: u64,
  keys: HashSet<String>,
) -> Result<tauri::ipc::Response, String> {
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let cut = {
    let state = views.lock().map_err(|_| "history unavailable")?;
    if state.generation != generation {
      return Err("history changed".into());
    }
    state.live.clone().ok_or("history unavailable")?
  };
  tauri::async_runtime::spawn_blocking(move || {
    page(&cut, generation, after, before, &keys).map(tauri::ipc::Response::new)
  })
  .await
  .map_err(|e| e.to_string())?
}

pub(super) fn page(
  cut: &Cut,
  generation: u64,
  after: u64,
  before: u64,
  keys: &HashSet<String>,
) -> Result<Vec<u8>, String> {
  if before <= after || before - after < 2 {
    return Err("invalid history interval".into());
  }
  let width: usize = keys
    .iter()
    .filter_map(|k| cut.keys.get(k))
    .map(|s| s.max_row_bytes)
    .sum();
  // The general timeline has its own 8 MiB limit. Bound appended band rows
  // separately and continue from the last returned sequence.
  let count = (8 * 1024 * 1024 / width.max(1)).clamp(1, 256);
  let (mut rows, more) = cut
    .timeline
    .page(&cut.file, cut.timeline.visible_start(), u64::MAX, after)
    .map_err(|e| e.to_string())?;
  let available = rows.partition_point(|(seq, _)| *seq < before);
  let limited = available > count || (more && available == rows.len());
  rows.truncate(available.min(count));
  let through = if limited {
    rows.last().ok_or("empty history continuation")?.0
  } else {
    cut.timeline.processed_sequence.min(before - 1)
  };
  let mut tracks = Vec::new();
  for key in keys {
    let Some(series) = cut.keys.get(key) else {
      continue;
    };
    let start = series.sequences.partition_point(|&seq| seq <= after);
    let end = series.sequences.partition_point(|&seq| seq <= through);
    if start >= end {
      continue;
    }
    let values = series
      .range(&cut.file, start, end)
      .map_err(|e| e.to_string())?;
    tracks.push((key, series, start, values));
  }
  let mut wire = FrameWire::new();
  let frames = rows
    .iter()
    .map(|(sequence, data)| {
      json!({
        "sequence":sequence, "bytes":wire.push(WireSection::U8(data))
      })
    })
    .collect::<Vec<_>>();
  let mut spectra = vec![];
  for (key, series, start, values) in &tracks {
    for (i, row) in values.iter().enumerate() {
      spectra.push(json!({
        "key":key, "sequence": series.sequences[start+i], "values":wire.push(WireSection::I16(row))
      }));
    }
  }
  let header = json!({
    "wireVersion": FRAME_WIRE_VERSION, "generation":generation,
    "through":through, "frames":frames, "spectra":spectra, "bandCentersHz":cut.grid
  });
  Ok(wire.encode(&header.to_string()))
}

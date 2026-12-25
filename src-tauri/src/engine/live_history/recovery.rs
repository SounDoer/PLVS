//! Fill an observed gap in a desktop reader's append-only indexes. Match
//! Spectrum to general rows by observation sequence even at tied timestamps.
use super::{Cut, Session};
use crate::ipc::wire::{FrameWire, WireSection, FRAME_WIRE_VERSION};
use serde_json::json;
use std::collections::HashSet;

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn live_history_gap(
  window: tauri::WebviewWindow,
  reader_id: Option<u64>,
  session: tauri::State<'_, Session>,
  generation: u64,
  after: u64,
  before: u64,
  keys: HashSet<String>,
  frozen: Option<[u64; 3]>,
  stopped: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
  let permit = super::readers::permit(&window, reader_id)?;
  let views = session
    .views
    .lock()
    .map_err(|_| "history unavailable")?
    .clone();
  let barrier = if stopped == Some(true) && frozen.is_none() {
    let slot = session.stop.lock().map_err(|_| "history unavailable")?;
    slot
      .as_ref()
      .filter(|stop| stop.generation == generation)
      .cloned()
  } else {
    None
  };
  super::readers::read(permit, move || {
    if let Some(completion) = barrier {
      completion.wait()?;
    }
    let cut = {
      let state = views.lock().map_err(|_| "history unavailable")?;
      if state.generation != generation {
        return Err("history changed".into());
      }
      match frozen {
        Some([token, _, _]) => state.selected(token)?,
        None => state.live.clone().ok_or("history unavailable")?,
      }
    };
    page(
      &cut,
      generation,
      after,
      before,
      frozen.map(|[_, start, end]| (start, end)),
      &keys,
    )
    .map(tauri::ipc::Response::new)
  })
  .await
}

pub(super) fn page(
  cut: &Cut,
  generation: u64,
  after: u64,
  before: u64,
  interval: Option<(u64, u64)>,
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
  let (start, end) = interval.unwrap_or((0, u64::MAX));
  let (rows, more) = cut
    .timeline
    .bounded_page(
      &cut.file,
      cut.timeline.visible_start().max(start),
      end,
      after,
      before - 1,
      count,
    )
    .map_err(|e| e.to_string())?;
  let through = if more {
    rows.last().ok_or("empty history continuation")?.0
  } else {
    cut.timeline.processed_sequence.min(before - 1)
  };
  let mut tracks = Vec::new();
  let first = rows.first().map_or(u64::MAX, |row| row.0);
  let last = rows.last().map_or(0, |row| row.0);
  for key in keys {
    let Some(series) = cut.keys.get(key) else {
      continue;
    };
    let start = series.sequences.partition_point(|&seq| seq < first);
    let end = series.sequences.partition_point(|&seq| seq <= last);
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
  // Gap repairs request only the reader's current Spectrum keys. A later
  // Snapshot may request a different set within the same retained interval.
  let projected = cut.keys.iter().any(|(key, series)| {
    if keys.contains(key) {
      return false;
    }
    let i = series.sequences.partition_point(|&seq| seq < first);
    series.sequences.get(i).is_some_and(|&seq| seq <= last)
  });
  let header = json!({
    "wireVersion": FRAME_WIRE_VERSION, "generation":generation,
    "historyProjected": projected,
    "through":through, "frames":frames, "spectra":spectra, "bandCentersHz":cut.grid
  });
  Ok(wire.encode(&header.to_string()))
}

import { polarReplayStart } from "../math/vectorscopePolarMath.js";
import { atOrBeforeTimestampIndex } from "./snapshotResolve.js";

// Interior chunks contribute precomputed Hold summaries. Only the selected
// row, the recent fan, its peak boundary and a partially expired first chunk
// can require raw points. Never scan the intervening history.
export function visualDemand(source, time, through) {
  const wanted = new Map();
  if (!source || !Number.isFinite(time)) return wanted;
  for (const family of ["vectorscopeByKey", "stereoMapByKey"]) {
    for (const [key, view] of Object.entries(source[family] ?? {})) {
      if (!view.restoreChunk || !view.length) continue;
      const selected = atOrBeforeTimestampIndex(view, time);
      if (selected < 0 || view.timestampAt(selected) !== time) continue;
      const prefix = atOrBeforeTimestampIndex(view, through);
      const selectedSequence = view._startSequence + selected;
      const last = view._startSequence + prefix;
      const first =
        family === "vectorscopeByKey" && prefix >= 0
          ? view._startSequence + polarReplayStart(view, prefix)
          : last;
      for (const chunk of view._chunks) {
        if (!chunk.archived) continue;
        const start = chunk.sequenceStart;
        const end = start + chunk.rowCount;
        const selectedHere = start <= selectedSequence && selectedSequence < end;
        const prefixHere = prefix >= 0 && start <= last && first < end;
        if (!selectedHere && !prefixHere && start >= view._startSequence) continue;
        wanted.set(chunk, { family, key, view });
      }
    }
  }
  return wanted;
}

// Join overlapping requests from independent panels. Decode each frame
// once and immediately discard everything except the packed display data.
export async function loadVisualChunks(token, wanted, cache, signal, readLiveHistoryRange) {
  const ready = new Map();
  const ranges = [];
  for (const [chunk, { family, key, view }] of wanted) {
    if (cache.has(chunk)) {
      ready.set(chunk, cache.get(chunk));
      continue;
    }
    ranges.push({
      family,
      key,
      stored: chunk,
      retained: Math.max(0, view._startSequence - chunk.sequenceStart),
      start: chunk.timestamps[0],
      end: chunk.timestamps[chunk.rowCount - 1],
      row: 0,
      ...view.restoreChunk(chunk),
    });
  }
  ranges.sort((a, b) => a.start - b.start);
  while (ranges.length) {
    const group = [ranges.shift()];
    let end = group[0].end;
    while (ranges[0]?.start <= end) {
      end = Math.max(end, ranges[0].end);
      group.push(ranges.shift());
    }
    for await (const { rows } of readLiveHistoryRange(token, group[0].start, end, signal)) {
      if (signal.aborted) return null;
      for (const { frame } of rows) {
        const v = frame.visualHistTick;
        if (!v) continue;
        for (const part of group) {
          const { stored, key, family } = part;
          // Pressure can reclaim a leading partial block before this view
          // released its display index. Never substitute silence for a gap.
          while (part.row < part.retained && stored.timestamps[part.row] < v.timestampMs) {
            part.row++;
            part.chunk.firstAvailable = part.row;
          }
          const row = part.row;
          if (row >= stored.rowCount || stored.timestamps[row] !== v.timestampMs) continue;
          if (part.write(row, v[family]?.[key])) part.row++;
        }
      }
    }
    if (signal.aborted) return null;
    for (const part of group) {
      if (part.row === part.stored.rowCount) ready.set(part.stored, part.chunk);
    }
  }
  return ready;
}

export function visualViews(wanted, current, result) {
  const views = new Map();
  if (!wanted.size) return views;
  for (const { view } of wanted.values()) {
    if (views.has(view)) continue;
    if (
      !current ||
      !result.chunks ||
      [...wanted].some(([chunk, request]) => request.view === view && !result.chunks.has(chunk))
    ) {
      views.set(view, { readState: current ? "failed" : "pending" });
      continue;
    }
    const chunks = view._chunks.map((c) => result.chunks.get(c) ?? c);
    views.set(
      view,
      Object.assign(Object.create(Object.getPrototypeOf(view)), view, { _chunks: chunks })
    );
  }
  return views;
}

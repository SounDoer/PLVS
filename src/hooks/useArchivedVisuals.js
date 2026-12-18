import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { readLiveHistoryRange } from "../ipc/commands.js";
import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";

// Interior chunks contribute precomputed Hold summaries. Only the selected
// row, its independent peak boundary and a partially expired first chunk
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
      const indices = [selected, prefix];
      if (view._chunks[0]?.sequenceStart < view._startSequence) indices.push(0);
      for (const index of indices) {
        if (index < 0) continue;
        const sequence = view._startSequence + index;
        const chunk = view._chunks.find(
          (c) => c.sequenceStart <= sequence && sequence < c.sequenceStart + c.rowCount
        );
        if (!chunk?.archived) continue;
        wanted.set(chunk, { family, key, view });
      }
    }
  }
  return wanted;
}

// Join overlapping requests from independent panels. Decode each frame
// once and immediately discard everything except the packed display data.
export async function loadVisualChunks(token, wanted, cache, signal) {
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

function sameDemand(a, b) {
  return a.size === b.size && [...a.keys()].every((chunk) => b.has(chunk));
}

export function useArchivedVisuals(source, tokenRef, time, through) {
  const wanted = useMemo(() => visualDemand(source, time, through), [source, time, through]);
  const [result, setResult] = useState(null);
  const pending = useRef(null);
  const inFlight = useRef(Promise.resolve());
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
      setResult(null);
    },
    [source]
  );
  useLayoutEffect(() => {
    if (pending.current && sameDemand(pending.current.wanted, wanted)) return;
    pending.current?.abort();
    pending.current = null;
    if (!wanted.size) return;
    if (result?.source === source && sameDemand(result.wanted, wanted)) return;
    const controller = new AbortController();
    pending.current = { wanted, abort: () => controller.abort() };
    const finish = (chunks) => {
      if (controller.signal.aborted) return;
      pending.current = null;
      setResult({ source, wanted, chunks });
    };
    // Native reads cannot be interrupted. Keep a single request in flight
    // and skip intermediate targets that disappeared while it was running.
    const token = tokenRef.current;
    const cache = (result?.source === source && result.chunks) || new Map();
    inFlight.current = inFlight.current.then(async () => {
      if (controller.signal.aborted) return;
      try {
        finish(await loadVisualChunks(token, wanted, cache, controller.signal));
      } catch {
        finish(null);
      }
    });
  }, [source, wanted, result, tokenRef]);
  return useMemo(() => {
    const views = new Map();
    if (!wanted.size) return views;
    const current = result?.source === source && sameDemand(result.wanted, wanted);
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
  }, [source, wanted, result]);
}

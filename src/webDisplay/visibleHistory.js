import { HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { historyStartSequence, rowAt } from "../lib/historyRow.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";
import { panelHistoryWindow } from "../math/historyMath.js";
import {
  inWindowRange,
  spectrogramTimeWindow,
  spectrogramRenderTimeWindow,
} from "../math/spectrogramTimeline.js";
import { resolveAxisViewport } from "../workspace/axisViewports.js";
import { fields } from "./wire.js";

const sampleMs = HIST_SAMPLE_SEC * 1000;

// Closed intervals of lifetime row numbers. A rolling history retains the
// identity of the overlap even when its logical index zero changes.
export function visibleHistory(state, history, panels) {
  const unavailable = history.historyOff && !history.rollingLive;
  const rows = unavailable ? [] : history.histSourceList;
  const length = rows.length;
  const base = historyStartSequence(rows);
  const file = history.sourceMode === "file";
  const times = new Map();
  const scrollBounds = new Map();
  const remember = (i) => {
    if (i >= 0 && i < length) times.set(i, historyTimestampAt(rows, i));
  };
  const tracks = [];
  for (const { id, moduleId, key, controls } of panels) {
    if (!["loudness", "waveform", "spectrogram"].includes(moduleId)) continue;
    if (unavailable) break;
    const blocks = moduleId === "waveform" ? history.waveformBlocks : null;
    const time = resolveAxisViewport(state, id, "time");
    if (!time || !("windowSec" in time)) continue;
    const { viewport, waveformTime, fileTimeRange } = panelHistoryWindow(
      moduleId,
      rows,
      blocks,
      time,
      file,
      history.historyMaxWindowSec
    );
    const { visibleSamples: width, effectiveOffsetSamples: offset } = viewport;
    if (!file && !blocks) scrollBounds.set(width, viewport.maxOffsetSamples);
    const last = length - 1 - offset;
    // A short final interval may expose an extra Loudness or Waveform row.
    const media = blocks?.length ? null : fileTimeRange;
    const first = Math.max(0, last - width + 1);
    const includePrevious =
      (moduleId === "waveform" || moduleId === "loudness") &&
      media &&
      first > 0 &&
      historyTimestampAt(rows, first - 1) > media.startSec * 1000;
    remember(0);
    remember(length - 1);
    remember(first);
    remember(last);
    // A sparse receiver needs the preceding checkpoint to identify a partial tail.
    if (file) remember(last - 1);
    if (moduleId === "waveform" && (controls.waveformFrequencyColor || controls.waveformCentroid)) {
      const visual = history.visualWaveformHist;
      const range = blocks?.length
        ? waveformTime
        : media
          ? { startMs: media.startSec * 1000, endMs: media.endSec * 1000 }
          : { startMs: historyTimestampAt(rows, first), endMs: historyTimestampAt(rows, last) };
      if (visual?.length && Number.isFinite(range.startMs) && Number.isFinite(range.endMs)) {
        const { startIdx, endIdx } = inWindowRange(visual, range.startMs, range.endMs);
        const origin = historyStartSequence(visual);
        tracks.push({
          id,
          kind: "overlay",
          source: visual,
          first: origin + startIdx,
          last: origin + endIdx,
          read: (n) =>
            fields(
              rowAt(visual, n - origin),
              "timestampMs dominantFrequencyHz spectralCentroidHz tonality"
            ),
        });
      }
    }
    if (moduleId === "spectrogram") {
      const markers = history.frequencyMarkerIndex;
      if (markers && last >= first) {
        tracks.push({
          id,
          kind: "markers",
          source: rows,
          first: base + first,
          last: base + last,
          read: (n) => {
            const index = n - base;
            const marker = markers.query(index, index)[0]?.marker;
            if (!marker) return;
            return { ...fields(marker, "from to"), timestampMs: historyTimestampAt(rows, index) };
          },
        });
      }
      const slab =
        history.selectedOffset >= 0
          ? history.snapshotSpectrumByKey?.[key]
          : history.getSpectrogramSnapsForKey?.(key);
      if (!slab?.length || !length) continue;
      let window = spectrogramTimeWindow(rows, offset, width, sampleMs);
      if (media) {
        window = { oldestMs: media.startSec * 1000, newestMs: media.endSec * 1000 };
      } else if (history.running && history.selectedOffset < 0 && offset === 0) {
        window = spectrogramRenderTimeWindow(window, slab, sampleMs);
      }
      if (!window) continue;
      const { startIdx, endIdx } = inWindowRange(slab, window.oldestMs, window.newestMs);
      const origin = historyStartSequence(slab);
      tracks.push({
        id,
        key,
        kind: "spectrum",
        source: slab,
        first: origin + startIdx,
        last: origin + endIdx,
        bands: slab.bands ?? rowAt(slab, startIdx)?.bands,
        read: (seq) => fields(rowAt(slab, seq - origin), "timestampMs dbList dbListB"),
      });
    } else if (blocks?.length) {
      const { startMs, endMs } = waveformTime;
      const left = Math.max(blocks.firstMs, startMs);
      // Preserve the native extrema for short windows. For a long window
      // aggregate on an absolute grid, with at most 4096 columns per panel.
      const step = Math.max(blocks.period || 1, (endMs - startMs) / 4096);
      tracks.push({
        id,
        kind: "blocks",
        source: blocks,
        step,
        first: Math.floor(left / step),
        last: Math.ceil(endMs / step) - 1,
        read: (seq) =>
          blocks.queryRange(Math.max(left, seq * step), Math.min(endMs, (seq + 1) * step)),
      });
    } else {
      const names =
        moduleId === "loudness"
          ? "timestampMs m st"
          : "timestampMs waveformMin waveformMax waveformSubCount waveformSubPairs";
      tracks.push({
        id,
        kind: moduleId,
        source: rows,
        first: base + first - (includePrevious ? 1 : 0),
        last: base + last,
        read: (seq) => fields(rowAt(rows, seq - base), names),
      });
    }
  }
  return {
    timeline: {
      base,
      length,
      times: [...times],
      scrollBounds: [...scrollBounds],
      blocks: tracks.some((t) => t.kind === "blocks")
        ? fields(history.waveformBlocks, "length firstMs latestMs channels")
        : null,
    },
    tracks: tracks.filter((t) => t.last >= t.first),
  };
}

// New tail and one bounded slice of older rows per publication. A page and
// its current readings travel together. No snapshot or source is retained by
// a viewer cursor beyond its lifetime.
export function historyPage({ timeline, tracks }, previous, backfill = true) {
  const next = new Map();
  let more = false;
  const pages = tracks.map(({ id, kind, key, source, first, last, read, step, bands }) => {
    const trackId = JSON.stringify([kind, id]);
    const prior = previous.get(trackId);
    const limit =
      kind === "spectrum"
        ? Math.max(1, Math.min(32, Math.floor(8192 / (bands?.length || 256))))
        : 128;
    const reset =
      !prior ||
      source !== prior.source ||
      step !== prior.step ||
      last < prior.last ||
      first > prior.last + 1 ||
      last - prior.last >= limit;
    const tail = reset ? last + 1 : Math.max(first, prior.last + 1);
    const edge = reset ? last + 1 : Math.max(first, prior.start);
    const start =
      !reset && (!backfill || prior.retry.size)
        ? edge
        : Math.max(first, edge - (limit - (last - tail + 1)));
    // Cold columns are read asynchronously by the existing reader. Keep the
    // oldest unfinished slice pending, while continuing to send the new tail.
    const changes = new Map();
    const retry = new Set();
    function append(n) {
      const row = read(n);
      if (source.columns?.pending?.size && (!row || kind === "blocks")) retry.add(n);
      if (row || (kind !== "spectrum" && kind !== "markers")) changes.set(n, row);
    }
    if (!reset) {
      for (const n of prior.retry) {
        if (n < first || n > last) continue;
        if (backfill) append(n);
        else retry.add(n);
      }
    }
    const add = (from, to) => {
      for (let n = from; n <= to; n++) append(n);
    };
    add(start, edge - 1);
    add(tail, last);
    if (kind === "blocks" && !reset) {
      // A previously partial tail may now be a whole column.
      add(Math.max(start, prior.last), Math.min(last, prior.last));
      if (start === first) add(first, first);
      if (last !== prior.last) add(last, last);
    }
    if (start > first || retry.size) more = true;
    next.set(trackId, { source, step, start, last, retry });
    return {
      id,
      trackId,
      kind,
      key,
      first,
      last,
      step,
      reset,
      bands: reset ? bands : undefined,
      changes: [...changes].sort(([a], [b]) => a - b),
    };
  });
  return { packet: { timeline, pages }, next, more };
}

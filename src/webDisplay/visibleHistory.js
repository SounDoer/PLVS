import { historyStartSequence, rowAt } from "../lib/historyRow.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";
import {
  panelHistoryWindow,
  firstLoudnessRow,
  firstHistoryRow,
  loudnessPeriodMs,
} from "../math/historyMath.js";
import { inWindowRange, spectrogramWindows } from "../math/spectrogramTimeline.js";
import { resolveAxisViewport } from "../workspace/axisViewports.js";
import { fields, spectrumHistoryRow } from "./wire.js";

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
    const media = blocks?.length ? null : fileTimeRange;
    const first = Math.max(0, last - width + 1);
    const firstScalar =
      moduleId === "loudness"
        ? firstLoudnessRow(rows, last, width, loudnessPeriodMs(history.sourceMode, media, width))
        : moduleId === "waveform" && media
          ? firstHistoryRow(rows, last, width, media.startSec * 1000)
          : first;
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
      const { paint: window } = spectrogramWindows(
        rows,
        slab,
        viewport,
        media,
        history.sourceMode,
        history.running,
        history.selectedOffset
      );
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
        read: (seq) => spectrumHistoryRow(rowAt(slab, seq - origin)),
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
        first: base + firstScalar,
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

// The new tail and older rows share one page budget per track. A page and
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
      first > prior.last + 1;
    // Keep accepted overlap even when the new tail fills or exceeds a page.
    // Remember skipped intervals, never individual rows for a large jump.
    const tail = Math.max(first, last - limit + 1, reset ? first : prior.last + 1);
    const gaps = [];
    function defer(start, end) {
      start = Math.max(first, start);
      if (start > end) return;
      const previousGap = gaps.at(-1);
      if (previousGap?.end === start - 1) previousGap.end = end;
      else gaps.push({ start, end });
    }
    if (reset) defer(first, tail - 1);
    else {
      defer(first, prior.first - 1);
      for (const gap of prior.gaps) defer(gap.start, gap.end);
      defer(prior.last + 1, tail - 1);
    }
    const changes = new Map();
    const retry = new Set();
    function append(n) {
      const row = read(n);
      if (source.columns?.pending?.size && (!row || kind === "blocks")) retry.add(n);
      if (row || (kind !== "spectrum" && kind !== "markers")) changes.set(n, row);
    }
    let remaining = backfill ? limit - (last - tail + 1) : 0;
    if (!reset) {
      for (const n of prior.retry) {
        if (n < first || n > last) continue;
        if (remaining) {
          append(n);
          remaining--;
        } else retry.add(n);
      }
    }
    // Let outstanding archive reads finish before requesting older slices.
    while (remaining && !retry.size && gaps.length) {
      const gap = gaps.at(-1);
      const start = Math.max(gap.start, gap.end - remaining + 1);
      for (let n = start; n <= gap.end; n++) append(n);
      remaining -= gap.end - start + 1;
      if (start === gap.start) gaps.pop();
      else gap.end = start - 1;
    }
    for (let n = tail; n <= last; n++) append(n);
    if (kind === "blocks" && !reset) {
      // A previously partial tail may now be a whole column.
      if (prior.last >= first) append(prior.last);
      if (gaps[0]?.start !== first) append(first);
    }
    if (gaps.length || retry.size) more = true;
    next.set(trackId, { source, step, first, last, gaps, retry });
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

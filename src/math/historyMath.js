import { HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { waveformBlockViewport } from "./waveformMath.js";
import { historyStartSequence, rowAt } from "../lib/historyRow.js";
import { historyTimestampAt, latestHistoryTimestampMs } from "../lib/historyTimestamps.js";
import { spectrogramTimeWindow } from "./spectrogramTimeline.js";

// Scalar rows and waveform blocks share the full requested duration.
// The clock stays anchored to the source while empty history remains blank.
export function liveHistoryAxis(history, waveformTime, viewport, sampleSec, file = false) {
  const latestScalarMs = latestHistoryTimestampMs(history);
  const master =
    !file && !waveformTime && Number.isFinite(latestScalarMs)
      ? spectrogramTimeWindow(
          history,
          viewport.effectiveOffsetSamples,
          viewport.visibleSamples,
          sampleSec * 1000
        )
      : null;
  const startMs = waveformTime?.startMs ?? master?.oldestMs;
  const endMs = waveformTime?.endMs ?? master?.newestMs;
  const offsetSec = master ? (latestScalarMs - endMs) / 1000 : viewport.effectiveOffsetSec;
  const spanSec = endMs > startMs ? (endMs - startMs) / 1000 : viewport.visibleSamples * sampleSec;
  return {
    startMs,
    endMs,
    latestScalarMs,
    offsetSec,
    spanSec,
    clock: (t) => offsetSec + (1 - t) * spanSec,
  };
}

export const LIVE_DISPLAY_ONLY_SEC = 60;

// A frozen view owns its original range. With Off, only the rolling display remains.
export function liveHistoryWindowSec(retentionSec, frozenSec) {
  return frozenSec ?? (retentionSec === 0 ? LIVE_DISPLAY_ONLY_SEC : retentionSec);
}

export const HISTORY_MIN_WINDOW_SEC = 5;
export const HISTORY_MAX_WINDOW_SEC = 7200;

/** Number of segments for the horizontal time-axis tick labels on the loudness history chart. */
export const HISTORY_TIME_TICK_STEPS = 4;

/**
 * One field of one row. A packed history answers this straight out of its column; materialising a
 * whole row per drawn sample would allocate the row object and its three waveform views, and this
 * runs once per visible sample per panel per frame.
 * @param {number} index
 */
function valueAt(entries, index, key) {
  if (!entries) return undefined;
  if (typeof entries.valueAt === "function") return entries.valueAt(index, key);
  return rowAt(entries, index)?.[key];
}

/**
 * Build human-readable time labels (e.g. `0s`, `1m30s`) along the history X axis.
 * @param {number} historyOffsetSec Viewport offset in seconds (older samples to the left).
 * @param {number} windowSec Visible window width in seconds (may be clamped by caller for UI consistency).
 */
export function buildHistoryTimeAxisLabels(historyOffsetSec, windowSec) {
  const ticks = [];
  for (let i = 0; i <= HISTORY_TIME_TICK_STEPS; i++) {
    const sec = Math.round(
      historyOffsetSec + (windowSec * (HISTORY_TIME_TICK_STEPS - i)) / HISTORY_TIME_TICK_STEPS
    );
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      ticks.push(`${m}m${s ? `${s}s` : ""}`);
    } else {
      ticks.push(`${sec}s`);
    }
  }
  return ticks;
}

/**
 * Build absolute media-time labels (ascending, left -> right) for the file-mode history X axis.
 * Mirrors `buildHistoryTimeAxisLabels` formatting but counts up from the oldest visible media time
 * (left) to the newest (right), instead of "time ago".
 * @param {number} startSec media time at the left (oldest visible) edge
 * @param {number} endSec media time at the right (newest visible) edge
 */
export function buildMediaTimeAxisLabels(startSec, endSec) {
  const span = Math.max(0, endSec - startSec);
  return makeMediaTimeTicks((fraction) => Math.max(0, startSec + span * fraction));
}

function makeMediaTimeTicks(timeAtFraction) {
  return Array.from({ length: HISTORY_TIME_TICK_STEPS + 1 }, (_, i) => {
    const sec = Math.round(timeAtFraction(i / HISTORY_TIME_TICK_STEPS));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m${s ? `${s}s` : ""}`;
  });
}

/** Media time at a position on a row-indexed chart, including fractional positions between rows. */
export function fileHistoryTimeAtFractionMs(history, offsetSamples, visibleSamples, fraction) {
  const end = (history?.length ?? 0) - 1 - offsetSamples;
  const position = end - (1 - fraction) * Math.max(0, visibleSamples - 1);
  if (position < 0) return 0;
  const index = Math.floor(position);
  const left = historyTimestampAt(history, index);
  const right = historyTimestampAt(history, Math.ceil(position));
  if (!Number.isFinite(left) || !Number.isFinite(right)) return undefined;
  return left + (right - left) * (position - index);
}

export function buildFileHistoryTimeAxisLabels(history, offsetSamples, visibleSamples, sampleSec) {
  return makeMediaTimeTicks(fileAxisClock(history, offsetSamples, visibleSamples, sampleSec));
}

export function fileAxisClock(history, offsetSamples, visibleSamples, sampleSec) {
  return (fraction) => {
    const time = fileHistoryTimeAtFractionMs(history, offsetSamples, visibleSamples, fraction);
    const nominalIndex = history.length - 1 - offsetSamples - (1 - fraction) * (visibleSamples - 1);
    return Number.isFinite(time) ? time / 1000 : Math.max(0, nominalIndex * sampleSec);
  };
}

// Standard File checkpoints close an interval. Only the last one can be
// short. Keep coarser histories and fixtures on their own row-based grid.
export function fileIntervalRange(rows, visibleSamples, offsetSamples, sampleMs) {
  if (!rows?.length) return null;
  const count = rows.length - offsetSamples;
  const endMs = historyTimestampAt(rows, count - 1);
  const previousMs = (count - 1) * sampleMs;
  if (
    !Number.isFinite(endMs) ||
    endMs <= previousMs ||
    endMs > previousMs + sampleMs ||
    (count > 1 &&
      (historyTimestampAt(rows, 0) !== sampleMs ||
        historyTimestampAt(rows, count - 2) !== previousMs))
  )
    return null;
  return {
    startSec: (endMs - visibleSamples * sampleMs) / 1000,
    endSec: endMs / 1000,
    tailScale: (endMs - previousMs) / sampleMs,
  };
}

// One clock across linked panels. Waveform also needs the duration of the last block.
export function filePanelRange(rows, visibleSamples, offsetSamples, sampleSec, waveform = false) {
  if (!rows?.length) return null;
  if (waveform) {
    const interval = fileIntervalRange(rows, visibleSamples, offsetSamples, sampleSec * 1000);
    if (interval) return interval;
  }
  return mediaTimeAxisRangeSec(rows.length, offsetSamples, visibleSamples, sampleSec, rows);
}

export function chartPeriodMs(range, samples, fallback) {
  return range && samples ? ((range.endSec - range.startSec) * 1000) / samples : fallback;
}

/**
 * Media-time range (seconds) covered by the visible window. Use the nominal cadence for data
 * without timestamps.
 * @returns {{ startSec: number, endSec: number }} oldest (left) and newest (right) visible media time
 * @param {number} totalSamples
 * @param {number} effectiveOffsetSamples
 * @param {number} visibleSamples
 * @param {number} sampleSec
 * @param {any} [history]
 */
export function mediaTimeAxisRangeSec(
  totalSamples,
  effectiveOffsetSamples,
  visibleSamples,
  sampleSec,
  history
) {
  if (history?.length) {
    // Regular File rows represent intervals ending at the recorded timestamp.
    // Preserve the final partial interval, including blank space before zero.
    const range = fileIntervalRange(
      history,
      visibleSamples,
      effectiveOffsetSamples,
      sampleSec * 1000
    );
    if (range) return { startSec: range.startSec, endSec: range.endSec };
    const start = fileHistoryTimeAtFractionMs(history, effectiveOffsetSamples, visibleSamples, 0);
    const end = fileHistoryTimeAtFractionMs(history, effectiveOffsetSamples, visibleSamples, 1);
    if (Number.isFinite(start) && Number.isFinite(end)) {
      return { startSec: start / 1000, endSec: end / 1000 };
    }
  }
  const endSec = Math.max(0, (totalSamples - 1 - effectiveOffsetSamples) * sampleSec);
  const startSec = Math.max(0, endSec - (visibleSamples - 1) * sampleSec);
  return { startSec, endSec };
}

export function historySampleCount(history, waveformBlocks, sampleMs) {
  return waveformBlocks?.length
    ? Math.ceil((waveformBlocks.latestMs - waveformBlocks.firstMs) / sampleMs)
    : (history?.length ?? 0);
}

/**
 * @param {number} totalSamples
 * @param {number} historyWindowSec
 * @param {number} historyOffsetSec
 * @param {number} sampleSec
 */
export function getHistoryViewport(
  totalSamples,
  historyWindowSec,
  historyOffsetSec,
  sampleSec,
  maxWindowSec = HISTORY_MAX_WINDOW_SEC
) {
  const safeTotal = Math.max(0, totalSamples);
  const safeMaxWindowSec = Math.max(HISTORY_MIN_WINDOW_SEC, maxWindowSec);
  const clampedWindowSec = Math.max(
    HISTORY_MIN_WINDOW_SEC,
    Math.min(safeMaxWindowSec, historyWindowSec)
  );
  const windowSamples = Math.max(1, Math.round(clampedWindowSec / sampleSec));
  const visibleSamples = windowSamples;
  const maxOffsetSamples = Math.max(0, safeTotal - visibleSamples);
  const effectiveOffsetSamples = Math.max(
    0,
    Math.min(maxOffsetSamples, Math.round(historyOffsetSec / sampleSec))
  );
  return {
    clampedWindowSec,
    windowSamples,
    visibleSamples,
    maxOffsetSamples,
    effectiveOffsetSamples,
    effectiveOffsetSec: effectiveOffsetSamples * sampleSec,
  };
}

/**
 * Merges a target LUFS value into the base tick list, sorts descending, and returns the result.
 * @param {number} targetLufs
 * @param {{ v: number, lb: string }[]} baseTicks
 * @returns {{ v: number, lb: string }[]}
 */
export function buildLoudnessYAxisTicks(targetLufs, baseTicks) {
  const out = [...baseTicks];
  if (!out.some((t) => t.v === targetLufs)) out.push({ v: targetLufs, lb: String(targetLufs) });
  out.sort((a, b) => b.v - a.v);
  return out;
}

// A short final File interval can fit one additional checkpoint inside
// the time window. Keep the nominal width for scaling and decimation.
export function firstHistoryRow(rows, end, samples, startMs) {
  const first = Math.max(0, end - samples + 1);
  return first > 0 && historyTimestampAt(rows, first - 1) > startMs ? first - 1 : first;
}

// The publisher and both path builders must grant the same left-edge point,
// including when a short interval brings the preceding checkpoint into view.
export function firstLoudnessRow(rows, end, samples, periodMs) {
  const startMs = periodMs ? historyTimestampAt(rows, end) - samples * periodMs : Infinity;
  return firstHistoryRow(rows, end, samples, startMs);
}

export function loudnessPeriodMs(sourceMode, fileTimeRange, visibleSamples) {
  return sourceMode === "live"
    ? HIST_SAMPLE_SEC * 1000
    : chartPeriodMs(fileTimeRange, visibleSamples, 0);
}

// Preserve the timestamp of each Live point, including the midpoint of a
// decimation bucket. Use the effective File interval when a media span is available.
export function historyRowFraction(rows, index, end, samples, liveSampleMs) {
  if (!liveSampleMs) return (index - (end - samples + 1)) / Math.max(1, samples - 1);
  const last = historyTimestampAt(rows, end);
  const i = Math.floor(index);
  const left = historyTimestampAt(rows, i);
  const time = i === index ? left : left + (historyTimestampAt(rows, i + 1) - left) * (index - i);
  return Number.isFinite(time) && Number.isFinite(last)
    ? 1 - (last - time) / (samples * liveSampleMs)
    : 1 - (end - index) / samples;
}

/**
 * Decimation grid for a visible window, anchored to absolute row sequence numbers rather than to the
 * window start or the ring index. Absolute row `a` falls in column `floor(a * cols / winSamples)`,
 * so appending a row (or the ring dropping its oldest) only translates the existing columns: their
 * membership, and so their min/max, is unchanged apart from the two partial columns at the edges.
 * @param {number} base lifetime sequence number of index 0 (`historyStartSequence`)
 * @param {number} start first visible index
 * @param {number} end last visible index
 * @param {number} winSamples window width in rows (zoom); fixed while the history scrolls
 * @param {number} cols column budget
 */
function anchoredColumnGrid(base, start, end, winSamples, cols) {
  const firstColumn = Math.floor(((base + start) * cols) / winSamples);
  const lastColumn = Math.floor(((base + end) * cols) / winSamples);
  /** First absolute row of a column; integer arithmetic keeps it consistent with `firstColumn`. */
  const columnStartRow = (/** @type {number} */ column) => Math.ceil((column * winSamples) / cols);
  return {
    firstColumn,
    lastColumn,
    columnOf: (/** @type {number} */ index) => Math.floor(((base + index) * cols) / winSamples),
    /** Visible index range of a column, clipped to the window. */
    rangeOf: (/** @type {number} */ column) => ({
      first: Math.max(start, columnStartRow(column) - base),
      last: Math.min(end, columnStartRow(column + 1) - 1 - base),
    }),
    /** Index-space x of a column: the centre of its full row span, clamped to the window edges. */
    centerOf: (/** @type {number} */ column) =>
      Math.min(
        end,
        Math.max(start, (columnStartRow(column) + columnStartRow(column + 1) - 1) / 2 - base)
      ),
  };
}

/**
 * @param {string} key
 * @param {number} visibleSamples
 * @param {number} effectiveOffsetSamples
 */
export function buildHistoryPath(
  histSourceList,
  key,
  visibleSamples,
  effectiveOffsetSamples,
  toY,
  viewWidth = 600,
  targetColumns = viewWidth,
  liveSampleMs = 0
) {
  if (!histSourceList.length) return "";
  const total = histSourceList.length;
  const winSamples = Math.max(2, visibleSamples);
  const offSamples = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - offSamples;
  const start = firstLoudnessRow(histSourceList, newestVisible, winSamples, liveSampleMs);
  const end = Math.min(total - 1, newestVisible);
  if (end < start) return "";
  const count = end - start + 1;
  if (count < 2) return "";

  const xOf = (/** @type {number} */ idx) =>
    historyRowFraction(histSourceList, idx, newestVisible, winSamples, liveSampleMs) * viewWidth;
  const cols = Math.max(1, Math.floor(targetColumns));

  // Faithful per-sample path when the visible window fits within the pixel budget. Sub-column
  // detail is invisible anyway, so only decimate once samples outnumber columns.
  if (count <= cols) {
    let startPath = true;
    let d = "";
    for (let i = start; i <= end; i++) {
      const y = toY(valueAt(histSourceList, i, key));
      if (!Number.isFinite(y)) {
        startPath = true;
        continue;
      }
      d += `${startPath ? "M" : " L"} ${xOf(i)} ${y}`;
      startPath = false;
    }
    return d;
  }

  // Decimated path: bucket visible samples into ~cols columns and draw a per-column min/max
  // envelope (screen-space Y) so peaks and troughs survive. Node count is bounded by the pixel
  // budget instead of the retained sample count, so zoom-out cost stays flat over long sessions.
  // Columns are anchored to absolute rows so a scrolling history translates instead of shimmering.
  const grid = anchoredColumnGrid(
    historyStartSequence(histSourceList),
    start,
    end,
    winSamples,
    cols
  );
  const columnCount = grid.lastColumn - grid.firstColumn + 1;
  const minY = new Array(columnCount).fill(Infinity);
  const maxY = new Array(columnCount).fill(-Infinity);
  for (let i = start; i <= end; i++) {
    const b = grid.columnOf(i) - grid.firstColumn;
    const y = toY(valueAt(histSourceList, i, key));
    if (!Number.isFinite(y)) continue;
    if (y < minY[b]) minY[b] = y;
    if (y > maxY[b]) maxY[b] = y;
  }

  let d = "";
  let first = true;
  for (let b = 0; b < columnCount; b++) {
    if (minY[b] === Infinity) {
      first = true;
      continue;
    }
    const x = xOf(grid.centerOf(grid.firstColumn + b));
    d += `${first ? "M" : " L"} ${x} ${maxY[b]} L ${x} ${minY[b]}`;
    first = false;
  }
  return d;
}

/**
 * @param {string} key
 * @param {number} visibleSamples
 * @param {number} effectiveOffsetSamples
 */
export function buildHistoryPathFromIndex(
  histSourceList,
  displayIndex,
  key,
  visibleSamples,
  effectiveOffsetSamples,
  toY,
  viewWidth = 600,
  targetColumns = viewWidth
) {
  if (!histSourceList.length) return "";
  const total = histSourceList.length;
  const winSamples = Math.max(2, visibleSamples);
  const offSamples = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - offSamples;
  const oldestVisible = newestVisible - winSamples + 1;
  const start = Math.max(0, oldestVisible);
  const end = Math.min(total - 1, newestVisible);
  if (end < start) return "";
  const count = end - start + 1;
  if (count < 2) return "";

  const xOf = (/** @type {number} */ idx) =>
    ((idx - oldestVisible) / Math.max(1, winSamples - 1)) * viewWidth;
  const cols = Math.max(1, Math.floor(targetColumns));
  if (count <= cols) {
    return buildHistoryPath(
      histSourceList,
      key,
      visibleSamples,
      effectiveOffsetSamples,
      toY,
      viewWidth,
      targetColumns
    );
  }

  displayIndex.beginQueryBatch();
  const retainedStartSequence = displayIndex.retainedStartSequence;
  const rawRowAt = (/** @type {number} */ sequence) =>
    rowAt(histSourceList, sequence - retainedStartSequence);
  const grid = anchoredColumnGrid(
    historyStartSequence(histSourceList),
    start,
    end,
    winSamples,
    cols
  );
  let d = "";
  let first = true;
  for (let column = grid.firstColumn; column <= grid.lastColumn; column += 1) {
    const { first: bucketStart, last: bucketEnd } = grid.rangeOf(column);
    if (bucketEnd < bucketStart) continue;
    const range = displayIndex.queryRange(
      key,
      retainedStartSequence + bucketStart,
      retainedStartSequence + bucketEnd,
      rawRowAt
    );
    if (!range) {
      first = true;
      continue;
    }

    // toY must be monotonic. Applying it to both source extrema and sorting in screen space
    // preserves the reference envelope for both increasing and decreasing chart scales.
    const firstY = toY(range.min);
    const secondY = toY(range.max);
    if (!Number.isFinite(firstY) || !Number.isFinite(secondY)) {
      first = true;
      continue;
    }
    const minY = Math.min(firstY, secondY);
    const maxY = Math.max(firstY, secondY);
    const x = xOf(grid.centerOf(column));
    d += `${first ? "M" : " L"} ${x} ${maxY} L ${x} ${minY}`;
    first = false;
  }
  return d;
}

/**
 * @param {number} visibleSamples
 * @param {number} effectiveOffsetSamples
 */
export function buildLoudnessHistoryPathsFromIndex(
  histSourceList,
  displayIndex,
  visibleSamples,
  effectiveOffsetSamples,
  toY,
  viewWidth = 600,
  targetColumns = viewWidth,
  liveSampleMs = 0
) {
  const empty = { m: "", st: "" };
  if (!histSourceList.length) return empty;
  const total = histSourceList.length;
  const winSamples = Math.max(2, visibleSamples);
  const offSamples = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - offSamples;
  const start = firstLoudnessRow(histSourceList, newestVisible, winSamples, liveSampleMs);
  const end = Math.min(total - 1, newestVisible);
  if (end < start) return empty;
  const count = end - start + 1;
  if (count < 2) return empty;

  const cols = Math.max(1, Math.floor(targetColumns));
  if (count <= cols) {
    return {
      m: buildHistoryPath(
        histSourceList,
        "m",
        visibleSamples,
        effectiveOffsetSamples,
        toY,
        viewWidth,
        targetColumns,
        liveSampleMs
      ),
      st: buildHistoryPath(
        histSourceList,
        "st",
        visibleSamples,
        effectiveOffsetSamples,
        toY,
        viewWidth,
        targetColumns,
        liveSampleMs
      ),
    };
  }

  const xOf = (/** @type {number} */ idx) =>
    historyRowFraction(histSourceList, idx, newestVisible, winSamples, liveSampleMs) * viewWidth;
  displayIndex.beginQueryBatch();
  const retainedStartSequence = displayIndex.retainedStartSequence;
  const rawRowAt = (/** @type {number} */ sequence) =>
    rowAt(histSourceList, sequence - retainedStartSequence);
  const grid = anchoredColumnGrid(
    historyStartSequence(histSourceList),
    start,
    end,
    winSamples,
    cols
  );
  const paths = { m: "", st: "" };
  const pen = { m: false, st: false };
  for (let column = grid.firstColumn; column <= grid.lastColumn; column += 1) {
    const { first: bucketStart, last: bucketEnd } = grid.rangeOf(column);
    if (bucketEnd < bucketStart) continue;
    const range = displayIndex.queryRangeValues(
      retainedStartSequence + bucketStart,
      retainedStartSequence + bucketEnd,
      rawRowAt
    );
    const x = xOf(grid.centerOf(column));
    for (const key of ["m", "st"]) {
      const k = key === "m" ? 0 : 1;
      const a = range ? toY(range.mins[k]) : NaN;
      const b = range ? toY(range.maxes[k]) : NaN;
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        pen[key] = false;
        continue;
      }
      paths[key] += `${pen[key] ? " L" : "M"} ${x} ${Math.max(a, b)} L ${x} ${Math.min(a, b)}`;
      pen[key] = true;
    }
  }
  return paths;
}

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

function timeLabel(sec, vertical) {
  const minutes = Math.floor(sec / 60);
  const parts = [];
  if (vertical && minutes >= 60) parts.push(Math.floor(minutes / 60) + "h");
  const m = vertical ? minutes % 60 : minutes;
  if (m) parts.push(m + "m");
  if (sec % 60 || !minutes) parts.push((sec % 60) + "s");
  return parts.join(vertical ? "\n" : "");
}

/** Use the source clock in both directions. File rows can be irregularly spaced. */
export function adaptiveTimeTicks(clock, extent, vertical, fontPx, reverse = false) {
  const start = clock(0),
    end = clock(1);
  const lo = Math.max(0, Math.min(start, end)),
    hi = Math.max(start, end);
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0 || extent <= 0) return [];
  const lines = hi >= 3600 ? 3 : hi >= 60 ? 2 : 1;
  const budget = vertical ? Math.max(28, lines * fontPx + 10) : Math.max(56, fontPx * 5);
  const count = Math.max(1, Math.floor(extent / budget));
  const step = TIME_STEPS.find((s) => Math.ceil(span / s) <= count) ?? Math.ceil(span / count);
  const ticks = [];
  const first = Math.ceil(lo / step) * step;
  for (let value = first; value <= hi; value += step) {
    let t = (value - start) / (end - start);
    if (t > 0 && t < 1 && Math.abs(clock(t) - value) > 0.0001) {
      let a = 0,
        b = 1;
      for (let i = 0; i < 22; i++) {
        const mid = (a + b) / 2;
        if (clock(mid) < value === end > start) a = mid;
        else b = mid;
      }
      t = (a + b) / 2;
    }
    const label = timeLabel(value, vertical);
    const half = (vertical ? label.split("\n").length * fontPx : label.length * fontPx * 0.62) / 2;
    if (t > 0 && t < 1 && Math.min(t, 1 - t) * extent < half) continue;
    ticks.push({ label, frac: reverse ? 1 - t : t });
  }
  if (!ticks.length)
    ticks.push({ label: timeLabel(Math.max(0, Math.round(end)), vertical), frac: reverse ? 0 : 1 });
  if (start > end) ticks.reverse();
  return ticks.map((tick, key) => ({ ...tick, key }));
}

function liveScrollBound(history, totalSamples, width, sampleMs) {
  const limit = historyTimestampAt(history, 0) + width * sampleMs;
  let hi = Math.min(totalSamples, width);
  if (!(historyTimestampAt(history, hi - 1) >= limit)) return 0;
  let lo = 0;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (historyTimestampAt(history, mid) < limit) lo = mid;
    else hi = mid;
  }
  return totalSamples - 1 - lo;
}

// Resolve one panel against the selected source. Only Waveform may extend
// beyond scalar history. A File owns its duration even in a short viewport.
export function panelHistoryWindow(
  moduleId,
  history,
  waveformBlocks,
  time,
  file,
  retentionSec = HISTORY_MAX_WINDOW_SEC
) {
  const blocks = moduleId === "waveform" ? waveformBlocks : null;
  const sampleMs = HIST_SAMPLE_SEC * 1000;
  const totalSamples = historySampleCount(history, blocks, sampleMs);
  const historyMaxWindowSec = file
    ? Math.max(HISTORY_MIN_WINDOW_SEC, totalSamples * HIST_SAMPLE_SEC)
    : retentionSec;
  const viewport = getHistoryViewport(
    totalSamples,
    time.windowSec,
    time.offsetSec,
    HIST_SAMPLE_SEC,
    historyMaxWindowSec
  );
  // Resume gaps can put the first retained row outside the nominal first
  // window. Find the last end row that still includes it, without scanning.
  if (!file && !blocks && totalSamples > 1) {
    // Sparse web histories share the host's bound for each window width.
    const bound =
      history.scrollBounds?.get(viewport.visibleSamples) ??
      liveScrollBound(history, totalSamples, viewport.visibleSamples, sampleMs);
    if (bound > viewport.maxOffsetSamples) {
      viewport.maxOffsetSamples = bound;
      viewport.effectiveOffsetSamples = Math.min(
        viewport.maxOffsetSamples,
        Math.max(0, Math.round(time.offsetSec / HIST_SAMPLE_SEC))
      );
      viewport.effectiveOffsetSec = viewport.effectiveOffsetSamples * HIST_SAMPLE_SEC;
    }
  }
  const { visibleSamples, effectiveOffsetSamples } = viewport;
  const waveformTime = waveformBlockViewport(
    blocks,
    visibleSamples,
    effectiveOffsetSamples,
    sampleMs
  );
  const fileTimeRange = file
    ? filePanelRange(
        history,
        visibleSamples,
        effectiveOffsetSamples,
        HIST_SAMPLE_SEC,
        moduleId === "waveform"
      )
    : null;
  return { totalSamples, historyMaxWindowSec, viewport, waveformTime, fileTimeRange };
}

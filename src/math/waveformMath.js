import { historyStartSequence, rowAt } from "../lib/historyRow.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";

const MAX_WAVEFORM_SUB_SAMPLES_PER_BUCKET = 16;

/** Carry forward between file checkpoints to keep the legacy envelope continuous. */
function carryForward(mins, maxes, hasData, channelCount, through) {
  const firstJ = hasData.indexOf(true);
  const lastJ = firstJ < 0 ? -1 : Math.max(through, hasData.lastIndexOf(true));
  for (let j = firstJ + 1; firstJ >= 0 && j <= lastJ; j++) {
    if (hasData[j]) continue;
    for (let ch = 0; ch < channelCount; ch++) {
      mins[ch][j] = mins[ch][j - 1];
      maxes[ch][j] = maxes[ch][j - 1];
    }
  }
  return { firstJ, lastJ };
}

// Arithmetic on fractional row positions can land a few ulps either side
// of an exact pixel boundary. Snap only within floating-point roundoff.
function snapColumn(value) {
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= 8 * Number.EPSILON * Math.max(1, Math.abs(value))
    ? nearest
    : value;
}

// A short File tail shifts the opposite edge into a row. Reduce that row
// separately so an indexed whole-row peak cannot leak across the viewport.
function foldFileStart(rows, oldest, step, kStart, mins, maxes, hasData) {
  const entry = Math.floor(oldest);
  const row = rowAt(rows, entry);
  const pairs = row.waveformSubPairs;
  const stride = 2 * mins.length;
  const count = row.waveformSubCount | 0;
  const detailed = count > 0 && pairs?.length >= count * stride;
  const n = detailed ? count : 1;
  const base = historyStartSequence(rows);
  for (let i = 0; i < n; i++) {
    const pos = entry + (i + 0.5) / n;
    if (pos < oldest && Math.abs(pos - oldest) > 8 * Number.EPSILON * rows.length) continue;
    const j = Math.max(0, Math.floor(snapColumn((base + pos) / step)) - kStart);
    for (let ch = 0; ch < mins.length; ch++) {
      const offset = i * stride + ch * 2;
      const lo = detailed ? pairs[offset] : (row.waveformMin?.[ch] ?? 0);
      const hi = detailed ? pairs[offset + 1] : (row.waveformMax?.[ch] ?? 0);
      mins[ch][j] = hasData[j] ? Math.min(mins[ch][j], lo) : lo;
      maxes[ch][j] = hasData[j] ? Math.max(maxes[ch][j], hi) : hi;
    }
    hasData[j] = true;
  }
}

/**
 * Decimate the visible sub-block history to one min/max bucket per device pixel,
 * with bucket boundaries anchored to the absolute (lifetime) row sequence so that
 * scrolling translates the envelope (sub-pixel) instead of re-bucketing. The ring
 * index alone is not enough: once the ring is full it stops growing while rows
 * keep arriving, which would freeze the grid and re-bucket the data every row.
 *
 * Coordinate basis is absolute row space, where `sequenceBase` is the history's
 * `retainedStartSequence` (0 for plain arrays):
 *   absPos(e, s) = sequenceBase + e + (s + 0.5) / subCount
 *
 * @typedef {{waveformSubPairs?: Float32Array|number[], waveformSubCount?: number, waveformMin?: number[], waveformMax?: number[]}} WaveformHistoryRow
 * @param {WaveformHistoryRow[] | { length: number, rowAt: (index: number) => WaveformHistoryRow | undefined, retainedStartSequence?: number }} histSourceList
 *   rows as an array, or a ring-backed history such as LoudnessHistorySlab
 * @param {number} visibleSamples         window width in history entries (zoom)
 * @param {number} effectiveOffsetSamples entries from the live edge (may be fractional)
 * @param {number} channelCount
 * @param {number} pixelWidth             canvas backing-store width in device px (W)
 * @returns {{ mins: number[][], maxes: number[][], bucketCount: number, fracPhase: number, firstBucket: number, lastBucket: number, kStart: number, gaps?: boolean[] | null }}
 *   `kStart` is bucket 0's absolute index: bucket `kStart + j` always covers the same rows.
 */
export function sliceWaveformSubHistory(
  histSourceList,
  visibleSamples,
  effectiveOffsetSamples,
  channelCount,
  pixelWidth,
  tailScale = 1
) {
  const W = Math.max(1, Math.floor(pixelWidth));
  const total = histSourceList.length;
  const windowSamples = Math.max(1, visibleSamples);
  const coordsPerBucket = windowSamples / W;

  const off = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - off + (off === 0 ? tailScale - 1 : 0);
  const oldestVisible =
    off === 0 && tailScale < 1
      ? total - 1 - windowSamples + tailScale
      : newestVisible - windowSamples + 1; // may be negative at startup
  const sequenceBase = historyStartSequence(histSourceList);

  const startPosition = sequenceBase + oldestVisible;
  const endPosition = sequenceBase + newestVisible + 1;
  const firstColumn =
    tailScale < 1 ? snapColumn(startPosition / coordsPerBucket) : startPosition / coordsPerBucket;
  const kStart = Math.floor(firstColumn);
  const kEnd = tailScale < 1 ? kStart + W : Math.floor(endPosition / coordsPerBucket);
  const bucketCount = Math.max(1, kEnd - kStart + 1);
  const fracPhase = firstColumn - kStart;

  const mins = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));
  const maxes = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));

  if (total === 0)
    return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1, kStart };

  const clipped =
    off === 0 && tailScale < 1 && oldestVisible > 0 && !Number.isInteger(oldestVisible);
  const start = Math.max(0, clipped ? Math.ceil(oldestVisible) : Math.floor(oldestVisible));
  const end = Math.min(total - 1, Math.ceil(newestVisible));
  if (end < start)
    return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1, kStart };

  const hasData = new Array(bucketCount).fill(false);
  const stride = 2 * channelCount;

  const fold = (
    /** @type {number} */ j,
    /** @type {number} */ ch,
    /** @type {number} */ mn,
    /** @type {number} */ mx
  ) => {
    if (!hasData[j]) {
      mins[ch][j] = mn;
      maxes[ch][j] = mx;
    } else {
      if (mn < mins[ch][j]) mins[ch][j] = mn;
      if (mx > maxes[ch][j]) maxes[ch][j] = mx;
    }
  };

  for (let e = start; e <= end; e++) {
    const row = rowAt(histSourceList, e);
    const pairs = row.waveformSubPairs;
    const subCount = row.waveformSubCount | 0;
    const wmin = row.waveformMin ?? [];
    const wmax = row.waveformMax ?? [];
    const hasWholeTickBounds = wmin.length > 0 || wmax.length > 0;
    const startPosition = sequenceBase + e;
    const span = e === total - 1 ? tailScale : 1;
    const subSampleDensity = subCount * coordsPerBucket;
    const useWholeTickBounds =
      hasWholeTickBounds &&
      (coordsPerBucket >= 1 || subSampleDensity > MAX_WAVEFORM_SUB_SAMPLES_PER_BUCKET);

    if (!useWholeTickBounds && pairs && subCount > 0 && pairs.length >= subCount * stride) {
      for (let s = 0; s < subCount; s++) {
        const absPos = startPosition + ((s + 0.5) / subCount) * span;
        const column = absPos / coordsPerBucket;
        const j = Math.floor(tailScale < 1 ? snapColumn(column) : column) - kStart;
        if (j < 0 || j >= bucketCount) continue;
        const base = s * stride;
        for (let ch = 0; ch < channelCount; ch++) {
          fold(j, ch, pairs[base + ch * 2], pairs[base + ch * 2 + 1]);
        }
        hasData[j] = true;
      }
    } else {
      const absPos = startPosition + 0.5 * span;
      const j = Math.floor(absPos / coordsPerBucket) - kStart;
      if (j < 0 || j >= bucketCount) continue;
      for (let ch = 0; ch < channelCount; ch++) {
        fold(j, ch, wmin[ch] ?? 0, wmax[ch] ?? 0);
      }
      hasData[j] = true;
    }
  }

  if (clipped)
    foldFileStart(histSourceList, oldestVisible, coordsPerBucket, kStart, mins, maxes, hasData);
  // The partial File interval extends beyond its last checkpoint.
  const through =
    off === 0 && tailScale < 1
      ? Math.ceil(snapColumn(endPosition / coordsPerBucket)) - kStart - 1
      : -1;
  const { firstJ, lastJ } = carryForward(mins, maxes, hasData, channelCount, through);

  return {
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket: firstJ,
    lastBucket: lastJ,
    kStart,
    gaps: null,
  };
}

/**
 * @param {number} bucket
 * @param {number} kStart
 * @param {number} coordsPerBucket
 */
function firstEntryForWholeTickBucket(bucket, kStart, coordsPerBucket) {
  const target = bucket + kStart;
  let entry = Math.floor(target * coordsPerBucket - 0.5);
  while (Math.floor((entry + 0.5) / coordsPerBucket) < target) entry += 1;
  while (Math.floor((entry - 1 + 0.5) / coordsPerBucket) >= target) entry -= 1;
  return entry;
}

/**
 * Match sliceWaveformSubHistory exactly while querying whole-tick bounds from
 * the lossless history index for windows at or beyond one entry per pixel.
 * @param {number} visibleSamples
 * @param {number} effectiveOffsetSamples
 * @param {number} channelCount
 * @param {number} pixelWidth
 */
export function sliceWaveformSubHistoryFromIndex(
  histSourceList,
  index,
  visibleSamples,
  effectiveOffsetSamples,
  channelCount,
  pixelWidth,
  tailScale = 1
) {
  const W = Math.max(1, Math.floor(pixelWidth));
  const total = histSourceList.length;
  const windowSamples = Math.max(1, visibleSamples);
  const coordsPerBucket = windowSamples / W;
  if (index) index.beginQueryBatch();
  if (!index || coordsPerBucket < 1) {
    return sliceWaveformSubHistory(
      histSourceList,
      visibleSamples,
      effectiveOffsetSamples,
      channelCount,
      pixelWidth,
      tailScale
    );
  }

  const off = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - off + (off === 0 ? tailScale - 1 : 0);
  const oldestVisible =
    off === 0 && tailScale < 1
      ? total - 1 - windowSamples + tailScale
      : newestVisible - windowSamples + 1;
  const sequenceBase = historyStartSequence(histSourceList);

  const startPosition = sequenceBase + oldestVisible;
  const endPosition = sequenceBase + newestVisible + 1;
  const firstColumn =
    tailScale < 1 ? snapColumn(startPosition / coordsPerBucket) : startPosition / coordsPerBucket;
  const kStart = Math.floor(firstColumn);
  const kEnd = tailScale < 1 ? kStart + W : Math.floor(endPosition / coordsPerBucket);
  const bucketCount = Math.max(1, kEnd - kStart + 1);
  const fracPhase = firstColumn - kStart;

  const mins = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));
  const maxes = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));
  if (total === 0)
    return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1, kStart };

  const clipped =
    off === 0 && tailScale < 1 && oldestVisible > 0 && !Number.isInteger(oldestVisible);
  const start = Math.max(0, clipped ? Math.ceil(oldestVisible) : Math.floor(oldestVisible));
  const end = Math.min(total - 1, Math.ceil(newestVisible));
  if (end < start)
    return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1, kStart };

  const retainedStart = index.retainedStartSequence;
  const retainedEnd = index.retainedEndSequence - 1;
  if (
    index.hasNaNInRange?.(
      Math.max(retainedStart, retainedStart + start),
      Math.min(retainedEnd, retainedStart + end)
    )
  ) {
    return sliceWaveformSubHistory(
      histSourceList,
      visibleSamples,
      effectiveOffsetSamples,
      channelCount,
      pixelWidth,
      tailScale
    );
  }
  const hasData = new Array(bucketCount).fill(false);

  const tailBucket =
    Math.floor((sequenceBase + total - 1 + tailScale / 2) / coordsPerBucket) - kStart;
  const entryForBucket = (bucket) => {
    const first = firstEntryForWholeTickBucket(bucket, kStart, coordsPerBucket) - sequenceBase;
    // A shorter final row can move its midpoint into the preceding column.
    return tailScale < 1 && bucket > tailBucket ? Math.max(first, total) : first;
  };
  let nextEntry = entryForBucket(0);
  for (let bucket = 0; bucket < bucketCount; bucket += 1) {
    // firstEntryForWholeTickBucket works in absolute rows; convert back to ring indices.
    const firstEntry = Math.max(start, nextEntry);
    nextEntry = entryForBucket(bucket + 1);
    const lastEntry = Math.min(end, nextEntry - 1);
    const firstSequence = Math.max(retainedStart, retainedStart + firstEntry);
    const lastSequence = Math.min(retainedEnd, retainedStart + lastEntry);
    if (firstSequence > lastSequence) continue;

    const result = index.queryRange(firstSequence, lastSequence);
    if (!result) continue;
    for (let channel = 0; channel < channelCount; channel += 1) {
      mins[channel][bucket] = result.mins[channel] ?? 0;
      maxes[channel][bucket] = result.maxes[channel] ?? 0;
    }
    hasData[bucket] = true;
  }

  if (clipped)
    foldFileStart(histSourceList, oldestVisible, coordsPerBucket, kStart, mins, maxes, hasData);
  // The partial File interval extends beyond its last checkpoint.
  const through =
    off === 0 && tailScale < 1
      ? Math.ceil(snapColumn(endPosition / coordsPerBucket)) - kStart - 1
      : -1;
  const { firstJ, lastJ } = carryForward(mins, maxes, hasData, channelCount, through);

  return {
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket: firstJ,
    lastBucket: lastJ,
    kStart,
    gaps: null,
  };
}

/** The visible capture-time range, measured back from the latest complete PCM block. */
export function waveformBlockViewport(history, visibleSamples, offsetSamples, sampleMs) {
  if (!history?.length) return null;
  const endMs = history.latestMs - Math.max(0, offsetSamples) * sampleMs;
  return { startMs: endMs - Math.max(1, visibleSamples) * sampleMs, endMs };
}

/**
 * Project packed capture history onto a stable time grid, one bucket per backing column.
 * Consumers streaming incremental updates can restrict the first sequence they need.
 */
export function sliceWaveformBlockViewport(
  blocks,
  range,
  channels,
  pixelWidth,
  originMs = 0,
  fromBucket = -Infinity
) {
  return projectBlocks(blocks, range, channels, pixelWidth, originMs, fromBucket, null);
}

// One previous projection per mounted lane group. A history only appends and
// evicts complete batches. Replacing it, resizing or changing channels creates
// a new projector. Never write through a result that a pending paint may hold.
export function createWaveformBlockProjector(blocks, channels, pixelWidth) {
  let previous = null;
  return (range) => {
    const span = range.endMs - range.startMs;
    const result = projectBlocks(
      blocks,
      range,
      channels,
      pixelWidth,
      0,
      -Infinity,
      previous?.span === span ? previous : null
    );
    previous = { span, result, latestMs: blocks.latestMs };
    return result;
  };
}

function projectBlocks(
  blocks,
  { startMs, endMs },
  channels,
  pixelWidth,
  originMs,
  fromBucket,
  previous
) {
  const width = Math.max(1, Math.floor(pixelWidth));
  const bucketMs = (endMs - startMs) / width;
  const startPosition = (startMs - originMs) / bucketMs;
  const kStart = Math.max(fromBucket, Math.floor(startPosition));
  const kEnd = Math.ceil((endMs - originMs) / bucketMs) - 1;
  const bucketCount = Math.max(0, kEnd - kStart + 1);
  const mins = Array.from({ length: channels }, () => new Float32Array(bucketCount));
  const maxes = Array.from({ length: channels }, () => new Float32Array(bucketCount));
  const gaps = new Array(bucketCount).fill(false);
  let firstBucket = -1;
  let lastBucket = -1;
  const startOfBucket = (bucket) => originMs + (kStart + bucket) * bucketMs;
  const prior = previous?.result;
  const firstMs = blocks.firstMs;
  for (let column = 0; column < bucketCount; column += 1) {
    const start = Math.max(startMs, startOfBucket(column));
    const end = Math.min(endMs, startOfBucket(column + 1));
    // Only complete interior columns share exactly the same absolute interval.
    // Recheck the retention boundary, the live tail and both viewport edges.
    const old = prior ? kStart + column - prior.kStart : -1;
    const reuse =
      prior &&
      column > 0 &&
      column < bucketCount - 1 &&
      old > 0 &&
      old < prior.bucketCount - 1 &&
      start >= firstMs &&
      end <= previous.latestMs;
    if (reuse) {
      gaps[column] = prior.gaps[old];
      if (gaps[column]) continue;
      for (let ch = 0; ch < channels; ch++) {
        mins[ch][column] = prior.mins[ch][old];
        maxes[ch][column] = prior.maxes[ch][old];
      }
    } else {
      const extrema = end <= firstMs ? null : blocks.queryRange(start, end, channels);
      if (!extrema) {
        gaps[column] = true;
        continue;
      }
      for (let ch = 0; ch < channels; ch++) {
        mins[ch][column] = extrema.mins[ch] ?? 0;
        maxes[ch][column] = extrema.maxes[ch] ?? 0;
      }
    }
    if (firstBucket < 0) firstBucket = column;
    lastBucket = column;
  }
  return {
    mins,
    maxes,
    bucketCount,
    firstBucket,
    lastBucket,
    kStart,
    fracPhase: startPosition - kStart,
    gaps,
    timestampAtBucket: (column) => Math.min(endMs, startOfBucket(column + 1)),
  };
}

// Standard File checkpoints close an interval. Only the last one can be
// short. Keep coarser histories and fixtures on their own row-based grid.
export function fileWaveformRange(rows, visibleSamples, offsetSamples, sampleMs) {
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

/** File projection shares its time grid with the spectral overlay. */
export function sliceWaveformViewport(
  rows,
  index,
  visibleSamples,
  offsetSamples,
  channels,
  pixelWidth,
  range = null
) {
  const result = sliceWaveformSubHistoryFromIndex(
    rows,
    index,
    visibleSamples,
    offsetSamples,
    channels,
    pixelWidth,
    range?.tailScale ?? 1
  );
  const stepMs =
    range && pixelWidth > 0 ? ((range.endSec - range.startSec) * 1000) / pixelWidth : 0;
  return {
    ...result,
    timestampAtBucket: stepMs
      ? (column) =>
          Math.min(
            range.endSec * 1000,
            range.startSec * 1000 + (column + 1 - result.fracPhase) * stepMs
          )
      : null,
  };
}

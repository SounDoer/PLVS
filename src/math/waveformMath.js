import { historyStartSequence, rowAt } from "../lib/historyRow.js";

const MAX_WAVEFORM_SUB_SAMPLES_PER_BUCKET = 16;

/**
 * Longest span, in visual ticks, that one Live row's PCM may cover. A longer gap between two row
 * timestamps means audio stopped arriving (system sleep, an idle source), not that a short block
 * of PCM lasted that long, so the row keeps only this much and the rest stays a gap.
 */
const MAX_LIVE_ROW_SPAN = 4;

function lowerBound(total, positionAt, target) {
  let first = 0;
  let last = total;
  while (first < last) {
    const middle = first + Math.floor((last - first) / 2);
    if (positionAt(middle) < target) first = middle + 1;
    else last = middle;
  }
  return first;
}

/** Use audio timestamps for Live visual rows, whose delivery interval varies with PCM chunking. */
export function liveWaveformGrid(rows, visibleSamples, intervalMs) {
  const total = rows.length;
  const endAt = (index) => rows.timestampAt(index) / intervalMs;
  const startAt = (index) =>
    index > 0 ? Math.max(endAt(index - 1), endAt(index) - MAX_LIVE_ROW_SPAN) : endAt(0) - 1;
  const centerAt = (index) => (startAt(index) + endAt(index)) / 2;
  const endPosition = endAt(total - 1);
  const startPosition = endPosition - visibleSamples;
  const first = Math.min(total - 1, lowerBound(total, endAt, startPosition));
  /** True where no row's PCM covers `position`, between two rows that are too far apart. */
  const inGap = (position) => {
    const next = lowerBound(total, endAt, position);
    return next > 0 && next < total && position < startAt(next);
  };
  return {
    startPosition,
    endPosition,
    first,
    centerAt,
    startAt,
    endAt,
    inGap,
    firstEntryForBucket: (bucket, coordsPerBucket) =>
      lowerBound(total, (index) => Math.floor(centerAt(index) / coordsPerBucket), bucket),
  };
}

/**
 * @param {ReturnType<typeof liveWaveformGrid> | null | undefined} grid
 * @param {number} kStart
 * @param {number} coordsPerBucket
 * @returns {(bucket: number) => boolean}
 */
function gapBucket(grid, kStart, coordsPerBucket) {
  if (!grid) return () => false;
  return (bucket) => grid.inGap((bucket + kStart + 0.5) * coordsPerBucket);
}

/**
 * Carry the envelope forward across empty interior buckets so it stays continuous, except across
 * a Live gap, which stays empty. An empty bucket right after a gap takes the next measured bucket
 * instead, because a resumed row can span several buckets but fills only its centre one. `gaps`
 * marks the gap buckets for the canvas, or is null when the history has none.
 * @param {number[][]} mins
 * @param {number[][]} maxes
 * @param {boolean[]} hasData
 * @param {number} channelCount
 * @param {(bucket: number) => boolean} isGap
 */
function carryForward(mins, maxes, hasData, channelCount, isGap) {
  const firstJ = hasData.indexOf(true);
  const lastJ = hasData.lastIndexOf(true);
  /** @type {boolean[] | null} */
  let gaps = null;
  if (firstJ >= 0) {
    let afterGap = false;
    for (let j = firstJ + 1; j <= lastJ; j++) {
      if (hasData[j]) {
        afterGap = false;
        continue;
      }
      if (isGap(j)) {
        gaps ??= new Array(hasData.length).fill(false);
        gaps[j] = true;
        afterGap = true;
        continue;
      }
      let source = j - 1;
      if (afterGap) {
        source = j + 1;
        while (!hasData[source]) source++; // lastJ has data, so this stops inside the range
      }
      for (let ch = 0; ch < channelCount; ch++) {
        mins[ch][j] = mins[ch][source];
        maxes[ch][j] = maxes[ch][source];
      }
    }
  }
  return { firstJ, lastJ, gaps };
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
 * The Live visual projection instead places those sub-blocks between the two measured tick times.
 *
 * @typedef {{waveformSubPairs?: Float32Array|number[], waveformSubCount?: number, waveformMin?: number[], waveformMax?: number[]}} WaveformHistoryRow
 * @param {WaveformHistoryRow[] | { length: number, rowAt: (index: number) => WaveformHistoryRow | undefined, retainedStartSequence?: number }} histSourceList
 *   rows as an array, or a ring-backed history such as LoudnessHistorySlab
 * @param {number} visibleSamples         window width in history entries (zoom)
 * @param {number} effectiveOffsetSamples entries from the live edge (may be fractional)
 * @param {number} channelCount
 * @param {number} pixelWidth             canvas backing-store width in device px (W)
 * @param {ReturnType<typeof liveWaveformGrid>} [grid]
 * @returns {{ mins: number[][], maxes: number[][], bucketCount: number, fracPhase: number, firstBucket: number, lastBucket: number, kStart: number, gaps?: boolean[] | null }}
 *   `kStart` is bucket 0's absolute index: bucket `kStart + j` always covers the same rows.
 */
export function sliceWaveformSubHistory(
  histSourceList,
  visibleSamples,
  effectiveOffsetSamples,
  channelCount,
  pixelWidth,
  grid
) {
  const W = Math.max(1, Math.floor(pixelWidth));
  const total = histSourceList.length;
  const windowSamples = Math.max(1, visibleSamples);
  const coordsPerBucket = windowSamples / W;

  const off = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - off;
  const oldestVisible = newestVisible - windowSamples + 1; // may be negative at startup
  const sequenceBase = historyStartSequence(histSourceList);

  const startPosition = grid?.startPosition ?? sequenceBase + oldestVisible;
  const endPosition = grid?.endPosition ?? sequenceBase + newestVisible + 1;
  const kStart = Math.floor(startPosition / coordsPerBucket);
  const kEnd = Math.floor(endPosition / coordsPerBucket);
  const bucketCount = Math.max(1, kEnd - kStart + 1);
  const fracPhase = startPosition / coordsPerBucket - kStart;

  const mins = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));
  const maxes = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));

  if (total === 0)
    return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1, kStart };

  const start = grid?.first ?? Math.max(0, Math.floor(oldestVisible));
  const end = grid ? total - 1 : Math.min(total - 1, Math.ceil(newestVisible));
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
    const startPosition = grid ? grid.startAt(e) : sequenceBase + e;
    const entryWidth = grid ? grid.endAt(e) - startPosition : 1;
    const subSampleDensity = (subCount * coordsPerBucket) / entryWidth;
    const useWholeTickBounds =
      hasWholeTickBounds &&
      (coordsPerBucket >= 1 || subSampleDensity > MAX_WAVEFORM_SUB_SAMPLES_PER_BUCKET);

    if (!useWholeTickBounds && pairs && subCount > 0 && pairs.length >= subCount * stride) {
      for (let s = 0; s < subCount; s++) {
        const absPos = startPosition + (entryWidth * (s + 0.5)) / subCount;
        const j = Math.floor(absPos / coordsPerBucket) - kStart;
        if (j < 0 || j >= bucketCount) continue;
        const base = s * stride;
        for (let ch = 0; ch < channelCount; ch++) {
          fold(j, ch, pairs[base + ch * 2], pairs[base + ch * 2 + 1]);
        }
        hasData[j] = true;
      }
    } else {
      const absPos = grid ? grid.centerAt(e) : sequenceBase + e + 0.5;
      const j = Math.floor(absPos / coordsPerBucket) - kStart;
      if (j < 0 || j >= bucketCount) continue;
      for (let ch = 0; ch < channelCount; ch++) {
        fold(j, ch, wmin[ch] ?? 0, wmax[ch] ?? 0);
      }
      hasData[j] = true;
    }
  }

  const { firstJ, lastJ, gaps } = carryForward(
    mins,
    maxes,
    hasData,
    channelCount,
    gapBucket(grid, kStart, coordsPerBucket)
  );

  return {
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket: firstJ,
    lastBucket: lastJ,
    kStart,
    gaps,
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
 * @param {ReturnType<typeof liveWaveformGrid>} [grid]
 */
export function sliceWaveformSubHistoryFromIndex(
  histSourceList,
  index,
  visibleSamples,
  effectiveOffsetSamples,
  channelCount,
  pixelWidth,
  grid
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
      grid
    );
  }

  const off = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - off;
  const oldestVisible = newestVisible - windowSamples + 1;
  const sequenceBase = historyStartSequence(histSourceList);

  const startPosition = grid?.startPosition ?? sequenceBase + oldestVisible;
  const endPosition = grid?.endPosition ?? sequenceBase + newestVisible + 1;
  const kStart = Math.floor(startPosition / coordsPerBucket);
  const kEnd = Math.floor(endPosition / coordsPerBucket);
  const bucketCount = Math.max(1, kEnd - kStart + 1);
  const fracPhase = startPosition / coordsPerBucket - kStart;

  const mins = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));
  const maxes = Array.from({ length: channelCount }, () => new Array(bucketCount).fill(0));
  if (total === 0) return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1 };

  const start = grid?.first ?? Math.max(0, Math.floor(oldestVisible));
  const end = grid ? total - 1 : Math.min(total - 1, Math.ceil(newestVisible));
  if (end < start) return { mins, maxes, bucketCount, fracPhase, firstBucket: -1, lastBucket: -1 };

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
      grid
    );
  }
  const hasData = new Array(bucketCount).fill(false);

  const entryForBucket = grid
    ? (bucket) => grid.firstEntryForBucket(bucket + kStart, coordsPerBucket)
    : (bucket) => firstEntryForWholeTickBucket(bucket, kStart, coordsPerBucket) - sequenceBase;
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

  const { firstJ, lastJ, gaps } = carryForward(
    mins,
    maxes,
    hasData,
    channelCount,
    gapBucket(grid, kStart, coordsPerBucket)
  );

  return {
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket: firstJ,
    lastBucket: lastJ,
    gaps,
  };
}

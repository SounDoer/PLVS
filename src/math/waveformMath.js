import { historyStartSequence, rowAt } from "../lib/historyRow.js";

const MAX_WAVEFORM_SUB_SAMPLES_PER_BUCKET = 16;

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
  const startAt = (index) => (index > 0 ? endAt(index - 1) : endAt(0) - 1);
  const centerAt = (index) => (startAt(index) + endAt(index)) / 2;
  const endPosition = endAt(total - 1);
  const startPosition = endPosition - visibleSamples;
  const first = Math.min(total - 1, lowerBound(total, endAt, startPosition));
  return {
    startPosition,
    endPosition,
    first,
    centerAt,
    startAt,
    endAt,
    firstEntryForBucket: (bucket, coordsPerBucket) =>
      lowerBound(total, (index) => Math.floor(centerAt(index) / coordsPerBucket), bucket),
  };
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
 * @returns {{ mins: number[][], maxes: number[][], bucketCount: number, fracPhase: number, firstBucket: number, lastBucket: number, kStart: number }}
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

  // Carry-forward across empty interior buckets for a continuous envelope.
  const firstJ = hasData.indexOf(true);
  const lastJ = hasData.lastIndexOf(true);
  if (firstJ >= 0) {
    for (let j = firstJ + 1; j <= lastJ; j++) {
      if (!hasData[j]) {
        for (let ch = 0; ch < channelCount; ch++) {
          mins[ch][j] = mins[ch][j - 1];
          maxes[ch][j] = maxes[ch][j - 1];
        }
      }
    }
  }

  return { mins, maxes, bucketCount, fracPhase, firstBucket: firstJ, lastBucket: lastJ, kStart };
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

  const firstJ = hasData.indexOf(true);
  const lastJ = hasData.lastIndexOf(true);
  if (firstJ >= 0) {
    for (let bucket = firstJ + 1; bucket <= lastJ; bucket += 1) {
      if (!hasData[bucket]) {
        for (let channel = 0; channel < channelCount; channel += 1) {
          mins[channel][bucket] = mins[channel][bucket - 1];
          maxes[channel][bucket] = maxes[channel][bucket - 1];
        }
      }
    }
  }

  return {
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket: firstJ,
    lastBucket: lastJ,
  };
}

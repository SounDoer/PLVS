export const POLAR_SAMPLE_WINDOW_MS = 400;
export const POLAR_LEVEL_BIN_COUNT = 64;
// Polar Level aggregates a shorter window than Polar Sample so the leading edge reads as real-time.
// A fast attack pushes rays out to the current level (Ozone's "outer portion for real-time"); the
// release lets them shrink back toward the center. Release is kept moderate rather than long: since
// each direction holds its window peak, a long release would pin every recently-active direction out
// and the fan would look permanently fat. A shorter release lets it breathe with the real energy
// distribution; a slightly slower attack ignores one-off micro-transients that would flare it wide.
export const POLAR_LEVEL_WINDOW_MS = 180;
/** The polar plots' radius scale: full scale of a clipped pair (√2) at the arc, -48 dB at the centre. */
const POLAR_FIXED_EXTENT = Math.SQRT2;
const POLAR_FLOOR_DB = -48;

/** A polar radius as a fraction of the plot's radius, on the fixed dB scale both modes share. */
export function polarRadiusFraction(value) {
  const levelDb = value > 0 ? 20 * Math.log10(value / POLAR_FIXED_EXTENT) : POLAR_FLOOR_DB;
  return Math.max(0, Math.min(1, (levelDb - POLAR_FLOOR_DB) / -POLAR_FLOOR_DB));
}
export const POLAR_LEVEL_ATTACK_MS = 20;
export const POLAR_LEVEL_RELEASE_MS = 220;

const INV_SQRT2 = 1 / Math.sqrt(2);
/** Samples at or below -90 dB are not drawn. */
export const POLAR_SIGNAL_FLOOR_LINEAR = 10 ** (-90 / 20);
const SIGNAL_FLOOR_LINEAR = POLAR_SIGNAL_FLOOR_LINEAR;

function clampSample(value) {
  return Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0));
}

/**
 * @param {number} left
 * @param {number} right
 */
export function projectPairToPolar(left, right) {
  const l = clampSample(left);
  const r = clampSample(right);
  const side = (r - l) * INV_SQRT2;
  const foldedMid = Math.abs((l + r) * INV_SQRT2);
  return {
    x: side,
    y: foldedMid,
    radius: Math.hypot(side, foldedMid),
    angle: Math.atan2(side, foldedMid),
  };
}

export function selectPolarWindow(slab, windowMs = POLAR_SAMPLE_WINDOW_MS) {
  const length = slab?.length ?? 0;
  if (length === 0) return [];
  const newestTs = slab.timestampAt(length - 1);
  if (!Number.isFinite(newestTs)) return [];
  const rows = [];
  for (let index = length - 1; index >= 0; index -= 1) {
    const timestampMs = slab.timestampAt(index);
    if (!Number.isFinite(timestampMs)) break;
    const ageMs = newestTs - timestampMs;
    if (ageMs > windowMs) break;
    const row = slab.rowAt(index);
    if (!row?.pairs?.length) continue;
    rows.push({ pairs: row.pairs, ageMs, timestampMs });
  }
  rows.reverse();
  return rows;
}

export function polarSampleAlpha(ageMs, windowMs = POLAR_SAMPLE_WINDOW_MS) {
  if (!Number.isFinite(ageMs)) return 0;
  if (windowMs <= 0) return ageMs <= 0 ? 1 : 0;
  return 1 - Math.max(0, Math.min(1, ageMs / windowMs));
}

/**
 * @param {number} angle
 * @param {number} binCount
 */
function binIndexForAngle(angle, binCount) {
  const normalized = (angle + Math.PI / 2) / Math.PI;
  return Math.max(0, Math.min(binCount - 1, Math.round(normalized * (binCount - 1))));
}

export function smoothPolarBins(bins) {
  // Valley-filling smooth: lift each bin toward its neighbour average but never below its own value.
  // This de-jags the polygon without ever attenuating a peak, so a concentrated direction (e.g. a
  // mono signal that lands in a single bin) still reaches its true radius instead of being shrunk by
  // the kernel. A plain low-pass would halve an isolated bin (~-6 dB) and make such content read small.
  const output = new Float64Array(bins.length);
  for (let index = 0; index < bins.length; index += 1) {
    const left = bins[Math.max(0, index - 1)];
    const center = bins[index];
    const right = bins[Math.min(bins.length - 1, index + 1)];
    const blended = left * 0.25 + center * 0.5 + right * 0.25;
    output[index] = Math.max(center, blended);
  }
  return output;
}

/**
 * @param {number} pairValueCount
 * @param {number[]} peak
 * @param {number} binCount
 */
export function accumulatePairSourceIntoBins(pairValueCount, pairAt, peak, binCount) {
  for (let index = 0; index + 1 < pairValueCount; index += 2) {
    const point = projectPairToPolar(pairAt(index), pairAt(index + 1));
    if (point.radius <= SIGNAL_FLOOR_LINEAR) continue;
    const bin = binIndexForAngle(point.angle, binCount);
    if (point.radius > peak[bin]) peak[bin] = point.radius;
  }
}

/**
 * @param {number} binCount
 */
function accumulatePairsIntoBins(pairs, peak, binCount) {
  accumulatePairSourceIntoBins(pairs.length, (index) => pairs[index], peak, binCount);
}

export function polarPeaks(rows, binCount = POLAR_LEVEL_BIN_COUNT) {
  const peak = new Float64Array(binCount);
  for (const row of rows ?? []) {
    accumulatePairsIntoBins(row?.pairs ?? [], peak, binCount);
  }
  return peak;
}

export function aggregatePolarLevel(rows, binCount = POLAR_LEVEL_BIN_COUNT) {
  const peak = polarPeaks(rows, binCount);
  // Per-direction peak amplitude: each bin is the loudest sample pointing that way in the window,
  // independent of the other directions. Paired with a full-scale reference (see Polar Scaling) this
  // is Ozone's model — a full-scale sample reaches the arc, real clipping (radius = sqrt(2)) hits it
  // exactly, and nothing overshoots. No magnification, so quiet material is honestly smaller.
  return smoothPolarBins(peak);
}

// A difference in initial radius shrinks at least as fast as release.
// After 40 time constants it is below 7e-18 at full scale. Include the
// preceding window so the first target after that boundary is complete.
const POLAR_REPLAY_MS = 40 * POLAR_LEVEL_RELEASE_MS + POLAR_LEVEL_WINDOW_MS;

export function polarReplayStart(history, index) {
  const startTime = history.timestampAt(index) - POLAR_REPLAY_MS;
  let first = index;
  while (first > 0 && history.timestampAt(first - 1) >= startTime) first--;
  return first;
}

// File Result can resume from the preceding publication on the same history.
// Rebuild only the window overlapping the first new row. A long gap uses the
// same bounded reconstruction as a seek, without retaining any sample rows.
export function polarEnvelopeAt(history, index, resume = null) {
  if (index < 0) return null;
  const continuing =
    resume?.envelope &&
    resume.index < index &&
    history.timestampAt(index) - history.timestampAt(resume.index) <= POLAR_REPLAY_MS;
  const first = continuing ? resume.index + 1 : polarReplayStart(history, index);
  const window = [];
  let envelope = continuing ? resume.envelope : null;
  let previous = history.timestampAt(continuing ? resume.index : first);
  let start = first;
  if (continuing) {
    const cutoff = history.timestampAt(first) - POLAR_LEVEL_WINDOW_MS;
    while (start > 0 && history.timestampAt(start - 1) >= cutoff) start--;
  }
  for (let i = start; i <= index; i++) {
    const time = history.timestampAt(i);
    const row = history.rowAt(i);
    if (!row?.pairs) return null;
    while (window.length && time - window[0].time > POLAR_LEVEL_WINDOW_MS) window.shift();
    window.push({ time, bins: polarPeaks([row]) });
    if (i < first) continue;
    const peak = new Float64Array(POLAR_LEVEL_BIN_COUNT);
    for (const { bins } of window) {
      for (let bin = 0; bin < peak.length; bin++) peak[bin] = Math.max(peak[bin], bins[bin]);
    }
    envelope = updatePolarLevelEnvelope(envelope, smoothPolarBins(peak), time - previous);
    previous = time;
  }
  return envelope;
}

// Hold accumulates raw directional peaks over the available prefix.
// Apply the same spatial smoothing as the moving fan only after merging.
// Rows are bucketed into ~1s groups and one cumulative prefix is stored per completed bucket,
// shrinking the table ~25x versus one entry per row. Lookup starts from the previous bucket's
// prefix and replays at most one bucket, preserving exact selected-time semantics without storing
// every row's envelope.
export const POLAR_LEVEL_MAX_HOLD_BUCKET_ROWS = 25;

export function buildPolarLevelMaxHoldTable(slab, binCount = POLAR_LEVEL_BIN_COUNT) {
  const length = slab?.length ?? 0;
  if (typeof slab?.polarMaxHoldAt === "function" && slab.polarBinCount === binCount) {
    return { length, slab, incremental: true };
  }
  const bucketRows = POLAR_LEVEL_MAX_HOLD_BUCKET_ROWS;
  const bucketCount = Math.ceil(length / bucketRows);
  const table = new Float64Array(bucketCount * binCount);
  const running = new Float64Array(binCount);
  for (let index = 0; index < length; index += 1) {
    accumulatePairsIntoBins(slab.rowAt(index)?.pairs ?? [], running, binCount);
    // Store the cumulative max at each bucket's last row (and at a trailing partial bucket).
    if ((index + 1) % bucketRows === 0 || index === length - 1) {
      table.set(running, Math.floor(index / bucketRows) * binCount);
    }
  }
  return { table, binCount, length, bucketRows, slab };
}

/**
 * @param {number} index
 */
export function polarLevelMaxHoldAt(built, index) {
  if (!built || index < 0 || index >= built.length) return null;
  if (built.incremental) return built.slab.polarMaxHoldAt(index);
  const { table, binCount, bucketRows, slab } = built;
  const bucket = Math.floor(index / bucketRows);
  const running = new Float64Array(binCount);
  if (bucket > 0) {
    running.set(table.subarray((bucket - 1) * binCount, bucket * binCount));
  }
  for (let rowIndex = bucket * bucketRows; rowIndex <= index; rowIndex += 1) {
    accumulatePairsIntoBins(slab.rowAt(rowIndex)?.pairs ?? [], running, binCount);
  }
  return smoothPolarBins(running);
}

/**
 * @param {number} timeMs
 */
function timeAlpha(elapsedMs, timeMs) {
  const elapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  return 1 - Math.exp(-elapsed / timeMs);
}

/**
 * @param {number} elapsedMs
 */
export function updatePolarLevelEnvelope(previous, target, elapsedMs, { settled = false } = {}) {
  const next = Float64Array.from(target ?? []);
  if (settled || !previous || previous.length !== next.length) return next;
  for (let index = 0; index < next.length; index += 1) {
    const alpha = timeAlpha(
      elapsedMs,
      next[index] >= previous[index] ? POLAR_LEVEL_ATTACK_MS : POLAR_LEVEL_RELEASE_MS
    );
    next[index] = previous[index] + (next[index] - previous[index]) * alpha;
  }
  return next;
}

/**
 * @param {any} previous
 * @param {any} peaks
 * @param {{ enabled?: boolean, reset?: boolean }} [options]
 */
export function updatePolarMaxHold(previous, peaks, { enabled, reset = false } = {}) {
  if (!enabled) return null;
  if (reset || !previous || previous.length !== peaks.length) return Float64Array.from(peaks);
  const held = Float64Array.from(previous);
  for (let index = 0; index < held.length; index += 1) {
    held[index] = Math.max(held[index], peaks[index]);
  }
  return held;
}

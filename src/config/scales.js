/**
 * Shared scale math for React meters so ticks and plotted curves stay aligned.
 */

/** Peak / Loudness History shared axis: -60 to +3 dB (matches legacy peak.js MMIN/MMAX). */
export const PEAK_DB_MIN = -60;
export const PEAK_DB_MAX = 3;
const PEAK_DB_RNG = PEAK_DB_MAX - PEAK_DB_MIN;

/**
 * 0..1 linear position: +3 dB → 1, -60 dB → 0
 */
export function peakFrac(v) {
  const c = Math.max(PEAK_DB_MIN, Math.min(PEAK_DB_MAX, Number.isFinite(v) ? v : PEAK_DB_MIN));
  return (c - PEAK_DB_MIN) / PEAK_DB_RNG;
}

/**
 * Normalized position from the top of the dial/plot: +3 dB → 0, -60 dB → 1.
 * Same (1 - frac) mapping as other meters for reuse across components.
 */
/**
 * Normalized position from the top of the dial/plot: +3 dB → 0, -60 dB → 1.
 * Same (1 - frac) mapping as other meters for reuse across components.
 * @param {number} v
 */
export function peakFromTopFrac(v, range = {}) {
  if (Number.isFinite(range.min) && Number.isFinite(range.max)) {
    return rangedFromTopFrac(v, range.min, range.max);
  }
  return 1 - peakFrac(v);
}

/** Loudness History axis: -64 to 0 dB (typical LUFS readout range). */
export const LOUDNESS_DB_MIN = -64;
export const LOUDNESS_DB_MAX = 0;
const LOUDNESS_DB_RNG = LOUDNESS_DB_MAX - LOUDNESS_DB_MIN;

/**
 * Loudness: from-top normalized position; -3 dB → 0, -64 dB → 1 on this axis.
 */
export function rangedFromTopFrac(v, min, max) {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 1;
  const c = Math.max(safeMin, Math.min(safeMax, Number.isFinite(v) ? v : safeMin));
  return 1 - (c - safeMin) / (safeMax - safeMin);
}

export function loudnessFromTopFrac(v, range = {}) {
  if (Number.isFinite(range.min) && Number.isFinite(range.max)) {
    return rangedFromTopFrac(v, range.min, range.max);
  }
  const c = Math.max(
    LOUDNESS_DB_MIN,
    Math.min(LOUDNESS_DB_MAX, Number.isFinite(v) ? v : LOUDNESS_DB_MIN)
  );
  return 1 - (c - LOUDNESS_DB_MIN) / LOUDNESS_DB_RNG;
}

/**
 * Loudness History y for SVG viewBox height 220 (must match App buildHistoryPath).
 */
export function loudnessHistY(v, viewH = 220, range = {}) {
  return viewH * loudnessFromTopFrac(v, range);
}

export function rangedHistY(v, viewH = 220, min, max) {
  return viewH * rangedFromTopFrac(v, min, max);
}

/**
 * Spectrum viewBox height 260. The dB range maps onto the full height, as every other panel maps
 * its range: the top of the range is the plot's top edge. Padding it inward once kept a curve at
 * the maximum off the edge, but it put the end ticks inside the plot while the axis pins their
 * labels to the edges, so the top label and its grid line stood apart.
 */
export const SPEC_VIEW_H = 260;
export const SPEC_DB_MAX = -12;
export const SPEC_DB_RANGE = 84;
export const SPEC_DB_MIN = SPEC_DB_MAX - SPEC_DB_RANGE;
export const SPECTROGRAM_DB_MAX = 0;
export const SPECTROGRAM_DB_MIN = -84;

/** React Spectrum: default FFT→RTA display params (not theme tokens; see App tick) */
export const SPECTRUM_SETTINGS = {
  resolution: "1/24", // 1/3 | 1/6 | 1/12 | 1/24 | 1/48
  smoothing: "fast", // fast | normal | slow
  freqSmoothingKernel: [0.12, 0.76, 0.12],
  tiltDbPerOctave: 0,
  freeze: false,
  minHz: 20,
  maxHz: 20000,
};

export function normalizeSpectrumRange(range = {}) {
  const yMaxDb = Number.isFinite(range.yMaxDb) ? range.yMaxDb : SPEC_DB_MAX;
  const yMinDb = Number.isFinite(range.yMinDb)
    ? range.yMinDb
    : yMaxDb - (Number.isFinite(range.yRangeDb) ? range.yRangeDb : SPEC_DB_RANGE);
  return { yMaxDb, yMinDb, yRangeDb: Math.max(1, yMaxDb - yMinDb) };
}

/**
 * @param {number} yMinDb
 * @param {number} yMaxDb
 * @param {number} yRangeDb
 */
function projectDb(d, yMinDb, yMaxDb, yRangeDb) {
  const dd = Math.max(yMinDb, Math.min(yMaxDb, Number.isFinite(d) ? d : yMinDb));
  return SPEC_VIEW_H - ((dd - yMinDb) / yRangeDb) * SPEC_VIEW_H;
}

/**
 * @param {number} d
 */
export function spectrumDbToYViewBox(d, range = {}) {
  const { yMaxDb, yRangeDb } = normalizeSpectrumRange(range);
  return projectDb(d, yMaxDb - yRangeDb, yMaxDb, yRangeDb);
}

/**
 * dB→y bound to one range, for callers that project a whole row. `spectrumDbToYViewBox` re-derives
 * the range on every value, which a 958-point path would pay for 958 times.
 *
 * @param {{ yMaxDb?: number, yMinDb?: number, yRangeDb?: number }} [range]
 * @returns {(d: number) => number}
 */
export function spectrumDbToYProjector(range = {}) {
  const { yMaxDb, yRangeDb } = normalizeSpectrumRange(range);
  const yMinDb = yMaxDb - yRangeDb;
  return (d) => projectDb(d, yMinDb, yMaxDb, yRangeDb);
}

/** Bottom edge of the display range in dB; readings below it are off the chart. */
export function spectrumFloorDb(range = {}) {
  const { yMaxDb, yRangeDb } = normalizeSpectrumRange(range);
  return yMaxDb - yRangeDb;
}

/** Tick line top as fraction of full viewBox height (same coords as spectrum trace) */
/**
 * Tick line top as fraction of full viewBox height (same coords as spectrum trace)
 * @param {number} d
 */
export function spectrumDbToTopFrac(d, range = {}) {
  return spectrumDbToYViewBox(d, range) / SPEC_VIEW_H;
}

const LOG20 = Math.log10(20);
const LOG20K = Math.log10(20000);
const LOG_DEN = LOG20K - LOG20;

/** Frequency Hz → [0,1] for log horizontal axis tick placement */
/**
 * Frequency Hz → [0,1] for log horizontal axis tick placement
 * @param {number} f
 */
export function freqToXFrac(f) {
  const ff = Math.max(20, Math.min(20000, f));
  return (Math.log10(ff) - LOG20) / LOG_DEN;
}

export function freqToFracInRange(f, minHz = 20, maxHz = 20000) {
  const safeMin = Math.max(1, Number.isFinite(minHz) ? minHz : 20);
  const safeMax = Math.max(safeMin * 1.001, Number.isFinite(maxHz) ? maxHz : 20000);
  const ff = Math.max(safeMin, Math.min(safeMax, Number.isFinite(f) ? f : safeMin));
  const logMin = Math.log10(safeMin);
  const logMax = Math.log10(safeMax);
  return (Math.log10(ff) - logMin) / (logMax - logMin);
}

/**
 * @param {number} f
 */
export function rangedFreqToXFrac(f, minHz = 20, maxHz = 20000) {
  return freqToFracInRange(f, minHz, maxHz);
}

/**
 * @param {number} f
 */
export function rangedFreqToYFrac(f, minHz = 20, maxHz = 20000) {
  return 1 - freqToFracInRange(f, minHz, maxHz);
}

const RTA_BANDS_PER_OCTAVE = {
  "1/3": 3,
  "1/6": 6,
  "1/12": 12,
  "1/24": 24,
  "1/48": 48,
};

export function getRtaBandsPerOctave(resolution = "1/6") {
  return RTA_BANDS_PER_OCTAVE[resolution] || RTA_BANDS_PER_OCTAVE["1/6"];
}

export function buildRtaBands(minHz = 20, maxHz = 20000, resolution = "1/6") {
  const lo = Math.max(1, minHz);
  const hi = Math.max(lo + 1, maxHz);
  const n = getRtaBandsPerOctave(resolution);
  const half = Math.pow(2, 1 / (2 * n));
  const step = Math.pow(2, 1 / n);
  const bands = [];
  let center = lo;
  for (let guard = 0; guard < 512 && center <= hi * 1.001; guard += 1) {
    const fLow = center / half;
    const fHigh = center * half;
    if (fHigh >= lo && fLow <= hi) {
      bands.push({
        fLow: Math.max(lo, fLow),
        fHigh: Math.min(hi, fHigh),
        fCenter: center,
      });
    }
    center *= step;
  }
  return bands;
}

/** Peak meter main ticks (left rail) */
export const PEAK_TICKS = [
  { v: 3, lb: "+3" },
  { v: 0, lb: "0" },
  { v: -6, lb: "-6" },
  { v: -12, lb: "-12" },
  { v: -24, lb: "-24" },
  { v: -48, lb: "-48" },
  { v: -60, lb: "-60" },
];

/** Loudness History left ticks (keep dB in -60..+3 to align with the drawn curve) */
export const LOUDNESS_TICKS = [
  { v: 0, lb: "0" },
  { v: -6, lb: "-6" },
  { v: -12, lb: "-12" },
  { v: -18, lb: "-18" },
  { v: -27, lb: "-27" },
  { v: -36, lb: "-36" },
  { v: -45, lb: "-45" },
  { v: -54, lb: "-54" },
  { v: -63, lb: "-63" },
];

export function buildSpectrumYTicks(range = {}) {
  const { yMaxDb, yRangeDb } = normalizeSpectrumRange(range);
  const yMinDb = yMaxDb - yRangeDb;
  const ticks = [{ v: yMaxDb, lb: `${yMaxDb}` }];
  for (let v = yMaxDb - 12; v > yMinDb; v -= 12) {
    ticks.push({ v, lb: `${v}` });
  }
  ticks.push({ v: yMinDb, lb: `${yMinDb}` });
  return ticks;
}

/** Spectrum left dB ticks for the default -12..-96 dB display range */
export const SPEC_Y_TICKS = buildSpectrumYTicks();

/** Spectrum frequency axis labels */
export const FREQ_LABELS = [
  [20, "20"],
  [50, "50"],
  [100, "100"],
  [200, "200"],
  [500, "500"],
  [1000, "1k"],
  [2000, "2k"],
  [5000, "5k"],
  [10000, "10k"],
  [20000, "20k"],
];

const ADAPTIVE_TICK_MIN_GAP_PX = 24;

/** Prefer 6 dB and its multiples. Keep finer steps for short spans. */
const DB_NICE_STEPS = [1, 2, 3, 6, 12, 24, 48, 96];

/**
 * Frequency "nice number" tiers, coarse to fine. Each entry is the per-decade mantissa set, so the
 * coarsest tier gives the classic 20/50/100/200/500/1k... pattern and finer tiers fill narrow zooms.
 */
const FREQ_NICE_TIERS = [
  [1, 2, 5],
  [1, 1.25, 1.6, 2, 2.5, 3.15, 4, 5, 6.3, 8],
];

/**
 * @param {number} value
 */
function formatDb(value) {
  const r = Math.round(value);
  return r > 0 ? `+${r}` : `${r}`;
}

/**
 * @param {number} hz
 */
export function formatFreqLabel(hz) {
  if (hz >= 1000) {
    const k = Math.round((hz / 1000) * 10) / 10;
    return `${k}k`;
  }
  return `${Math.round(hz)}`;
}

/**
 * @param {number} minDb
 * @param {number} maxDb
 */
export function buildAdaptiveDbTicks(minDb, maxDb, axisPx = 300) {
  if (!(maxDb > minDb)) return [{ v: maxDb, lb: formatDb(maxDb) }];
  const maxTicks = Math.max(2, 1 + Math.floor(axisPx / 32));
  const roundedMin = Math.round(minDb);
  const roundedMax = Math.round(maxDb);
  if (!(roundedMax > roundedMin)) {
    return [{ v: roundedMax, lb: formatDb(roundedMax) }];
  }
  const span = roundedMax - roundedMin;
  const step =
    DB_NICE_STEPS.find(
      (s) => Math.ceil(roundedMax / s) - Math.floor(roundedMin / s) + 1 <= maxTicks
    ) ?? span;
  // Endpoints are always labeled; interior ticks land on multiples of the chosen step (0 included).
  const byValue = new Map([
    [roundedMax, { v: roundedMax, lb: formatDb(roundedMax) }],
    [roundedMin, { v: roundedMin, lb: formatDb(roundedMin) }],
  ]);
  for (let v = Math.ceil(roundedMin / step) * step; v < roundedMax; v += step) {
    if (v > roundedMin && !byValue.has(v)) byValue.set(v, { v, lb: formatDb(v) });
  }
  const ticks = [...byValue.values()].sort((a, b) => b.v - a.v);
  return filterTicksByPixelGap(
    ticks,
    axisPx,
    (tick) => rangedFromTopFrac(tick.v, roundedMin, roundedMax) * axisPx,
    // Always keep the 0 dB reference line (only an interior tick when the range crosses 0, e.g. peak +3).
    (tick) => tick.v === 0
  );
}

/**
 * @param {number[]} mantissas
 * @param {number} minHz
 * @param {number} maxHz
 */
function niceFreqsInRange(mantissas, minHz, maxHz) {
  const out = [];
  const startDecade = Math.floor(Math.log10(minHz));
  const endDecade = Math.ceil(Math.log10(maxHz));
  for (let decade = startDecade; decade <= endDecade; decade += 1) {
    const base = 10 ** decade;
    for (const mantissa of mantissas) {
      const f = mantissa * base;
      if (f > minHz && f < maxHz) out.push(f);
    }
  }
  return out;
}

/** Above this, a label with a decimal ("12.5k") is wider than the fixed y-axis label rail. */
const WHOLE_KILO_FROM_HZ = 10000;
/** Whole kilohertz steps for a narrow range above {@link WHOLE_KILO_FROM_HZ}: 11k, 12k, ... */
const WHOLE_KILO_TIER = [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2];

/** @param {number} hz */
function fitsWholeKilo(hz) {
  return hz < WHOLE_KILO_FROM_HZ || Math.abs(hz / 1000 - Math.round(hz / 1000)) < 1e-6;
}

/**
 * @param {number} minHz
 * @param {number} maxHz
 * @param {number} [axisPx]
 * @param {{ wholeKilo?: boolean, capacity?: number, priorityOrder?: boolean }} [options] `wholeKilo`: for the y-axis label rail. Above 10 kHz
 *   only whole kilohertz values are labelled, so every label fits the rail; a range end that is
 *   not one keeps its tick (it pins the edge) with an empty label.
 */
export function buildAdaptiveFreqTicks(
  minHz,
  maxHz,
  axisPx = 500,
  { wholeKilo = false, capacity = Infinity, priorityOrder = false } = {}
) {
  if (!(maxHz > minHz)) return [{ v: maxHz, lb: formatFreqLabel(maxHz) }];
  const maxTicks = Math.max(2, Math.floor(axisPx / 40));
  const minDesired = Math.max(3, Math.floor(maxTicks * 0.6));
  const tiers =
    wholeKilo && maxHz > WHOLE_KILO_FROM_HZ
      ? [...FREQ_NICE_TIERS, WHOLE_KILO_TIER]
      : FREQ_NICE_TIERS;
  const ends = [minHz, maxHz].map((v) => ({
    v,
    lb: wholeKilo && !fitsWholeKilo(v) ? "" : formatFreqLabel(v),
  }));
  const ticks = [...ends];
  // Rank in log space independently of pixel length. Reserve the positions
  // of higher priority labels even before they fit, so resizing can only
  // add labels. Unnamed ends pin the range without taking label space.
  const labels = new Set(ends.map((t) => t.lb).filter(Boolean));
  const anchors = ends.filter((t) => t.lb).map((t) => rangedFreqToYFrac(t.v, minHz, maxHz));
  for (const tier of tiers) {
    const candidates = niceFreqsInRange(tier, minHz, maxHz)
      .filter((v) =>
        tier === WHOLE_KILO_TIER ? v >= WHOLE_KILO_FROM_HZ : !wholeKilo || fitsWholeKilo(v)
      )
      .map((v) => ({ v, lb: formatFreqLabel(v), pos: rangedFreqToYFrac(v, minHz, maxHz) }))
      .filter((t) => !labels.has(t.lb))
      .map((t) => ({
        ...t,
        gap: anchors.reduce((gap, a) => Math.min(gap, Math.abs(a - t.pos)), 1),
      }));
    while (candidates.length) {
      let best = 0,
        clearance = -1;
      for (let i = 0; i < candidates.length; i++) {
        const distance = candidates[i].gap;
        if (distance > clearance + 1e-12) {
          best = i;
          clearance = distance;
        }
      }
      const [{ v, lb, pos }] = candidates.splice(best, 1);
      if (labels.has(lb)) continue;
      for (const t of candidates) t.gap = Math.min(t.gap, Math.abs(t.pos - pos));
      anchors.push(pos);
      labels.add(lb);
      if (clearance * axisPx >= ADAPTIVE_TICK_MIN_GAP_PX) ticks.push({ v, lb });
    }
    if (labels.size >= minDesired) break;
  }
  // Bound the priority list before sorting. Index sampling would discard major ticks.
  const selected = ticks.slice(0, Math.max(2, capacity));
  // A receiver fitting bitmap labels reserves the first and last ticks, then
  // tries the interior candidates in wire order. Keep their original ranks.
  if (priorityOrder) return [selected[0], ...selected.slice(2), selected[1]];
  return selected.sort((a, b) => a.v - b.v);
}

/**
 * @param {number} axisPx
 */
function filterTicksByPixelGap(
  ticks,
  axisPx,
  topPxForTick,
  isProtected = /** @type {(tick: any) => boolean} */ (() => false)
) {
  if (ticks.length <= 2) return ticks;
  const minGapPx = Math.min(ADAPTIVE_TICK_MIN_GAP_PX, Math.max(0, axisPx / 2 - 1));
  const first = ticks[0];
  const last = ticks.at(-1);
  // An end with an empty label pins its edge without being named, so it takes no room.
  const named = (tick) => tick.lb !== "";
  const kept = [first];
  const keptPx = named(first) ? [topPxForTick(first)] : [];
  if (named(last)) keptPx.push(topPxForTick(last));
  for (const tick of ticks.slice(1, -1)) {
    const tickPx = topPxForTick(tick);
    const hasRoom = keptPx.every((existingPx) => Math.abs(tickPx - existingPx) >= minGapPx);
    if (hasRoom || isProtected(tick)) {
      kept.push(tick);
      keptPx.push(tickPx);
    }
  }
  kept.push(last);
  return kept;
}

/** Boundary ticks label the plot frame, never a second grid line. */
export function isInteriorGridFraction(frac) {
  return Number.isFinite(frac) && frac > 1e-6 && frac < 1 - 1e-6;
}

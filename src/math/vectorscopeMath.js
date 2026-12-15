export const INV_SQRT2 = 1 / Math.sqrt(2);
export const VS_HALF = 130.0;
export const VS_SAFE_INSET = 8.0;
export const VS_EXTENT_FLOOR = 0.02;
export const BASE_PLOT_RADIUS = VS_HALF - VS_SAFE_INSET;

/** The correlation marker shows only while the pair's peak is above this. */
export const CORRELATION_SIGNAL_FLOOR_DB = -90;
// Palette order on both surfaces: critical, warning, safe.
export function correlationBand(value) {
  return value < 0 ? 0 : value < 0.35 ? 1 : 2;
}

/** The correlation marker's display filter, per new value. */
export const LIVE_CORRELATION_DISPLAY_ALPHA = 0.25;

/** A correlation within -1..+1, or null when there is none. */
export function clampCorrelation(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(-1, Math.min(1, value));
}

/** Whether either channel of the pair is above the marker's signal floor. */
export function hasPairSignal(peakDb, x, y) {
  if (!Array.isArray(peakDb)) return false;
  const lx = Number.isFinite(peakDb[x]) ? peakDb[x] : -Infinity;
  const ly = Number.isFinite(peakDb[y]) ? peakDb[y] : -Infinity;
  return Math.max(lx, ly) > CORRELATION_SIGNAL_FLOOR_DB;
}

/** One step of the marker's display filter: an EMA that restarts on reset or a missing value. */
export function smoothCorrelation(previous, value, reset, alpha) {
  return reset || value == null || previous == null ? value : previous + (value - previous) * alpha;
}

/**
 * Reconstruct a Lissajous SVG path from stored interleaved float pairs.
 * @param {number[]} pairs - interleaved [L0, R0, L1, R1, …]
 * @returns {string} SVG path d attribute
 */
export function buildVectorscopeSvgFromPairs(pairs) {
  const n = Math.floor(pairs.length / 2);
  if (n === 0) return "";

  let maxCheb = 0;
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, pairs[i * 2]));
    const r = Math.max(-1, Math.min(1, pairs[i * 2 + 1]));
    const side = (r - l) * INV_SQRT2;
    const mid = (l + r) * INV_SQRT2;
    const e = Math.max(Math.abs(side), Math.abs(mid));
    if (e > maxCheb) maxCheb = e;
  }

  const extent = Math.max(VS_EXTENT_FLOOR, maxCheb);
  const effRadius = Math.min(BASE_PLOT_RADIUS, (VS_HALF - VS_SAFE_INSET) / extent);

  const pts = [];
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, pairs[i * 2]));
    const r = Math.max(-1, Math.min(1, pairs[i * 2 + 1]));
    const side = (r - l) * INV_SQRT2;
    const mid = (l + r) * INV_SQRT2;
    const x = VS_HALF + side * effRadius;
    const y = VS_HALF - mid * effRadius;
    pts.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `M ${pts.join(" L ")}`;
}

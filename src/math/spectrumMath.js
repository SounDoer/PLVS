import { matchesGrid, saveGrid } from "../lib/displayRows.js";
import { SPEC_VIEW_H as H, SPECTRUM_SETTINGS, normalizeSpectrumRange } from "../config/scales.js";

// The calibrated PSD bank saturates at this value. A saturated sample
// cannot distinguish digital silence from a signal below its resolution.
export const SPECTRUM_BANK_MIN_DB = 10 * Math.log10(1e-20) + 16.5;
const W = 1000;
const grids = new Map();
function spectrumGrid(
  centers,
  { minHz = SPECTRUM_SETTINGS.minHz, maxHz = SPECTRUM_SETTINGS.maxHz }
) {
  const key = `${centers.length}:${minHz}:${maxHz}`;
  const cached = grids.get(key);
  if (matchesGrid(cached, centers)) return cached;
  const x = Array.from(centers, (hz) => (W * Math.log(hz / minHz)) / Math.log(maxHz / minHz));
  // Keep the unrounded grid for clipping. Only the final SVG spelling is reusable.
  const grid = { ...saveGrid(centers), x, labels: x.map((v) => v.toFixed(2)) };
  if (grids.size >= 8) grids.clear();
  grids.set(key, grid);
  return grid;
}

export function buildSpectrumSvgFromBandsAndDb(centers, db, range = {}) {
  return buildSpectrumContour(centers, db, range, { includeFill: false })?.path ?? "";
}

export function buildSpectrumContour(centers, db, range = {}, options = {}) {
  return scanSpectrumContour(centers, db, range, options, false);
}

// A device line can also supply an implicit fill above the ceiling. An explicit
// fill needs area, so a stroke exactly on the floor is insufficient.
export function spectrumContourVisible(centers, db, range, areaOnly = false) {
  const result = scanSpectrumContour(centers, db, range, { includeStroke: !areaOnly }, true);
  return areaOnly ? !!result?.hasArea : !!result;
}

// Split each segment where it crosses the plot. Only the area can follow the
// upper frame while both endpoints are above it. Never stroke that closure.
function scanSpectrumContour(
  centers,
  db,
  range,
  { includeHitEdge = false, includeFill = true, includeStroke = true },
  visibilityOnly
) {
  if (!centers.length || centers.length !== db?.length) return null;
  const { x: xs, labels } = spectrumGrid(centers, range);
  const { yMinDb, yRangeDb } = normalizeSpectrumRange(range);
  const project = (d) => (Number.isFinite(d) ? H - ((d - yMinDb) / yRangeDb) * H : NaN);
  let hasStroke = false;
  let hasArea = false;
  let path = "",
    fillEdge = "",
    hitEdge = "",
    last = "",
    lastY = "",
    lastHit = "",
    startX = "",
    endX = "";
  function close() {
    if (endX) {
      fillEdge += ` L ${endX} 260 L ${startX} 260 Z`;
      endX = "";
    }
    last = lastHit = "";
  }
  let y = project(db[0]);
  for (let i = 1; i < xs.length; i++) {
    const x0 = xs[i - 1],
      x1 = xs[i],
      y0 = y,
      y1 = project(db[i]);
    y = y1;
    if (
      !Number.isFinite(y0 + y1 + x0 + x1) ||
      x1 <= 0 ||
      x0 >= W ||
      x1 <= x0 ||
      Math.min(y0, y1) > H
    ) {
      close();
      continue;
    }
    const left = Math.max(0, x0),
      right = Math.min(W, x1);
    const a = left === x0 ? y0 : y0 + ((y1 - y0) * (left - x0)) / (x1 - x0);
    const b = right === x1 ? y1 : y0 + ((y1 - y0) * (right - x0)) / (x1 - x0);
    if (Math.min(a, b) > H) {
      close();
      continue;
    }
    const cross = (bound) => left + ((right - left) * (bound - a)) / (b - a);
    // Adjacent visible segments share an exact endpoint. A clipped endpoint
    // belongs to just one segment and must still be calculated independently.
    const shared = last && a >= 0 && a <= H && left === x0;
    const l = a > H ? cross(H).toFixed(2) : left === x0 ? labels[i - 1] : "0.00";
    const r = b > H ? cross(H).toFixed(2) : right === x1 ? labels[i] : W.toFixed(2);
    const u = shared ? lastY : Math.min(H, Math.max(0, a)).toFixed(2);
    const v = Math.min(H, Math.max(0, b)).toFixed(2);
    const area = l !== r && (u !== "260.00" || v !== "260.00");
    if (includeFill && area) {
      hasArea = true;
      if (visibilityOnly) break;
    }
    if (visibilityOnly && !includeStroke) continue;
    const p = shared ? last : `${a < 0 && b >= 0 ? cross(0).toFixed(2) : l} ${u}`;
    const crossesTop = b < 0 && a >= 0;
    const q = `${crossesTop ? cross(0).toFixed(2) : r} ${v}`;
    lastY = v;
    const visible = Math.max(a, b) >= 0 && p !== q;
    if (visible) {
      hasStroke = true;
      if (visibilityOnly) break;
      if (includeStroke) path += (p === last ? "" : `${path ? " " : ""}M ${p}`) + ` L ${q}`;
    }
    last = visible ? q : "";
    if (!area) {
      close();
      continue;
    }
    if (includeFill) {
      if (!endX) {
        startX = l;
        fillEdge += `${fillEdge ? " " : ""}M ${l} ${u}`;
      }
      if (a < 0 && b >= 0) fillEdge += ` L ${p}`;
      fillEdge += ` L ${q}`;
      if (crossesTop) fillEdge += ` L ${r} ${v}`;
      endX = r;
    }
    if (includeHitEdge && visible) {
      hitEdge += (lastHit === p ? "" : `${hitEdge ? " " : ""}M ${p}`) + ` L ${q}`;
      lastHit = q;
    } else lastHit = "";
    if (b > H) close();
  }
  close();
  return hasStroke || hasArea ? { path, hasArea, fillEdge, hitEdge } : null;
}

/**
 * Topographic prominence of the local maximum at `i`: how far the curve must descend from it
 * before it can climb to anything higher, on whichever side is shallower.
 *
 * Height alone is the wrong measure of "worth labelling" — a small bump riding on the shoulder
 * of a big peak can be taller than an isolated one across the spectrum, while saying much less.
 * Prominence is what distinguishes a summit from a step on a slope.
 *
 * @param {number[]} db
 * @param {number} i
 * @returns {number} prominence in dB
 */
function peakProminenceDb(db, i) {
  const height = db[i];
  let leftFloor = height;
  for (let k = i - 1; k >= 0; k -= 1) {
    if (db[k] > height) break;
    if (db[k] < leftFloor) leftFloor = db[k];
  }
  let rightFloor = height;
  for (let k = i + 1; k < db.length; k += 1) {
    if (db[k] > height) break;
    if (db[k] < rightFloor) rightFloor = db[k];
  }
  // The shallower side bounds it: a peak is only as prominent as its easiest escape.
  return height - Math.max(leftFloor, rightFloor);
}

/**
 * Sub-grid position of the summit at `i`, as an offset in grid points within ±0.5.
 *
 * A grid maximum can only ever name the frequency of one of ~1000 fixed points, so the reported
 * frequency of a peak that is really sitting between two of them snaps to whichever neighbour
 * happens to win — and flips to the other as soon as noise nudges it, at every level of time
 * smoothing. Fitting a parabola through the summit and its two neighbours recovers a continuous
 * estimate, which removes that flicker at its source rather than damping it.
 *
 * Fitted on dB rather than linear power on purpose: a windowed tone's main lobe is close to a
 * parabola in the log domain, which is what makes the classic 3-point fit accurate.
 *
 * @param {number[]} db
 * @param {number} i
 * @returns {number} offset in grid points, within [-0.5, 0.5]
 */
function subGridPeakOffset(db, i, left = i - 1, right = i + 1) {
  const curvature = db[left] - 2 * db[i] + db[right];
  // Flat or dead straight: no vertex to find, and dividing by it would blow up.
  if (!(curvature < -1e-12)) return 0;
  const offset = (0.5 * (db[left] - db[right])) / curvature;
  return Math.max(-0.5, Math.min(0.5, offset));
}

// The upper range contains consecutive native short-window bins. Verify
// their spacing and alignment before using that pitch on the other two
// windows. Unrecognized grids and smoothed contours keep the local fit.
function nativeStep(bands) {
  const n = bands.length;
  if (n < 5) return 0;
  const hi = bands[n - 2].fCenter,
    mid = bands[n - 3].fCenter,
    lo = bands[n - 4].fCenter;
  const step = hi - mid;
  if (
    lo < 2250 ||
    step <= 0 ||
    Math.abs(mid - lo - step) > 0.003 ||
    Math.abs(hi - Math.round(hi / step) * step) > 0.003
  )
    return 0;
  return hi / Math.round(hi / step);
}

function fittedPeakHz(bands, db, i, step) {
  const f = bands[i].fCenter;
  if (step) {
    const pitch = step / (f < 200 ? 16 : f < 2000 ? 4 : 1);
    let left = i - 1,
      right = i + 1;
    while (left > 0 && bands[left].fCenter > f - pitch + 0.003) left--;
    while (right < bands.length - 1 && bands[right].fCenter < f + pitch - 0.003) right++;
    if (
      Math.abs(bands[left].fCenter - f + pitch) < 0.003 &&
      Math.abs(bands[right].fCenter - f - pitch) < 0.003 &&
      db[i] > db[left] &&
      db[i] > db[right]
    ) {
      return f + pitch * subGridPeakOffset(db, i, left, right);
    }
  }
  const offset = subGridPeakOffset(db, i);
  return f * (bands[offset >= 0 ? i + 1 : i - 1].fCenter / f) ** Math.abs(offset);
}

/**
 * Every local maximum in a spectrum curve, most prominent first — before any decision about
 * which are worth showing. Selection lives in `trackSpectrumPeaks`, which needs to see the
 * ones below the entry bar so that a label already on screen can hold its place.
 *
 * Peaks are read off the curve as displayed, so what gets found is what the eye sees. The
 * display tilt does not skew this: it is a smooth slope, and across the ~1/6-octave span that
 * sets a peak's prominence it contributes well under a dB.
 *
 * @param {{ fCenter: number }[]} bands
 * @param {number[]} db - dB per band, aligned with `bands`
 * @param {{ minProminenceDb?: number, octaveSmoothing?:string, minHz?: number, maxHz?: number }} [options]
 * @returns {{ index: number, freq: number, db: number, prominenceDb: number }[]}
 */
export function findSpectrumPeakCandidates(bands, db, options = {}) {
  const { minProminenceDb = 0, minHz = -Infinity, maxHz = Infinity } = options;
  if (!bands?.length || bands.length !== db?.length) return [];

  const step =
    !options.octaveSmoothing || options.octaveSmoothing === "off" ? nativeStep(bands) : 0;
  const candidates = [];
  // Endpoints are skipped: with only one neighbour there is no way to tell a summit from a
  // curve still on its way up or down past the edge of the view. The parabola needs both
  // neighbours anyway.
  for (let i = 1; i < bands.length - 1; i += 1) {
    const height = db[i];
    if (!Number.isFinite(height)) continue;
    if (!(height > db[i - 1] && height > db[i + 1])) continue;
    const prominenceDb = peakProminenceDb(db, i);
    if (prominenceDb < minProminenceDb) continue;

    const freq = fittedPeakHz(bands, db, i, step);
    if (freq < minHz || freq > maxHz) continue;
    candidates.push({ index: i, freq, db: height, prominenceDb });
  }

  candidates.sort((a, b) => b.prominenceDb - a.prominenceDb);
  return candidates;
}

/**
 * Carries a set of peak markers from one frame to the next.
 *
 * Ranking each frame independently churns: two peaks a tenth of a dB apart in prominence swap
 * places on noise alone, and a label vanishes from one and reappears on the other. Time
 * smoothing does not fix it — turning Speed all the way up only slows the swapping down.
 *
 * So a label is a thing with an identity, not a fresh query. It costs `enterProminenceDb` to
 * earn a slot and only `exitProminenceDb` to keep one, which is what stops the swapping: a
 * challenger has to be clearly better, not luckier.
 *
 * @param {{ freq: number }[]} previous - last frame's labels
 * @param {{ index: number, freq: number, db: number, prominenceDb: number }[]} candidates
 *   - this frame's peaks from `findSpectrumPeakCandidates`, prominence-sorted
 * @param {{ count?: number, enterProminenceDb?: number, exitProminenceDb?: number,
 *           matchOct?: number, freqSmoothing?: number, minSeparationOct?: number }} [options]
 * @returns {{ index: number, freq: number, db: number, prominenceDb: number }[]}
 */
export function trackSpectrumPeaks(previous, candidates, options = {}) {
  const {
    count = 5,
    enterProminenceDb = 9,
    exitProminenceDb = 5,
    matchOct = 1 / 12,
    freqSmoothing = 0.35,
    minSeparationOct = 1 / 6,
  } = options;
  if (!candidates?.length) return [];

  const claimed = new Set();
  const picked = [];

  // Incumbents are resolved first, so a label that is still a real peak keeps its slot before
  // any newcomer can take it.
  for (const prev of previous ?? []) {
    let bestIdx = null;
    let bestDist = Infinity;
    for (let i = 0; i < candidates.length; i += 1) {
      if (claimed.has(i)) continue;
      const dist = Math.abs(Math.log2(candidates[i].freq / prev.freq));
      if (dist < matchOct && dist < bestDist) {
        bestIdx = i;
        bestDist = dist;
      }
    }
    if (bestIdx == null) continue; // the peak it was on is gone
    const candidate = candidates[bestIdx];
    if (candidate.prominenceDb < exitProminenceDb) continue; // faded past holding on
    claimed.add(bestIdx);
    picked.push({
      ...candidate,
      // Geometric EMA, because frequency is perceived and displayed on a log axis. The parabola
      // takes out the grid snapping; this settles the wander that is left.
      freq: prev.freq * (candidate.freq / prev.freq) ** freqSmoothing,
    });
    if (picked.length >= count) break;
  }

  for (let i = 0; i < candidates.length && picked.length < count; i += 1) {
    if (claimed.has(i)) continue;
    const candidate = candidates[i];
    if (candidate.prominenceDb < enterProminenceDb) continue;
    // Prominence already suppresses most near-neighbours — two bumps sharing a shallow valley
    // leave the lower one unprominent. It does not bound how close two *genuinely* separate
    // peaks can sit, though, and labels that overlap on screen are worse than a missing one.
    const tooClose = picked.some(
      (p) => Math.abs(Math.log2(candidate.freq / p.freq)) < minSeparationOct
    );
    if (tooClose) continue;
    picked.push(candidate);
  }
  return picked;
}

/**
 * Pivot for the display slope tilt. A tilt of N dB/oct lifts a band N dB per octave above 1 kHz
 * and drops it N dB per octave below, so the curve pivots around 1 kHz and the reading there is
 * unchanged.
 */
export const SPECTRUM_TILT_PIVOT_HZ = 1000;

const LOG2_TILT_PIVOT = Math.log2(SPECTRUM_TILT_PIVOT_HZ);
/**
 * @type {{ tilt: number; centers: number[]; revision: number | undefined; offsets: Float64Array<ArrayBuffer>; }}
 */
let tiltOffsetsCache = null;

/**
 * Per-band dB offsets for a slope tilt.
 *
 * The tilt is display shaping, not measurement: it is a constant offset per band that commutes
 * with everything the engine does downstream of it (the attack/release envelope, max hold and
 * decay are all shift-invariant in dB). That is why it is applied here instead of in Rust — out
 * of the analysis request key, a tilt change no longer rebuilds the engine's consumer or mints a
 * fresh history slab, and it reshapes stored history along with the live curve.
 *
 * A new grid revision needs a full comparison. Two rates can share the same length and endpoints.
 *
 * @param {number[]|Float32Array} centers band center frequencies in Hz
 * @param {number} tiltDbPerOctave
 * @returns {Float64Array|null} null when there is nothing to apply
 */
export function spectrumTiltOffsets(centers, tiltDbPerOctave) {
  const count = centers?.length ?? 0;
  if (!count || !Number.isFinite(tiltDbPerOctave) || tiltDbPerOctave === 0) return null;
  const cached = tiltOffsetsCache;
  if (cached && cached.tilt === tiltDbPerOctave && matchesGrid(cached, centers)) {
    return cached.offsets;
  }
  const offsets = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    offsets[i] = tiltDbPerOctave * (Math.log2(centers[i]) - LOG2_TILT_PIVOT);
  }
  tiltOffsetsCache = {
    tilt: tiltDbPerOctave,
    ...saveGrid(centers),
    offsets,
  };
  return offsets;
}

/**
 * Add a tilt offset row to a dB row. Returns `values` unchanged when there is no tilt to apply,
 * so a zero tilt costs nothing and the caller can keep its identity-based memoization.
 *
 * @template {number[]|Float32Array|undefined} T
 * @param {T} values
 * @param {Float64Array|null} offsets from spectrumTiltOffsets
 * @returns {number[]|T}
 */
export function applySpectrumTilt(values, offsets) {
  if (!offsets || !values?.length || values.length !== offsets.length) return values;
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i += 1)
    out[i] = Number.isFinite(values[i]) ? values[i] + offsets[i] : NaN;
  return out;
}

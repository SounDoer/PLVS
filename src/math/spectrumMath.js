import {
  SPEC_VIEW_H,
  SPECTRUM_SETTINGS,
  rangedFreqToXFrac,
  spectrumDbToYProjector,
  spectrumFloorDb,
} from "../config/scales.js";

const SPECTRUM_VIEW_W = 1000.0;
const FLOOR_Y = SPEC_VIEW_H.toFixed(2);
const FLOOR_POINT_SUFFIX = ` ${FLOOR_Y}`;

/**
 * Reconstruct spectrum SVG path from band centers and dB values.
 * @param {number[]} centers - band center frequencies in Hz
 * @param {number[]} db - smoothed dB per band
 * @param {{ minHz?: number, maxHz?: number, yMaxDb?: number, yMinDb?: number }} range - optional display range
 * @returns {string} SVG path d attribute
 */
/**
 * The x of every point on the curve depends only on the grid and the frequency range, never on the
 * dB row -- so one frame's four to six paths, and every frame after it, project the same grid
 * values and format the same grid strings. Caching them is where most of a path build's cost went:
 * measured at 0.20 ms per path before, 0.08 ms after, for byte-identical output.
 *
 * Keyed on the grid's shape rather than its identity, because the grid arrives as a fresh array.
 * Small and cleared whole: the entries in play are one per (panel range, sample rate).
 */
const X_STRING_CACHE_LIMIT = 8;
const xStringCache = new Map();

function spectrumGridStrings(centers, range) {
  const count = centers.length;
  const key = `${count}:${centers[0]}:${centers[count - 1]}:${range.minHz}:${range.maxHz}`;
  const cached = xStringCache.get(key);
  if (cached && cached.centers.every((hz, i) => hz === centers[i])) return cached;
  const xs = new Array(count);
  for (let i = 0; i < count; i += 1) {
    xs[i] = (rangedFreqToXFrac(centers[i], range.minHz, range.maxHz) * SPECTRUM_VIEW_W).toFixed(2);
  }
  if (xStringCache.size >= X_STRING_CACHE_LIMIT) xStringCache.clear();
  // A narrow signal can leave most points pinned to the baseline. Keep their exact SVG
  // coordinates in the same bounded cache as x, independent of the selected dB range.
  const grid = {
    centers: Array.from(centers),
    xs,
    floorPoints: xs.map((x) => x + FLOOR_POINT_SUFFIX),
  };
  xStringCache.set(key, grid);
  return grid;
}

export function buildSpectrumSvgFromBandsAndDb(centers, db, range = {}) {
  return buildSpectrumContour(centers, db, range)?.path ?? "";
}

function spectrumVisiblePoints(xs, points) {
  if (!xs.some((x, index) => x === xs[index - 1])) return points;

  const visible = [];
  for (let first = 0; first < xs.length;) {
    let last = first;
    while (xs[last + 1] === xs[first]) last += 1;

    // At an edge only the point that joins the visible span matters. Inside the plot, keep the
    // two ends of a vertical step and omit excursions that retrace it without adding fill.
    if (first === last || first > 0) visible.push(points[first]);
    if (last > first && last < xs.length - 1 && (first === 0 || points[last] !== points[first])) {
      visible.push(points[last]);
    }
    first = last + 1;
  }
  return visible;
}

function buildSpectrumHitEdge(xs, points, path) {
  const visible = spectrumVisiblePoints(xs, points);
  const runs = [];
  let start = 0;
  for (let i = 1; i < visible.length; i += 1) {
    if (visible[i - 1].endsWith(FLOOR_POINT_SUFFIX) && visible[i].endsWith(FLOOR_POINT_SUFFIX)) {
      // The upper edge coincides with the baseline here, leaving the plot blank.
      if (i - start > 1) runs.push(`M ${visible.slice(start, i).join(" L ")}`);
      start = i;
    }
  }
  if (start === 0 && visible === points) return path;
  if (visible.length - start > 1) runs.push(`M ${visible.slice(start).join(" L ")}`);
  return runs.join(" ");
}

// The SVG grid has only 26,001 possible ordinates at two decimal places.
// Cache on demand. At a half step the multiplication can round a value
// from just below the tie up to it, so let toFixed resolve those cases.
const yStrings = new Array(SPEC_VIEW_H * 100 + 1);
function spectrumYString(y) {
  const scaled = y * 100;
  const index = Math.round(scaled);
  if (index - scaled === 0.5 || !(y >= 0 && y <= SPEC_VIEW_H)) return y.toFixed(2);
  return (yStrings[index] ??= y.toFixed(2));
}

export function buildSpectrumContour(centers, db, range = {}, { includeHitEdge = false } = {}) {
  if (!centers.length || centers.length !== db?.length) return null;
  // Silence arrives as the bank's numerical floor (about -187 dB); drawn, it would clamp into a
  // flat line along the bottom edge that reads as a measurement. A row wholly off the chart is
  // not drawn at all.
  const floorDb = spectrumFloorDb(range);
  if (!db.some((value) => value >= floorDb)) return null;
  const { xs, floorPoints } = spectrumGridStrings(centers, range);
  const projectY = spectrumDbToYProjector(range);
  const pts = new Array(centers.length);
  let hasArea = false;
  let previousY = FLOOR_Y;
  for (let i = 0; i < centers.length; i += 1) {
    const onFloor = db[i] <= floorDb;
    const y = onFloor ? FLOOR_Y : spectrumYString(projectY(db[i]));
    // Clamping and rounding can collapse a segment to a single x coordinate or to the floor.
    hasArea ||= i > 0 && xs[i] !== xs[i - 1] && (y !== FLOOR_Y || previousY !== FLOOR_Y);
    pts[i] = onFloor ? floorPoints[i] : `${xs[i]} ${y}`;
    previousY = y;
  }
  if (!hasArea) {
    const { minHz = SPECTRUM_SETTINGS.minHz, maxHz = SPECTRUM_SETTINGS.maxHz } = range;
    const hasVisibleLevel = db.some(
      (value, index) =>
        Number.isFinite(value) &&
        value >= floorDb &&
        centers[index] >= minHz &&
        centers[index] <= maxHz
    );
    if (!hasVisibleLevel) return null;
  }
  const path = `M ${pts.join(" L ")}`;
  const lastX = xs.at(-1);
  const floorPath =
    !hasArea && xs[0] !== lastX ? `M ${xs[0]} ${FLOOR_Y} L ${lastX} ${FLOOR_Y}` : "";
  const hitEdge = includeHitEdge ? (hasArea ? buildSpectrumHitEdge(xs, pts, path) : floorPath) : "";
  return { path, hasArea, fillEdge: hasArea ? path : floorPath, hitEdge };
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
 * @type {{ tilt: number; count: number; first: number; last: number; offsets: Float64Array<ArrayBuffer>; }}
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
 * The grid is fixed for a given sample rate, but arrives as a fresh array each frame, so the
 * cache is keyed on the grid's shape rather than its identity.
 *
 * @param {number[]|Float32Array} centers band center frequencies in Hz
 * @param {number} tiltDbPerOctave
 * @returns {Float64Array|null} null when there is nothing to apply
 */
export function spectrumTiltOffsets(centers, tiltDbPerOctave) {
  const count = centers?.length ?? 0;
  if (!count || !Number.isFinite(tiltDbPerOctave) || tiltDbPerOctave === 0) return null;
  const cached = tiltOffsetsCache;
  if (
    cached &&
    cached.tilt === tiltDbPerOctave &&
    cached.count === count &&
    cached.first === centers[0] &&
    cached.last === centers[count - 1]
  ) {
    return cached.offsets;
  }
  const offsets = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    offsets[i] = tiltDbPerOctave * (Math.log2(centers[i]) - LOG2_TILT_PIVOT);
  }
  tiltOffsetsCache = {
    tilt: tiltDbPerOctave,
    count,
    first: centers[0],
    last: centers[count - 1],
    offsets,
  };
  return offsets;
}

/**
 * Add a tilt offset row to a dB row. Returns `values` unchanged when there is no tilt to apply,
 * so a zero tilt costs nothing and the caller can keep its identity-based memoization.
 *
 * @param {number[]|Float32Array|undefined} values
 * @param {Float64Array|null} offsets from spectrumTiltOffsets
 * @returns {number[]|Float32Array|undefined}
 */
export function applySpectrumTilt(values, offsets) {
  if (!offsets || !values?.length || values.length !== offsets.length) return values;
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = values[i] + offsets[i];
  return out;
}

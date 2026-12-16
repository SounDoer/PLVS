import { findSpectrumPeakCandidates } from "../math/spectrumMath.js";
import { MEASUREMENT_FRESHNESS_THRESHOLD_MS } from "./measurementControl.js";

export const SPECTRUM_READOUT_SCHEMA_VERSION = 1;

/** Bands per octave for each public resolution; `full` returns the engine grid itself. */
export const SPECTRUM_READOUT_RESOLUTIONS = Object.freeze({
  octave: 1,
  third: 3,
  sixth: 6,
  twelfth: 12,
  full: null,
});
export const SPECTRUM_READOUT_DEFAULT_RESOLUTION = "third";
export const SPECTRUM_READOUT_PEAK_COUNT = 5;
/// The same bar a peak label has to clear to appear on the chart.
export const SPECTRUM_READOUT_PEAK_PROMINENCE_DB = 9;
/// The lowest level the Spectrum level axis can show. Below it the bank is at its numerical floor
/// (about -187 dB in silence), which the chart does not draw and the readout reports as null.
export const SPECTRUM_READOUT_FLOOR_DB = -120;
export const SPECTRUM_READOUT_UNAVAILABLE_REASONS = Object.freeze([
  "noSample",
  "notReady",
  "historyUnavailable",
  "belowSignalFloor",
]);

/** @param {number} value */
function round2(value) {
  return Math.round(value * 100) / 100;
}

/** @param {number | undefined | null} db */
function levelOrNull(db) {
  return Number.isFinite(db) && db >= SPECTRUM_READOUT_FLOOR_DB ? round2(db) : null;
}

/**
 * Power mean of the grid values in one band. A Spectrum row is a power density, so averaging
 * power keeps broadband material level across resolutions; a lone tone is diluted by the band's
 * width, which is what the peak list is for.
 *
 * Integrate linear power along log frequency with clipped trapezoids,
 * so a denser region never gets extra weight just for containing more points.
 */
function powerMeanDb(db, centers, band, full) {
  const { start, end, lowHz, highHz } = band;
  if (full || centers.length === 1) return db[start];
  let area = 0,
    width = 0;
  for (let i = Math.max(0, start - 1); i < Math.min(end, centers.length - 1); i++) {
    const left = centers[i],
      right = centers[i + 1];
    const lo = Math.max(lowHz, left),
      hi = Math.min(highHz, right);
    if (hi <= lo || !Number.isFinite(db[i]) || !Number.isFinite(db[i + 1])) continue;
    const a = 10 ** (db[i] / 10),
      b = 10 ** (db[i + 1] / 10);
    const t = (Math.log(lo / left) + Math.log(hi / left)) / (2 * Math.log(right / left));
    const weight = Math.log(hi / lo);
    area += weight * ((1 - t) * a + t * b);
    width += weight;
  }
  return width && area > 0 ? 10 * Math.log10(area / width) : null;
}

/**
 * The band edges for one resolution over the engine grid. Fractional-octave bands are centred on
 * 1 kHz * 2^(k/n) and kept when they overlap the grid; `full` is one band per grid point.
 *
 * @param {number[]} centers ascending grid frequencies
 * @param {keyof typeof SPECTRUM_READOUT_RESOLUTIONS} resolution
 * @returns {{ centerHz: number, lowHz: number, highHz: number, start: number, end: number }[]}
 */
export function spectrumReadoutBands(centers, resolution) {
  if (!centers?.length) return [];
  const perOctave = SPECTRUM_READOUT_RESOLUTIONS[resolution];
  if (perOctave === null) {
    return centers.map((centerHz, index) => ({
      centerHz,
      lowHz: index ? Math.sqrt(centers[index - 1] * centerHz) : centerHz,
      highHz: index + 1 < centers.length ? Math.sqrt(centers[index + 1] * centerHz) : centerHz,
      start: index,
      end: index + 1,
    }));
  }
  const gridMin = centers[0];
  const gridMax = centers[centers.length - 1];
  const half = 2 ** (1 / (2 * perOctave));
  const firstK = Math.ceil(perOctave * Math.log2(gridMin / half / 1000));
  const lastK = Math.floor(perOctave * Math.log2((gridMax * half) / 1000));
  const bands = [];
  let cursor = 0;
  for (let k = firstK; k <= lastK; k += 1) {
    const centerHz = 1000 * 2 ** (k / perOctave);
    const lowHz = centerHz / half;
    const highHz = centerHz * half;
    while (cursor < centers.length && centers[cursor] < lowHz) cursor += 1;
    let end = cursor;
    while (end < centers.length && centers[end] < highHz) end += 1;
    if (end > cursor) bands.push({ centerHz, lowHz, highHz, start: cursor, end });
    cursor = end;
  }
  return bands;
}

/**
 * The most prominent peaks on one curve, at full grid resolution.
 *
 * @param {number[]} centers
 * @param {number[]} db
 */
function curvePeaks(centers, db, octaveSmoothing) {
  const bands = centers.map((fCenter) => ({ fCenter }));
  return findSpectrumPeakCandidates(bands, db, {
    minProminenceDb: SPECTRUM_READOUT_PEAK_PROMINENCE_DB,
    octaveSmoothing,
  })
    .filter((peak) => peak.db >= SPECTRUM_READOUT_FLOOR_DB)
    .slice(0, SPECTRUM_READOUT_PEAK_COUNT)
    .map((peak) => ({
      frequencyHz: round2(peak.freq),
      db: round2(peak.db),
      prominenceDb: round2(peak.prominenceDb),
    }));
}

// With zero Tilt the panel passes through packed history's decoded float
// arrays. Live and tilted rows can also arrive as ordinary JS arrays.
function isLevelRow(value) {
  return Array.isArray(value) || value instanceof Float32Array || value instanceof Float64Array;
}

/** @param {string} value */
function sourceState(value) {
  return ["starting", "running", "stopping", "stopped", "error"].includes(value)
    ? value
    : "stopped";
}

/**
 * Format what one Spectrum panel last drew. Pure and bounded: the curve comes from the panel's own
 * render, so this never creates analysis demand or reads another request's result.
 *
 * @param {{
 *   revision: number,
 *   observedAtMs?: number,
 *   panelId: string,
 *   resolution?: keyof typeof SPECTRUM_READOUT_RESOLUTIONS,
 *   liveState: string,
 *   sessionGeneration?: number,
 *   hasLiveSample: boolean,
 *   readout: any,
 *   fileSessionId?: string | null,
 * }} input
 */
export function buildSpectrumReadout({
  revision,
  observedAtMs = Date.now(),
  panelId,
  resolution = SPECTRUM_READOUT_DEFAULT_RESOLUTION,
  liveState,
  sessionGeneration = 0,
  hasLiveSample,
  readout,
  fileSessionId = null,
}) {
  const observed = Number.isFinite(observedAtMs) ? observedAtMs : Date.now();
  const state = sourceState(liveState);
  const frame = readout?.frame ?? {};
  const centers = Array.isArray(readout?.centers) ? readout.centers : [];
  const curve = isLevelRow(readout?.curveDb) ? readout.curveDb : [];
  const twoCurves = isLevelRow(readout?.curveDbB) && readout.curveDbB.length === curve.length;
  const maxHold = readout?.display?.maxHold ?? "off";
  const hasCurve = centers.length > 0 && curve.length === centers.length;

  const liveFrame = readout?.displaySource !== "snapshot" && readout?.displaySource !== "file";
  const offsetSec = readout?.offsetSec ?? null;
  const displaySource = liveFrame
    ? { kind: "live" }
    : readout.displaySource === "file"
      ? { kind: "file", sessionId: fileSessionId, offsetSec }
      : { kind: "snapshot", offsetSec };

  let unavailable = null;
  if (liveFrame && !hasLiveSample) unavailable = "noSample";
  else if (!hasCurve) unavailable = liveFrame ? "notReady" : "historyUnavailable";

  const receivedAtMs =
    liveFrame && unavailable === null && Number.isFinite(frame.receivedAtMs)
      ? frame.receivedAtMs
      : null;
  const ageMs = receivedAtMs === null ? null : Math.max(0, observed - receivedAtMs);
  const freshness =
    unavailable !== null
      ? "unavailable"
      : !liveFrame
        ? "historical"
        : state === "running" && ageMs !== null && ageMs <= MEASUREMENT_FRESHNESS_THRESHOLD_MS
          ? "fresh"
          : "stale";

  const bands = [];
  const peaks = [];
  if (unavailable === null) {
    const curves = [
      { id: "primary", db: curve, max: readout.maxDb },
      ...(twoCurves ? [{ id: "secondary", db: readout.curveDbB, max: readout.maxDbB }] : []),
    ];
    for (const band of spectrumReadoutBands(centers, resolution)) {
      const row = {
        centerHz: round2(band.centerHz),
        lowHz: round2(band.lowHz),
        highHz: round2(band.highHz),
      };
      curves.forEach(({ id, db, max }) => {
        const suffix = id === "primary" ? "" : "B";
        row[`db${suffix}`] = levelOrNull(powerMeanDb(db, centers, band, resolution === "full"));
        if (maxHold !== "off") {
          row[`maxDb${suffix}`] =
            isLevelRow(max) && max.length === centers.length
              ? levelOrNull(powerMeanDb(max, centers, band, resolution === "full"))
              : null;
        }
      });
      bands.push(row);
    }
    for (const { id, db } of curves) {
      for (const peak of curvePeaks(centers, db, readout.display?.octaveSmoothing))
        peaks.push({ curve: id, ...peak });
    }
    if (!bands.some((band) => band.db !== null || band.dbB != null)) {
      unavailable = "belowSignalFloor";
    }
  }

  const sequence = liveFrame && Number.isSafeInteger(frame.sequence) ? frame.sequence : null;

  return {
    revision,
    schemaVersion: SPECTRUM_READOUT_SCHEMA_VERSION,
    observedAt: new Date(observed).toISOString(),
    panelId,
    source: { kind: "live", state, sessionGeneration },
    displaySource,
    sample: {
      sequence,
      elapsedMs: sequence !== null && Number.isFinite(frame.elapsedMs) ? frame.elapsedMs : null,
      receivedAt: receivedAtMs === null ? null : new Date(receivedAtMs).toISOString(),
      ageMs,
      freshness,
    },
    unavailable,
    display: readout?.display ?? null,
    resolution,
    unit: "dB",
    bands,
    peaks,
  };
}

/**
 * The Spectrum panel's frames for the hardware display (device protocol, PanelData): what the
 * desktop Spectrum panel draws for one frame, built with the panel's own functions, at one byte
 * per band over the panel's level range (decision 24 of the hardware project).
 *
 * The desktop draws the band grid's rows after tilt as one polyline per curve, with a fill under
 * the primary curve or, with Max Decay or Hold, under the peak or held edge (SpectrumPanel).
 * `buildSpectrumContour` decides for each of them alone whether it is drawn, so a Max fill stays
 * while the live curve is below the range.
 */
import { spectrumRequestKeyFromControls } from "../analysis/analysisRequests.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import {
  applySpectrumTilt,
  buildSpectrumContour,
  spectrumTiltOffsets,
} from "../math/spectrumMath.js";
import { rangedFreqToXFrac } from "../config/scales.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../lib/panelEmptyMessages.js";
import { formatSpectrumFreq } from "../math/hoverMath.js";
import {
  createSpectrumPeakTracker,
  uncrowdedPeakLabels,
  updateSpectrumPeakTracker,
} from "../math/spectrumPeakLabels.js";
import { accumulateSpectrumMaxHold } from "../math/spectrumMaxHold.js";

/** The highest byte value: 0 is the range's minimum, 254 its maximum. */
const TOP = 254;

/**
 * A Spectrum panel's controls for the display: the level range, the frequency range it shows
 * after its linked frequency viewport, and its Theme colours (the Snapshot variants in a
 * Snapshot).
 * @param {object} panelControls
 * @param {Record<string, any> | null} frequencyViewport `resolveAxisViewport(state, id, "frequency")`
 * @param {(css: string) => number} resolveColor
 * @param {boolean} snapshot
 */
export function spectrumDeviceControls(panelControls, frequencyViewport, resolveColor, snapshot) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const suffix = snapshot ? "-snap" : "";
  return {
    range: { min: controls.spectrumYMinDb, max: controls.spectrumYMaxDb },
    freqRange: spectrumFrequencyRange(controls, frequencyViewport),
    colors: {
      primary: resolveColor(`var(--ui-spectrum-primary${suffix})`),
      secondary: resolveColor(`var(--ui-spectrum-secondary${suffix})`),
      peakText: resolveColor("var(--ui-text-annotation)"),
      peakBackground: resolveColor("var(--secondary)"),
      peakBorder: resolveColor("var(--border)"),
    },
    peakLabels: Boolean(controls.spectrumPeakLabels),
  };
}

function spectrumFrequencyRange(controls, frequencyViewport) {
  const min = Number.isFinite(frequencyViewport?.min)
    ? frequencyViewport.min
    : controls.spectrumXMinFreq;
  const max = Number.isFinite(frequencyViewport?.max)
    ? frequencyViewport.max
    : controls.spectrumXMaxFreq;
  return { min, max };
}

/** One byte per value over [min, max]; unavailable values sit at the bottom, as on the desktop. */
export function quantiseLevels(values, min, max) {
  const span = max - min;
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    const clamped = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
    out[i] = Math.round(((clamped - min) / span) * TOP);
  }
  return out;
}

/** Position on a log axis without clamping, so the display can interpolate band positions. */
function logFraction(hz, min, max) {
  return (Math.log10(hz) - Math.log10(min)) / (Math.log10(max) - Math.log10(min));
}

/**
 * Keeps each Spectrum panel's Max Hold as the panel keeps its own: folded with the same function
 * over the tilted primary rows, reset when the panel's analysis key, Max mode or the generation
 * changes. Clearing the hold by clicking the desktop chart is panel state the link cannot see.
 */
export function createSpectrumHolds() {
  const holds = new Map();
  return {
    /** @returns {{ a: number[] | null, b: number[] | null }} */
    fold(panelId, identity, primary, secondary) {
      const previous = holds.get(panelId);
      const current =
        previous && previous.identity === identity ? previous : { identity, a: null, b: null };
      current.a = accumulateSpectrumMaxHold(current.a, primary);
      current.b = secondary ? accumulateSpectrumMaxHold(current.b, secondary) : null;
      holds.set(panelId, current);
      return current;
    },
    drop(panelId) {
      holds.delete(panelId);
    },
  };
}

/**
 * Each Spectrum panel's Peak Labels, by device panel id.
 * @returns {Map<number, { tracker: ReturnType<typeof createSpectrumPeakTracker>, result: any, bands: { fCenter: number }[] }>}
 */
export function createSpectrumPeaks() {
  return new Map();
}

/**
 * What the panel draws: the live result for its key, or in a Snapshot the retained row
 * (`resolveSpectrumSnapshotForKey`). `identity` changes with the curve.
 */
function spectrumSource(key, spectrumResultsByKey, resolveSnapshot, withMaxHold) {
  if (!resolveSnapshot) {
    const result = spectrumResultsByKey?.[key] ?? null;
    return { result, identity: result, maxHold: null };
  }
  const { missing, data, maxHold } = resolveSnapshot(key, { withMaxHold }) ?? { missing: true };
  if (missing || !data?.bands?.length) return { result: null, identity: null, maxHold: null };
  return {
    result: {
      bandCentersHz: data.bands.map((band) => band.fCenter),
      smoothDb: data.dbList,
      smoothDbB: data.dbListB?.length ? data.dbListB : null,
      // No decaying peaks in history: the fill sits under the curve.
      peakDb: null,
      peakDbB: null,
    },
    identity: data,
    maxHold: maxHold ?? null,
  };
}

/**
 * Advances a panel's Peak Labels by one displayed frame, as the panel does. Call for every one,
 * sent or not: the average the peaks are found on runs per displayed frame.
 * @param {{
 *   panel: number,
 *   effectivePanelControls: object,
 *   frequencyViewport?: Record<string, any> | null,
 *   spectrumResultsByKey?: Record<string, any> | null,
 *   peaks: ReturnType<typeof createSpectrumPeaks>,
 *   resolveSnapshot?: ((key: string, options?: object) => any) | null,
 * }} input
 */
export function trackDeviceSpectrumPeaks({
  panel,
  effectivePanelControls,
  frequencyViewport = null,
  spectrumResultsByKey,
  peaks,
  resolveSnapshot = null,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  if (!controls.spectrumPeakLabels) {
    peaks.delete(panel);
    return;
  }
  const { result, identity } = spectrumSource(
    spectrumRequestKeyFromControls(effectivePanelControls),
    spectrumResultsByKey,
    resolveSnapshot,
    false
  );
  const centers = result?.bandCentersHz;
  const smooth = result?.smoothDb;
  if (!centers?.length || smooth?.length !== centers.length) {
    peaks.delete(panel);
    return;
  }
  const state = peaks.get(panel) ?? {
    tracker: createSpectrumPeakTracker(),
    result: null,
    bands: [],
  };
  if (state.result === identity) return;
  if (state.bands.length !== centers.length || state.bands[0].fCenter !== centers[0]) {
    state.bands = Array.from(centers, (fCenter) => ({ fCenter }));
  }
  state.result = identity;
  const range = spectrumFrequencyRange(controls, frequencyViewport);
  updateSpectrumPeakTracker(state.tracker, {
    bands: state.bands,
    db: /** @type {number[]} */ (
      applySpectrumTilt(
        Array.from(smooth),
        spectrumTiltOffsets(centers, controls.spectrumTiltDbPerOctave)
      )
    ),
    minHz: range.min,
    maxHz: range.max,
  });
  peaks.set(panel, state);
}

/** The labels with room in the display's plot: 3 bytes each (x over 65535, then the level). */
function peakLabelFields(state, line, range, min, max, plot) {
  if (!state || !line) return null;
  const labels = state.tracker.peaks.map((peak) => {
    // At the live curve's level, so the dot rides the line; its place is the tracked frequency's.
    const level = quantiseLevels([line[peak.index] ?? peak.db], min, max)[0];
    return {
      left: rangedFreqToXFrac(peak.freq, range.min, range.max),
      top: 1 - level / TOP,
      level,
      text: formatSpectrumFreq(peak.freq),
    };
  });
  const shown = uncrowdedPeakLabels(labels, plot.width, plot.height);
  return {
    bytes: shown.flatMap(({ left, level }) => {
      const x = Math.round(Math.max(0, Math.min(1, left)) * 65535);
      return [x & 0xff, x >> 8, level];
    }),
    text: shown.map(({ text }) => text),
  };
}

/**
 * The PanelData message for one Spectrum panel, or null when there is nothing to send (no
 * result for its analysis key yet, or no band grid).
 * @param {{
 *   generation: number,
 *   panel: number,
 *   panelId: string,
 *   effectivePanelControls: object,
 *   frequencyViewport?: Record<string, any> | null,
 *   spectrumResultsByKey?: Record<string, any> | null,
 *   holds: ReturnType<typeof createSpectrumHolds>,
 *   peaks?: ReturnType<typeof createSpectrumPeaks> | null,
 *   plot?: { width: number, height: number },
 *   resolveSnapshot?: ((key: string, options?: object) => any) | null,
 * }} input `resolveSnapshot` while a Snapshot is shown; a Snapshot without a row blanks the panel
 */
export function buildDeviceSpectrum({
  generation,
  panel,
  panelId,
  effectivePanelControls,
  frequencyViewport = null,
  spectrumResultsByKey,
  holds,
  peaks = null,
  plot = { width: 0, height: 0 },
  resolveSnapshot = null,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = spectrumRequestKeyFromControls(effectivePanelControls);
  const mode = controls.spectrumMaxMode;
  const { result, maxHold } = spectrumSource(
    key,
    spectrumResultsByKey,
    resolveSnapshot,
    mode === "hold"
  );
  const centers = result?.bandCentersHz;
  const smooth = result?.smoothDb;
  if (
    !Array.isArray(centers) ||
    !smooth ||
    smooth.length !== centers.length ||
    centers.length < 2
  ) {
    if (!resolveSnapshot) return null;
    holds.drop(panel);
    return {
      type: "panelData",
      generation,
      panel,
      data: { message: SNAPSHOT_NO_DATA_MESSAGE },
      curves: {},
    };
  }
  const min = controls.spectrumYMinDb;
  const max = controls.spectrumYMaxDb;
  const offsets = spectrumTiltOffsets(centers, controls.spectrumTiltDbPerOctave);
  const tilt = (values) =>
    values?.length === centers.length ? applySpectrumTilt(Array.from(values), offsets) : null;
  const line = tilt(smooth);
  const lineB = tilt(result.smoothDbB);
  const range = spectrumFrequencyRange(controls, frequencyViewport);
  const data = {
    x: [
      logFraction(centers[0], range.min, range.max),
      logFraction(centers[centers.length - 1], range.min, range.max),
    ],
    range: [min, max],
  };
  const curves = {};
  const contour = (values) =>
    values
      ? buildSpectrumContour(centers, values, {
          minHz: range.min,
          maxHz: range.max,
          yMinDb: min,
          yMaxDb: max,
        })
      : null;
  const addLine = (name, values) => {
    if (contour(values)) curves[name] = quantiseLevels(values, min, max);
  };
  const addFill = (name, values) => {
    if (contour(values)?.fillEdge) curves[name] = quantiseLevels(values, min, max);
  };
  addLine("line", line);
  addLine("lineB", lineB);
  if (mode === "decay") {
    addFill("fill", tilt(result.peakDb));
    addFill("fillB", tilt(result.peakDbB));
  } else if (mode === "hold" && resolveSnapshot) {
    addFill("fill", tilt(maxHold?.dbList));
    addFill("fillB", tilt(maxHold?.dbListB));
  } else if (mode === "hold") {
    // The display reuses a wire ID when another desktop panel takes the same layout slot.
    const held = holds.fold(panel, `${panelId}|${key}|${generation}`, line, lineB);
    addFill("fill", held.a);
    addFill("fillB", held.b);
  }
  // The panel drops its live hold in a Snapshot and whenever Max is not Hold.
  if (mode !== "hold" || resolveSnapshot) holds.drop(panel);
  const labels = peakLabelFields(peaks?.get(panel), line, range, min, max, plot);
  if (labels) {
    curves.peaks = labels.bytes;
    data.peakText = labels.text;
  }
  return { type: "panelData", generation, panel, data, curves };
}

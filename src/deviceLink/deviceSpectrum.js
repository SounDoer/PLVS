/**
 * The Spectrum panel's frames for the hardware display (device protocol, PanelData): what the
 * desktop Spectrum panel draws for one frame, built with the panel's own functions, at one byte
 * per band over the panel's level range (decision 24 of the hardware project).
 *
 * The desktop draws the band grid's rows after tilt as one polyline per curve, with a fill under
 * each live curve or, with Decay or Hold, under the peak or held edge (SpectrumPanel).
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
  uncrowdedPeakMarkers,
  updateSpectrumPeakTracker,
} from "../math/spectrumPeakMarkers.js";
import { liveSpectrumDecay } from "../math/spectrumDecay.js";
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
    peakLabels: Boolean(controls.spectrumPeakMarkers),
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
 * over untilted rows, reset when the panel's analysis key, Max Hold mode or the generation
 * changes. The bridge also drops this buffer on a desktop clear.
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
    decay(panel, key, history, result, frameMs) {
      const state = liveSpectrumDecay(holds.get(panel)?.decay, key, history, result, frameMs);
      holds.set(panel, { decay: state });
      return state;
    },
    drop(panelId) {
      holds.delete(panelId);
    },
  };
}

/**
 * Each Spectrum panel's Peak Markers, by device panel id.
 * @returns {Map<number, { settingsKey: string, tracker: ReturnType<typeof createSpectrumPeakTracker>, result: any, centers: number[], bands: { fCenter: number }[] }>}
 */
export function createSpectrumPeaks() {
  return new Map();
}

/**
 * What the panel draws: the live result for its key, or in a Snapshot the retained row
 * (`resolveSpectrumSnapshotForKey`). `identity` changes with the curve.
 */
function spectrumSource(key, spectrumResultsByKey, resolveSnapshot, mode) {
  if (!resolveSnapshot) {
    const result = spectrumResultsByKey?.[key] ?? null;
    return { result, identity: result, maxHold: null };
  }
  const { missing, data, maxHold } = resolveSnapshot(
    key,
    mode === "decay" ? { decay: true } : { withMaxHold: mode === "hold" }
  ) ?? { missing: true };
  if (missing || !data?.bands?.length) return { result: null, identity: null, maxHold: null };
  return {
    result: {
      bandCentersHz: data.bands.map((band) => band.fCenter),
      smoothDb: data.dbList,
      smoothDbB: data.dbListB?.length ? data.dbListB : null,
    },
    identity: data,
    maxHold: maxHold ?? null,
  };
}

/** Advances one displayed frame, or recomputes the labels when its viewing range changes. */
function trackPeaks(peaks, panel, settingsKey, identity, centers, line, range) {
  const previous = peaks.get(panel);
  const state =
    previous?.settingsKey === settingsKey
      ? previous
      : { settingsKey, tracker: createSpectrumPeakTracker(), result: null, centers: [], bands: [] };
  if (state.result === identity) return;
  if (state.centers !== centers) {
    state.centers = centers;
    state.bands = Array.from(centers, (fCenter) => ({ fCenter }));
  }
  state.result = identity;
  updateSpectrumPeakTracker(state.tracker, {
    bands: state.bands,
    db: line,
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
  const shown = uncrowdedPeakMarkers(labels, plot.width, plot.height);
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
 *   getHistory?: (key: string) => any,
 *   frameMs?: number,
 *   liveSpectrumHolds?: Pick<ReturnType<typeof import("../lib/liveSpectrumHolds.js").createLiveSpectrumHolds>, "read"> | null,
 *   livePanelPeaks?: Pick<ReturnType<typeof import("../lib/livePanelPeaks.js").createLivePanelPeaks>, "read"> | null,
 *   holds: ReturnType<typeof createSpectrumHolds>,
 *   peaks?: ReturnType<typeof createSpectrumPeaks> | null,
 *   plot?: { width: number, height: number },
 *   resolveSnapshot?: ((key: string, options?: object) => any) | null,
 *   trackOnly?: boolean,
 * }} input `resolveSnapshot` while a Snapshot is shown; a Snapshot without a row blanks the panel
 */
export function buildDeviceSpectrum({
  generation,
  panel,
  panelId,
  effectivePanelControls,
  frequencyViewport = null,
  spectrumResultsByKey,
  getHistory,
  frameMs,
  holds,
  liveSpectrumHolds = null,
  livePanelPeaks = null,
  peaks = null,
  plot = { width: 0, height: 0 },
  resolveSnapshot = null,
  trackOnly = false,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = spectrumRequestKeyFromControls(effectivePanelControls);
  const mode = controls.spectrumMaxHold;
  const managed = resolveSnapshot ? null : liveSpectrumHolds?.read(panelId, key, mode);
  const liveHold = mode === "hold" && !resolveSnapshot && !managed;
  const trackLabels = peaks && controls.spectrumPeakMarkers;
  const liveDecay = mode === "decay" && !resolveSnapshot && !managed;
  if (mode === "off") holds.drop(panel);
  if (!trackLabels) peaks?.delete(panel);
  if (trackOnly && !liveHold && !liveDecay && !trackLabels) return null;

  const { result, identity, maxHold } = spectrumSource(
    key,
    spectrumResultsByKey,
    resolveSnapshot,
    trackOnly ? "off" : mode
  );
  const centers = result?.bandCentersHz;
  const smooth = result?.smoothDb;
  if (
    !Array.isArray(centers) ||
    !smooth ||
    smooth.length !== centers.length ||
    centers.length < 2
  ) {
    peaks?.delete(panel);
    if (trackOnly) return null;
    return {
      type: "panelData",
      generation,
      panel,
      data: resolveSnapshot ? { message: SNAPSHOT_NO_DATA_MESSAGE } : {},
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
  // A wire slot can be reassigned to another desktop panel without changing the analysis key.
  const panelKey = `${panelId}|${key}|${generation}`;
  const held = liveHold ? holds.fold(panel, panelKey, smooth, result.smoothDbB) : null;
  const decay = liveDecay ? holds.decay(panel, panelKey, getHistory?.(key), result, frameMs) : null;
  const markers = resolveSnapshot ? null : livePanelPeaks?.read(panelId, key);
  if (trackLabels && line && !markers) {
    const labelKey = `${panelKey}|${range.min}|${range.max}|${controls.spectrumTiltDbPerOctave}|${Boolean(resolveSnapshot)}`;
    trackPeaks(peaks, panel, labelKey, identity, centers, line, range);
  }
  if (trackOnly) return null;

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
  if (managed && mode !== "off") {
    addFill("fill", tilt(managed.primary));
    addFill("fillB", tilt(managed.secondary));
  } else if (decay) {
    addFill("fill", tilt(decay.a?.values));
    addFill("fillB", tilt(decay.b?.values));
  } else if (mode !== "off" && resolveSnapshot) {
    addFill("fill", tilt(maxHold?.dbList));
    addFill("fillB", tilt(maxHold?.dbListB));
  } else if (held) {
    addFill("fill", tilt(held.a));
    addFill("fillB", tilt(held.b));
  }
  // Only the primary line has an implicit fill on existing displays.
  if (!curves.fillB && curves.lineB) curves.fillB = curves.lineB;
  const labelState = trackLabels && markers ? markers : peaks?.get(panel);
  const labels = peakLabelFields(
    labelState?.tracker ? labelState : null,
    line,
    range,
    min,
    max,
    plot
  );
  if (labels) {
    curves.peaks = labels.bytes;
    data.peakText = labels.text;
  }
  return { type: "panelData", generation, panel, data, curves };
}

import { readPanelPeaks, readSpectrumHold } from "../../lib/displayPeakControls.js";
import { deviceBandGrid } from "./bandGrid.js";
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
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import {
  applySpectrumTilt,
  buildSpectrumContour,
  spectrumTiltOffsets,
} from "../../math/spectrumMath.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../../lib/panelEmptyMessages.js";
import {
  createSpectrumPeakTracker,
  spectrumPeakLabels,
  updateSpectrumPeakTracker,
} from "../../math/spectrumPeakMarkers.js";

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
  const { missing, data, maxHold } = resolveSnapshot(key, { withMaxHold: mode === "hold" }) ?? {
    missing: true,
  };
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

/** Cache a frozen marker calculation, never average across selections. */
function trackPeaks(peaks, panel, settingsKey, identity, centers, line, range, octaveSmoothing) {
  const previous = peaks.get(panel);
  if (previous?.settingsKey === settingsKey && previous.result === identity) return;
  const tracker = createSpectrumPeakTracker();
  const bands = Array.from(centers, (fCenter) => ({ fCenter }));
  updateSpectrumPeakTracker(tracker, {
    bands,
    octaveSmoothing,
    db: line,
    minHz: range.min,
    maxHz: range.max,
  });
  peaks.set(panel, { settingsKey, tracker, result: identity, centers, bands });
}

/** Candidates in tracker priority order: 3 bytes each (x over 65535, then the level). */
function peakLabelFields(state, centers, line, range, min, max) {
  const labels = spectrumPeakLabels(state.tracker.peaks, centers, line, {
    minHz: range.min,
    maxHz: range.max,
    yMinDb: min,
    yMaxDb: max,
  });
  return {
    bytes: labels.flatMap(({ left, top }) => {
      const x = Math.round(Math.max(0, Math.min(1, left)) * 65535);
      return [x & 0xff, x >> 8, Math.round((1 - top) * TOP)];
    }),
    text: labels.map(({ freqLabel }) => freqLabel),
  };
}

/**
 * Encode the reader curves and markers. A missing result clears old slot content.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   panelId: string,
 *   effectivePanelControls: object,
 *   frequencyViewport?: Record<string, any> | null,
 *   spectrumResultsByKey?: Record<string, any> | null,
 *   liveSpectrumHolds?: Pick<ReturnType<typeof import("../../lib/liveSpectrumHolds.js").createLiveSpectrumHolds>, "read"> | null,
 *   livePanelPeaks?: Pick<ReturnType<typeof import("../../lib/livePanelPeaks.js").createLivePanelPeaks>, "read"> | null,
 *   peaks?: ReturnType<typeof createSpectrumPeaks> | null,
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
  liveSpectrumHolds = null,
  livePanelPeaks = null,
  peaks = null,
  resolveSnapshot = null,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = spectrumRequestKeyFromControls(effectivePanelControls);
  const mode = controls.spectrumMaxHold;
  const managed = resolveSnapshot ? null : readSpectrumHold(liveSpectrumHolds, panelId, key, mode);
  const trackLabels = peaks && controls.spectrumPeakMarkers;
  if (!trackLabels) peaks?.delete(panel);

  const { result, identity, maxHold } = spectrumSource(
    key,
    spectrumResultsByKey,
    resolveSnapshot,
    mode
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
  const markers = resolveSnapshot ? null : readPanelPeaks(livePanelPeaks, panelId, key);
  if (trackLabels && line && resolveSnapshot) {
    const labelKey = `${panelKey}|${range.min}|${range.max}|${controls.spectrumTiltDbPerOctave}|${Boolean(resolveSnapshot)}`;
    trackPeaks(
      peaks,
      panel,
      labelKey,
      identity,
      centers,
      line,
      range,
      controls.spectrumOctaveSmoothing
    );
  }

  const { x, project } = deviceBandGrid(centers, range);
  const data = {
    x,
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
    if (contour(values)) curves[name] = quantiseLevels(project(values), min, max);
  };
  const addFill = (name, values) => {
    if (contour(values)?.fillEdge) curves[name] = quantiseLevels(project(values), min, max);
  };
  addLine("line", line);
  addLine("lineB", lineB);
  if (managed && mode !== "off") {
    addFill("fill", tilt(managed.primary));
    addFill("fillB", tilt(managed.secondary));
  } else if (mode === "hold" && resolveSnapshot) {
    addFill("fill", tilt(maxHold?.dbList));
    addFill("fillB", tilt(maxHold?.dbListB));
  }
  // Only the primary line has an implicit fill on existing displays.
  if (!curves.fillB && curves.lineB) curves.fillB = curves.lineB;
  const labelState = resolveSnapshot ? peaks?.get(panel) : markers;
  if (trackLabels && labelState?.tracker && line) {
    const labels = peakLabelFields(labelState, centers, line, range, min, max);
    curves.peaks = labels.bytes;
    data.peakText = labels.text;
  }
  return { type: "panelData", generation, panel, data, curves };
}

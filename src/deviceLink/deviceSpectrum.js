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
    },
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
 * The PanelData message for one Spectrum panel, or null when there is nothing to send (no
 * result for its analysis key yet, or no band grid).
 * @param {{
 *   generation: number,
 *   panel: number,
 *   effectivePanelControls: object,
 *   frequencyViewport?: Record<string, any> | null,
 *   spectrumResultsByKey?: Record<string, any> | null,
 *   holds: ReturnType<typeof createSpectrumHolds>,
 * }} input
 */
export function buildDeviceSpectrum({
  generation,
  panel,
  effectivePanelControls,
  frequencyViewport = null,
  spectrumResultsByKey,
  holds,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = spectrumRequestKeyFromControls(effectivePanelControls);
  const result = spectrumResultsByKey?.[key];
  const centers = result?.bandCentersHz;
  const smooth = result?.smoothDb;
  if (
    !Array.isArray(centers) ||
    !smooth ||
    smooth.length !== centers.length ||
    centers.length < 2
  ) {
    return null;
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
  const mode = controls.spectrumMaxMode;
  if (mode === "decay") {
    addFill("fill", tilt(result.peakDb));
    addFill("fillB", tilt(result.peakDbB));
  } else if (mode === "hold") {
    const held = holds.fold(panel, `${key}|${generation}`, line, lineB);
    addFill("fill", held.a);
    addFill("fillB", held.b);
  }
  // The panel drops its hold whenever Max is not Hold.
  if (mode !== "hold") holds.drop(panel);
  return { type: "panelData", generation, panel, data, curves };
}

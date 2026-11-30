/**
 * Axis ticks for the hardware display: the ticks the desktop panel shows (published by the panel,
 * `src/lib/panelAxisTicks.js`), dropping only those that would overlap on the display's shorter
 * axes. Without a published set (a panel not rendered yet), the desktop's own rules
 * (`buildAdaptiveDbTicks`, `buildAdaptiveFreqTicks`, `stereoMapYTicks`) choose for the display's
 * axis lengths. With fixed steps, a short panel on the display crowded its labels on top of one
 * another.
 *
 * Axis lengths come from each panel's frame on the display (`deviceFrameSizes`) less the plot
 * insets its firmware draws with: the chart panels (Loudness, Spectrum, Stereo Map, the 2D
 * Spectrogram) keep 40 px left, 12 px right, 34 px top and 22 px bottom; the Level Meter keeps
 * 34 px top and 28 px bottom for vertical bars, 36 px left and 12 px right for horizontal ones.
 */
import { buildAdaptiveDbTicks, buildAdaptiveFreqTicks } from "../config/scales.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { panelOrientation } from "../math/panelOrientation.js";
import { stereoMapYTicks } from "../math/stereoMapMath.js";

export const CHART_INSET_X = 40 + 12;
export const CHART_INSET_Y = 34 + 22;
const METER_INSET_ALONG_VERTICAL = 34 + 28;
const METER_INSET_ALONG_HORIZONTAL = 36 + 12;
/** The display's 12 px labels: one line of text between labels up an axis. */
const LABEL_HEIGHT_PX = 14;
/** About one character's width of the display's 12 px font, for labels along an axis. */
const LABEL_CHAR_PX = 7;

/**
 * Whether a history panel's time runs up or down the plot, and its values across it. The 3D
 * Spectrogram keeps time across whatever its orientation, as on the desktop.
 * @param {string} moduleId
 * @param {Record<string, any>} controls device controls
 */
function verticalTime(moduleId, controls) {
  if (moduleId === "spectrogram" && controls.mode !== "heatmap") return false;
  return panelOrientation(controls.orientation).vertical;
}

/**
 * The length, in display pixels, of a history panel's time axis; undefined without a frame.
 * @param {string} moduleId
 * @param {Record<string, any>} controls device controls (`orientation`, `mode`)
 * @param {{ width: number, height: number } | undefined} size the panel's frame on the display
 */
export function deviceTimeExtent(moduleId, controls, size) {
  if (!size) return undefined;
  return verticalTime(moduleId, controls)
    ? size.height - CHART_INSET_Y
    : size.width - CHART_INSET_X;
}

/** `{v, lb}` ticks as the display reads them, value and label. */
function deviceTicks(ticks) {
  return ticks.map(({ v, lb }) => ({ v, label: String(lb) }));
}

/**
 * Drops interior ticks whose labels would overlap on the display, as the desktop's
 * `filterTicksByPixelGap` does for its own axes: both ends are kept, and any tick `keep` names.
 * @param {{ v: number, lb: string | number }[]} ticks
 * @param {(v: number) => number} positionPx where a tick sits along the axis
 * @param {boolean} along labels side by side along the axis (a horizontal axis) or stacked
 * @param {(tick: { v: number }) => boolean} [keep]
 */
function fitTicks(ticks, positionPx, along, keep = () => false) {
  if (ticks.length <= 2) return ticks;
  const extent = (tick) => (along ? String(tick.lb).length * LABEL_CHAR_PX + 6 : LABEL_HEIGHT_PX);
  const fits = (a, b) => Math.abs(positionPx(a.v) - positionPx(b.v)) >= (extent(a) + extent(b)) / 2;
  const first = ticks[0];
  const last = ticks.at(-1);
  const kept = [first];
  for (const tick of ticks.slice(1, -1)) {
    if (keep(tick) || (kept.every((k) => fits(k, tick)) && fits(tick, last))) kept.push(tick);
  }
  kept.push(last);
  return kept;
}

/** Positions along a linear value axis of `length` px over [min, max]. */
const linear = (min, max, length) => (v) => ((v - min) / (max - min || 1)) * length;
/** Positions along a log frequency axis of `length` px over [min, max]. */
const logarithmic = (min, max, length) => (f) =>
  ((Math.log10(f) - Math.log10(min)) / (Math.log10(max) - Math.log10(min) || 1)) * length;
const isZero = (tick) => tick.v === 0;

/**
 * The axis ticks a panel's controls carry for the display, or none when its frame is unknown.
 * @param {string} moduleId
 * @param {Record<string, any>} controls the panel's device controls (`range`, `freqRange`, `mode`)
 * @param {{ width: number, height: number } | undefined} size the panel's frame on the display
 * @param {object} panelControls the panel's PLVS controls
 * @param {string[]} channelLabels
 * @param {import("../lib/panelAxisTicks.js").PanelAxisTicks | null} [published] the ticks the
 *   desktop panel shows
 * @returns {{ valueTicks?: { v: number, label: string }[], freqTicks?: { v: number, label: string }[] }}
 */
export function deviceAxisTicks(
  moduleId,
  controls,
  size,
  panelControls,
  channelLabels,
  published = null
) {
  if (!size) return {};
  const plotW = size.width - CHART_INSET_X;
  const plotH = size.height - CHART_INSET_Y;
  const range = controls.range;
  const freq = controls.freqRange;
  // The desktop's ticks, thinned only where they would collide here; else chosen for this length.
  const values = (length, own, horizontal = false) =>
    deviceTicks(
      published?.value
        ? fitTicks(published.value, linear(range.min, range.max, length), horizontal, isZero)
        : own
    );
  const freqs = (length, horizontal) =>
    deviceTicks(
      published?.freq
        ? fitTicks(published.freq, logarithmic(freq.min, freq.max, length), horizontal)
        : buildAdaptiveFreqTicks(freq.min, freq.max, length)
    );
  if (moduleId === "levelMeter") {
    const horizontal =
      controls.orientation === "left-to-right" || controls.orientation === "right-to-left";
    const along = horizontal
      ? size.width - METER_INSET_ALONG_HORIZONTAL
      : size.height - METER_INSET_ALONG_VERTICAL;
    return {
      valueTicks: values(along, buildAdaptiveDbTicks(range.min, range.max, along), horizontal),
    };
  }
  if (moduleId === "loudness") {
    const across = verticalTime(moduleId, controls);
    const length = across ? plotW : plotH;
    return {
      valueTicks: values(length, buildAdaptiveDbTicks(range.min, range.max, length), across),
    };
  }
  if (moduleId === "spectrum") {
    return {
      valueTicks: values(plotH, buildAdaptiveDbTicks(range.min, range.max, plotH)),
      freqTicks: freqs(plotW, true),
    };
  }
  if (moduleId === "stereo-map") {
    // As the panel: the channel pair's labels, from at least two channels.
    const pair = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS).stereoMapPair;
    const first = Number.isFinite(pair?.x) ? Math.max(0, Math.floor(pair.x)) : 0;
    const second = Number.isFinite(pair?.y) ? Math.max(0, Math.floor(pair.y)) : 1;
    const label = (i) => channelLabels[i] ?? `Ch ${i + 1}`;
    return {
      valueTicks: values(
        plotH,
        stereoMapYTicks(
          controls.mode,
          { lowerBound: range.min, upperBound: range.max },
          label(first),
          label(second),
          plotH
        )
      ),
      freqTicks: freqs(plotW, true),
    };
  }
  if (moduleId === "spectrogram") {
    // The frequency axis runs up the plot, or across it when time runs vertically.
    const across = verticalTime(moduleId, controls);
    return { freqTicks: freqs(across ? plotW : plotH, across) };
  }
  return {};
}

const GRID_CONTROL = Object.freeze({
  loudness: "loudnessGrid",
  spectrum: "spectrumGrid",
  "stereo-map": "stereoMapGrid",
});
/** As `interiorGridTicks`: ticks on the plot's edges draw no line. */
const EDGE_EPSILON = 1e-6;

function interior(values, min, max, toFrac) {
  return values.filter((v) => {
    const frac = toFrac(v, min, max);
    return frac > EDGE_EPSILON && frac < 1 - EDGE_EPSILON;
  });
}
const linearFrac = (v, min, max) => (v - min) / (max - min || 1);
const logFrac = (f, min, max) =>
  (Math.log10(f) - Math.log10(min)) / (Math.log10(max) - Math.log10(min) || 1);

/**
 * A panel's grid for the display, when its Grid control is on: lines at every interior tick the
 * desktop panel draws its grid at (`ChartGrid`), not only the ticks whose labels fit here. The
 * Loudness grid leaves out the reference value while the reference line is shown.
 * @param {string} moduleId
 * @param {Record<string, any>} controls the panel's device controls, axis ticks included
 * @param {object} panelControls the panel's PLVS controls
 * @param {import("../lib/panelAxisTicks.js").PanelAxisTicks | null} [published]
 * @returns {{ grid?: { values: number[], freqs: number[] } }}
 */
export function deviceGrid(moduleId, controls, panelControls, published = null) {
  const key = GRID_CONTROL[moduleId];
  if (!key || !normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS)[key]) return {};
  const range = controls.range;
  const freq = controls.freqRange;
  let values = (published?.value ?? controls.valueTicks ?? []).map((tick) => tick.v);
  if (
    moduleId === "loudness" &&
    controls.layers?.includes("ref") &&
    Number.isFinite(controls.reference)
  ) {
    values = values.filter((v) => v !== controls.reference);
  }
  const freqs =
    moduleId === "loudness"
      ? []
      : (published?.freq ?? controls.freqTicks ?? []).map((tick) => tick.v);
  return {
    grid: {
      values: range ? interior(values, range.min, range.max, linearFrac) : [],
      freqs: freq ? interior(freqs, freq.min, freq.max, logFrac) : [],
    },
  };
}

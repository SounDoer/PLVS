/**
 * The Workbench supplies the range. Choose ticks and grid lines for the device's own plot,
 * measured from its panel frame and the insets and label sizes reported by the display.
 */
import { buildAdaptiveDbTicks, buildAdaptiveFreqTicks } from "../config/scales.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { panelOrientation } from "../math/panelOrientation.js";
import { STEREO_MAP_MODES, stereoMapYTicks } from "../math/stereoMapMath.js";
import { axisTickPosition, layoutAxisLabels } from "../lib/axisLabelLayout.js";
import { chartChannelName } from "../lib/chartChannelName.js";
import { DEFAULT_DISPLAY, insetHeight, insetWidth } from "./deviceDisplay.js";

/** @typedef {import("./deviceDisplay.js").DeviceDisplay} DeviceDisplay */

// Matches kMaxAxisTicks in PLVS Display firmware. Excess entries are ignored by its decoder.
const MAX_AXIS_TICKS = 24;
const HORIZONTAL_LABEL_GAP = 6;

/**
 * The plot of a chart panel, in display pixels.
 * @param {{ width: number, height: number }} size the panel's frame on the display
 * @param {Pick<DeviceDisplay, "insets">} [display]
 * @param {string} [moduleId]
 * @param {Record<string, any>} [controls]
 */
export function deviceChartPlot(size, display = DEFAULT_DISPLAY, moduleId, controls = {}) {
  const topInset =
    moduleId === "spectrum" || (moduleId === "loudness" && !verticalTime(moduleId, controls));
  const insets = (topInset && display.insets.chartWithTopInset) || display.insets.chart;
  return {
    width: size.width - insetWidth(insets),
    height: size.height - insetHeight(insets),
  };
}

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
 * @param {Pick<DeviceDisplay, "insets">} [display]
 */
export function deviceTimeExtent(moduleId, controls, size, display = DEFAULT_DISPLAY) {
  if (!size) return undefined;
  const plot = deviceChartPlot(size, display, moduleId, controls);
  return verticalTime(moduleId, controls) ? plot.height : plot.width;
}

/** `{v, lb}` ticks as the display reads them, value and label. */
function deviceTicks(ticks, preferNamed = false) {
  return limitDeviceTicks(ticks, preferNamed).map(({ v, lb }) => ({ v, label: String(lb) }));
}

function limitDeviceTicks(ticks, preferNamed = false) {
  if (ticks.length <= MAX_AXIS_TICKS) return ticks;
  let candidates = [];
  const kept = new Set([0, ticks.length - 1]);
  for (let index = 1; index < ticks.length - 1; index += 1) {
    if (isZero(ticks[index])) kept.add(index);
    else candidates.push(index);
  }
  if (preferNamed) {
    const named = candidates.filter((index) => ticks[index].lb !== "");
    if (named.length >= MAX_AXIS_TICKS - kept.size) {
      candidates = named;
    } else {
      for (const index of named) kept.add(index);
      candidates = candidates.filter((index) => !kept.has(index));
    }
  }
  const slots = MAX_AXIS_TICKS - kept.size;
  for (let slot = 0; slot < slots; slot += 1) {
    kept.add(candidates[Math.floor(((slot + 0.5) * candidates.length) / slots)]);
  }
  return ticks.filter((_, index) => kept.has(index));
}

// Keep the frequency range ends and fit the intermediate rail labels between them.
function fitVerticalFrequencyTicks(ticks, positionPx, lineHeight) {
  if (ticks.length <= 2) return ticks;
  const fits = (a, b) =>
    a.lb === "" || b.lb === "" || Math.abs(positionPx(a.v) - positionPx(b.v)) >= lineHeight;
  const last = ticks.at(-1);
  const kept = [ticks[0]];
  for (const tick of ticks.slice(1, -1)) {
    if (kept.every((entry) => fits(entry, tick)) && fits(tick, last)) kept.push(tick);
  }
  return [...kept, last];
}

// The firmware centers each frequency label on its tick and clamps it inside the plot.
function fitHorizontalFrequencyLabels(ticks, positionPx, width, charWidth) {
  const sizes = ticks.map(({ lb }) => String(lb).length * charWidth);
  const labels = ticks.flatMap(({ v }, index) => {
    const size = sizes[index];
    if (!(size > 0 && size <= width)) return [];
    const center = Math.max(size / 2, Math.min(width - size / 2, positionPx(v)));
    const frac = center / width;
    return [{ key: v, frac, position: axisTickPosition(index, frac, ticks.length), size }];
  });
  const { hidden } = layoutAxisLabels(labels, width, { gap: HORIZONTAL_LABEL_GAP });
  return ticks.map((tick, index) =>
    sizes[index] > width || hidden.has(tick.v) ? { ...tick, lb: "" } : tick
  );
}

/** Positions along a log frequency axis of `length` px over [min, max]. */
const logarithmic = (min, max, length) => (f) =>
  ((Math.log10(f) - Math.log10(min)) / (Math.log10(max) - Math.log10(min) || 1)) * length;
const isZero = (tick) => tick.v === 0;

// Firmware pins the first and last labels inside the plot and centers the others on their ticks.
function fitValueLabels(candidates, range, extent, labelSize, fixed = false) {
  const ticks = limitDeviceTicks(candidates);
  const labels = ticks.map(({ v }, index) => {
    const frac = (range.max - v) / (range.max - range.min);
    return {
      key: v,
      frac,
      position: axisTickPosition(index, frac, ticks.length),
      size: labelSize(ticks[index]),
    };
  });
  const { hidden } = layoutAxisLabels(labels, extent, {
    policy: fixed ? "fixed" : "range",
    referenceKey: fixed ? undefined : 0,
  });
  // Empty text keeps the endpoint anchors and the grid's tick values intact.
  return ticks.map(({ v, lb }) => ({ v: v === 0 ? 0 : v, label: hidden.has(v) ? "" : String(lb) }));
}

/**
 * The axis ticks a panel's controls carry for the display, or none when its frame is unknown.
 * @param {string} moduleId
 * @param {Record<string, any>} controls the panel's device controls (`range`, `freqRange`, `mode`)
 * @param {{ width: number, height: number } | undefined} size the panel's frame on the display
 * @param {object} panelControls the panel's PLVS controls
 * @param {string[]} channelLabels
 * @param {Pick<DeviceDisplay, "insets" | "label">} [display]
 * @returns {{ valueTicks?: { v: number, label: string }[], freqTicks?: { v: number, label: string }[] }}
 */
export function deviceAxisTicks(
  moduleId,
  controls,
  size,
  panelControls,
  channelLabels,
  display = DEFAULT_DISPLAY
) {
  if (!size) return {};
  const { width: plotW, height: plotH } = deviceChartPlot(size, display, moduleId, controls);
  const range = controls.range;
  const freq = controls.freqRange;
  const values = (length, horizontal = false) =>
    fitValueLabels(buildAdaptiveDbTicks(range.min, range.max, length), range, length, ({ lb }) =>
      horizontal ? String(lb).length * display.label.charWidth : display.label.lineHeight
    );
  const freqs = (length, horizontal) => {
    const positionPx = logarithmic(freq.min, freq.max, length);
    const ticks = buildAdaptiveFreqTicks(freq.min, freq.max, length, { wholeKilo: !horizontal });
    if (horizontal) {
      return deviceTicks(
        fitHorizontalFrequencyLabels(ticks, positionPx, length, display.label.charWidth),
        true
      );
    }
    return deviceTicks(fitVerticalFrequencyTicks(ticks, positionPx, display.label.lineHeight));
  };
  if (moduleId === "levelMeter") {
    const horizontal =
      controls.orientation === "left-to-right" || controls.orientation === "right-to-left";
    const along = horizontal
      ? size.width - insetWidth(display.insets.meterHorizontal)
      : size.height - insetHeight(display.insets.meterVertical);
    return { valueTicks: values(along, horizontal) };
  }
  if (moduleId === "loudness") {
    const across = verticalTime(moduleId, controls);
    return { valueTicks: values(across ? plotW : plotH, across) };
  }
  if (moduleId === "spectrum") {
    return { valueTicks: values(plotH), freqTicks: freqs(plotW, true) };
  }
  if (moduleId === "stereo-map") {
    // As the panel: the channel pair's labels, from at least two channels.
    const pair = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS).stereoMapPair;
    const first = Number.isFinite(pair?.x) ? Math.max(0, Math.floor(pair.x)) : 0;
    const second = Number.isFinite(pair?.y) ? Math.max(0, Math.floor(pair.y)) : 1;
    const label = (i) => chartChannelName(channelLabels[i] ?? `Ch ${i + 1}`);
    const ticks = stereoMapYTicks(
      controls.mode,
      { lowerBound: range.min, upperBound: range.max },
      label(first),
      label(second),
      plotH
    );
    const fixed =
      controls.mode === STEREO_MAP_MODES.POSITION || controls.mode === STEREO_MAP_MODES.CORRELATION;
    return {
      valueTicks: fitValueLabels(ticks, range, plotH, () => display.label.lineHeight, fixed),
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
 * Draw the grid at interior device ticks, including ticks with hidden labels. Leave the Loudness
 * reference value out while its own reference line is shown.
 * @param {string} moduleId
 * @param {Record<string, any>} controls the panel's device controls, axis ticks included
 * @param {object} panelControls the panel's PLVS controls
 * @returns {{ grid?: { values: number[], freqs: number[] } }}
 */
export function deviceGrid(moduleId, controls, panelControls) {
  const key = GRID_CONTROL[moduleId];
  if (!key || !normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS)[key]) return {};
  const range = controls.range;
  const freq = controls.freqRange;
  let values = (controls.valueTicks ?? []).map((tick) => tick.v);
  if (
    moduleId === "loudness" &&
    controls.layers?.includes("ref") &&
    Number.isFinite(controls.reference)
  ) {
    values = values.filter((v) => v !== controls.reference);
  }
  const freqs = moduleId === "loudness" ? [] : (controls.freqTicks ?? []).map((tick) => tick.v);
  return {
    grid: {
      values: range ? interior(values, range.min, range.max, linearFrac) : [],
      freqs: freq ? interior(freqs, freq.min, freq.max, logFrac) : [],
    },
  };
}

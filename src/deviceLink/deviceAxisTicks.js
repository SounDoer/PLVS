/**
 * The Workbench supplies the range. Choose ticks and grid lines for the device's own plot,
 * using the reported insets. The display measures and fits the labels.
 */
import { buildAdaptiveDbTicks, buildAdaptiveFreqTicks } from "../config/scales.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { adaptiveTimeTicks } from "../math/historyMath.js";
import { panelOrientation } from "../math/panelOrientation.js";
import { stereoMapYTicks } from "../math/stereoMapMath.js";
import { chartChannelName } from "../lib/chartChannelName.js";
import { DEFAULT_DISPLAY, insetHeight, insetWidth } from "./deviceDisplay.js";

/** @typedef {import("./deviceDisplay.js").DeviceDisplay} DeviceDisplay */

// Matches kMaxAxisTicks in PLVS Display firmware. Excess entries are ignored by its decoder.
const MAX_AXIS_TICKS = 24;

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

// Positions always run oldest to newest. Firmware mirrors once for reversed plots.
export function deviceTimeTicks(moduleId, controls, viewport, size, display, fontPx) {
  const extent = deviceTimeExtent(moduleId, controls, size, display);
  if (!display.positionedTimeTicks || !extent) return {};
  const clock = viewport?.clock ?? ((t) => controls.offsetSec + (1 - t) * controls.windowSec);
  const ticks = adaptiveTimeTicks(clock, extent, verticalTime(moduleId, controls), fontPx);
  const selected = limitDeviceTicks(ticks);
  return {
    timeTicks: selected.map(({ label }) => label),
    timePositions: selected.map(({ frac }) => Math.max(0, Math.round(frac * 65535))),
  };
}

/** `{v, lb}` ticks as the display reads them, value and label. */
function deviceTicks(ticks) {
  return limitDeviceTicks(ticks).map(({ v, lb }) => ({ v: v === 0 ? 0 : v, label: String(lb) }));
}

function limitDeviceTicks(ticks) {
  if (ticks.length <= MAX_AXIS_TICKS) return ticks;
  const candidates = [];
  const kept = new Set([0, ticks.length - 1]);
  for (let index = 1; index < ticks.length - 1; index += 1) {
    if (ticks[index].v === 0) kept.add(index);
    else candidates.push(index);
  }
  const slots = MAX_AXIS_TICKS - kept.size;
  for (let slot = 0; slot < slots; slot += 1) {
    kept.add(candidates[Math.floor(((slot + 0.5) * candidates.length) / slots)]);
  }
  return ticks.filter((_, index) => kept.has(index));
}

/**
 * The axis ticks a panel's controls carry for the display, or none when its frame is unknown.
 * @param {string} moduleId
 * @param {Record<string, any>} controls the panel's device controls (`range`, `freqRange`, `mode`)
 * @param {{ width: number, height: number } | undefined} size the panel's frame on the display
 * @param {object} panelControls the panel's PLVS controls
 * @param {string[]} channelLabels
 * @param {Pick<DeviceDisplay, "insets">} [display]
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
  const values = (length) => deviceTicks(buildAdaptiveDbTicks(range.min, range.max, length));
  const freqs = (length, horizontal) =>
    deviceTicks(
      buildAdaptiveFreqTicks(freq.min, freq.max, length, {
        wholeKilo: !horizontal,
        capacity: MAX_AXIS_TICKS,
      })
    );
  if (moduleId === "levelMeter") {
    const horizontal =
      controls.orientation === "left-to-right" || controls.orientation === "right-to-left";
    const along = horizontal
      ? size.width - insetWidth(display.insets.meterHorizontal)
      : size.height - insetHeight(display.insets.meterVertical);
    return { valueTicks: values(along) };
  }
  if (moduleId === "loudness") {
    const across = verticalTime(moduleId, controls);
    return { valueTicks: values(across ? plotW : plotH) };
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
    return { valueTicks: deviceTicks(ticks), freqTicks: freqs(plotW, true) };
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

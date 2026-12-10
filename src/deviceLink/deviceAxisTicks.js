/**
 * Axis ticks for the hardware display: the ticks the desktop panel shows (published by the panel,
 * `src/lib/panelAxisTicks.js`), dropping only those that would overlap on the display's shorter
 * axes. Without a published set (a panel not rendered yet), the desktop's own rules
 * (`buildAdaptiveDbTicks`, `buildAdaptiveFreqTicks`, `stereoMapYTicks`) choose for the display's
 * axis lengths. With fixed steps, a short panel on the display crowded its labels on top of one
 * another.
 *
 * Axis lengths come from each panel's frame on the display (`deviceFrameSizes`) less the plot
 * insets the display reports it draws with, as do the label sizes (`deviceDisplay.js`).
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

/**
 * Drops interior ticks whose labels would overlap on the display, as the desktop's
 * `filterTicksByPixelGap` does for its own axes: both ends are kept, and any tick `keep` names.
 * @param {{ v: number, lb: string | number }[]} ticks
 * @param {(v: number) => number} positionPx where a tick sits along the axis
 * @param {boolean} along labels side by side along the axis (a horizontal axis) or stacked
 * @param {{ charWidth: number, lineHeight: number }} label the display's label font
 * @param {(tick: { v: number }) => boolean} [keep]
 */
function fitTicks(ticks, positionPx, along, label, keep = () => false) {
  if (ticks.length <= 2) return ticks;
  const extent = (tick) =>
    along ? String(tick.lb).length * label.charWidth + HORIZONTAL_LABEL_GAP : label.lineHeight;
  // An end with an empty label pins its edge without being named, so it takes no room.
  const fits = (a, b) =>
    a.lb === "" ||
    b.lb === "" ||
    Math.abs(positionPx(a.v) - positionPx(b.v)) >= (extent(a) + extent(b)) / 2;
  const first = ticks[0];
  const last = ticks.at(-1);
  const kept = [first];
  for (const tick of ticks.slice(1, -1)) {
    if (keep(tick) || (kept.every((k) => fits(k, tick)) && fits(tick, last))) kept.push(tick);
  }
  kept.push(last);
  return kept;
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

/** Positions along a linear value axis of `length` px over [min, max]. */
const linear = (min, max, length) => (v) => ((v - min) / (max - min || 1)) * length;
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
  return ticks.map(({ v, lb }) => ({ v, label: hidden.has(v) ? "" : String(lb) }));
}

/**
 * The axis ticks a panel's controls carry for the display, or none when its frame is unknown.
 * @param {string} moduleId
 * @param {Record<string, any>} controls the panel's device controls (`range`, `freqRange`, `mode`)
 * @param {{ width: number, height: number } | undefined} size the panel's frame on the display
 * @param {object} panelControls the panel's PLVS controls
 * @param {string[]} channelLabels
 * @param {import("../lib/panelAxisTicks.js").PanelAxisTicks | null} [published] the ticks the
 *   desktop panel shows
 * @param {Pick<DeviceDisplay, "insets" | "label">} [display]
 * @returns {{ valueTicks?: { v: number, label: string }[], freqTicks?: { v: number, label: string }[] }}
 */
export function deviceAxisTicks(
  moduleId,
  controls,
  size,
  panelControls,
  channelLabels,
  published = null,
  display = DEFAULT_DISPLAY
) {
  if (!size) return {};
  const { width: plotW, height: plotH } = deviceChartPlot(size, display, moduleId, controls);
  const range = controls.range;
  const freq = controls.freqRange;
  // The desktop's ticks, thinned only where they would collide here; else chosen for this length.
  const values = (length, own, horizontal = false) =>
    deviceTicks(
      published?.value
        ? fitTicks(
            published.value,
            linear(range.min, range.max, length),
            horizontal,
            display.label,
            isZero
          )
        : own
    );
  const freqs = (length, horizontal) => {
    const positionPx = logarithmic(freq.min, freq.max, length);
    const ticks =
      published?.freq ??
      buildAdaptiveFreqTicks(freq.min, freq.max, length, { wholeKilo: !horizontal });
    if (horizontal) {
      return deviceTicks(
        fitHorizontalFrequencyLabels(ticks, positionPx, length, display.label.charWidth),
        true
      );
    }
    return deviceTicks(published?.freq ? fitTicks(ticks, positionPx, false, display.label) : ticks);
  };
  if (moduleId === "levelMeter") {
    const horizontal =
      controls.orientation === "left-to-right" || controls.orientation === "right-to-left";
    const along = horizontal
      ? size.width - insetWidth(display.insets.meterHorizontal)
      : size.height - insetHeight(display.insets.meterVertical);
    const own = buildAdaptiveDbTicks(range.min, range.max, along);
    const peakFamily = controls.mode === "peak" || controls.mode === "rms";
    const valueTicks = peakFamily
      ? fitValueLabels(published?.value ?? own, range, along, ({ lb }) =>
          horizontal ? String(lb).length * display.label.charWidth : display.label.lineHeight
        )
      : values(along, own, horizontal);
    return { valueTicks };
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
    const label = (i) => chartChannelName(channelLabels[i] ?? `Ch ${i + 1}`);
    const ticks =
      published?.value ??
      stereoMapYTicks(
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

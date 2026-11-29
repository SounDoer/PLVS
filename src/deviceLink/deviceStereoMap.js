/**
 * The Stereo Map panel's frames for the hardware display (device protocol, PanelData): what the
 * desktop Stereo Map draws for one frame, built with the panel's own functions, at one value
 * byte, one opacity byte and one RGB565 colour per band (decision 24 of the hardware project).
 *
 * The desktop derives each band's value for the panel's mode from the engine's PL, PR and C rows
 * (`deriveStereoMapRow`), colours it by mode (`segmentColor`), fades it by energy
 * (`energyFadeOpacity`), and draws runs between invalid bands as a line plus a fill to the zero
 * baseline at `STEREO_MAP_FILL_OPACITY` (StereoMapPlot).
 */
import { stereoMapRequestKeyFromControls } from "../analysis/analysisRequests.js";
import { STEREO_MAP_FILL_OPACITY } from "../lib/chartFill.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { energyFadeOpacity, resolveColors, segmentColor } from "../lib/stereoMapColors.js";
import { deriveStereoMapRow, stereoMapRangeForMode } from "../math/stereoMapMath.js";

/** Value byte for a band the desktop does not draw (below the gate, or invalid). */
export const STEREO_MAP_GAP = 255;
const TOP = 254;

/**
 * A Stereo Map panel's controls for the display.
 * @param {object} panelControls
 * @param {Record<string, any> | null} frequencyViewport `resolveAxisViewport(state, id, "frequency")`
 */
export function stereoMapDeviceControls(panelControls, frequencyViewport) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const mode = controls.stereoMapMode;
  const range = stereoMapRangeForMode(mode, controls);
  return {
    mode,
    range: { min: range.lowerBound, max: range.upperBound },
    freqRange: stereoMapFrequencyRange(controls, frequencyViewport),
    fillOpacity: STEREO_MAP_FILL_OPACITY,
  };
}

function stereoMapFrequencyRange(controls, frequencyViewport) {
  return {
    min: Number.isFinite(frequencyViewport?.min)
      ? frequencyViewport.min
      : controls.stereoMapXMinFreq,
    max: Number.isFinite(frequencyViewport?.max)
      ? frequencyViewport.max
      : controls.stereoMapXMaxFreq,
  };
}

function logFraction(hz, min, max) {
  return (Math.log10(hz) - Math.log10(min)) / (Math.log10(max) - Math.log10(min));
}

/** `rgb(r, g, b)` (segmentColor's form) to RGB565. */
export function rgb565(css) {
  const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(css ?? "");
  if (!match) return 0;
  const [r, g, b] = [match[1], match[2], match[3]].map((v) => Math.round(Number(v)));
  return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
}

/**
 * The PanelData message for one Stereo Map panel, or null when there is nothing to send.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   effectivePanelControls: object,
 *   frequencyViewport?: Record<string, any> | null,
 *   stereoMapResultsByKey?: Record<string, any> | null,
 *   themeColors: Record<string, any>,
 *   snapshot?: boolean,
 * }} input
 */
export function buildDeviceStereoMap({
  generation,
  panel,
  effectivePanelControls,
  frequencyViewport = null,
  stereoMapResultsByKey,
  themeColors,
  snapshot = false,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its result: from the channels the source has, not only those requested.
  const row = stereoMapResultsByKey?.[stereoMapRequestKeyFromControls(effectivePanelControls)];
  const centers = row?.bandCentersHz;
  if (!Array.isArray(centers) || centers.length < 2 || row?.pl?.length !== centers.length) {
    return null;
  }
  const mode = controls.stereoMapMode;
  const range = stereoMapRangeForMode(mode, controls);
  const { points } = deriveStereoMapRow(mode, row, range);
  const colors = resolveColors(themeColors, snapshot ? "snap" : "live");
  const span = range.upperBound - range.lowerBound;
  const value = new Array(points.length);
  const alpha = new Array(points.length);
  const color = new Array(points.length * 2);
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    if (!point || point.state === "invalid") {
      value[i] = STEREO_MAP_GAP;
      alpha[i] = 0;
      color[2 * i] = 0;
      color[2 * i + 1] = 0;
      continue;
    }
    value[i] = Math.round(((point.value - range.lowerBound) / span) * TOP);
    const opacity = energyFadeOpacity(
      Number.isFinite(point.opacity) ? point.opacity : 1,
      controls.stereoMapEnergyFadePercent
    );
    alpha[i] = Math.round(opacity * 255);
    const rgb = rgb565(
      segmentColor(mode, point.value, range, colors, controls.stereoMapColorBlendPercent)
    );
    color[2 * i] = rgb & 0xff;
    color[2 * i + 1] = rgb >> 8;
  }
  const freq = stereoMapFrequencyRange(controls, frequencyViewport);
  return {
    type: "panelData",
    generation,
    panel,
    data: {
      x: [
        logFraction(centers[0], freq.min, freq.max),
        logFraction(centers[centers.length - 1], freq.min, freq.max),
      ],
      range: [range.lowerBound, range.upperBound],
    },
    curves: { value, alpha, color },
  };
}

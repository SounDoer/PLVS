import { deviceBandGrid } from "./deviceBandGrid.js";
import { liveStereoPeaks } from "../math/maxHold.js";
/**
 * The Stereo Map panel's frames for the hardware display (device protocol, PanelData): what the
 * desktop Stereo Map draws for one frame, built with the panel's own functions, at one value
 * byte, one opacity byte and one RGB565 colour per band (decision 24 of the hardware project).
 *
 * The desktop derives each band's value for the panel's mode from the engine's PL, PR and C rows
 * (`deriveStereoMapRow`), colours it by mode (`segmentColor`), fades it by energy
 * (`energyFadeOpacity`), and draws runs between invalid bands as a line plus a fill to the zero
 * baseline at `CHART_FILL_OPACITY` (StereoMapPlot).
 */
import { stereoMapRequestKeyFromControls } from "../analysis/analysisRequests.js";
import { CHART_FILL_OPACITY } from "../lib/chartFill.js";
import { SNAPSHOT_NO_DATA_MESSAGE, STEREO_MAP_MONO_MESSAGE } from "../lib/panelEmptyMessages.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { energyFadeOpacity, resolveColors, segmentColor } from "../lib/stereoMapColors.js";
import {
  STEREO_MAP_MODES,
  deriveStereoMapRow,
  stereoMapRangeForMode,
} from "../math/stereoMapMath.js";

/** Value byte for a band the desktop does not draw (below the gate, or invalid). */
export const STEREO_MAP_GAP = 255;
const TOP = 254;

// Finite dB readings can exceed the visible range. Reserve 255 for gaps.
function levelByte(value, range) {
  const { lowerBound, upperBound } = range;
  const clipped = Math.max(lowerBound, Math.min(upperBound, value));
  return Math.round(((clipped - lowerBound) / (upperBound - lowerBound)) * TOP);
}

/**
 * A Stereo Map panel's controls for the display.
 * @param {object} panelControls
 * @param {Record<string, any> | null} frequencyViewport `resolveAxisViewport(state, id, "frequency")`
 * @param {(css: string) => number} resolveColor
 * @param {string | null} [holdColor] The Theme's Stereo Map primary colour
 */
export function stereoMapDeviceControls(
  panelControls,
  frequencyViewport,
  resolveColor,
  holdColor = null
) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const mode = controls.stereoMapMode;
  const range = stereoMapRangeForMode(mode, controls);
  return {
    mode,
    range: { min: range.lowerBound, max: range.upperBound },
    freqRange: stereoMapFrequencyRange(controls, frequencyViewport),
    fillOpacity: CHART_FILL_OPACITY,
    hold: controls.stereoMapMaxHold !== "off",
    // Fallback for displays that predate the hold palette.
    colors: { primary: resolveColor(holdColor ?? "var(--primary)") },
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

function valid(point) {
  return point && point.state !== "invalid";
}

/** `rgb(r, g, b)` (segmentColor's form) to RGB565. */
export function rgb565(css) {
  const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(css ?? "");
  if (!match) return 0;
  const [r, g, b] = [match[1], match[2], match[3]].map((v) => Math.round(Number(v)));
  return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
}

/**
 * @param {number} generation
 * @param {number} panel
 * @param {string} message
 */
function emptyFrame(generation, panel, message) {
  // The display's fonts have no em dash.
  const data = { message: message.replace("—", "-") };
  return { type: "panelData", generation, panel, data, curves: {} };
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
 *   channelCount?: number,
 *   resolveSnapshot?: ((key: string, mode: string, range: object, options?: object) => any) | null,
 * }} input `resolveSnapshot` while a Snapshot is shown; a Snapshot without a row blanks the panel
 */
export function buildDeviceStereoMap({
  generation,
  panel,
  effectivePanelControls,
  frequencyViewport = null,
  stereoMapResultsByKey,
  themeColors,
  channelCount = 0,
  resolveSnapshot = null,
}) {
  // 0 before capture has reported a device, as in the panel.
  if (channelCount > 0 && channelCount < 2) {
    return emptyFrame(generation, panel, STEREO_MAP_MONO_MESSAGE);
  }
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = stereoMapRequestKeyFromControls(effectivePanelControls);
  const mode = controls.stereoMapMode;
  const range = stereoMapRangeForMode(mode, controls);
  let centers;
  let points;
  if (resolveSnapshot) {
    const resolved = resolveSnapshot(key, mode, range, {});
    centers = resolved?.missing ? null : resolved?.bandCentersHz;
    points = resolved?.derived?.points;
  } else {
    const row = stereoMapResultsByKey?.[key];
    centers = row?.bandCentersHz;
    if (centers && row.pl?.length === centers.length)
      points = deriveStereoMapRow(mode, row, range)?.points;
  }
  if (!centers || !points || centers.length < 2) {
    return emptyFrame(generation, panel, resolveSnapshot ? SNAPSHOT_NO_DATA_MESSAGE : "");
  }
  const { x, project } = deviceBandGrid(
    centers,
    stereoMapFrequencyRange(controls, frequencyViewport)
  );
  points = project(
    points,
    (a, b) => (!valid(a) || !valid(b) ? null : Math.abs(a.value) >= Math.abs(b.value) ? a : b),
    (a, b, t) =>
      !valid(a) || !valid(b)
        ? null
        : {
            value: a.value + (b.value - a.value) * t,
            opacity: (a.opacity ?? 1) * (1 - t) + (b.opacity ?? 1) * t,
          }
  );
  const colors = resolveColors(themeColors, resolveSnapshot ? "snap" : "live");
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
    value[i] = levelByte(point.value, range);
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
  return {
    type: "panelData",
    generation,
    panel,
    data: {
      x,
      range: [range.lowerBound, range.upperBound],
    },
    curves: { value, alpha, color },
  };
}

/** How often a growing Max Hold is sent, and how often an unchanged one is repeated. */
const HOLD_CHANGE_MS = 100;
const HOLD_REPEAT_MS = 1000;

/**
 * Per panel, local extrema and the last wire representation. A reconnect invalidates only delivery.
 * @returns {Map<number, { panelId?: string, paletteKey?: string, palette?: number[], text: string, atMs: number, checkedMs: number, managedState?: object, peaks?: ReturnType<typeof liveStereoPeaks> }>}
 */
export function createStereoMapHolds() {
  return new Map();
}

/** Keep the current File extrema while forcing immediate delivery to the new receiver. */
export function restartStereoMapDelivery(holds) {
  for (const entry of holds.values()) {
    entry.atMs = -Infinity;
    entry.checkedMs = -Infinity;
  }
}

/** One value byte per band over the range, clipped to it as the panel clips its hold line. */
function holdBytes(values, count, range, sign) {
  return Array.from({ length: count }, (_, index) => {
    const raw = values?.[index];
    if (raw == null || Number.isNaN(raw)) return STEREO_MAP_GAP;
    return levelByte(sign * raw > 0 ? raw : 0, range);
  });
}

/**
 * The Max Hold PanelData message for one Stereo Map panel, or null when none is due. It travels
 * apart from the panel's frames, which already fill a message at 958 bands: only when the held
 * extremes changed, plus a slow repeat, since the link may drop any PanelData.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   effectivePanelControls: object,
 *   frequencyViewport?: Record<string, any> | null,
 *   stereoMapResultsByKey?: Record<string, any> | null,
 *   themeColors?: object | null,
 *   panelId?: string,
 *   getHistory: (key: string) => any,
 *   livePanelPeaks?: Pick<ReturnType<typeof import("../lib/livePanelPeaks.js").createLivePanelPeaks>, "read"> | null,
 *   holds: ReturnType<typeof createStereoMapHolds>,
 *   nowMs: number,
 *   resolveSnapshot?: ((key: string, mode: string, range: object, options?: object) => any) | null,
 * }} input `getHistory` as the panel reads its history (getStereoMapHistoryForKey)
 */
export function buildDeviceStereoMapHold({
  generation,
  panel,
  effectivePanelControls,
  frequencyViewport = null,
  stereoMapResultsByKey,
  panelId,
  themeColors,
  getHistory,
  livePanelPeaks = null,
  holds,
  nowMs,
  resolveSnapshot = null,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  if (
    controls.stereoMapMaxHold === "off" ||
    (resolveSnapshot && controls.stereoMapMaxHold !== "hold")
  ) {
    holds.delete(panel);
    return null;
  }
  const cached = holds.get(panel);
  const last = cached?.panelId === panelId ? cached : null;
  const key = stereoMapRequestKeyFromControls(effectivePanelControls);
  const mode = controls.stereoMapMode;
  const range = stereoMapRangeForMode(mode, controls);
  let centers;
  let held;
  let peaks = last?.peaks ?? null;
  let managedState;
  if (resolveSnapshot) {
    const resolved = resolveSnapshot(key, mode, range, { withHold: true });
    centers = resolved?.bandCentersHz ?? [];
    held = resolved?.missing ? null : resolved?.hold;
  } else {
    centers = stereoMapResultsByKey?.[key]?.bandCentersHz;
    if (!centers || centers.length < 2) {
      // The receiver stores held curves separately from the current frame.
      centers = [];
      held = null;
      peaks = null;
    } else if (livePanelPeaks && panelId) {
      const live = livePanelPeaks.read(panelId, key);
      if (live?.config.mode === mode && live.config.choice === controls.stereoMapMaxHold)
        managedState = live.peaks;
      // The intake keeps every transient. Pace encoding only while the same
      // state is active, so a clear or a new subscription is visible at once.
      if (
        managedState &&
        last?.managedState === managedState &&
        nowMs - last.checkedMs < HOLD_CHANGE_MS
      )
        return null;
      held = managedState?.values;
      peaks = null;
    } else {
      const history = getHistory(key);
      const derived = deriveStereoMapRow(mode, stereoMapResultsByKey[key], range);
      peaks = liveStereoPeaks(
        peaks,
        history,
        key,
        mode,
        controls.stereoMapMaxHold,
        range,
        derived,
        nowMs
      );
      // Keep transients between sends. Throttle only the wire representation.
      if (last && last.peaks?.state === peaks?.state && nowMs - last.checkedMs < HOLD_CHANGE_MS) {
        last.peaks = peaks;
        return null;
      }
      held = peaks?.state.values;
    }
  }
  // Preserve the original first plane for older displays. Clip each side
  // to zero before interpolation, just like StereoMapPlot's held runs.
  const mono = mode === STEREO_MAP_MODES.MONO_LOSS_DB;
  const lowerFirst = mono || mode === STEREO_MAP_MODES.CORRELATION;
  const lower = holdBytes(mono ? held : held?.minimum, centers.length, range, -1);
  const upper = mono ? null : holdBytes(held?.maximum, centers.length, range, 1);
  /** @type {Record<string, number[]>} */
  const curves = {
    holdA: lowerFirst ? lower : upper,
    ...(!mono && { holdB: lowerFirst ? upper : lower }),
  };
  // A palette keeps two 958-band planes and their colours within 4 KiB.
  const paletteKey =
    themeColors && centers.length
      ? JSON.stringify([
          mode,
          range,
          controls.stereoMapColorBlendPercent,
          Boolean(resolveSnapshot),
          themeColors,
        ])
      : undefined;
  if (paletteKey && last?.paletteKey === paletteKey && last.palette) {
    curves.holdPalette = last.palette;
  } else if (paletteKey) {
    const colors = resolveColors(themeColors, resolveSnapshot ? "snap" : "live");
    const palette = [];
    for (let i = 0; i <= TOP; i++) {
      const value = range.lowerBound + (i / TOP) * (range.upperBound - range.lowerBound);
      const rgb = rgb565(
        segmentColor(mode, value, range, colors, controls.stereoMapColorBlendPercent)
      );
      palette.push(rgb & 255, rgb >> 8);
    }
    curves.holdPalette = palette;
  }
  const { x, project } = deviceBandGrid(
    centers,
    stereoMapFrequencyRange(controls, frequencyViewport)
  );
  for (const plane of ["holdA", "holdB"]) {
    if (!curves[plane]) continue;
    const extreme = (plane === "holdA") === lowerFirst ? Math.min : Math.max;
    curves[plane] = project(
      curves[plane],
      (a, b) => (a === STEREO_MAP_GAP || b === STEREO_MAP_GAP ? STEREO_MAP_GAP : extreme(a, b)),
      (a, b, t) =>
        a === STEREO_MAP_GAP || b === STEREO_MAP_GAP ? STEREO_MAP_GAP : Math.round(a + (b - a) * t)
    );
  }
  const message = {
    type: "panelData",
    generation,
    panel,
    data: { x, range: [range.lowerBound, range.upperBound] },
    curves,
  };
  const text = JSON.stringify(message);
  const due = !last || text !== last.text || nowMs - last.atMs >= HOLD_REPEAT_MS;
  holds.set(panel, {
    panelId,
    peaks,
    paletteKey,
    palette: curves.holdPalette,
    text,
    atMs: due ? nowMs : last.atMs,
    checkedMs: nowMs,
    managedState,
  });
  return due ? message : null;
}

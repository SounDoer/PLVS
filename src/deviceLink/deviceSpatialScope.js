/**
 * The Spatial Scope panel's frames for the hardware display (device protocol, PanelData): the
 * desktop panel's own scene (`spatialScopeScene`), in its 100-unit plot square, as uint16 points.
 *
 * Two kinds travel. The scene's frame, sent with every frame: each speaker's level tip, each bed's
 * convex outline and, with Energy Centers on, each bed's centre. The scene's fixed parts, which
 * change only with the speakers, the view or the camera: the rings, each spoke's end, which bed it
 * belongs to, the centre and the speaker labels. Those travel apart when they change, repeated every
 * second since the link may drop any PanelData, as Stereo Map's Max Hold does.
 */
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { SPATIAL_SCOPE_FILL_OPACITY } from "../lib/chartFill.js";
import {
  SPATIAL_BAND_POSITIONS,
  spatialBandWidth,
  spatialScopeBandRow,
  spatialScopeLabels,
  spatialScopeScene,
} from "../math/spatialScopeScene.js";
import { SPATIAL_BAND_COUNT } from "../lib/WaveformVisualHistorySlab.js";
import { DEFAULT_DISPLAY, displayChannels } from "./deviceDisplay.js";

/** A point's coordinate over the plot square: 0 its left or top edge, 65534 the other. */
const FULL = 65534;
/** A centre that is not shown (its bed below the display floor, or Energy Centers off). */
const NONE = 0xffff;
/** The display's margin around the plot square, below the title. */
export const SPATIAL_SCOPE_PAD = 4;
/** The desktop's label width estimate: a character is 0.65 of the font size. */
const CHAR_EM = 0.65;
/** Fixed parts are checked at most this often, and repeated after this long. */
const SCENE_CHANGE_MS = 100;
const SCENE_REPEAT_MS = 1000;

export const SPATIAL_SCOPE_NO_READINGS = "No channel readings";
export const SPATIAL_SCOPE_NO_DIRECTIONS = "Speaker directions unavailable";
export const SPATIAL_SCOPE_TOO_MANY = "More speakers than this display shows";
export const SPATIAL_SCOPE_NO_BANDS = "No frequency data at this time";

/**
 * A Spatial Scope panel's controls for the display: the colours it draws with, and Frequency
 * Bands' fill opacity. Everything else (the view, the camera, Energy Centers) is in the geometry
 * PLVS sends.
 * @param {(css: string) => number} resolveColor
 * @param {boolean} snapshot
 * @param {{ secondaryData?: string | null, grid?: string | null } | null} roleColors the Theme's
 *   resolved `core.secondaryData` and `data.grid`, which have no CSS variable
 */
export function spatialScopeDeviceControls(resolveColor, snapshot, roleColors = null) {
  return {
    colors: {
      primary: resolveColor(snapshot ? "var(--ui-spectrum-primary-snap)" : "var(--primary)"),
      secondary: resolveColor(
        snapshot
          ? "var(--ui-spectrum-secondary-snap)"
          : (roleColors?.secondaryData ?? "var(--ui-spectrum-secondary)")
      ),
      grid: resolveColor(roleColors?.grid ?? "var(--ui-spectrum-grid)"),
      axisLabel: resolveColor("var(--ui-text-annotation)"),
      // Frequency Bands' fill: the Spectrum inks, the beds' own colours in a Snapshot.
      band: resolveColor(
        snapshot ? "var(--ui-spectrum-primary-snap)" : "var(--ui-spectrum-primary)"
      ),
      bandB: resolveColor(
        snapshot ? "var(--ui-spectrum-secondary-snap)" : "var(--ui-spectrum-secondary)"
      ),
    },
    fillOpacity: SPATIAL_SCOPE_FILL_OPACITY,
  };
}

/**
 * The plot square's side on the display, in pixels, for a panel frame of `size`.
 * @param {{ width: number, height: number }} size
 * @param {Pick<import("./deviceDisplay.js").DeviceDisplay, "insets">} [display]
 */
export function spatialScopePlotSize(size, display = DEFAULT_DISPLAY) {
  const top = display.insets.chart[1];
  return Math.max(
    0,
    Math.min(size.width - 2 * SPATIAL_SCOPE_PAD, size.height - top - SPATIAL_SCOPE_PAD)
  );
}

/** @param {number} value over 0..100 */
const coordinate = (value) => Math.round((Math.max(0, Math.min(100, value)) / 100) * FULL);

/** @param {[number, number][]} points @returns {number[]} uint16 x, y little-endian per point */
function pointBytes(points) {
  const bytes = new Array(points.length * 4).fill(0);
  points.forEach(([x, y], i) => {
    const cx = coordinate(x);
    const cy = coordinate(y);
    bytes[4 * i] = cx & 0xff;
    bytes[4 * i + 1] = cx >> 8;
    bytes[4 * i + 2] = cy & 0xff;
    bytes[4 * i + 3] = cy >> 8;
  });
  return bytes;
}

/** @param {([number, number] | null)[]} points */
function optionalPointBytes(points) {
  const bytes = pointBytes(points.map((point) => point ?? [0, 0]));
  points.forEach((point, i) => {
    // Both coordinates NONE: the display treats a point at 65535, 65535 as absent.
    if (!point) bytes.fill(NONE & 0xff, 4 * i, 4 * i + 4);
  });
  return bytes;
}

/**
 * Each speaker's band widths, in the scene's order: one byte per band over 0..254 of the widest,
 * `0` a band with no width (where the desktop's profile breaks).
 * @param {ArrayLike<number>} row
 * @param {{ channelIndex: number }[]} channels
 */
function bandBytes(row, channels) {
  return channels.flatMap(({ channelIndex }) =>
    Array.from({ length: SPATIAL_BAND_COUNT }, (_, i) => {
      const width = spatialBandWidth(row[channelIndex * SPATIAL_BAND_COUNT + i]);
      return width > 0 ? Math.max(1, Math.round(width * 254)) : 0;
    })
  );
}

/**
 * Per panel, which fixed parts were last sent and when. Recreate on every connection.
 * @returns {Map<number, { text: string, atMs: number, checkedMs: number }>}
 */
export function createSpatialScopeScenes() {
  return new Map();
}

/**
 * The panel's scene and the names it labels its speakers with, as the desktop panel builds them.
 * @param {{
 *   panelControls: object,
 *   rmsDb: number[] | null | undefined,
 *   peakLabelContext: any,
 *   showAxes?: boolean,
 * }} input
 */
function panelScene({ panelControls, rmsDb, peakLabelContext, showAxes }) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const rms = rmsDb ?? [];
  if (!rms.length) return { message: SPATIAL_SCOPE_NO_READINGS };
  const labels = getPeakMeterChannelLabels(rms.length, peakLabelContext);
  const directions =
    peakLabelContext?.spatialDirectionLabels?.length === rms.length
      ? peakLabelContext.spatialDirectionLabels
      : labels;
  const scene = spatialScopeScene({
    showAxes,
    directions,
    rmsDb: rms,
    layered: controls.spatialScopeView !== "spatial",
    azimuthDeg: controls.spatialScopeAzimuthDeg,
    elevationDeg: controls.spatialScopeElevationDeg,
  });
  if (!scene) return { message: SPATIAL_SCOPE_NO_DIRECTIONS };
  return { scene, labels, controls };
}

/**
 * The scene's frame for one Spatial Scope panel, or null when there is nothing to send.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   panelControls: object,
 *   rmsDb: number[] | null | undefined,
 *   peakLabelContext: any,
 *   showAxes?: boolean,
 *   display?: import("./deviceDisplay.js").DeviceDisplay,
 *   visualWaveformHist?: any,
 *   selectedMediaTimestampMs?: number | null,
 * }} input `rmsDb` what this Workbench displays, a Snapshot's readings in a Snapshot;
 *   `visualWaveformHist` and `selectedMediaTimestampMs` the history Frequency Bands come from
 * @returns {{
 *   type: string,
 *   generation: number,
 *   panel: number,
 *   data: { message?: string, note?: string },
 *   curves?: Record<string, number[]>,
 * }}
 */
export function buildDeviceSpatialScope({
  generation,
  panel,
  panelControls,
  rmsDb,
  peakLabelContext,
  showAxes = true,
  display = DEFAULT_DISPLAY,
  visualWaveformHist = null,
  selectedMediaTimestampMs = null,
}) {
  const built = panelScene({ panelControls, rmsDb, peakLabelContext, showAxes });
  const base = { type: "panelData", generation, panel };
  if (!built.scene) return { ...base, data: { message: built.message } };
  const { scene, controls } = built;
  if (scene.channels.length > displayChannels(display, "spatial-scope")) {
    return { ...base, data: { message: SPATIAL_SCOPE_TOO_MANY } };
  }
  const [main, upper] = scene.beds;
  const row = controls.spatialScopeFrequencyBands
    ? spatialScopeBandRow(visualWaveformHist, selectedMediaTimestampMs, rmsDb?.length ?? 0)
    : null;
  return {
    ...base,
    data: controls.spatialScopeFrequencyBands && !row ? { note: SPATIAL_SCOPE_NO_BANDS } : {},
    curves: {
      tips: pointBytes(scene.channels.map((ch) => ch.tip)),
      active: scene.channels.map((ch) => (ch.active ? 1 : 0)),
      ...(main ? { hull: pointBytes(main.hull) } : {}),
      ...(upper ? { hullB: pointBytes(upper.hull) } : {}),
      ...(controls.spatialScopeEnergyCenters ? { centres: optionalPointBytes(scene.centres) } : {}),
      ...(row ? { bands: bandBytes(row, scene.channels) } : {}),
    },
  };
}

/**
 * The scene's fixed parts for one Spatial Scope panel, or null when none is due: when they
 * changed, at most every 100 ms, and every second.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   panelControls: object,
 *   rmsDb: number[] | null | undefined,
 *   peakLabelContext: any,
 *   showAxes?: boolean,
 *   size: { width: number, height: number } | undefined,
 *   display?: import("./deviceDisplay.js").DeviceDisplay,
 *   scenes: ReturnType<typeof createSpatialScopeScenes>,
 *   nowMs: number,
 * }} input `size` the panel's frame on the display
 */
export function buildDeviceSpatialScopeScene({
  generation,
  panel,
  panelControls,
  rmsDb,
  peakLabelContext,
  showAxes = true,
  size,
  display = DEFAULT_DISPLAY,
  scenes,
  nowMs,
}) {
  const last = scenes.get(panel);
  if (last && nowMs - last.checkedMs < SCENE_CHANGE_MS) return null;
  const built = panelScene({ panelControls, rmsDb, peakLabelContext, showAxes });
  const plotSize = size ? spatialScopePlotSize(size, display) : 0;
  if (
    !built.scene ||
    !(plotSize > 0) ||
    built.scene.channels.length > displayChannels(display, "spatial-scope")
  ) {
    scenes.delete(panel);
    return null;
  }
  const { scene, labels } = built;
  const { charWidth, lineHeight } = display.label;
  const placed = showAxes
    ? spatialScopeLabels(scene, labels, {
        size: plotSize,
        font: charWidth / CHAR_EM,
        height: lineHeight,
        widths: labels.map((label) => label.length * charWidth),
      })
    : [];
  const [ring, ringB] = scene.rings;
  const message = {
    type: "panelData",
    generation,
    panel,
    data: { labelText: placed.map(({ label }) => label), bandHalfWidth: scene.bandHalfWidth },
    curves: {
      ring: pointBytes(ring),
      ...(ringB ? { ringB: pointBytes(ringB) } : {}),
      spokes: pointBytes(scene.channels.map((ch) => ch.end)),
      upper: scene.channels.map((ch) => (ch.upper ? 1 : 0)),
      centre: pointBytes([scene.centre]),
      labelPos: pointBytes(placed.map(({ x, y }) => [x, y])),
      bandPos: SPATIAL_BAND_POSITIONS.map((p) => Math.round(p * 254)),
    },
  };
  const text = JSON.stringify(message);
  const due = !last || text !== last.text || nowMs - last.atMs >= SCENE_REPEAT_MS;
  scenes.set(panel, { text, atMs: due ? nowMs : last.atMs, checkedMs: nowMs });
  return due ? message : null;
}

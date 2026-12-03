import { SPATIAL_BAND_COUNT } from "../lib/WaveformVisualHistorySlab.js";
import { nearestTimestampIndex } from "../lib/snapshotResolve.js";
import { rowAt } from "../lib/historyRow.js";
import { spatialBalance, spatialSpokeHull } from "./spatialBalance.js";

/**
 * What the Spatial Scope panel draws, in its 100-unit plot square: the desktop panel renders it as
 * SVG and the hardware display link sends it to the display, so both draw the same geometry.
 */

/** The outer ring's radius in the 100-unit plot. */
export const SPATIAL_PLOT_RADIUS = 39;
/** Points on each projected ring. */
export const SPATIAL_RING_POINTS = 96;

/** Frequency Bands: a band's widest half-width across its spoke, in plot units. */
export const SPATIAL_BAND_HALF_WIDTH = SPATIAL_PLOT_RADIUS * 0.09;

// Stored band levels span -84..0 dBFS in codes 1..255. Use the analyser's
// rounding to identify the code for the fixed display ceiling of -12 dBFS.
const BAND_FULL_WIDTH_CODE = 1 + Math.round(((-12 + 84) / 84) * 254);

/**
 * Frequency Bands: each band's position along its spoke, as a fraction of the spoke. Same 1 kHz
 * anchor as the analyser; the end bands sit at the logarithmic midpoints of their clipped 20 Hz
 * and 20 kHz ranges.
 */
export const SPATIAL_BAND_POSITIONS = Object.freeze(
  Array.from({ length: SPATIAL_BAND_COUNT }, (_, index) => {
    const edge = (offset) =>
      Math.log((1000 * 2 ** ((index - 16 + offset) / 3)) / 20) / Math.log(1000);
    return (
      ((index === 0 ? 0 : edge(-0.5)) + (index === SPATIAL_BAND_COUNT - 1 ? 1 : edge(0.5))) / 2
    );
  })
);

/**
 * A stored band level's half-width as a fraction of {@link SPATIAL_BAND_HALF_WIDTH}.
 * @param {number} code 0 none, 1..255 over -84..0 dBFS
 */
export function spatialBandWidth(code) {
  return Math.min(1, Math.max(0, code - 1) / (BAND_FULL_WIDTH_CODE - 1));
}

/**
 * The Frequency Bands row the panel shows: the newest, or the one nearest a Snapshot's time; null
 * when there is none for these channels (No frequency data at this time).
 * @param {any} visualWaveformHist
 * @param {number | null | undefined} selectedMediaTimestampMs
 * @param {number} channelCount
 * @returns {ArrayLike<number> | null} {@link SPATIAL_BAND_COUNT} codes per channel
 */
export function spatialScopeBandRow(visualWaveformHist, selectedMediaTimestampMs, channelCount) {
  const index = Number.isFinite(selectedMediaTimestampMs)
    ? nearestTimestampIndex(visualWaveformHist, selectedMediaTimestampMs)
    : (visualWaveformHist?.length ?? 0) - 1;
  const data = index < 0 ? null : rowAt(visualWaveformHist, index)?.spatialBands;
  return data?.length === channelCount * SPATIAL_BAND_COUNT ? data : null;
}

/**
 * @typedef {[number, number]} Point
 * @typedef {{
 *   channelIndex: number,
 *   upper: boolean,
 *   radius: number,
 *   vector: number[],
 *   end: Point,
 *   tip: Point,
 *   active: boolean,
 * }} SceneChannel `end` is the spoke's end on its ring, `tip` the channel's level along it.
 * @typedef {{ channels: SceneChannel[], hull: Point[] }} SceneBed
 * @typedef {{
 *   layered: boolean,
 *   elevated: boolean,
 *   centre: Point,
 *   rings: Point[][],
 *   channels: SceneChannel[],
 *   beds: [SceneBed | null, SceneBed | null],
 *   centres: [Point | null, Point | null],
 *   project: (vector: number[], radius?: number) => Point,
 * }} SpatialScopeScene
 */

/**
 * The panel's scene for one frame, or null when a direction is unknown (Speaker directions
 * unavailable). Top (`layered`) looks straight down; 3D uses the camera.
 * @param {{
 *   directions: string[],
 *   rmsDb: number[],
 *   layered: boolean,
 *   azimuthDeg: number,
 *   elevationDeg: number,
 * }} input `directions` the speaker roles behind each channel
 * @returns {SpatialScopeScene | null}
 */
export function spatialScopeScene({ directions, rmsDb, layered, azimuthDeg, elevationDeg }) {
  const field = spatialBalance(directions, rmsDb, layered);
  if (!field) return null;
  const elevated = field.channels.some((ch) => ch.upper);
  const yaw = layered ? 0 : (azimuthDeg * Math.PI) / 180;
  const tilt = layered ? Math.PI / 2 : (elevationDeg * Math.PI) / 180;
  /** @type {(vector: number[], radius?: number) => Point} */
  const project = ([x, y, z], radius = 1) => {
    const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
    return [
      50 + radius * SPATIAL_PLOT_RADIUS * (x * Math.cos(yaw) - z * Math.sin(yaw)),
      (elevated && !layered ? 60 : 50) -
        radius * SPATIAL_PLOT_RADIUS * (y * Math.cos(tilt) + depth * Math.sin(tilt)),
    ];
  };
  const centre = project([0, 0, 0]);
  const rings = (elevated && !layered ? [0, Math.PI / 4] : [0]).map((el) =>
    Array.from({ length: SPATIAL_RING_POINTS }, (_, i) => {
      const a = (i * Math.PI) / (SPATIAL_RING_POINTS / 2);
      return project([Math.cos(el) * Math.sin(a), Math.sin(el), Math.cos(el) * Math.cos(a)]);
    })
  );
  const channels = field.channels.map((ch) => ({
    channelIndex: ch.channelIndex,
    upper: ch.upper,
    radius: ch.radius,
    vector: ch.vector,
    end: project(ch.vector),
    tip: project(ch.vector, ch.radius),
    active: ch.radius > 0,
  }));
  const beds = /** @type {[SceneBed | null, SceneBed | null]} */ (
    [false, true].map((upper) => {
      const group = channels.filter((ch) => ch.upper === upper);
      if (!group.length) return null;
      const active = group.filter((ch) => ch.active);
      return {
        channels: group,
        hull: spatialSpokeHull(
          centre,
          active.map((ch) => ch.tip)
        ),
      };
    })
  );
  const centres = /** @type {[Point | null, Point | null]} */ (
    field.centres.map((point) => (point ? project(point) : null))
  );
  return { layered, elevated, centre, rings, channels, beds, centres, project };
}

/**
 * Where each speaker's label goes: just outside its spoke's end, away from its bed's centre, moved
 * along the rim only when it would collide with one placed before it.
 * @param {SpatialScopeScene} scene
 * @param {string[]} channelLabels the names shown, by channel
 * @param {number} em the label font size in plot units
 * @returns {{ channelIndex: number, label: string, x: number, y: number, width: number }[]}
 */
export function spatialScopeLabels(scene, channelLabels, em) {
  const labels = [];
  for (const ch of scene.channels) {
    const label = channelLabels[ch.channelIndex];
    const [x, y] = ch.end;
    const bedCenter =
      ch.upper && !scene.layered ? scene.project([0, Math.SQRT1_2, 0]) : scene.centre;
    let angle = Math.atan2(y - bedCenter[1], x - bedCenter[0]);
    const distance = Math.hypot(x - bedCenter[0], y - bedCenter[1]);
    if (distance < 0.001) angle = -Math.PI / 2;
    const radius = (distance || SPATIAL_PLOT_RADIUS) + em;
    // Try nearby positions along the rim only when projected labels collide.
    let position;
    for (const step of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
      const a = angle + (step * em) / radius;
      const width = (label.length * 0.65 + 0.25) * em;
      position = {
        channelIndex: ch.channelIndex,
        label,
        x: Math.max(width / 2, Math.min(100 - width / 2, bedCenter[0] + radius * Math.cos(a))),
        y: Math.max(em / 2, Math.min(100 - em / 2, bedCenter[1] + radius * Math.sin(a))),
        width,
      };
      if (
        labels.every(
          (other) =>
            Math.abs(other.x - position.x) >= (width + other.width) / 2 ||
            Math.abs(other.y - position.y) >= em * 1.1
        )
      )
        break;
    }
    labels.push(position);
  }
  return labels;
}

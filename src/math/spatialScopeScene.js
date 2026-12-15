import { SPATIAL_BAND_COUNT } from "../lib/WaveformVisualHistorySlab.js";
import { resolveKeyedVisualIndex } from "../lib/snapshotResolve.js";
import { rowAt } from "../lib/historyRow.js";
import { spatialBalance, spatialSpokeHull } from "./spatialBalance.js";

/**
 * What the Spatial Scope panel draws, in its 100-unit plot square: the desktop panel renders it as
 * SVG and the hardware display link sends it to the display, so both draw the same geometry.
 */

/** The outer ring's radius in the 100-unit plot. */
const LABELED_RADIUS = 40;
const UNLABELED_RADIUS = 45;
/** Points on each projected ring. */
export const SPATIAL_RING_POINTS = 96;

/** Frequency Bands: maximum half-width as a fraction of the plot radius. */
const BAND_WIDTH_RATIO = 0.09;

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
 * A stored band level's half-width as a fraction of the scene's maximum.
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
    ? resolveKeyedVisualIndex(visualWaveformHist, selectedMediaTimestampMs, 40).index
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
 *   plotRadius: number,
 *   bandHalfWidth: number,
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
 *   showAxes?: boolean,
 * }} input `directions` the speaker roles behind each channel
 * @returns {SpatialScopeScene | null}
 */
export function spatialScopeScene({
  directions,
  rmsDb,
  layered,
  azimuthDeg,
  elevationDeg,
  showAxes = true,
}) {
  const field = spatialBalance(directions, rmsDb, layered);
  if (!field) return null;
  const elevated = field.channels.some((ch) => ch.upper);
  const yaw = layered ? 0 : (azimuthDeg * Math.PI) / 180;
  const tilt = layered ? Math.PI / 2 : (elevationDeg * Math.PI) / 180;
  const sinTilt = Math.sin(tilt);
  const cosTilt = Math.cos(tilt);
  // Automatic label suppression never changes the scale as the panel shrinks.
  const plotRadius = showAxes ? LABELED_RADIUS : UNLABELED_RADIUS;
  const bandHalfWidth = plotRadius * BAND_WIDTH_RATIO;
  let originY = 50;
  if (elevated && !layered) {
    // Centre the projected guides independently of levels and azimuth. The main ring sets
    // the bottom edge. The upper ring is at 45 degrees, with a possible overhead spoke.
    const upperTop = Math.SQRT1_2 * (cosTilt + sinTilt);
    const overhead = field.channels.some((ch) => ch.vector[1] === 1) ? cosTilt : 0;
    const top = Math.max(sinTilt, upperTop, overhead);
    originY += ((top - sinTilt) * plotRadius) / 2;
  }
  /** @type {(vector: number[], radius?: number) => Point} */
  const project = ([x, y, z], radius = 1) => {
    const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
    return [
      50 + radius * plotRadius * (x * Math.cos(yaw) - z * Math.sin(yaw)),
      originY - radius * plotRadius * (y * cosTilt + depth * sinTilt),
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
  return {
    layered,
    elevated,
    plotRadius,
    bandHalfWidth,
    centre,
    rings,
    channels,
    beds,
    centres,
    project,
  };
}

/** @param {number} position @param {number} inset */
function inPlot(position, inset) {
  return Math.max(inset, Math.min(100 - inset, position));
}

/**
 * Place all speaker names or none. Work in the plot's 100-unit square, with pixel metrics
 * supplied by the renderer. Anchors follow the guide rings independently of live levels.
 * @param {SpatialScopeScene} scene
 * @param {string[]} channelLabels
 * @param {{size: number, font: number, height: number, widths: number[]}} metrics
 */
export function spatialScopeLabels(scene, channelLabels, { size, font, height, widths }) {
  if (size <= 0) return [];
  const unit = 100 / size;
  const em = font * unit;
  const gap = 2 * unit;
  const insetY = (height * unit + gap) / 2;
  if (insetY > 50) return [];
  const upperCentre = scene.project([0, Math.SQRT1_2, 0]);
  const labels = [];
  for (const ch of scene.channels) {
    const label = channelLabels[ch.channelIndex];
    const width = widths[ch.channelIndex] * unit;
    const insetX = (width + gap) / 2;
    if (insetX > 50) return [];
    const [x, y] = ch.end;
    const [cx, cy] = ch.upper && !scene.layered ? upperCentre : scene.centre;
    const distance = Math.hypot(x - cx, y - cy);
    const anchorX = distance ? x + (em * (x - cx)) / distance : x;
    const anchorY = distance ? y + (em * (y - cy)) / distance : y - em;
    labels.push({
      channelIndex: ch.channelIndex,
      label,
      width,
      anchorX,
      anchorY,
      insetX,
      x: inPlot(anchorX, insetX),
      y: inPlot(anchorY, insetY),
    });
  }

  // Retry from neutral anchors if the crossing offset consumes the available space.
  const lead = scene.elevated && !scene.layered;
  if (fitLabels(labels, scene, em, insetY, lead)) return labels;
  if (!lead) return [];
  for (const label of labels) {
    label.x = inPlot(label.anchorX, label.insetX);
    label.y = inPlot(label.anchorY, insetY);
  }
  return fitLabels(labels, scene, em, insetY, false) ? labels : [];
}

function fitLabels(labels, scene, em, insetY, offsetCrossings) {
  // Keep each name within one em of its own anchor. If one name reaches its
  // limit, subsequent passes let the other name take up the remaining overlap.
  function move(label, dx, dy) {
    const x = inPlot(label.x + dx, label.insetX);
    const y = inPlot(label.y + dy, insetY);
    const distance = Math.hypot(x - label.anchorX, y - label.anchorY);
    const scale = distance > em ? em / distance : 1;
    const nextX = inPlot(label.anchorX + (x - label.anchorX) * scale, label.insetX);
    const nextY = inPlot(label.anchorY + (y - label.anchorY) * scale, insetY);
    const changed = nextX !== label.x || nextY !== label.y;
    label.x = nextX;
    label.y = nextY;
    return changed;
  }

  // Give nearly coincident beds a small horizontal lead before resolving
  // collisions. A tilt can then carry names around each other instead of
  // abruptly swapping sides. Bias the upper name toward the plot centre.
  if (offsetCrossings) {
    for (let i = 0; i < labels.length; i++) {
      if (!scene.channels[i].upper) continue;
      const upper = labels[i];
      for (let j = 0; j < labels.length; j++) {
        if (scene.channels[j].upper) continue;
        const lower = labels[j];
        const distance = Math.hypot(upper.x - lower.x, upper.y - lower.y);
        if (distance >= em) continue;
        const lead = ((50 - upper.x) / 50) * em * 0.25 * (1 - distance / em) ** 2;
        move(upper, lead, 0);
        move(lower, -lead, 0);
      }
    }
  }

  // Favour the axis closest to separation without abruptly switching directions
  // when the camera moves. The other axis contributes less to conserve travel.
  // Edge-constrained pairs can take many small steps. Stop on a stationary
  // layout and bound the cost of cycling constraints on very small panels.
  for (let pass = 0; pass < 64; pass++) {
    let moved = false;
    let clear = true;
    for (let i = 0; i < labels.length; i++) {
      const a = labels[i];
      for (let j = 0; j < i; j++) {
        const b = labels[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const xFraction = Math.abs(dx) / (a.insetX + b.insetX);
        const yFraction = Math.abs(dy) / (2 * insetY);
        const separation = Math.max(xFraction, yFraction);
        if (separation >= 1 - 1e-9) continue;
        clear = false;
        // In Top two beds can share a spoke. Split along the tangent in stable
        // channel order instead of normalising a zero-length vector.
        if (separation < 1e-8) {
          const horizontal =
            Math.abs(a.anchorY - 50) >= Math.abs(a.anchorX - 50) &&
            a.insetX + b.insetX <= 2 * em + 1e-9;
          const sx = horizontal ? (a.insetX + b.insetX - dx) / 2 : 0;
          const sy = horizontal ? 0 : insetY - dy / 2;
          moved = move(a, sx, sy) || moved;
          moved = move(b, -sx, -sy) || moved;
          continue;
        }
        // Leave a small margin for subsequent pairs sharing either label.
        const push = (1.02 / separation - 1) / 2;
        const sx = dx * push * Math.sqrt(xFraction / separation);
        const sy = dy * push * Math.sqrt(yFraction / separation);
        moved = move(a, sx, sy) || moved;
        moved = move(b, -sx, -sy) || moved;
      }
    }
    // Moving farther than one font size can associate a name with the wrong spoke.
    if (clear)
      return labels.every((l) => Math.hypot(l.x - l.anchorX, l.y - l.anchorY) <= em + 1e-8);
    if (!moved) break;
  }
  return false;
}

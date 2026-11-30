/**
 * The Vectorscope panel's frames for the hardware display (device protocol, PanelData), built
 * from what the desktop Vectorscope draws (useVectorscopeDisplay, VectorscopePanel).
 *
 * Lissajous: the engine's trace for the panel's effective pair, already auto-zoomed into the
 * 260-unit box, as one byte per coordinate. The correlation marker: the pair's correlation,
 * gated by signal and smoothed with the panel's display filter.
 *
 * Polar Level: the panel's 64-direction envelope and Max hold (VectorscopePolarPlot), kept per
 * panel with the same functions and reset rules, as one radius byte per direction. Polar Sample:
 * each 40 ms history row once, as (angle, radius) bytes per pair; the display keeps the rows and
 * fades them by age as the panel does.
 */
import { vectorscopeRequestKeyFromControls } from "../analysis/analysisRequests.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../lib/panelEmptyMessages.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import {
  POLAR_LEVEL_WINDOW_MS,
  POLAR_SIGNAL_FLOOR_LINEAR,
  aggregatePolarLevel,
  polarRadiusFraction,
  projectPairToPolar,
  selectPolarWindow,
  updatePolarLevelEnvelope,
  updatePolarMaxHold,
} from "../math/vectorscopePolarMath.js";
import {
  LIVE_CORRELATION_DISPLAY_ALPHA,
  VS_HALF,
  clampCorrelation,
  hasPairSignal,
  smoothCorrelation,
} from "../math/vectorscopeMath.js";

const BOX = 2 * VS_HALF;
const TOP = 254;
/** A Polar Sample pair below the signal floor: not drawn. */
export const POLAR_SKIP = 255;
/** Rows per message: 18 × 100 pairs × 2 bytes stays within the 4 KB frame limit. */
const MAX_SAMPLE_ROWS = 18;

/**
 * A Vectorscope panel's controls for the display: its mode and its Theme colours (the trace's
 * Snapshot variant in a Snapshot).
 * @param {object} panelControls
 * @param {(css: string) => number} resolveColor
 * @param {boolean} snapshot
 */
export function vectorscopeDeviceControls(panelControls, resolveColor, snapshot) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  return {
    mode: controls.vectorscopeMode,
    colors: {
      trace: resolveColor(`var(--ui-vectorscope-trace${snapshot ? "-snap" : ""})`),
      guides: resolveColor("var(--ui-vectorscope-guides-stroke)"),
      correlationCritical: resolveColor("var(--ui-vectorscope-correlation-critical)"),
      correlationWarning: resolveColor("var(--ui-vectorscope-correlation-warning)"),
      correlationSafe: resolveColor("var(--ui-vectorscope-correlation-safe)"),
    },
  };
}

/** The coordinates of an SVG `M x y L x y …` path, as one byte each over the 260-unit box. */
export function quantisePath(path) {
  const numbers = (path ?? "").match(/-?\d+(?:\.\d+)?/g) ?? [];
  const out = new Array(numbers.length - (numbers.length % 2));
  for (let i = 0; i < out.length; i += 1) {
    const v = Number(numbers[i]);
    out[i] = Math.round((Math.min(BOX, Math.max(0, v)) / BOX) * TOP);
  }
  return out;
}

/**
 * Keeps each Vectorscope panel's correlation marker filter, as the panel keeps it in state: an
 * EMA per new value that restarts when the marker has no value.
 */
export function createCorrelationFilters() {
  const filters = new Map();
  return {
    step(panelId, value) {
      const previous = filters.get(panelId) ?? { value: undefined, display: null };
      if (Object.is(previous.value, value)) return previous.display;
      const display = smoothCorrelation(
        previous.display,
        value,
        false,
        LIVE_CORRELATION_DISPLAY_ALPHA
      );
      filters.set(panelId, { value, display });
      return display;
    },
  };
}

/**
 * Each Vectorscope panel's polar state, as VectorscopePolarPlot keeps it in refs: the Level
 * envelope and its last row time, the Max hold, and for Polar Sample the newest row sent. All of
 * it restarts when the mode, the analysis key or the generation changes.
 */
export function createPolarStates() {
  const states = new Map();
  return {
    get(panelId, identity) {
      const previous = states.get(panelId);
      if (previous && previous.identity === identity) return previous;
      const fresh = {
        identity,
        envelope: null,
        maxHold: null,
        lastTs: null,
        sentUntil: -Infinity,
        base: null,
        // Polar Sample: the display must drop the rows it has, which belong to something else.
        reset: true,
      };
      states.set(panelId, fresh);
      return fresh;
    },
  };
}

const radiusByte = (value) => Math.round(polarRadiusFraction(value) * TOP);

function polarLevelCurves(state, history, maxHoldEnabled) {
  const rows = selectPolarWindow(history, POLAR_LEVEL_WINDOW_MS).filter(
    (row) => !Number.isFinite(row.ageMs) || row.ageMs <= POLAR_LEVEL_WINDOW_MS
  );
  if (rows.length === 0) return {};
  const newest = rows.at(-1).timestampMs;
  const elapsedMs = Number.isFinite(state.lastTs) ? Math.max(0, newest - state.lastTs) : 0;
  state.lastTs = newest;
  state.envelope = updatePolarLevelEnvelope(state.envelope, aggregatePolarLevel(rows), elapsedMs);
  state.maxHold = updatePolarMaxHold(state.maxHold, state.envelope, { enabled: maxHoldEnabled });
  const curves = { level: Array.from(state.envelope, radiusByte) };
  if (state.maxHold) curves.hold = Array.from(state.maxHold, radiusByte);
  return curves;
}

/** A history row's (angle, radius) bytes, padded to the display's 100 pairs a row. */
function polarDots(row) {
  const dots = [];
  for (let i = 0; i + 1 < row.pairs.length; i += 2) {
    const point = projectPairToPolar(row.pairs[i], row.pairs[i + 1]);
    if (point.radius <= POLAR_SIGNAL_FLOOR_LINEAR) {
      dots.push(POLAR_SKIP, POLAR_SKIP);
      continue;
    }
    dots.push(Math.round(((point.angle + Math.PI / 2) / Math.PI) * TOP), radiusByte(point.radius));
  }
  return dots;
}

function polarSampleFrame(state, history, persistenceMs) {
  const rows = selectPolarWindow(history, persistenceMs).filter(
    (row) => row.timestampMs > state.sentUntil
  );
  const fresh = rows.slice(-MAX_SAMPLE_ROWS);
  if (fresh.length === 0) return { data: {}, curves: {} };
  if (state.base === null) state.base = fresh[0].timestampMs;
  const dots = [];
  const times = [];
  for (const row of fresh) {
    times.push(row.timestampMs - state.base);
    dots.push(...polarDots(row));
  }
  state.sentUntil = fresh.at(-1).timestampMs;
  const data = { rowTimes: times, ...(state.reset ? { reset: true } : {}) };
  state.reset = false;
  return { data, curves: { dots } };
}

/** A Snapshot's polar frame: the selected row settled, as VectorscopePolarPlot draws it. */
function polarSnapshotFrame(mode, resolved, maxHoldEnabled, persistenceMs) {
  const pairs = resolved.pairs ?? [];
  if (mode === "polarLevel") {
    const envelope = aggregatePolarLevel([{ pairs, ageMs: 0, timestampMs: 0 }]);
    const held = maxHoldEnabled ? resolved.maxHold : null;
    return {
      data: {},
      curves: {
        level: Array.from(envelope, radiusByte),
        ...(held ? { hold: Array.from(held, radiusByte) } : {}),
      },
    };
  }
  const row = { pairs, timestampMs: 0 };
  return {
    data: { rowTimes: [0], reset: true, persistenceMs },
    curves: { dots: polarDots(row) },
  };
}

/** @returns {{ type: string, generation: number, panel: number, data: Record<string, any>, curves: Record<string, number[]> }} */
function buildSnapshotFrame({
  generation,
  panel,
  controls,
  key,
  channelLabels,
  polarStates,
  resolved,
}) {
  if (resolved?.missing !== false) {
    polarStates.get(panel, `${controls.vectorscopeMode}:${key}:${generation}`).reset = true;
    return {
      type: "panelData",
      generation,
      panel,
      data: { message: SNAPSHOT_NO_DATA_MESSAGE, correlation: null },
      curves: {},
    };
  }
  const mode = controls.vectorscopeMode;
  const { x, y } = controls.vectorscopePair ?? { x: 0, y: 1 };
  const label = (/** @type {number} */ i) => channelLabels[i] ?? `Ch ${i + 1}`;
  const frame =
    mode === "lissajous"
      ? { data: {}, curves: { points: quantisePath(resolved.path) } }
      : polarSnapshotFrame(
          mode,
          resolved,
          Boolean(controls.vectorscopePolarLevelMaxHold),
          controls.vectorscopePolarSamplePersistenceMs
        );
  if (mode === "polarSample") {
    // Back to Live, the display must drop the Snapshot's row.
    const state = polarStates.get(panel, `${mode}:${key}:${generation}`);
    state.reset = true;
  }
  /** @type {Record<string, number[]>} */
  const curves = frame.curves;
  /** @type {Record<string, any>} */
  const frameData = frame.data;
  return {
    type: "panelData",
    generation,
    panel,
    data: {
      ...frameData,
      // As the panel: unfiltered, with the Snapshot row's own signal gate.
      correlation: resolved.hasSignal === true ? clampCorrelation(resolved.correlation) : null,
      labels: [label(x), label(y)],
    },
    curves,
  };
}

/**
 * The PanelData message for one Vectorscope panel, or null before its analysis has a result.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   effectivePanelControls: object,
 *   vectorscopeResultsByKey?: Record<string, any> | null,
 *   peakDb?: number[] | null,
 *   channelLabels: string[],
 *   correlationFilters: ReturnType<typeof createCorrelationFilters>,
 *   getHistory?: (key: string) => any,
 *   polarStates?: ReturnType<typeof createPolarStates>,
 *   resolveSnapshot?: ((key: string, options?: object) => any) | null,
 * }} input `resolveSnapshot` while a Snapshot is shown
 */
export function buildDeviceVectorscope({
  generation,
  panel,
  effectivePanelControls,
  vectorscopeResultsByKey,
  peakDb = null,
  channelLabels,
  correlationFilters,
  getHistory = () => null,
  polarStates = createPolarStates(),
  resolveSnapshot = null,
}) {
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = vectorscopeRequestKeyFromControls(effectivePanelControls);
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  if (resolveSnapshot) {
    return buildSnapshotFrame({
      generation,
      panel,
      controls,
      key,
      channelLabels,
      polarStates,
      resolved: resolveSnapshot(key, {
        withMaxHold:
          controls.vectorscopeMode === "polarLevel" && controls.vectorscopePolarLevelMaxHold,
      }),
    });
  }
  const result = vectorscopeResultsByKey?.[key];
  if (!result) return null;
  const px = Number.isFinite(result.pairX) ? result.pairX : (controls.vectorscopePair?.x ?? 0);
  const py = Number.isFinite(result.pairY) ? result.pairY : (controls.vectorscopePair?.y ?? 1);
  const marker =
    hasPairSignal(peakDb, px, py) && clampCorrelation(result.correlation) !== null
      ? clampCorrelation(result.correlation)
      : null;
  const mode = controls.vectorscopeMode;
  /** @type {Record<string, number[]>} */
  let curves = {};
  /** @type {Record<string, any>} */
  const data = {};
  if (mode === "lissajous") {
    curves.points = quantisePath(result.path);
  } else {
    const state = polarStates.get(panel, `${mode}:${key}:${generation}`);
    const history = getHistory(key);
    if (mode === "polarLevel") {
      curves = polarLevelCurves(state, history, Boolean(controls.vectorscopePolarLevelMaxHold));
    } else {
      const persistenceMs = controls.vectorscopePolarSamplePersistenceMs;
      const sample = polarSampleFrame(state, history, persistenceMs);
      curves = sample.curves;
      Object.assign(data, sample.data, { persistenceMs });
    }
  }
  data.correlation = correlationFilters.step(panel, marker);
  data.labels = [channelLabels[px] ?? `Ch ${px + 1}`, channelLabels[py] ?? `Ch ${py + 1}`];
  return { type: "panelData", generation, panel, data, curves };
}

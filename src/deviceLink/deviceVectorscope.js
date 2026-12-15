import { CHART_FILL_OPACITY } from "../lib/chartFill.js";
import { livePolarDecay } from "../math/maxHold.js";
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
    ...(controls.vectorscopeMode === "polarLevel" && { fillOpacity: CHART_FILL_OPACITY }),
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
    step(panel, identity, value) {
      const cached = filters.get(panel);
      const previous = cached?.identity === identity ? cached : { value: undefined, display: null };
      if (Object.is(previous.value, value)) return previous.display;
      const display = smoothCorrelation(
        previous.display,
        value,
        false,
        LIVE_CORRELATION_DISPLAY_ALPHA
      );
      filters.set(panel, { identity, value, display });
      return display;
    },
    drop(panel) {
      filters.delete(panel);
    },
  };
}

/**
 * Each Vectorscope panel's polar state, as VectorscopePolarPlot keeps it in refs: the Level
 * envelope and its last row time, the Max hold, and for Polar Sample the newest row sent. All of
 * it restarts when a different desktop panel takes the slot, or the mode, analysis key or
 * generation changes.
 */
export function createPolarStates() {
  const states = new Map();
  let epoch = 0;
  return {
    nextEpoch() {
      return ++epoch;
    },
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
        epoch: 0,
        // Polar Sample: the display must drop the rows it has, which belong to something else.
        reset: true,
      };
      states.set(panelId, fresh);
      return fresh;
    },
    clearHold(panel) {
      const state = states.get(panel);
      if (state) {
        state.maxHold = null;
        state.decay = null;
      }
    },
    drop(panel) {
      states.delete(panel);
    },
  };
}

const radiusByte = (value) => Math.round(polarRadiusFraction(value) * TOP);

function polarLevelCurves(state, history, maxHold) {
  if (state.holdMode !== maxHold) {
    state.maxHold = null;
    state.decay = null;
    state.holdMode = maxHold;
  }
  const rows = selectPolarWindow(history, POLAR_LEVEL_WINDOW_MS).filter(
    (row) => !Number.isFinite(row.ageMs) || row.ageMs <= POLAR_LEVEL_WINDOW_MS
  );
  if (rows.length === 0) return {};
  const newest = rows.at(-1).timestampMs;
  const elapsedMs = Number.isFinite(state.lastTs) ? Math.max(0, newest - state.lastTs) : 0;
  state.lastTs = newest;
  state.envelope = updatePolarLevelEnvelope(state.envelope, aggregatePolarLevel(rows), elapsedMs);
  if (maxHold === "decay") {
    state.decay = livePolarDecay(state.decay, history, rows, state.envelope, newest);
    state.maxHold = state.decay.values;
  } else {
    state.decay = null;
    state.maxHold = updatePolarMaxHold(state.maxHold, state.envelope, {
      enabled: maxHold === "hold",
    });
  }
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
  const window = selectPolarWindow(history, persistenceMs);
  const pending = window.filter((row) => row.timestampMs > state.sentUntil);
  // A split recovery starts a new epoch. Include any still-visible old rows.
  const fresh = pending.length > MAX_SAMPLE_ROWS ? window : pending;
  if (fresh.length === 0 && !state.reset) return { data: {}, curves: {} };
  const data = { rowTimes: [], ...(state.reset ? { reset: true } : {}) };
  state.reset = false;
  if (fresh.length === 0) return { data, curves: {} };
  if (state.base === null) state.base = fresh[0].timestampMs;
  const dots = [];
  for (const row of fresh) {
    data.rowTimes.push(row.timestampMs - state.base);
    dots.push(...polarDots(row));
  }
  state.sentUntil = fresh.at(-1).timestampMs;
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

/** @returns {{ type: string, generation: number, panel: number, polarEpoch?: number, data: Record<string, any>, curves: Record<string, number[]> }} */
function buildSnapshotFrame({
  generation,
  panel,
  polarEpoch,
  controls,
  sampleState,
  channelLabels,
  resolved,
}) {
  const mode = controls.vectorscopeMode;
  if (mode === "polarSample") {
    // Back to Live, resend its current rows and replace the Snapshot's rows.
    sampleState.reset = true;
    sampleState.sentUntil = -Infinity;
    sampleState.base = null;
  }
  if (resolved?.missing !== false) {
    const sample =
      mode === "polarSample"
        ? { reset: true, rowTimes: [], persistenceMs: controls.vectorscopePolarSamplePersistenceMs }
        : {};
    return {
      type: "panelData",
      generation,
      panel,
      polarEpoch,
      data: { ...sample, message: SNAPSHOT_NO_DATA_MESSAGE, correlation: null },
      curves: {},
    };
  }
  const { x, y } = controls.vectorscopePair ?? { x: 0, y: 1 };
  const label = (/** @type {number} */ i) => channelLabels[i] ?? `Ch ${i + 1}`;
  const frame =
    mode === "lissajous"
      ? { data: {}, curves: { points: quantisePath(resolved.path) } }
      : polarSnapshotFrame(
          mode,
          resolved,
          controls.vectorscopePolarLevelMaxHold !== "off",
          controls.vectorscopePolarSamplePersistenceMs
        );
  /** @type {Record<string, number[]>} */
  const curves = frame.curves;
  /** @type {Record<string, any>} */
  const frameData = frame.data;
  return {
    type: "panelData",
    generation,
    panel,
    polarEpoch,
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
 * Replace the slot even while a new Vectorscope request is awaiting its first result.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   panelId: string,
 *   effectivePanelControls: object,
 *   vectorscopeResultsByKey?: Record<string, any> | null,
 *   peakDb?: number[] | null,
 *   channelLabels: string[],
 *   fileCorrelations?: Map<string,number|null> | null,
 *   correlationFilters: ReturnType<typeof createCorrelationFilters>,
 *   getHistory?: (key: string) => any,
 *   livePanelPeaks?: Pick<ReturnType<typeof import("../lib/livePanelPeaks.js").createLivePanelPeaks>, "read"> | null,
 *   polarStates?: ReturnType<typeof createPolarStates>,
 *   resolveSnapshot?: ((key: string, options?: object) => any) | null,
 * }} input `resolveSnapshot` while a Snapshot is shown
 */
export function buildDeviceVectorscope({
  generation,
  panel,
  panelId,
  effectivePanelControls,
  vectorscopeResultsByKey,
  peakDb = null,
  channelLabels,
  correlationFilters,
  fileCorrelations = null,
  getHistory = () => null,
  livePanelPeaks = null,
  polarStates = createPolarStates(),
  resolveSnapshot = null,
}) {
  // As the panel keys its result: from the channels the source has, not only those requested.
  const key = vectorscopeRequestKeyFromControls(effectivePanelControls);
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  const mode = controls.vectorscopeMode;
  const panelKey = `${panelId}:${key}:${generation}`;
  const polarState = polarStates.get(panel, `${panelKey}:${mode}`);
  if (resolveSnapshot) {
    return buildSnapshotFrame({
      generation,
      panel,
      polarEpoch: mode === "polarSample" ? polarStates.nextEpoch() : undefined,
      controls,
      sampleState: polarState,
      channelLabels,
      resolved: resolveSnapshot(key, {
        ...(mode === "polarLevel" && controls.vectorscopePolarLevelMaxHold === "decay"
          ? { decay: true }
          : {}),
        withMaxHold:
          controls.vectorscopeMode === "polarLevel" &&
          controls.vectorscopePolarLevelMaxHold === "hold",
      }),
    });
  }
  const result = vectorscopeResultsByKey?.[key];
  if (!result && mode !== "polarSample") {
    correlationFilters.drop(panel);
    polarStates.drop(panel);
    return { type: "panelData", generation, panel, data: { correlation: null }, curves: {} };
  }
  const px = Number.isFinite(result?.pairX) ? result.pairX : (controls.vectorscopePair?.x ?? 0);
  const py = Number.isFinite(result?.pairY) ? result.pairY : (controls.vectorscopePair?.y ?? 1);
  const marker = hasPairSignal(peakDb, px, py) ? clampCorrelation(result?.correlation) : null;
  /** @type {Record<string, number[]>} */
  let curves = {};
  /** @type {Record<string, any>} */
  const data = {};
  let polarEpoch;
  if (mode === "lissajous") {
    curves.points = quantisePath(result.path);
  } else {
    const history = getHistory(key);
    if (mode === "polarLevel") {
      const live = livePanelPeaks?.read(panelId, key);
      const choice = controls.vectorscopePolarLevelMaxHold;
      if (live) {
        if (live.envelope) curves.level = Array.from(live.envelope, radiusByte);
        if (choice !== "off" && live.config.choice === choice && live.held)
          curves.hold = Array.from(live.held, radiusByte);
      } else {
        curves = polarLevelCurves(polarState, history, choice);
      }
    } else {
      const persistenceMs = controls.vectorscopePolarSamplePersistenceMs;
      if (polarState.persistenceMs !== persistenceMs) {
        polarState.persistenceMs = persistenceMs;
        polarState.reset = true;
        polarState.sentUntil = -Infinity;
        polarState.base = null;
      }
      if (polarState.reset) polarState.epoch = polarStates.nextEpoch();
      polarEpoch = polarState.epoch;
      const sample = polarSampleFrame(polarState, history, persistenceMs);
      curves = sample.curves;
      Object.assign(data, sample.data, { persistenceMs });
      if (data.rowTimes?.length > MAX_SAMPLE_ROWS && !data.reset) {
        polarState.epoch = polarEpoch = polarStates.nextEpoch();
        data.reset = true;
      }
    }
  }
  data.correlation = fileCorrelations
    ? marker == null
      ? null
      : (fileCorrelations.get(key) ?? marker)
    : correlationFilters.step(panel, panelKey, marker);
  data.labels = [channelLabels[px] ?? `Ch ${px + 1}`, channelLabels[py] ?? `Ch ${py + 1}`];
  return { type: "panelData", generation, panel, polarEpoch, data, curves };
}

// At 40 ms per row a one-second window fits in two frames. Drain both now,
// even if the source is stopped and there will be no next measurement.
export function buildDeviceVectorscopeFrames(input) {
  const frame = buildDeviceVectorscope(input);
  if (!frame) return [];
  const times = frame.data.rowTimes;
  if (!times || times.length <= MAX_SAMPLE_ROWS) return [frame];
  const dots = frame.curves.dots;
  const cut = MAX_SAMPLE_ROWS * 200;
  return [
    {
      ...frame,
      data: { ...frame.data, rowTimes: times.slice(0, MAX_SAMPLE_ROWS) },
      curves: { dots: dots.slice(0, cut) },
    },
    {
      ...frame,
      data: {
        ...frame.data,
        reset: false,
        trailTail: true,
        rowTimes: times.slice(MAX_SAMPLE_ROWS),
      },
      curves: { dots: dots.slice(cut) },
    },
  ];
}

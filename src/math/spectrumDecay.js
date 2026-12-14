import { DECAY_HOLD_MS, decayToward, decayWindow, decayStart } from "./peakDecay.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";

// A request's two untilted curves have independent peaks and timers. Only
// mounted Decay panels allocate this state. No extra history columns.
function advance(previous, samples, time, now) {
  if (!samples?.length) return null;
  const plane =
    previous?.values.length === samples.length
      ? previous
      : {
          values: new Float64Array(samples.length).fill(-Infinity),
          until: new Float64Array(samples.length),
        };
  const { values, until } = plane;
  for (let i = 0; i < samples.length; i++) {
    const live = Number.isFinite(samples[i]) ? samples[i] : -Infinity;
    values[i] = decayToward(values[i], live, until[i], time, now);
    if (live >= values[i]) until[i] = now + DECAY_HOLD_MS;
  }
  return plane;
}

function step(state, a, b, now) {
  state.a = advance(state.a, a, state.time, now);
  state.b = advance(state.b, b, state.time, now);
  state.time = now;
}

// The full display span plus headroom for tilt, independent of the viewport.
const WINDOW_MS = decayWindow(200);

function replay(state, history, first, end, now) {
  first = decayStart(history, end - 1, WINDOW_MS, first);
  for (let i = first; i < end; i++) {
    const row = history.rowAt(i);
    if (row) step(state, row.dbList, row.dbListB, historyTimestampAt(history, i) ?? now);
  }
}

export function spectrumDecayAt(history, index) {
  if (index < 0 || index >= history.length) return null;
  const now = historyTimestampAt(history, index) ?? 0;
  const state = { a: null, b: null, time: now };
  replay(state, history, 0, index + 1, now);
  return { dbList: state.a?.values, dbListB: state.b?.values };
}

export function liveSpectrumDecay(previous, key, history, result, frameMs) {
  const version = history?.version ?? 0;
  const now =
    historyTimestampAt(history, history?.length - 1) ??
    (Number.isFinite(frameMs) ? frameMs : performance.now());
  const continuing =
    previous &&
    previous.key === key &&
    previous.history === history &&
    previous.version <= version &&
    previous.time <= now;
  const state = continuing ? previous : { key, history, time: now };
  if (!continuing && history?.frozenPreview && history.length) {
    replay(state, history, 0, history.length, now);
  } else if (continuing && version > previous.version && history?.length && history.rowAt) {
    replay(
      state,
      history,
      Math.max(0, history.length - (version - previous.version)),
      history.length,
      now
    );
  }
  step(state, result.smoothDb, result.smoothDbB, now);
  state.version = version;
  return state;
}

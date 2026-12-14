import { decodeCentiDb } from "../lib/packedHistoryCodecs.js";
import { DECAY_HOLD_MS, decayToward, copyDecayPlane, canResumeDecay } from "./peakDecay.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";

// A request's two untilted curves have independent peaks and timers. Only
// one level and deadline per band are carried across chunk boundaries.
function advance(previous, samples, time, now, packed) {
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
    // Match the Float32 row view without allocating decoded arrays while scrubbing.
    const live = packed
      ? Math.fround(decodeCentiDb(samples[i]))
      : Number.isFinite(samples[i])
        ? samples[i]
        : -Infinity;
    values[i] = decayToward(values[i], live, until[i], time, now);
    if (live >= values[i]) until[i] = now + DECAY_HOLD_MS;
  }
  return plane;
}

export function stepSpectrumDecay(state, a, b, now, packed = false) {
  state.a = advance(state.a, a, state.time, now, packed);
  state.b = advance(state.b, b, state.time, now, packed);
  state.time = now;
}

export function copySpectrumDecay(state) {
  return {
    time: state?.time ?? -Infinity,
    a: copyDecayPlane(state?.a),
    b: copyDecayPlane(state?.b),
  };
}

function replay(state, history, first, end, now) {
  for (let i = first; i < end; i++) {
    const row = history.rowAt(i);
    if (row)
      stepSpectrumDecay(state, row.dbList, row.dbListB, historyTimestampAt(history, i) ?? now);
  }
}

export function spectrumDecayAt(history, index) {
  if (index < 0 || index >= history.length) return null;
  const now = historyTimestampAt(history, index) ?? 0;
  const state = history.decayStateAt?.(index) ?? { a: null, b: null, time: now };
  if (!history.decayStateAt) replay(state, history, 0, index + 1, now);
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
  if (continuing && canResumeDecay(version - previous.version, history, now - previous.time)) {
    Object.assign(state, history.decayStateAt(history.length - 1));
  } else if (!continuing && history?.frozenPreview && history.length) {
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
  stepSpectrumDecay(state, result.smoothDb, result.smoothDbB, now);
  state.version = version;
  return state;
}

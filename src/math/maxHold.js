import { historyTimestampAt } from "../lib/historyTimestamps.js";
import { rowAt } from "../lib/historyRow.js";
import { aggregatePolarLevel } from "./vectorscopePolarMath.js";
import { deriveStereoMapRow, STEREO_MAP_MODES } from "./stereoMapMath.js";

// Measurement time keeps pauses, slow rendering and scrubbing independent of wall time.
const PAUSE_MS = 300;
const DB_PER_MS = 24 / 1000;
const UNIT_PER_MS = 1 / 1000;

export function polarDecay(previous, envelope, now) {
  const state =
    previous && now >= previous.time && previous.values.length === envelope.length
      ? previous
      : {
          time: now,
          values: new Float64Array(envelope.length),
          until: new Float64Array(envelope.length),
        };
  for (let i = 0; i < envelope.length; i++) {
    const elapsed = Math.max(0, now - Math.max(state.time, state.until[i]));
    const falling = state.values[i] * 10 ** ((-elapsed * DB_PER_MS) / 20);
    if (envelope[i] >= falling) state.until[i] = now + PAUSE_MS;
    state.values[i] = Math.max(falling, envelope[i]);
  }
  state.time = now;
  return state;
}

function plane(count) {
  return { values: Array(count).fill(null), until: new Float64Array(count) };
}

function advance(plane, i, value, sign, time, now, rate) {
  const held = plane.values[i];
  const elapsed = Math.max(0, now - Math.max(time, plane.until[i]));
  const falling = held - sign * rate * elapsed;
  if (held === null || sign * (value - falling) >= 0) {
    plane.values[i] = value;
    plane.until[i] = now + PAUSE_MS;
  } else {
    plane.values[i] = falling;
  }
}

function releaseQuiet(side, i, time, now, rate) {
  const held = side.values[i];
  if (held == null) return;
  const elapsed = Math.max(0, now - Math.max(time, side.until[i]));
  const remaining = Math.abs(held) - rate * elapsed;
  side.values[i] = remaining > 0 ? Math.sign(held) * remaining : null;
}

export function stereoPeaks(previous, mode, choice, derived, now) {
  if (choice === "off" || !derived) return null;
  const count = derived.points.length;
  const bipolar = mode !== STEREO_MAP_MODES.MONO_LOSS_DB;
  const rate =
    choice === "hold"
      ? 0
      : mode === STEREO_MAP_MODES.POSITION || mode === STEREO_MAP_MODES.CORRELATION
        ? UNIT_PER_MS
        : DB_PER_MS;
  const state =
    previous &&
    previous.mode === mode &&
    previous.choice === choice &&
    previous.count === count &&
    now >= previous.time
      ? previous
      : { mode, choice, count, time: now, a: plane(count), b: bipolar ? plane(count) : null };
  for (let i = 0; i < count; i++) {
    const point = derived.points[i];
    if (point?.opacity !== 1 || point.state === "invalid") {
      if (choice === "decay") {
        releaseQuiet(state.a, i, state.time, now, rate);
        if (bipolar) releaseQuiet(state.b, i, state.time, now, rate);
      }
      continue;
    }
    const raw = derived.values?.[i] ?? point.value;
    const value = choice === "decay" ? point.value : raw;
    advance(state.a, i, value, -1, state.time, now, rate);
    if (bipolar) advance(state.b, i, value, 1, state.time, now, rate);
  }
  state.time = now;
  state.values ??= bipolar ? { minimum: state.a.values, maximum: state.b.values } : state.a.values;
  return state;
}

// Only the period in which an old peak can still reach the visible range is needed.
function replay(entries, index, duration, step) {
  const start = historyTimestampAt(entries, index) - duration;
  let first = index;
  while (first > 0 && historyTimestampAt(entries, first - 1) >= start) first--;
  let state = null;
  for (let i = first; i <= index; i++) {
    const row = rowAt(entries, i);
    if (row) state = step(state, row, historyTimestampAt(entries, i));
  }
  return state?.values ?? null;
}

export function polarDecayAt(entries, index) {
  return replay(entries, index, PAUSE_MS + 48 / DB_PER_MS, (state, row, time) =>
    polarDecay(state, aggregatePolarLevel([row]), time)
  );
}

export function stereoDecayAt(entries, index, mode, range) {
  const rate =
    mode === STEREO_MAP_MODES.POSITION || mode === STEREO_MAP_MODES.CORRELATION
      ? UNIT_PER_MS
      : DB_PER_MS;
  return replay(
    entries,
    index,
    PAUSE_MS + (range.upperBound - range.lowerBound) / rate,
    (state, row, time) =>
      stereoPeaks(
        state,
        mode,
        "decay",
        row.derivedForMode ? row.derivedForMode(mode, range) : deriveStereoMapRow(mode, row, range),
        time
      )
  );
}

// Each panel owns its start/reset boundary. Consume retained measurements missed between
// paints without copying the slab, including when the ring is already full.
export function liveStereoPeaks(previous, history, key, mode, choice, range, derived, now) {
  if (!derived || choice === "off") return null;
  const continuing =
    previous &&
    previous.history === history &&
    previous.key === key &&
    previous.epoch === history?.epoch &&
    previous.state.mode === mode &&
    previous.state.choice === choice;
  const version = history?.version ?? 0;
  if (continuing && previous.version === version && previous.derived === derived) return previous;
  let state = continuing ? previous.state : null;
  // The live measurement below already covers the latest row.
  if (state && history?.rowAt && version > previous.version + 1) {
    for (
      let index = Math.max(0, history.length - (version - previous.version));
      index < history.length - 1;
      index++
    ) {
      const frame = history.rowAt(index);
      if (!frame) continue;
      const data = frame.derivedForMode
        ? frame.derivedForMode(mode, range)
        : deriveStereoMapRow(mode, frame, range);
      if (data) state = stereoPeaks(state, mode, choice, data, frame.timestampMs);
    }
  }
  const time = history?.timestampAt?.(history.length - 1);
  state = stereoPeaks(state, mode, choice, derived, Number.isFinite(time) ? time : now);
  return { history, epoch: history?.epoch, key, version, derived, state };
}

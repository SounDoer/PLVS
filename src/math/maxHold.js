import { encodeStereoMapValue, decodeStereoMapValue } from "../lib/packedHistoryCodecs.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "../lib/historyChunkConfig.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";
import { rowAt } from "../lib/historyRow.js";
import { aggregatePolarLevel } from "./vectorscopePolarMath.js";
import { deriveStereoMapRow, STEREO_MAP_MODES } from "./stereoMapMath.js";

import { DB_PER_MS, UNIT_PER_MS, DECAY_HOLD_MS, decayToward, copyDecayPlane } from "./peakDecay.js";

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
    const held = state.values[i];
    const live = envelope[i];
    if (live >= held) {
      state.values[i] = live;
      state.until[i] = now + DECAY_HOLD_MS;
    } else if (now > state.until[i]) {
      const liveDb = 20 * Math.log10(live);
      const db = decayToward(20 * Math.log10(held), liveDb, state.until[i], state.time, now);
      if (db <= liveDb) {
        state.values[i] = live;
        state.until[i] = now + DECAY_HOLD_MS;
      } else state.values[i] = 10 ** (db / 20);
    }
  }
  state.time = now;
  return state;
}

// Sample each retained row once, even when several rows arrive between paints.
// The 180 ms fan window smooths the live stroke only. Reusing that window for
// the timer would extend the hold and make it depend on the drawing cadence.
export function livePolarDecay(previous, history, rows, envelope, now) {
  const version = history?.version;
  const continuing =
    previous &&
    previous.history === history &&
    previous.state.time <= now &&
    previous.cursor?.owner === history?.decayFollowers;
  const cursor = continuing ? previous.cursor : null;
  let state = continuing ? (cursor?.pending ?? previous.state) : null;
  if (!state && history?.frozenPreview && history.length) {
    state = polarStateAt(history, history.length - 1);
  } else if (state && version > previous.version && history?.length && history.rowAt) {
    // Streaming slabs advance the local cursor during pauses. Bound the
    // fallback for callers that provide only a row view.
    const missed = Math.min(
      VISUAL_HISTORY_CHUNK_ROWS,
      version - (cursor?.version ?? previous.version)
    );
    const first = Math.max(0, history.length - missed);
    for (let i = first; i < history.length; i++) {
      const time = historyTimestampAt(history, i);
      if (Number.isFinite(time))
        state = polarDecay(state, aggregatePolarLevel([history.rowAt(i)]), time);
    }
  }
  if (!state || state.time !== now)
    state = polarDecay(state, aggregatePolarLevel(rows.slice(-1)), now);
  const values = continuing ? previous.values : new Float64Array(envelope.length);
  for (let i = 0; i < values.length; i++) values[i] = Math.max(state.values[i], envelope[i]);
  return {
    state,
    history,
    version,
    values,
    cursor: history?.decayFollowers?.track(
      cursor,
      state,
      version,
      copyPolarState,
      advanceMissedPolar
    ),
  };
}

function copyPolarState(state) {
  return { time: state.time, ...copyDecayPlane(state) };
}
function advanceMissedPolar(state, row) {
  return polarDecay(state, aggregatePolarLevel([row]), row.timestampMs);
}
function advanceMissedStereo(state, row) {
  const data = row.derivedForMode(state.mode, { lowerBound: -96, upperBound: 48 });
  return data ? stereoPeaks(state, state.mode, "decay", data, row.timestampMs) : state;
}

function plane(count) {
  return { values: Array(count).fill(null), until: new Float64Array(count) };
}

function advance(plane, i, value, sign, time, now, rate) {
  const held = plane.values[i];
  const falling = sign * decayToward(sign * held, sign * value, plane.until[i], time, now, rate);
  if (held === null || sign * (value - falling) >= 0) {
    plane.values[i] = value;
    plane.until[i] = now + DECAY_HOLD_MS;
  } else {
    plane.values[i] = falling;
  }
}

function releaseQuiet(side, i, time, now, rate) {
  const held = side.values[i];
  if (held == null) return;
  const remaining = decayToward(Math.abs(held), 0, side.until[i], time, now, rate);
  side.values[i] = remaining > 0 ? Math.sign(held) * remaining : null;
}

export function stereoPeaks(previous, mode, choice, derived, now, quantize = false) {
  if (choice === "off" || !derived) return null;
  const count = derived.points?.length ?? derived.values.length;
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
    const point = derived.points?.[i];
    // Packed history supplies only opaque, valid values. Null means quiet.
    if (
      derived.points ? point?.opacity !== 1 || point.state === "invalid" : derived.values[i] == null
    ) {
      if (choice === "decay") {
        releaseQuiet(state.a, i, state.time, now, rate);
        if (bipolar) releaseQuiet(state.b, i, state.time, now, rate);
      }
      continue;
    }
    const valueAtBand = derived.values?.[i] ?? point.value;
    const raw = quantize
      ? decodeStereoMapValue(mode, encodeStereoMapValue(mode, valueAtBand))
      : valueAtBand;
    // Keep off-screen values independent of the selected viewport. Perfect
    // cancellation can be infinite, so cap Decay at the full instrument range.
    const value =
      choice !== "decay" || rate === UNIT_PER_MS
        ? raw
        : bipolar
          ? Math.max(-96, Math.min(48, raw))
          : Math.max(-60, raw);
    advance(state.a, i, value, -1, state.time, now, rate);
    if (bipolar) advance(state.b, i, value, 1, state.time, now, rate);
  }
  state.time = now;
  state.values ??= bipolar ? { minimum: state.a.values, maximum: state.b.values } : state.a.values;
  return state;
}

export function copyStereoDecay(state) {
  if (!state) return null;
  const a = copyDecayPlane(state.a);
  const b = copyDecayPlane(state.b);
  return { ...state, a, b, values: b ? { minimum: a.values, maximum: b.values } : a.values };
}

// A peak below the display floor can still have suppressed a later transient.
// Resume from the selected chunk boundary to preserve those timer decisions.
function polarStateAt(entries, index) {
  if (!entries || index < 0 || index >= entries.length) return null;
  const checkpoint = entries.polarDecayCheckpoint?.(index);
  let state = checkpoint?.state ?? null;
  for (let i = checkpoint?.first ?? 0; i <= index; i++) {
    const entry = rowAt(entries, i);
    const time = historyTimestampAt(entries, i);
    if (entry && Number.isFinite(time))
      state = polarDecay(state, aggregatePolarLevel([entry]), time);
  }
  return state;
}

export function polarDecayAt(entries, index) {
  return polarStateAt(entries, index)?.values ?? null;
}

export function stereoDecayAt(entries, index, mode, range) {
  if (entries?.decayStateAt) return entries.decayStateAt(index, mode)?.values ?? null;
  let state = null;
  for (let i = 0; i <= index; i++) {
    const row = rowAt(entries, i);
    if (!row) continue;
    const data = row.derivedForMode
      ? row.derivedForMode(mode, range)
      : deriveStereoMapRow(mode, row, range);
    if (data) state = stereoPeaks(state, mode, "decay", data, historyTimestampAt(entries, i));
  }
  return state?.values ?? null;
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
    previous.state.choice === choice &&
    (choice !== "decay" || previous.cursor?.owner === history?.decayFollowers);
  const version = history?.version ?? 0;
  if (continuing && previous.version === version && previous.derived === derived) return previous;
  const time = history?.timestampAt?.(history.length - 1);
  const timestamp = Number.isFinite(time) ? time : now;
  const cursor = continuing ? previous.cursor : null;
  let state = continuing ? (cursor?.pending ?? previous.state) : null;
  // A quieter live frame can arrive after the newest retained checkpoint.
  if (state && history?.length && history.rowAt && version > previous.version) {
    const missed = version - (cursor?.version ?? previous.version);
    const first = Math.max(0, history.length - missed);
    for (let index = first; index < history.length; index++) {
      const frame = history.rowAt(index);
      if (!frame) continue;
      const data = frame.derivedForMode
        ? frame.derivedForMode(mode, range)
        : deriveStereoMapRow(mode, frame, range);
      if (data) state = stereoPeaks(state, mode, choice, data, frame.timestampMs);
    }
  }
  const followers = choice === "decay" ? history?.decayFollowers : null;
  state = stereoPeaks(state, mode, choice, derived, timestamp, !!followers);
  return {
    history,
    epoch: history?.epoch,
    key,
    version,
    derived,
    state,
    cursor: followers?.track(cursor, state, version, copyStereoDecay, advanceMissedStereo),
  };
}

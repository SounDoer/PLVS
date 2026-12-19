import { rowAt } from "./historyRow.js";
import { historyTimestampAt } from "./historyTimestamps.js";

/**
 * Level Meter Playback Max: the highest reading since playback started, where playback starts
 * when signal returns after at least PLAYBACK_SILENCE_HOLD_MS of silence.
 *
 * Pure and free of React, so it runs whether or not a panel is rendered: the Level Meter hooks in
 * `src/hooks/useLevelMeterPlaybackMax.js` wrap it, and anything else that needs the same value
 * (another surface, a device sender) can drive it from frames directly. Trackers are plain
 * objects that the update functions mutate; callers compare the returned value to detect change.
 */

export const PLAYBACK_SIGNAL_FLOOR_DB = -70;
export const PLAYBACK_SILENCE_HOLD_MS = 350;

/**
 * True when any finite reading is above the playback signal floor.
 * @param {number | number[] | null | undefined} values
 */
export function hasPlaybackSignal(values) {
  if (Array.isArray(values)) {
    return values.some((value) => Number.isFinite(value) && value > PLAYBACK_SIGNAL_FLOOR_DB);
  }
  return Number.isFinite(values) && /** @type {number} */ (values) > PLAYBACK_SIGNAL_FLOOR_DB;
}

/**
 * @template T
 * @typedef {{ mode: string | undefined, active: boolean, silentSince: number | null, playbackMax: T }} PlaybackMaxTracker
 */

/**
 * @param {string} [mode]
 * @returns {PlaybackMaxTracker<number>}
 */
export function createPlaybackMaxTracker(mode) {
  return { mode, active: false, silentSince: null, playbackMax: -Infinity };
}

/**
 * @param {string} [mode]
 * @returns {PlaybackMaxTracker<number[]>}
 */
export function createChannelPlaybackMaxTracker(mode) {
  return { mode, active: false, silentSince: null, playbackMax: [] };
}

/**
 * @param {PlaybackMaxTracker<any>} tracker
 * @param {any} empty
 */
function reset(tracker, empty) {
  tracker.active = false;
  tracker.silentSince = null;
  tracker.playbackMax = empty;
}

/**
 * @param {PlaybackMaxTracker<any>} tracker
 * @param {number} nowMs
 */
function silenceElapsed(tracker, nowMs) {
  return tracker.silentSince != null && nowMs - tracker.silentSince >= PLAYBACK_SILENCE_HOLD_MS;
}

/**
 * Advances a single-value tracker by one frame. Playback is detected from `audible` (the frame's
 * per-channel peaks in the Level Meter), while the maximum follows `value`. The maximum is held
 * through silence and restarts with the next playback.
 *
 * @param {PlaybackMaxTracker<number>} tracker
 * @param {{ enabled: boolean, mode?: string, audible: boolean, value: number, nowMs: number }} frame
 * @returns {number} the Playback Max, or -Infinity when there is none
 */
export function updatePlaybackMax(tracker, { enabled, mode, audible, value, nowMs }) {
  if (tracker.mode !== mode) {
    tracker.mode = mode;
    reset(tracker, -Infinity);
  }
  if (!enabled) {
    reset(tracker, -Infinity);
    return tracker.playbackMax;
  }
  if (audible) {
    const startsNewPlayback = !tracker.active || silenceElapsed(tracker, nowMs);
    tracker.active = true;
    tracker.silentSince = null;
    const next = startsNewPlayback
      ? value
      : Number.isFinite(value)
        ? Math.max(tracker.playbackMax, value)
        : tracker.playbackMax;
    tracker.playbackMax = Number.isFinite(next) ? next : -Infinity;
    return tracker.playbackMax;
  }
  if (tracker.active && tracker.silentSince == null) tracker.silentSince = nowMs;
  return tracker.playbackMax;
}

/**
 * Advances a per-channel tracker by one frame. Playback is detected from the values themselves.
 * Like the single-value tracker, the maxima are held through silence and restart with the next
 * playback, so the readout keeps showing the latest playback's maximum after it ends.
 *
 * @param {PlaybackMaxTracker<number[]>} tracker
 * @param {{ enabled: boolean, mode?: string, values: number[] | null | undefined, nowMs: number }} frame
 * @returns {number[]} per-channel Playback Max, -Infinity where there is none; empty when cleared
 */
export function updateChannelPlaybackMax(tracker, { enabled, mode, values, nowMs }) {
  if (tracker.mode !== mode) {
    tracker.mode = mode;
    reset(tracker, []);
  }
  if (!enabled) {
    reset(tracker, []);
    return tracker.playbackMax;
  }
  const elapsed = silenceElapsed(tracker, nowMs);
  if (hasPlaybackSignal(values) && Array.isArray(values)) {
    const startsNewPlayback = !tracker.active || elapsed;
    tracker.active = true;
    tracker.silentSince = null;
    // Most frames set no record. Keep shared readouts and frozen checkpoints
    // immutable without allocating a new channel array on every meter tick.
    const previous = tracker.playbackMax;
    let next =
      startsNewPlayback || values.length !== previous.length ? new Array(values.length) : previous;
    for (let i = 0; i < values.length; i++) {
      const held = startsNewPlayback ? -Infinity : (previous[i] ?? -Infinity);
      const value = Number.isFinite(values[i]) ? Math.max(held, values[i]) : held;
      if (next === previous) {
        if (value === held) continue;
        next = previous.slice();
      }
      next[i] = value;
    }
    tracker.playbackMax = next;
    return tracker.playbackMax;
  }
  if (tracker.active && tracker.silentSince == null) tracker.silentSince = nowMs;
  return tracker.playbackMax;
}

// A whole block can be folded into an earlier tracker without keeping its
// individual measurements. Silence crossing a boundary decides whether the
// previous maximum participates. A channel removed mid-block loses its peak.
export function summarizePlayback(times, read) {
  const modes = {};
  for (const mode of ["peak", "rms", "momentary", "shortTerm"]) {
    const channels = mode === "peak" || mode === "rms";
    const tracker = channels
      ? createChannelPlaybackMaxTracker(mode)
      : createPlaybackMaxTracker(mode);
    modes[mode] = { tracker, first: null, restarted: false, common: Infinity };
  }
  for (let i = 0; i < times.length; i++) {
    const nowMs = times[i],
      sample = read(i);
    for (const [mode, state] of Object.entries(modes)) {
      const { tracker } = state;
      const values = mode === "rms" ? sample.rmsDb : sample.peakDb;
      const audible = hasPlaybackSignal(values);
      if (audible) {
        state.first ??= nowMs;
        state.restarted ||= silenceElapsed(tracker, nowMs);
        state.common = Math.min(state.common, values.length);
      }
      if (mode === "peak" || mode === "rms")
        updateChannelPlaybackMax(tracker, { mode, enabled: true, values, nowMs });
      else updatePlaybackMax(tracker, { mode, enabled: true, audible, value: sample[mode], nowMs });
    }
  }
  return { modes, start: times[0], length: times.length };
}

function foldPlayback(previous, summary, mode) {
  const state = summary.modes[mode];
  if (!state) return previous;
  const { tracker, first, common, restarted } = state;
  if (!tracker.active) {
    if (previous.active) previous.silentSince ??= summary.start;
    return previous;
  }
  const silent = previous.silentSince ?? (first > summary.start ? summary.start : null);
  if (
    !previous.active ||
    restarted ||
    (silent != null && first - silent >= PLAYBACK_SILENCE_HOLD_MS)
  )
    return { ...tracker };
  const maxima = tracker.playbackMax;
  return {
    ...tracker,
    playbackMax: Array.isArray(maxima)
      ? maxima.map((x, i) => (i < common ? Math.max(x, previous.playbackMax[i] ?? -Infinity) : x))
      : Math.max(maxima, previous.playbackMax),
  };
}

// Replay retained measurements in capture order, never in the order a user scrubs.
// Keep one checkpoint every 256 rows per requested mode on this frozen view.
export function frozenPlaybackMax(history, audio) {
  const modes = new Map();
  return (mode, through) => {
    const channels = mode === "peak" || mode === "rms";
    const create = () =>
      channels ? createChannelPlaybackMaxTracker(mode) : createPlaybackMaxTracker(mode);
    if (through < 0) return create().playbackMax;
    if (!modes.has(mode)) modes.set(mode, [create()]);
    const checkpoints = modes.get(mode);
    let bucket = Math.min(Math.floor(through / 256), checkpoints.length - 1);
    while (!checkpoints[bucket]) bucket--;
    let tracker = { ...checkpoints[bucket] };
    for (let i = bucket * 256; i <= through; i++) {
      const summary = history.summaryAt?.(i, through);
      if (summary) {
        tracker = foldPlayback(tracker, summary, mode);
        i += summary.length - 1;
        if ((i + 1) % 256 === 0) checkpoints[(i + 1) / 256] = { ...tracker };
        continue;
      }
      const sample = rowAt(audio, i);
      if (!sample && history.details) return create().playbackMax;
      const nowMs = historyTimestampAt(history, i);
      if (!sample || !Number.isFinite(nowMs)) {
        tracker = create();
      } else if (channels) {
        updateChannelPlaybackMax(tracker, {
          enabled: true,
          mode,
          values: mode === "rms" ? sample.rmsDb : sample.peakDb,
          nowMs,
        });
      } else {
        updatePlaybackMax(tracker, {
          enabled: true,
          mode,
          audible: hasPlaybackSignal(sample.peakDb),
          value: sample[mode],
          nowMs,
        });
      }
      if ((i + 1) % 256 === 0) checkpoints[(i + 1) / 256] = { ...tracker };
    }
    return tracker.playbackMax;
  };
}

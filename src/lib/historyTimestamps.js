import { rowAt } from "./historyRow.js";

/** @param {number} index */
export function historyTimestampAt(list, index) {
  if (!list || index < 0 || index >= list.length) return undefined;
  const ms =
    typeof list.timestampAt === "function"
      ? list.timestampAt(index)
      : rowAt(list, index)?.timestampMs;
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * The oldest row's timestamp of a history list (a ring with `rowAt`, or an array).
 *
 * @param {any} list
 * @returns {number | undefined}
 */
export function firstHistoryTimestampMs(list) {
  return historyTimestampAt(list, 0);
}

/**
 * The newest row's timestamp of a history list (a ring with `rowAt`, or an array).
 *
 * @param {any} list
 * @returns {number | undefined}
 */
export function latestHistoryTimestampMs(list) {
  return historyTimestampAt(list, (list?.length ?? 0) - 1);
}

// Measure Live targets from the frozen edge, including waveform samples past the last meter row.
export function liveSnapshotTime(baseMs, offsetSec, targetMs, history, blocks) {
  const edgeMs = Math.max(
    latestHistoryTimestampMs(history) ?? -Infinity,
    blocks?.length ? blocks.latestMs : -Infinity
  );
  const ageMs =
    Number.isFinite(targetMs) && Number.isFinite(edgeMs)
      ? Math.max(0, edgeMs - targetMs)
      : offsetSec * 1000;
  return Math.max(0, baseMs - ageMs);
}

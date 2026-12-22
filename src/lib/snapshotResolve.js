import { rowAt } from "./historyRow.js";
import { historyTimestampAt, latestHistoryTimestampMs } from "./historyTimestamps.js";

// This module only reads history. useSnapshot owns freezing and releasing the views.
const CUMULATIVE_FIELDS = [
  "mMax",
  "stMax",
  "integrated",
  "lra",
  "dialogueIntegrated",
  "dialogueLra",
  "tpMax",
  "samplePeak",
  "samplePeakMaxL",
  "samplePeakMaxR",
];

// Cancellation can leave a small result with the rounding error of a much
// larger operand. Bound it using the input scale, never a fixed time step.
function normalizeMs(ms, scale = Math.abs(ms)) {
  const integer = Math.round(ms);
  return Math.abs(ms - integer) <= 4 * Number.EPSILON * scale ? integer : ms;
}

export function chartTimestampMs(startMs, endMs, fraction) {
  const span = endMs - startMs;
  return normalizeMs(
    startMs + fraction * span,
    Math.max(Math.abs(startMs), Math.abs(endMs), Math.abs(span))
  );
}

function lengthOf(entries) {
  return entries ? entries.length : 0;
}

function hasTimestampEntries(entries) {
  return lengthOf(entries) > 0 && Number.isFinite(historyTimestampAt(entries, 0));
}

function upperBound(entries, value, low = 0) {
  let high = lengthOf(entries);
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (historyTimestampAt(entries, mid) <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function nearestTimestampIndex(entries, targetMs) {
  if (!hasTimestampEntries(entries) || !Number.isFinite(targetMs)) return -1;

  const length = lengthOf(entries);
  const afterTarget = upperBound(entries, targetMs);
  const earlierIdx = afterTarget - 1;
  if (afterTarget === length) return length - 1;

  const laterTimestamp = historyTimestampAt(entries, afterTarget);
  if (
    earlierIdx >= 0 &&
    targetMs - historyTimestampAt(entries, earlierIdx) < laterTimestamp - targetMs
  ) {
    return earlierIdx;
  }

  if (afterTarget + 1 < length && historyTimestampAt(entries, afterTarget + 1) === laterTimestamp) {
    return upperBound(entries, laterTimestamp, afterTarget + 1) - 1;
  }
  return afterTarget;
}

/**
 * A cumulative reading may include only observations through the cursor.
 * Search within one continuous history segment. The last duplicate wins.
 */
export function atOrBeforeTimestampIndex(entries, targetMs) {
  if (!hasTimestampEntries(entries) || !Number.isFinite(targetMs)) return -1;
  return upperBound(entries, targetMs) - 1;
}

/**
 * Offsets belong to the transport. An absolute Live selection belongs to the
 * frozen capture timeline and can extend beyond the last loudness row.
 * Keep the cursor separate from the row used to show a sampled reading.
 */
export function resolveSnapshotTime({
  selectedOffset,
  sampleSec,
  histSourceList,
  requestedTimestampMs = null,
  fileVisualCheckpoints = null,
}) {
  if (!(selectedOffset >= 0)) {
    return {
      targetTimestampMs: null,
      scalarTimestampMs: null,
      visualTimestampMs: null,
      snapIdx: -1,
    };
  }
  const first = historyTimestampAt(histSourceList, 0);
  const latest = latestHistoryTimestampMs(histSourceList);
  const offsetMs = normalizeMs(selectedOffset * 1000);
  const offsetTarget =
    Number.isFinite(latest) && Number.isFinite(first)
      ? Math.max(
          fileVisualCheckpoints ? 0 : first,
          normalizeMs(latest - offsetMs, Math.max(Math.abs(latest), Math.abs(offsetMs)))
        )
      : null;
  const targetTimestampMs =
    !fileVisualCheckpoints && Number.isFinite(requestedTimestampMs)
      ? normalizeMs(requestedTimestampMs)
      : offsetTarget;
  let snapIdx =
    targetTimestampMs != null && hasTimestampEntries(histSourceList)
      ? nearestTimestampIndex(histSourceList, targetTimestampMs)
      : Math.max(0, histSourceList.length - 1 - Math.round(selectedOffset / sampleSec));
  let scalarTimestampMs = historyTimestampAt(histSourceList, snapIdx) ?? null;
  if (
    !fileVisualCheckpoints &&
    Number.isFinite(targetTimestampMs) &&
    (scalarTimestampMs == null ||
      Math.abs(scalarTimestampMs - targetTimestampMs) > sampleSec * 1000)
  ) {
    snapIdx = -1;
    scalarTimestampMs = null;
  }
  let visualTimestampMs = targetTimestampMs;
  if (fileVisualCheckpoints) {
    // File keys must share a checkpoint. Offset zero includes a final partial
    // visual block after the last complete loudness measurement.
    visualTimestampMs =
      (selectedOffset === 0
        ? latestHistoryTimestampMs(fileVisualCheckpoints)
        : historyTimestampAt(
            fileVisualCheckpoints,
            nearestTimestampIndex(fileVisualCheckpoints, targetTimestampMs)
          )) ?? targetTimestampMs;
  }
  return { targetTimestampMs, scalarTimestampMs, visualTimestampMs, snapIdx };
}

/**
 * Resolve a request-keyed visual history index at the selected snapshot time.
 *
 * History belongs to request keys with no backfill: a request collects history only while it is
 * active and stops when it goes inactive. Switching back and forth between views leaves a single
 * key's history with internal gaps (active stretches separated by spans the other views owned).
 * So the request existed at the selected time only if there is an entry near it — checking the
 * outer [first, last] bounds is not enough, because a selected time can land in an interior gap.
 *
 * The nearest entry must sit within toleranceMs of the target; otherwise the request was inactive
 * then (before its first entry, after its last, or inside a gap) and the caller should show
 * "No data for this view at selected time".
 *
 * @param {object[]|object} entries per-key visual rows (array or view with timestampAt/length)
 * @param {number} targetTimestampMs selected snapshot time; non-finite => latest entry
 * @param {number} toleranceMs slack (≈ one visual sample) to absorb tick jitter
 * @returns {{ index: number, missing: boolean }}
 */
export function resolveKeyedVisualIndex(entries, targetTimestampMs, toleranceMs = 0) {
  if (!hasTimestampEntries(entries)) return { index: -1, missing: true };
  if (!Number.isFinite(targetTimestampMs)) return { index: lengthOf(entries) - 1, missing: false };
  const index = nearestTimestampIndex(entries, targetTimestampMs);
  if (index < 0 || Math.abs(historyTimestampAt(entries, index) - targetTimestampMs) > toleranceMs) {
    return { index: -1, missing: true };
  }
  return { index, missing: false };
}

/**
 * @param {object} view
 * @param {number} view.selectedOffset seconds back from live; < 0 means live (no snapshot)
 * @param {number} [view.requestedTimestampMs] absolute Live cursor in milliseconds
 * @param {import("./WaveformBlockHistory.js").WaveformBlockHistory} [view.waveformBlocks]
 * @param {object} [view.fileVisualCheckpoints] frozen File visual history
 * @param {number} view.sampleSec hist-rate sample period
 * @param {object[]} view.histSourceList loudness hist rows (carry timestampMs)
 * @param {object[] & {details?:object}} view.audioList per-tick audio snaps (hist rate)
 * @param {number[]} view.corrList per-tick correlation (hist rate)
 * @param {object[]} view.channelMetadataList per-tick channel metadata (hist rate)
 * @param {object} view.liveAudio live audio fallback
 */
export function resolveSnapshot(view) {
  const { histSourceList, audioList, corrList, channelMetadataList, liveAudio } = view;
  const time = resolveSnapshotTime(view);
  const { snapIdx } = time;
  const audioSnapIdx = snapIdx >= 0 ? Math.min(lengthOf(audioList) - 1, snapIdx) : -1;

  const snapAudio = audioSnapIdx >= 0 ? rowAt(audioList, audioSnapIdx) : undefined;
  const precise = !view.fileVisualCheckpoints && Number.isFinite(view.requestedTimestampMs);
  const missing =
    view.selectedOffset >= 0 && (snapIdx < 0 || ((precise || audioList?.details) && !snapAudio));
  let displayAudio = missing
    ? { peakDb: [], rmsDb: [], correlation: -Infinity }
    : (snapAudio ?? liveAudio);
  // The nearest row may follow the cursor or precede an audio gap. In
  // either case its cumulative values cannot be used directly.
  if (
    snapAudio &&
    time.scalarTimestampMs != null &&
    time.targetTimestampMs != null &&
    time.scalarTimestampMs !== time.targetTimestampMs
  ) {
    const prefix = atOrBeforeTimestampIndex(histSourceList, time.targetTimestampMs);
    // Consecutive audio checkpoints can be delivered more than one nominal
    // period apart. Extend the tolerance only across known continuous PCM.
    const previousMs = historyTimestampAt(histSourceList, prefix);
    const age = time.targetTimestampMs - previousMs;
    const period = view.sampleSec * 1000;
    const covered =
      view.fileVisualCheckpoints ||
      (age <= 2 * period &&
        (view.waveformBlocks?.continuousBetween?.(previousMs, time.targetTimestampMs) ??
          age <= period));
    const prior =
      prefix >= 0 && covered ? (prefix === snapIdx ? snapAudio : rowAt(audioList, prefix)) : null;
    if (prior !== snapAudio) {
      displayAudio = { ...snapAudio };
      for (const field of CUMULATIVE_FIELDS) {
        if (field in snapAudio) displayAudio[field] = prior?.[field] ?? -Infinity;
      }
      if (prior?.precisionLimited || snapAudio.precisionLimited)
        displayAudio.precisionLimited = prior?.precisionLimited ?? 0;
      if ("dialoguePercent" in snapAudio)
        displayAudio.dialoguePercent = prior?.dialoguePercent ?? null;
      for (const field of ["truePeakMaxByChannel", "samplePeakMaxByChannel"]) {
        if (field in snapAudio) displayAudio[field] = prior?.[field] ?? [];
      }
    }
  }
  const snapCorrelation = rowAt(corrList, snapIdx);
  const correlation =
    snapIdx >= 0 && Number.isFinite(snapCorrelation) ? snapCorrelation : displayAudio.correlation;
  const channelMetadata = snapIdx >= 0 ? (rowAt(channelMetadataList, snapIdx) ?? null) : null;

  return {
    ...time,
    displayAudio,
    correlation,
    channelMetadata,
    hasHistoryData: histSourceList.length > 0,
  };
}

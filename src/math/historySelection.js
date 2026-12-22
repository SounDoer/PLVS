import { nearestTimestampIndex } from "../lib/snapshotResolve.js";
import { historyTimestampAt } from "../lib/historyTimestamps.js";

// Inverse of fileHistoryTimeAtFractionMs. Retain the fractional position
// inside a row interval, including the shorter final interval at EOF.
function fileSteps(history, index, targetMs, fallback) {
  if (!history || index < 0 || !Number.isFinite(targetMs)) return fallback;
  const time = historyTimestampAt(history, index);
  if (!Number.isFinite(time) || time === targetMs) return fallback;
  const direction = targetMs < time ? -1 : 1;
  const other = historyTimestampAt(history, index + direction);
  if (!Number.isFinite(other) || other === time) return fallback;
  return fallback - direction * Math.min(1, Math.max(0, (targetMs - time) / (other - time)));
}

// A sparse viewer cannot binary-search missing intervals. Resolve the
// position against complete File timestamps without sending hidden rows.
export function fileCursor(history, targetMs) {
  const index = nearestTimestampIndex(history, targetMs);
  return { index, delta: fileSteps(history, index, targetMs, 0) };
}

// Both displays project the same selection onto the panel's own time axis.
export function historySelection({
  active,
  totalSamples,
  targetMs,
  startMs,
  endMs,
  selectedHistSteps: steps,
  fileHistory,
  viewport,
  fileTimeRange,
  selectedFileIndex,
  fileStepDelta = undefined,
}) {
  const selectedHistSteps =
    fileStepDelta == null
      ? fileSteps(fileHistory, selectedFileIndex, targetMs, steps)
      : steps + fileStepDelta;
  const timedSelection = endMs > startMs && Number.isFinite(targetMs);
  const hasValidSelection =
    active &&
    totalSamples > 0 &&
    (timedSelection || (selectedHistSteps >= 0 && selectedHistSteps < totalSamples));
  const firstVisibleSelectionStep = viewport.effectiveOffsetSamples;
  const lastVisibleSelectionStep =
    viewport.effectiveOffsetSamples + Math.max(0, viewport.visibleSamples - 1);
  const showSelLine =
    hasValidSelection &&
    (timedSelection
      ? targetMs >= startMs && targetMs <= endMs
      : selectedHistSteps >= firstVisibleSelectionStep &&
        selectedHistSteps <= lastVisibleSelectionStep);
  const beforeView = timedSelection
    ? targetMs < startMs
    : selectedHistSteps > lastVisibleSelectionStep;
  const afterView = timedSelection
    ? targetMs > endMs
    : selectedHistSteps < firstVisibleSelectionStep;
  const selectionEdge = !hasValidSelection
    ? null
    : afterView
      ? "right"
      : beforeView
        ? "left"
        : null;
  const selectionFraction = timedSelection
    ? (targetMs - startMs) / (endMs - startMs)
    : fileTimeRange && selectedFileIndex >= 0 && fileTimeRange.endSec > fileTimeRange.startSec
      ? (targetMs / 1000 - fileTimeRange.startSec) / (fileTimeRange.endSec - fileTimeRange.startSec)
      : 1 -
        (selectedHistSteps - viewport.effectiveOffsetSamples) /
          Math.max(1, viewport.visibleSamples - 1);
  return { showSelLine, selectionEdge, selectionFraction };
}

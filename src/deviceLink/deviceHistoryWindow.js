/**
 * The window a history panel (Loudness, Spectrogram, Waveform) shows, for the hardware display:
 * its length and how far it is scrolled back from the live end, as the desktop's history panels
 * derive them (`usePanelHistoryData`: `getHistoryViewport` over the meter history), and the time
 * axis label candidates for that window. The display fits them to its rendered plot.
 *
 * Config labels and streamed rows both use the effective offset for the retained history.
 */
import { historySelection } from "../math/historySelection.js";
import { fileWaveformRange, waveformBlockViewport } from "../math/waveformMath.js";
import { spectrogramTimeWindow } from "../math/spectrogramTimeline.js";
import { HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import {
  fileAxisClock,
  liveHistoryAxis,
  buildFileHistoryTimeAxisLabels,
  buildHistoryTimeAxisLabels,
  buildMediaTimeAxisLabels,
  getHistoryViewport,
  historySampleCount,
  mediaTimeAxisRangeSec,
} from "../math/historyMath.js";

/**
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport `resolveAxisViewport(state, id, "time")`
 */
export function deviceHistoryWindow(panelControls, timeViewport) {
  if (timeViewport?.fileWindow) return timeViewport.fileWindow;
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const requestedWindowSec = Number.isFinite(timeViewport?.windowSec)
    ? timeViewport.windowSec
    : controls.historyWindowSec;
  const requestedOffsetSec = Number.isFinite(timeViewport?.offsetSec) ? timeViewport.offsetSec : 0;
  const { visibleSamples, effectiveOffsetSamples } = getHistoryViewport(
    Number.MAX_SAFE_INTEGER,
    requestedWindowSec,
    requestedOffsetSec,
    HIST_SAMPLE_SEC
  );
  // Whole rows, without the float residue of multiplying by 0.1.
  const windowSec = Math.round(visibleSamples * HIST_SAMPLE_SEC * 1000) / 1000;
  const offsetSec = Math.round(effectiveOffsetSamples * HIST_SAMPLE_SEC * 1000) / 1000;
  return {
    windowSec,
    offsetSec,
    visibleSamples,
    offsetSamples: effectiveOffsetSamples,
    // Candidates oldest first, with uniform positions over the shared window.
    timeTicks: buildHistoryTimeAxisLabels(offsetSec, windowSec),
  };
}

/** Bound Live and frozen windows by the same source and retention as usePanelHistoryData. */
export function liveDeviceTimeViewport(
  moduleId,
  panelControls,
  requested,
  history,
  waveformBlocks,
  retentionSec
) {
  const total = historySampleCount(
    history,
    moduleId === "waveform" ? waveformBlocks : null,
    HIST_SAMPLE_SEC * 1000
  );
  const viewport = getHistoryViewport(
    total,
    requested?.windowSec ??
      normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS).historyWindowSec,
    requested?.offsetSec ?? 0,
    HIST_SAMPLE_SEC,
    retentionSec
  );
  const { visibleSamples, effectiveOffsetSamples } = viewport;
  const waveform =
    moduleId === "waveform"
      ? waveformBlockViewport(
          waveformBlocks,
          visibleSamples,
          effectiveOffsetSamples,
          HIST_SAMPLE_SEC * 1000
        )
      : null;
  return {
    clock: liveHistoryAxis(history, waveform, viewport, HIST_SAMPLE_SEC).clock,
    windowSec: visibleSamples * HIST_SAMPLE_SEC,
    offsetSec: effectiveOffsetSamples * HIST_SAMPLE_SEC,
  };
}

/** Resolve the File window once for the Config and the row producers. */
export function fileDeviceTimeViewport(
  moduleId,
  panelControls,
  timeViewport,
  history,
  waveformBlocks
) {
  const requested = deviceHistoryWindow(panelControls, timeViewport);
  const blocks = moduleId === "waveform" ? waveformBlocks : null;
  const totalSamples = historySampleCount(history, blocks, HIST_SAMPLE_SEC * 1000);
  const { visibleSamples, effectiveOffsetSamples: offsetSamples } = getHistoryViewport(
    totalSamples,
    timeViewport?.windowSec ?? requested.windowSec,
    timeViewport?.offsetSec ?? requested.offsetSec,
    HIST_SAMPLE_SEC,
    totalSamples * HIST_SAMPLE_SEC
  );
  const mediaRange =
    moduleId === "waveform" && !blocks?.length
      ? fileWaveformRange(history, visibleSamples, offsetSamples, HIST_SAMPLE_SEC * 1000)
      : history?.length && moduleId === "spectrogram"
        ? mediaTimeAxisRangeSec(
            totalSamples,
            offsetSamples,
            visibleSamples,
            HIST_SAMPLE_SEC,
            history
          )
        : null;
  const timeTicks = mediaRange
    ? buildMediaTimeAxisLabels(mediaRange.startSec, mediaRange.endSec)
    : history?.length
      ? buildFileHistoryTimeAxisLabels(history, offsetSamples, visibleSamples, HIST_SAMPLE_SEC)
      : [];
  return {
    clock: mediaRange
      ? (t) => mediaRange.startSec + t * (mediaRange.endSec - mediaRange.startSec)
      : history?.length
        ? fileAxisClock(history, offsetSamples, visibleSamples, HIST_SAMPLE_SEC)
        : () => 0,
    fileWindow: {
      windowSec: Math.round(visibleSamples * HIST_SAMPLE_SEC * 1000) / 1000,
      offsetSec: Math.round(offsetSamples * HIST_SAMPLE_SEC * 1000) / 1000,
      visibleSamples,
      offsetSamples,
      timeTicks,
      mediaRange,
    },
  };
}

// Slot zero ties panel slots to the Config assigning them. Positions run
// oldest to newest, with one extra code beyond each edge for off-screen hints.
export function deviceSelectionPositions(now, panels, times, revision) {
  if (!now.snapshotActive || !Number.isFinite(now.targetTimestampMs)) return [];
  const positions = [[0, revision]];
  const sampleMs = HIST_SAMPLE_SEC * 1000;
  const file = now.sourceMode === "file";
  for (const { id, panelId, moduleId } of panels) {
    const configured = times.get(panelId);
    if (!configured || configured.moduleId !== moduleId) continue;
    const { visibleSamples, offsetSamples, mediaRange } = deviceHistoryWindow(
      null,
      configured.time
    );
    const blocks = moduleId === "waveform" ? now.waveformBlocks : null;
    const waveform = waveformBlockViewport(blocks, visibleSamples, offsetSamples, sampleMs);
    const master =
      file || waveform
        ? null
        : spectrogramTimeWindow(now.histSourceList, offsetSamples, visibleSamples, sampleMs);
    const { showSelLine, selectionEdge, selectionFraction } = historySelection({
      active: true,
      totalSamples: historySampleCount(now.histSourceList, blocks, sampleMs),
      targetMs: now.targetTimestampMs,
      startMs:
        moduleId === "waveform" && mediaRange
          ? mediaRange.startSec * 1000
          : (waveform?.startMs ?? master?.oldestMs),
      endMs:
        moduleId === "waveform" && mediaRange
          ? mediaRange.endSec * 1000
          : (waveform?.endMs ?? master?.newestMs),
      selectedHistSteps: now.selectedHistSteps,
      viewport: { visibleSamples, effectiveOffsetSamples: offsetSamples },
      fileTimeRange: mediaRange,
      fileHistory: file ? now.histSourceList : null,
      selectedFileIndex: file ? now.histSourceList.length - 1 - now.selectedHistSteps : -1,
    });
    if (selectionEdge) positions.push([id, selectionEdge === "left" ? 0 : 1000002]);
    else if (showSelLine && Number.isFinite(selectionFraction))
      positions.push([id, 1 + Math.round(Math.max(0, Math.min(1, selectionFraction)) * 1000000)]);
  }
  return positions.length > 1 ? positions : [];
}

/**
 * The window a history panel (Loudness, Spectrogram, Waveform) shows, for the hardware display:
 * its length and how far it is scrolled back from the live end, as the desktop's history panels
 * derive them (`usePanelHistoryData`: `getHistoryViewport` over the meter history), and the time
 * axis label candidates for that window. The display fits them to its rendered plot.
 *
 * The desktop also clamps the offset so the window never starts before the oldest row. That only
 * matters while the history is shorter than the offset and the window together (after a Clear
 * while scrolled back), and the clamp changes with every new row, so the display takes the offset
 * as set instead: its Config, labels and rows stay consistent, at the cost of an empty stretch in
 * that case.
 */
import { HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import {
  buildFileHistoryTimeAxisLabels,
  buildHistoryTimeAxisLabels,
  buildMediaTimeAxisLabels,
  getHistoryViewport,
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
  const totalSamples = blocks?.length
    ? Math.ceil((blocks.latestMs - blocks.firstMs) / (HIST_SAMPLE_SEC * 1000))
    : (history?.length ?? 0);
  const { visibleSamples, effectiveOffsetSamples: offsetSamples } = getHistoryViewport(
    totalSamples,
    timeViewport?.windowSec ?? requested.windowSec,
    timeViewport?.offsetSec ?? requested.offsetSec,
    HIST_SAMPLE_SEC,
    totalSamples * HIST_SAMPLE_SEC
  );
  const mediaRange =
    history?.length && moduleId === "spectrogram"
      ? mediaTimeAxisRangeSec(totalSamples, offsetSamples, visibleSamples, HIST_SAMPLE_SEC, history)
      : null;
  const timeTicks = mediaRange
    ? buildMediaTimeAxisLabels(mediaRange.startSec, mediaRange.endSec)
    : history?.length
      ? buildFileHistoryTimeAxisLabels(history, offsetSamples, visibleSamples, HIST_SAMPLE_SEC)
      : [];
  return {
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

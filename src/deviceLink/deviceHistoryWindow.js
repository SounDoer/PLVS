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
import { buildHistoryTimeAxisLabels, getHistoryViewport } from "../math/historyMath.js";

/**
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport `resolveAxisViewport(state, id, "time")`
 */
export function deviceHistoryWindow(panelControls, timeViewport) {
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

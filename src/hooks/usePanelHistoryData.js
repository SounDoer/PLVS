import { chartTimestampMs } from "../lib/snapshotResolve.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { UI_PREFERENCES } from "../preferences/data.js";
import {
  fileAxisClock,
  buildHistoryTimeAxisLabels,
  buildMediaTimeAxisLabels,
  buildFileHistoryTimeAxisLabels,
  fileHistoryTimeAtFractionMs,
  getHistoryViewport,
  historySampleCount,
  HISTORY_MAX_WINDOW_SEC,
  HISTORY_MIN_WINDOW_SEC,
  mediaTimeAxisRangeSec,
} from "../math/historyMath.js";
import { usePanelSnapshotHistory } from "./usePanelSnapshotHistory.js";
import { HIST_SAMPLE_SEC } from "./useLoudnessHistory.js";
import { useHistoryInteraction } from "./useHistoryInteraction.js";
import { historySelection } from "../math/historySelection.js";
import { fileWaveformRange, waveformBlockViewport } from "../math/waveformMath.js";
import { spectrogramTimeWindow } from "../math/spectrogramTimeline.js";
import { nearestTimestampIndex } from "../lib/snapshotResolve.js";
import { historyTimestampAt, latestHistoryTimestampMs } from "../lib/historyTimestamps.js";

const TIMELINE_MODULE_IDS = new Set(["loudness", "spectrogram", "waveform"]);

/**
 * Adds the viewport-derived data, interaction handlers and HUD lifecycle owned by one timeline
 * panel mount. The raw viewport still comes from the global history model until the time axis kind
 * is introduced; keeping this boundary local means that change only has to replace the input.
 * @param {string} moduleId
 */
export function usePanelHistoryData(moduleId, axisViewportData = null, controls = {}) {
  const isTimelinePanel = TIMELINE_MODULE_IDS.has(moduleId);
  const historyData = usePanelSnapshotHistory(isTimelinePanel);
  const waveform =
    moduleId === "waveform" ? historyData?.getWaveformView?.(axisViewportData?.panelId) : null;
  const timeViewport = axisViewportData?.axisViewports?.time ?? null;
  const timeViewportRef = useRef(timeViewport);
  useEffect(() => {
    timeViewportRef.current = timeViewport;
  }, [timeViewport]);
  const [historyHudHold, setHistoryHudHold] = useState(false);
  const [isHudTimerActive, setIsHudTimerActive] = useState(false);
  const hudTimerRef = useRef(null);

  const setHistoryHudUntilTs = useCallback((/** @type {number} */ ts) => {
    clearTimeout(hudTimerRef.current);
    const remaining = ts - Date.now();
    setIsHudTimerActive(remaining > 0);
    hudTimerRef.current =
      remaining > 0 ? setTimeout(() => setIsHudTimerActive(false), remaining + 24) : null;
  }, []);

  useEffect(() => () => clearTimeout(hudTimerRef.current), []);

  const waveformBlocks = moduleId === "waveform" ? (waveform ?? historyData)?.waveformBlocks : null;
  const interactive =
    !historyData?.readOnly &&
    !!(historyData?.running || historyData?.hasHistoryData || waveformBlocks?.length);
  const totalSamples = historySampleCount(
    historyData?.histSourceList,
    waveformBlocks,
    HIST_SAMPLE_SEC * 1000
  );
  const fileHistory = historyData?.sourceMode === "file" ? historyData.histSourceList : null;
  const historyMaxWindowSec = fileHistory
    ? Math.max(HISTORY_MIN_WINDOW_SEC, totalSamples * HIST_SAMPLE_SEC)
    : (historyData?.historyMaxWindowSec ?? HISTORY_MAX_WINDOW_SEC);
  const historyWindowSec =
    timeViewport?.windowSec ??
    historyData?.historyWindowSec ??
    historyData?.clampedWindowSec ??
    UI_PREFERENCES.modules.loudness.history.defaultWindowSec;
  const historyOffsetSec =
    timeViewport?.offsetSec ??
    historyData?.historyOffsetSec ??
    historyData?.effectiveOffsetSec ??
    0;
  const setHistoryWindowSec = useCallback(
    (nextWindowSec) => {
      const current = timeViewportRef.current;
      if (!current) {
        historyData?.setHistoryWindowSec?.(nextWindowSec);
        return;
      }
      const value =
        typeof nextWindowSec === "function" ? nextWindowSec(current.windowSec) : nextWindowSec;
      const next = {
        windowSec: value,
        offsetSec: current.offsetSec,
      };
      timeViewportRef.current = { ...next, linked: current.linked };
      axisViewportData?.setAxisViewportValue?.("time", next);
    },
    [axisViewportData, historyData]
  );
  const setHistoryOffsetSec = useCallback(
    (nextOffsetSec) => {
      const current = timeViewportRef.current;
      if (!current) {
        historyData?.setHistoryOffsetSec?.(nextOffsetSec);
        return;
      }
      const value =
        typeof nextOffsetSec === "function" ? nextOffsetSec(current.offsetSec) : nextOffsetSec;
      const next = {
        windowSec: current.windowSec,
        offsetSec: value,
      };
      timeViewportRef.current = { ...next, linked: current.linked };
      axisViewportData?.setAxisViewportValue?.("time", next);
    },
    [axisViewportData, historyData]
  );
  const viewport = getHistoryViewport(
    totalSamples,
    historyWindowSec,
    historyOffsetSec,
    HIST_SAMPLE_SEC,
    historyMaxWindowSec
  );
  const fileTimeRange =
    fileHistory?.length && moduleId === "waveform"
      ? fileWaveformRange(
          fileHistory,
          viewport.visibleSamples,
          viewport.effectiveOffsetSamples,
          HIST_SAMPLE_SEC * 1000
        )
      : fileHistory?.length && moduleId === "spectrogram"
        ? mediaTimeAxisRangeSec(
            totalSamples,
            viewport.effectiveOffsetSamples,
            viewport.visibleSamples,
            HIST_SAMPLE_SEC,
            fileHistory
          )
        : null;

  const waveformTime = waveformBlockViewport(
    waveformBlocks,
    viewport.visibleSamples,
    viewport.effectiveOffsetSamples,
    HIST_SAMPLE_SEC * 1000
  );
  const waveformEndMs = waveformTime?.endMs;
  const waveformStartMs = waveformTime?.startMs;
  const selectedFileIndex = fileHistory
    ? (historyData.fileCursor?.index ??
      nearestTimestampIndex(fileHistory, historyData.selectedMediaTimestampMs))
    : -1;
  const selectedHistSteps =
    selectedFileIndex >= 0
      ? totalSamples - 1 - selectedFileIndex
      : historyData?.selectedOffset >= 0
        ? Math.max(0, Math.round(historyData.selectedOffset / HIST_SAMPLE_SEC))
        : -1;
  const selectTimelineSnapshot = useCallback(
    (/** @type {number} */ offsetSec) => {
      if (fileHistory?.length) {
        const index = fileHistory.length - 1 - Math.round(offsetSec / HIST_SAMPLE_SEC);
        const time = historyTimestampAt(fileHistory, index);
        const latest = latestHistoryTimestampMs(fileHistory);
        if (Number.isFinite(latest) && Number.isFinite(time)) {
          historyData.selectSnapshot((latest - time) / 1000);
          return;
        }
      }
      historyData?.selectSnapshot?.(offsetSec);
    },
    [fileHistory, historyData]
  );
  const selectMediaSnapshot = (fraction) => {
    const timeMs = fileTimeRange
      ? chartTimestampMs(fileTimeRange.startSec * 1000, fileTimeRange.endSec * 1000, fraction)
      : fileHistoryTimeAtFractionMs(
          fileHistory,
          viewport.effectiveOffsetSamples,
          viewport.visibleSamples,
          fraction
        );
    if (!Number.isFinite(timeMs)) {
      selectTimelineSnapshot(
        (viewport.effectiveOffsetSamples + (1 - fraction) * (viewport.visibleSamples - 1)) *
          HIST_SAMPLE_SEC
      );
      return;
    }
    const latest =
      latestHistoryTimestampMs(fileHistory) ?? (fileHistory.length - 1) * HIST_SAMPLE_SEC * 1000;
    historyData.selectSnapshot(Math.max(0, (latest - Math.max(0, timeMs)) / 1000));
  };
  // Follow the same interval used by each plot. Waveform can extend beyond
  // the last scalar row. Keep the legacy nonnegative offset for CLI readers.
  const latestScalarMs = latestHistoryTimestampMs(historyData?.histSourceList);
  const masterWindow =
    !fileHistory && Number.isFinite(latestScalarMs)
      ? spectrogramTimeWindow(
          historyData.histSourceList,
          viewport.effectiveOffsetSamples,
          viewport.visibleSamples,
          HIST_SAMPLE_SEC * 1000
        )
      : null;
  const startMs = waveformStartMs ?? masterWindow?.oldestMs;
  const endMs = waveformEndMs ?? masterWindow?.newestMs;
  const selectCaptureSnapshot = (fraction) => {
    const firstMs = waveformTime
      ? waveformBlocks.firstMs
      : historyTimestampAt(historyData.histSourceList, 0);
    const timestampMs = Math.max(firstMs, chartTimestampMs(startMs, endMs, fraction));
    const offset = Math.max(0, ((latestScalarMs ?? waveformBlocks.latestMs) - timestampMs) / 1000);
    if (fileHistory) historyData.selectSnapshot(offset);
    else historyData.selectSnapshot(offset, { timestampMs });
  };
  const targetMs = historyData?.selectedMediaTimestampMs;
  const { showSelLine, selectionEdge, selectionFraction } = historySelection({
    active: historyData?.selectedOffset >= 0,
    totalSamples,
    targetMs,
    startMs: moduleId === "waveform" && fileTimeRange ? fileTimeRange.startSec * 1000 : startMs,
    endMs: moduleId === "waveform" && fileTimeRange ? fileTimeRange.endSec * 1000 : endMs,
    selectedHistSteps,
    viewport,
    fileTimeRange,
    fileHistory,
    selectedFileIndex,
    fileStepDelta: historyData?.fileCursor?.delta,
  });
  const selLineX = 600 * Math.max(0, Math.min(1, selectionFraction));

  const axisOffsetSec =
    masterWindow && !waveformTime ? (latestScalarMs - endMs) / 1000 : viewport.effectiveOffsetSec;
  const axisSpanSec =
    endMs > startMs ? (endMs - startMs) / 1000 : viewport.visibleSamples * HIST_SAMPLE_SEC;
  const liveTimeTicks = buildHistoryTimeAxisLabels(axisOffsetSec, axisSpanSec);

  const interaction = useHistoryInteraction({
    orientation:
      moduleId === "spectrogram" && controls?.spectrogramMode !== "heatmap"
        ? "right-to-left"
        : (controls?.[`${moduleId}Orientation`] ?? "right-to-left"),
    enabled: isTimelinePanel && interactive,
    sampleSec: HIST_SAMPLE_SEC,
    minWindowSec: HISTORY_MIN_WINDOW_SEC,
    maxWindowSec: historyMaxWindowSec,
    defaultWindowSec: UI_PREFERENCES.modules.loudness.history.defaultWindowSec,
    totalSamples,
    visibleSamples: viewport.visibleSamples,
    maxOffsetSamples: viewport.maxOffsetSamples,
    effectiveOffsetSamples: viewport.effectiveOffsetSamples,
    effectiveOffsetSec: viewport.effectiveOffsetSec,
    setSelectedOffset: historyData?.setSelectedOffset,
    selectSnapshot: historyData?.selectSnapshot ? selectTimelineSnapshot : undefined,
    selectSnapshotAtFraction:
      endMs > startMs && historyData?.selectSnapshot
        ? selectCaptureSnapshot
        : fileHistory?.length && historyData?.selectSnapshot
          ? selectMediaSnapshot
          : null,
    setHistoryOffsetSec,
    setHistoryWindowSec,
    setHistoryHudUntilTs,
    setHistoryHudHold,
  });

  if (!isTimelinePanel) return null;

  const historyTimeTicks = fileTimeRange
    ? buildMediaTimeAxisLabels(fileTimeRange.startSec, fileTimeRange.endSec)
    : fileHistory
      ? buildFileHistoryTimeAxisLabels(
          fileHistory,
          viewport.effectiveOffsetSamples,
          viewport.visibleSamples,
          HIST_SAMPLE_SEC
        )
      : liveTimeTicks;
  return {
    ...historyData,
    ...waveform,
    historyMaxWindowSec,
    historyWindowSec,
    historyOffsetSec,
    setHistoryWindowSec,
    setHistoryOffsetSec,
    historyChartInteractive: interactive,
    totalSamples,
    ...viewport,
    selectedHistSteps,
    showSelLine,
    selectionEdge,
    selLineX,
    isHistoryHudVisible: interactive && (historyHudHold || isHudTimerActive),
    historyTimeTicks,
    historyClock: fileTimeRange
      ? (t) => fileTimeRange.startSec + t * (fileTimeRange.endSec - fileTimeRange.startSec)
      : fileHistory
        ? fileAxisClock(
            fileHistory,
            viewport.effectiveOffsetSamples,
            viewport.visibleSamples,
            HIST_SAMPLE_SEC
          )
        : (t) => axisOffsetSec + (1 - t) * axisSpanSec,
    fileTimeRange,
    holdHistoryHud: interaction.holdHistoryHud,
    showHistoryHud: interaction.showHistoryHud,
    onHistoryPointerDown: interaction.onHistoryPointerDown,
    onHistoryPointerMove: interaction.onHistoryPointerMove,
    onHistoryPointerUp: interaction.onHistoryPointerUp,
    onHistoryWheel: interaction.onHistoryWheel,
    historyTimeAxisHandlers: interaction.historyTimeAxisHandlers,
    historyTimeAxisActive: interaction.isTimeAxisActive,
  };
}

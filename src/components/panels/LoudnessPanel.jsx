import { PanelNotice } from "./PanelNotice.jsx";
import { panelOrientation } from "../../math/panelOrientation.js";
import { usePanelPresentation } from "../../workspace/AudioDataContext.jsx";
import {
  useFrameData,
  useHistoryData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { PANEL_MIN_HISTORY } from "@/lib/shellLayout";
import { LoudnessHistoryChart } from "./LoudnessHistoryChart";
import {
  chartPeriodMs,
  buildHistoryPath,
  buildLoudnessHistoryPathsFromIndex,
  HISTORY_TIME_TICK_STEPS,
} from "../../math/historyMath";
import { useChartHover } from "../../hooks/useChartHover";
import { computeHistoryHoverPoint } from "../../math/hoverMath";
import { HIST_SAMPLE_SEC } from "../../hooks/useLoudnessHistory.js";

import { normalizePanelControls } from "../../lib/panelControls.js";
import { historyTimestampAt } from "../../lib/historyTimestamps.js";

/** @param {{compact?: boolean, showAxes?: boolean, className?: string}} props */
export function LoudnessPanel(props = {}) {
  const { panelVisible } = usePanelInstanceData();
  return panelVisible === false ? null : <LoudnessBody {...props} />;
}

/** @param {{compact?: boolean, showAxes?: boolean, className?: string}} props */
function LoudnessBody({ showAxes: axesOverride, className } = {}) {
  const { showAxes, fitContainer } = usePanelPresentation(axesOverride);
  const historyTickSteps = HISTORY_TIME_TICK_STEPS;
  const {
    panelNotice,

    readOnly,
    historyChartInteractive,
    setSelectedOffset,
    holdHistoryHud,
    showHistoryHud,
    onHistoryWheel,
    onHistoryPointerDown,
    onHistoryPointerMove,
    onHistoryPointerUp,
    historyTimeAxisHandlers,
    historyTimeAxisActive,
    selectedOffset,
    showSelLine,
    selectionEdge,
    selLineX,
    historyTimeTicks,
    historyClock,
    effectiveOffsetSec,
    histSourceList,
    sourceMode,
    fileTimeRange,
    loudnessDisplayIndex,
    effectiveOffsetSamples,
    visibleSamples,
    totalSamples,
    referenceLufs,
    momentaryRules,
    shortTermRules,
  } = useHistoryData();
  const { panelControls, onPanelControlsChange } = usePanelInstanceData();
  const { displayAudio } = useFrameData() ?? {};

  const normalizedPanelControls = useMemo(
    () => normalizePanelControls(panelControls),
    [panelControls]
  );
  const orientation = normalizedPanelControls.loudnessOrientation;
  const geometry = panelOrientation(orientation);
  const loudnessYMinDb = normalizedPanelControls.loudnessYMinDb;
  const loudnessYMaxDb = normalizedPanelControls.loudnessYMaxDb;
  const loudnessYRange = useMemo(
    () => ({ min: loudnessYMinDb, max: loudnessYMaxDb }),
    [loudnessYMinDb, loudnessYMaxDb]
  );
  const loudnessHistoryVisibleLayerIds = normalizedPanelControls.loudnessHistoryVisibleLayerIds;
  // Real plot width (CSS px) drives the decimation column budget so the envelope matches screen
  // resolution instead of the fixed 600-unit SVG coordinate space. 0 until first measurement.
  const plotAreaRef = useRef(null);
  const [plotWidthPx, setPlotWidthPx] = useState(0);
  useEffect(() => {
    const el = plotAreaRef.current;
    if (!el) return;
    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const w = Math.round(geometry.vertical ? el.clientHeight : el.clientWidth);
      setPlotWidthPx((prev) => (prev === w ? prev : w));
    };
    const ro = new ResizeObserver(() => {
      if (rafId) return;
      rafId = requestAnimationFrame(measure);
    });
    ro.observe(el);
    measure();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [geometry.vertical]);
  const targetColumns = plotWidthPx > 0 ? plotWidthPx : undefined;
  // histSourceList is a stable, mutated-in-place ring buffer, so its reference never changes between
  // frames even as samples are appended. totalSamples alone is not enough to key the memo: once the
  // ring fills, its length caps and stops changing even though pushes keep advancing the data, so
  // the memo would freeze the curve on long (> retention) sessions. The newest sample's timestamp keeps
  // advancing every tick regardless of fill state, so keying on it captures new data without freezing,
  // and still avoids rebuilding the (decimated) path on unrelated re-renders (hover, sibling state).
  // The combined indexed builder shares each display-column query across M and ST.
  const latestSampleTimestampMs = historyTimestampAt(histSourceList, totalSamples - 1);
  const liveSampleMs =
    sourceMode === "live"
      ? HIST_SAMPLE_SEC * 1000
      : chartPeriodMs(fileTimeRange, visibleSamples, 0);
  const displayHistoryPathsForRange = useMemo(() => {
    const toY = (value) =>
      Number.isFinite(value)
        ? (220 * (loudnessYRange.max - value)) / (loudnessYRange.max - loudnessYRange.min)
        : NaN;
    return loudnessDisplayIndex
      ? buildLoudnessHistoryPathsFromIndex(
          histSourceList,
          loudnessDisplayIndex,
          visibleSamples,
          effectiveOffsetSamples,
          toY,
          600,
          targetColumns,
          liveSampleMs
        )
      : {
          m: buildHistoryPath(
            histSourceList,
            "m",
            visibleSamples,
            effectiveOffsetSamples,
            toY,
            600,
            targetColumns,
            liveSampleMs
          ),
          st: buildHistoryPath(
            histSourceList,
            "st",
            visibleSamples,
            effectiveOffsetSamples,
            toY,
            600,
            targetColumns,
            liveSampleMs
          ),
        };
    // The history ring mutates in place; these values intentionally invalidate the cached paths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    histSourceList,
    loudnessDisplayIndex,
    totalSamples,
    latestSampleTimestampMs,
    visibleSamples,
    effectiveOffsetSamples,
    loudnessYRange,
    targetColumns,
    liveSampleMs,
  ]);
  const displayHistoryPathMForRange = displayHistoryPathsForRange.m;
  const displayHistoryPathSTForRange = displayHistoryPathsForRange.st;
  const onLoudnessYRangeChange = useCallback(
    (newMin, newMax) => {
      onPanelControlsChange?.(
        normalizePanelControls({
          ...normalizedPanelControls,
          loudnessYMinDb: newMin,
          loudnessYMaxDb: newMax,
        })
      );
    },
    [normalizedPanelControls, onPanelControlsChange]
  );

  const {
    hover: historyHover,
    onMove: onHistoryHoverMove,
    onLeave: onHistoryHoverLeave,
  } = useChartHover(
    (xFrac, yFrac) =>
      readOnly || historyChartInteractive
        ? computeHistoryHoverPoint(
            geometry.fromScreen(xFrac, yFrac).time,
            histSourceList,
            effectiveOffsetSamples,
            visibleSamples,
            HIST_SAMPLE_SEC,
            loudnessYRange,
            loudnessHistoryVisibleLayerIds,
            sourceMode === "file"
          )
        : null,
    selectedOffset < 0
      ? `${sourceMode}:${orientation}:${totalSamples ?? 0}:${effectiveOffsetSamples}:${visibleSamples}:${loudnessYMinDb}:${loudnessYMaxDb}:${loudnessHistoryVisibleLayerIds.join(",")}`
      : `${sourceMode}:${orientation}`
  );

  return (
    <div
      className={cn(
        !fitContainer && PANEL_MIN_HISTORY,
        "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
        className
      )}
    >
      <PanelNotice>{panelNotice}</PanelNotice>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-0">
        <LoudnessHistoryChart
          suppressEmpty={!!panelNotice}
          orientation={orientation}
          showAxes={showAxes}
          plotAreaRef={plotAreaRef}
          loudnessYMinDb={normalizedPanelControls.loudnessYMinDb}
          loudnessYMaxDb={normalizedPanelControls.loudnessYMaxDb}
          onLoudnessYRangeChange={onLoudnessYRangeChange}
          readOnly={readOnly}
          historyChartInteractive={historyChartInteractive}
          setSelectedOffset={setSelectedOffset}
          holdHistoryHud={holdHistoryHud}
          showHistoryHud={showHistoryHud}
          onHistoryWheel={onHistoryWheel}
          onHistoryPointerDown={onHistoryPointerDown}
          onHistoryPointerMove={onHistoryPointerMove}
          onHistoryPointerUp={onHistoryPointerUp}
          historyTimeAxisHandlers={historyTimeAxisHandlers}
          isTimeAxisActive={historyTimeAxisActive}
          loudnessHistoryVisibleLayerIds={loudnessHistoryVisibleLayerIds}
          gridVisible={normalizedPanelControls.loudnessGrid}
          displayHistoryPathM={displayHistoryPathMForRange}
          displayHistoryPathST={displayHistoryPathSTForRange}
          selectedOffset={selectedOffset}
          showSelLine={showSelLine}
          selectionEdge={selectionEdge}
          selLineX={selLineX}
          historyHover={historyHover}
          historyTimeTicks={historyTimeTicks}
          historyClock={historyClock}
          historyTickSteps={historyTickSteps}
          showLatestEdgeHint={effectiveOffsetSec > 0}
          referenceLufs={referenceLufs}
          momentaryRules={momentaryRules}
          shortTermRules={shortTermRules}
          onHistoryHoverMove={onHistoryHoverMove}
          onHistoryHoverLeave={onHistoryHoverLeave}
          loudnessLayoutKnown={displayAudio?.loudnessLayoutKnown}
        />
      </div>
    </div>
  );
}

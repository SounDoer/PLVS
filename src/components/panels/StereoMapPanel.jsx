import { displayPeakControls, stereoMapSnapshotOptions } from "../../lib/displayPeakControls.js";
import { usePanelSnapshotHistory } from "../../hooks/usePanelSnapshotHistory.js";
import { PanelNotice } from "./PanelNotice.jsx";
import { useSnapshotFrame } from "./useSnapshotFrame.js";
import { liveStereoPeaks } from "../../math/maxHold.js";
import { usePanelGestures } from "../../uiNavigation/usePanelGestures.js";
import { ChartHoverHud, hudReading, maxHoldHudField } from "./ChartHoverHud.jsx";
import { chartChannelName } from "../../lib/chartChannelName.js";
import { resolveColors, segmentColor } from "../../lib/stereoMapColors.js";
import { selectStereoMapCanvasColors } from "../../theme/themeCanvasSelectors.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import { usePanelPresentation } from "../../workspace/AudioDataContext.jsx";
import { useCallback, useMemo, useRef, useState } from "react";
import { canClearStereoMapHold } from "./panelGestureAvailability.js";
import { notifyPanelHoldClear } from "../../lib/panelHoldClear.js";
import { useFrameData, usePanelInstanceData } from "../../workspace/AudioDataContext.jsx";
import { stereoMapRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { normalizePanelControls } from "../../lib/panelControls.js";
import {
  deriveStereoMapRow,
  stereoMapRangeForMode,
  STEREO_MAP_MODES,
  stereoMapYTicks,
} from "../../math/stereoMapMath.js";
import { getPeakMeterChannelLabels } from "../../math/peakMeterChannelLabels.js";
import { AxisRail } from "./AxisRail.jsx";
import { ChartCrosshair } from "./ChartCrosshair.jsx";
import { useAxisViewport } from "../../workspace/axisViewportHooks.js";
import { StereoMapPlot, hitsStereoMapEdge } from "./StereoMapPlot.jsx";
import { STEREO_MAP_MONO_MESSAGE } from "../../lib/panelEmptyMessages.js";
import {
  SnapshotEmptyState,
  SnapshotReadState,
  SnapshotLoadingOverlay,
} from "./SnapshotEmptyState.jsx";
import { inspectChart, useChartHover } from "../../hooks/useChartHover";
import { useAxisActivePulse } from "../../hooks/useAxisActivePulse";
import { useAxisInteraction } from "../../hooks/useAxisInteraction";
import { useAxisSize } from "../../hooks/useAxisSize";
import {
  spectrumHoverSegment,
  stereoHoldHoverValue,
  formatSpectrumFreq,
  formatStereoMapValue,
  formatStereoMapHoldValue,
} from "../../math/hoverMath";
import { cn } from "@/lib/utils";
import { PANEL_MIN_SPECTRUM, W_SPECTRUM_Y_AXIS } from "@/lib/shellLayout";
import { buildAdaptiveFreqTicks, rangedFreqToXFrac, rangedFromTopFrac } from "../../config/scales";
import {
  anchorFromPointer,
  panRange,
  zoomRange,
  FREQUENCY_VIEWPORT,
  WHEEL_PAN_SCALE,
  ZOOM_IN_FACTOR,
  ZOOM_OUT_FACTOR,
} from "../../math/axisInteractionMath.js";
import { beginPanelCpuSample, finishPanelCpuSample } from "../../dev/panelCpuProfiler.js";
import { useEffectiveChannelControls } from "./useEffectiveChannelControls.js";

// The y axis is only editable in the two dB modes, and neither is a free interval. Mono Loss tops
// out at 0 because a loss cannot be a gain; M/S Ratio is read against 0, which therefore has to stay
// on screen. Position and Correlation always show their whole normalized range, so they get no
// gestures at all -- a rail that lights up under the cursor but refuses to move would be a lie.
const Y_VIEWPORT_BY_MODE = {
  [STEREO_MAP_MODES.MONO_LOSS_DB]: {
    absMin: -60,
    absMax: 0,
    defaultMin: -24,
    defaultMax: 0,
    minSpan: 6,
    scale: "linear",
    pinnedMax: true,
    keys: { min: "stereoMapMonoLossYMinDb" },
  },
  [STEREO_MAP_MODES.MS_RATIO_DB]: {
    absMin: -96,
    absMax: 48,
    defaultMin: -48,
    defaultMax: 24,
    minSpan: 6,
    scale: "linear",
    mustInclude: 0,
    keys: { min: "stereoMapMsRatioYMinDb", max: "stereoMapMsRatioYMaxDb" },
  },
};

/**
 * @param {ReturnType<typeof spectrumHoverSegment>} segment
 * @param {string} firstLabel
 * @param {string} secondLabel
 */
function stereoHoldField(
  choice,
  mode,
  hold,
  segment,
  range,
  firstLabel,
  secondLabel,
  colors,
  blend
) {
  const reading = (value, prefix = "") => {
    const text = formatStereoMapHoldValue(mode, value, range, { firstLabel, secondLabel });
    if (text === "-") return null;
    const clipped = Math.max(range.lowerBound, Math.min(range.upperBound, value));
    return { text: prefix + text, color: segmentColor(mode, clipped, range, colors, blend) };
  };
  if (mode === STEREO_MAP_MODES.MONO_LOSS_DB)
    return maxHoldHudField(choice, [reading(stereoHoldHoverValue(hold, segment, range, -1))]);
  const positive = stereoHoldHoverValue(hold?.maximum, segment, range, 1),
    negative = stereoHoldHoverValue(hold?.minimum, segment, range, -1);
  const ms = mode === STEREO_MAP_MODES.MS_RATIO_DB;
  return maxHoldHudField(choice, [
    positive > 0
      ? reading(positive, ms ? "S " : mode === STEREO_MAP_MODES.CORRELATION ? "+" : "")
      : null,
    negative < 0 ? reading(negative, ms ? "M " : "") : null,
  ]);
}

/** @param {{ compact?: boolean, showAxes?: boolean, className?: string }} props */
export function StereoMapPanel({ showAxes: axesOverride, className } = {}) {
  const { showAxes, fitContainer } = usePanelPresentation(axesOverride);
  const { channelCount = 0, peakLabelContext, displayAudio, livePanelPeaks } = useFrameData();
  const {
    panelNotice,
    sourceMode,
    selectedOffset,
    resolveStereoMapSnapshotForKey,
    historyChartInteractive,
    getStereoMapHistoryForKey,
    totalSamples,
    setSelectedOffset,
    captureCurrentSnapshot,
  } = usePanelSnapshotHistory();
  const { panelId, readOnly, panelControls, onPanelControlsChange, panelVisible } =
    usePanelInstanceData();
  const normalizedPanelControls = useMemo(
    () => normalizePanelControls(panelControls),
    [panelControls]
  );
  const mode = normalizedPanelControls.stereoMapMode;
  const maxHold = displayPeakControls(
    normalizedPanelControls,
    sourceMode,
    selectedOffset >= 0
  ).stereoMapMaxHold;
  const snapshotOptions = stereoMapSnapshotOptions(maxHold);
  const holdVisible = snapshotOptions.withHold;
  // What this panel analyses: the requested pair, or the fallback while the source lacks it.
  const effectivePanelControls = useEffectiveChannelControls("stereo-map", panelControls);
  const { stereoMapKey, pair } = useMemo(
    () => ({
      stereoMapKey: stereoMapRequestKeyFromControls(effectivePanelControls),
      pair: normalizePanelControls(effectivePanelControls).stereoMapPair,
    }),
    [effectivePanelControls]
  );
  const isSnapshot = selectedOffset >= 0;
  const themeColors = useResolvedTheme(selectStereoMapCanvasColors);
  const hoverColors = useMemo(
    () => resolveColors(themeColors, isSnapshot ? "snap" : "live"),
    [themeColors, isSnapshot]
  );
  // channelCount is 0 before capture has reported real device info (see appRuntimeDerivations.js) —
  // that's "not started yet", not a mono device, so it must fall through to the normal empty chart
  // rather than the mono message.
  const isMono = Number.isFinite(channelCount) && channelCount > 0 && channelCount < 2;

  const range = useMemo(
    () => stereoMapRangeForMode(mode, normalizedPanelControls),
    [mode, normalizedPanelControls]
  );

  const updatePanelControlsRange = useCallback(
    (next) => {
      onPanelControlsChange?.(normalizePanelControls({ ...normalizedPanelControls, ...next }));
    },
    [normalizedPanelControls, onPanelControlsChange]
  );

  // Stereo Map's y axis is not zoom/pan interactive (Position and Correlation are fixed-range; the
  // dB modes take their bounds from panel settings), but it still labels adaptive ticks, so it
  // measures its rail for the tick spacing budget without taking the interaction handlers.
  const yViewport = Y_VIEWPORT_BY_MODE[mode];
  const passiveYAxis = useAxisSize("y");
  const editableYAxis = useAxisInteraction({
    axis: "y",
    min: range.lowerBound,
    max: range.upperBound,
    absMin: yViewport?.absMin ?? -1,
    absMax: yViewport?.absMax ?? 1,
    defaultMin: yViewport?.defaultMin ?? -1,
    defaultMax: yViewport?.defaultMax ?? 1,
    minSpan: yViewport?.minSpan ?? 0,
    scale: "linear",
    pinnedMax: yViewport?.pinnedMax ?? false,
    mustInclude: yViewport?.mustInclude,
    onRangeChange: useCallback(
      (newMin, newMax) => {
        const keys = Y_VIEWPORT_BY_MODE[mode]?.keys;
        if (!keys) return;
        updatePanelControlsRange({
          [keys.min]: newMin,
          ...(keys.max ? { [keys.max]: newMax } : null),
        });
      },
      [mode, updatePanelControlsRange]
    ),
  });
  const frequencyViewport = useAxisViewport("frequency", {
    minKey: "stereoMapXMinFreq",
    maxKey: "stereoMapXMaxFreq",
  });
  const xMinHz = frequencyViewport.min;
  const xMaxHz = frequencyViewport.max;
  const setFrequencyRange = frequencyViewport.setRange;
  const stereoMapXAxis = useAxisInteraction({
    axis: "x",
    min: xMinHz,
    max: xMaxHz,
    ...FREQUENCY_VIEWPORT,
    defaultMin: FREQUENCY_VIEWPORT.absMin,
    defaultMax: FREQUENCY_VIEWPORT.absMax,
    onRangeChange: useCallback(
      (newMin, newMax) => setFrequencyRange(newMin, newMax),
      [setFrequencyRange]
    ),
  });
  const freqTicks = buildAdaptiveFreqTicks(xMinHz, xMaxHz, stereoMapXAxis.axisPx);

  const labelChannelCount =
    Number.isFinite(channelCount) && channelCount >= 2 ? Math.floor(Number(channelCount)) : 2;
  const channelLabels = getPeakMeterChannelLabels(labelChannelCount, peakLabelContext || {});
  const firstIndex = Number.isFinite(pair?.x) ? Math.max(0, Math.floor(pair.x)) : 0;
  const secondIndex = Number.isFinite(pair?.y) ? Math.max(0, Math.floor(pair.y)) : 1;
  const firstLabel = channelLabels[firstIndex] ?? `Ch ${firstIndex + 1}`;
  const secondLabel = channelLabels[secondIndex] ?? `Ch ${secondIndex + 1}`;

  // The label rail shows a numbered channel as its number, as every chart does; readouts keep the
  // full name.
  const yTicks = stereoMapYTicks(
    mode,
    range,
    chartChannelName(firstLabel),
    chartChannelName(secondLabel),
    (yViewport ? editableYAxis : passiveYAxis).axisPx
  );
  const yAxisTicks = useMemo(
    () =>
      yTicks.map(({ v, lb }) => ({
        key: v,
        label: lb,
        frac: rangedFromTopFrac(v, range.lowerBound, range.upperBound),
      })),
    [range.lowerBound, range.upperBound, yTicks]
  );
  const xAxisTicks = useMemo(
    () =>
      freqTicks.map(({ v, lb }) => ({
        key: v,
        label: lb,
        frac: rangedFreqToXFrac(v, xMinHz, xMaxHz),
      })),
    [freqTicks, xMaxHz, xMinHz]
  );
  const gridVisible = normalizedPanelControls.stereoMapGrid;

  const { frame: snapResolved, holding } = useSnapshotFrame(
    `${stereoMapKey}:${mode}:${range.lowerBound}:${range.upperBound}:${maxHold}`,
    isSnapshot ? resolveStereoMapSnapshotForKey?.(stereoMapKey, mode, range, snapshotOptions) : null
  );
  const snapshotReadState = snapResolved?.readState;
  const snapshotMissing = snapResolved?.missing === true;
  const liveRow =
    isSnapshot || (livePanelPeaks && panelVisible === false)
      ? null
      : displayAudio?.stereoMapResultsByKey?.[stereoMapKey];
  const liveDerived = useMemo(() => {
    if (!liveRow) return null;
    const startedAt = beginPanelCpuSample();
    const derived = deriveStereoMapRow(mode, liveRow, range);
    finishPanelCpuSample("stereoMap", "deriveLiveRow", startedAt);
    return derived;
  }, [liveRow, mode, range]);
  const liveHistory = isSnapshot ? null : getStereoMapHistoryForKey?.(stereoMapKey);
  const liveHistoryVersion = liveHistory?.version ?? 0;

  const managed = livePanelPeaks && panelId;
  const peakRef = useRef(null);
  const [reset, setReset] = useState(0);
  const clearHeld =
    !readOnly && canClearStereoMapHold(maxHold, isSnapshot, sourceMode === "file")
      ? () => {
          if (managed) livePanelPeaks.clear(panelId, stereoMapKey);
          peakRef.current = null;
          setReset((n) => n + 1);
          notifyPanelHoldClear(panelId);
        }
      : null;
  usePanelGestures({ clearMaxHold: clearHeld });
  let bandCentersHz = [];
  let points = [];
  let holdValues = null;
  if (isSnapshot) {
    if (!snapshotMissing && snapResolved?.derived) {
      bandCentersHz = snapResolved.derived.bandCentersHz ?? [];
      points = snapResolved.derived.points ?? [];
    }
    holdValues = snapResolved?.hold ?? null;
  } else {
    if (managed) {
      const live = livePanelPeaks.read(panelId, stereoMapKey);
      if (live?.config.mode === mode && live.config.choice === maxHold)
        holdValues = live.peaks?.values ?? null;
    } else {
      peakRef.current = liveStereoPeaks(
        peakRef.current,
        liveHistory,
        stereoMapKey,
        mode,
        maxHold,
        range,
        liveDerived,
        performance.now()
      );
      holdValues = peakRef.current?.state.values ?? null;
    }
    if (liveDerived) {
      bandCentersHz = liveDerived.bandCentersHz;
      points = liveDerived.points;
    }
    // Live but no per-key result yet: pending treatment (empty chart) until this request's first
    // frame arrives, matching Spectrum/Vectorscope — never fall back to another request's data.
  }

  // A held drawing gives way to the requested row without the cursor moving again.
  const snapshotRead = holding ? "held" : snapResolved?.readState;
  const hoverKey = useMemo(
    () => ({
      liveRow,
      selectedOffset,
      snapshotRead,
      mode,
      maxHold,
      reset,
      range,
      liveHistoryVersion,
      xMinHz,
      xMaxHz,
      firstLabel,
      secondLabel,
    }),
    [
      liveRow,
      selectedOffset,
      snapshotRead,
      mode,
      maxHold,
      reset,
      range,
      liveHistoryVersion,
      xMinHz,
      xMaxHz,
      firstLabel,
      secondLabel,
    ]
  );
  const {
    hover: stereoMapHover,
    onMove,
    onLeave,
  } = useChartHover((xFrac) => {
    if (!bandCentersHz.length) return null;
    const segment = spectrumHoverSegment(xFrac, bandCentersHz, xMinHz, xMaxHz);
    const { a, b, index } = segment;
    const first = points[a],
      second = points[b];
    const interpolate =
      first?.state === "finite" &&
      second?.state === "finite" &&
      first.opacity > 0 &&
      second.opacity > 0;
    const point = interpolate
      ? { ...first, value: first.value + (second.value - first.value) * segment.mix }
      : points[index];
    const hz = interpolate ? segment.hz : bandCentersHz[index];
    if (!point || !Number.isFinite(hz)) return null;
    return {
      point,
      segment: interpolate ? segment : { a: index, b: index, index, mix: 0 },
      leftPct: rangedFreqToXFrac(hz, xMinHz, xMaxHz) * 100,
      freqLabel: formatSpectrumFreq(hz),
      valueLabel: formatStereoMapValue(mode, point, { firstLabel, secondLabel }),
    };
  }, hoverKey);

  const chartSvgRef = useRef(null);
  const chartDragRef = useRef(null);
  const suppressChartClickRef = useRef(false);
  const { active: chartXAxisActive, pulse: pulseChartXAxis } = useAxisActivePulse();

  const zoomStereoMapXFromChart = useCallback(
    (e, factor) => {
      const next = zoomRange({
        min: xMinHz,
        max: xMaxHz,
        ...FREQUENCY_VIEWPORT,
        anchor: anchorFromPointer({
          rect: e.currentTarget.getBoundingClientRect(),
          clientX: e.clientX,
          axis: "x",
          scale: FREQUENCY_VIEWPORT.scale,
          min: xMinHz,
          max: xMaxHz,
        }),
        factor,
      });
      setFrequencyRange(next.min, next.max);
      pulseChartXAxis();
    },
    [pulseChartXAxis, setFrequencyRange, xMaxHz, xMinHz]
  );

  const panStereoMapXFromChart = useCallback((rect, deltaPx, startRange) => {
    const next = panRange({
      min: startRange.min,
      max: startRange.max,
      ...FREQUENCY_VIEWPORT,
      deltaPx,
      axisPx: Math.max(1, rect.width),
    });
    return next;
  }, []);

  const onChartWheel = useCallback(
    (e) => {
      if (!historyChartInteractive) return;
      e.preventDefault();
      // A trackpad's horizontal swipe pans the frequency axis, matching the spectrum. Pick by
      // magnitude, not truthiness: a trackpad puts noise-scale values on the idle axis.
      if (Number.isFinite(e.deltaX) && Math.abs(e.deltaX) > Math.abs(e.deltaY ?? 0)) {
        const rect = e.currentTarget.getBoundingClientRect();
        const panned = panStereoMapXFromChart(rect, e.deltaX * WHEEL_PAN_SCALE, {
          min: xMinHz,
          max: xMaxHz,
        });
        setFrequencyRange(panned.min, panned.max);
        pulseChartXAxis();
        return;
      }
      zoomStereoMapXFromChart(e, e.deltaY > 0 ? ZOOM_OUT_FACTOR : ZOOM_IN_FACTOR);
    },
    [
      historyChartInteractive,
      panStereoMapXFromChart,
      pulseChartXAxis,
      setFrequencyRange,
      xMaxHz,
      xMinHz,
      zoomStereoMapXFromChart,
    ]
  );

  const onChartPointerDown = useCallback(
    (e) => {
      if (!historyChartInteractive || !e.ctrlKey || (e.button != null && e.button !== 0)) return;
      e.preventDefault();
      suppressChartClickRef.current = true;
      chartDragRef.current = {
        startX: e.clientX,
        startRange: { min: xMinHz, max: xMaxHz },
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch (_) {}
    },
    [historyChartInteractive, xMaxHz, xMinHz]
  );

  const onChartPointerMove = useCallback(
    (e) => {
      const drag = chartDragRef.current;
      if (!drag) return false;
      const rect = e.currentTarget.getBoundingClientRect();
      const dx = e.clientX - drag.startX;
      const panned = panStereoMapXFromChart(rect, -dx, drag.startRange);
      setFrequencyRange(panned.min, panned.max);
      pulseChartXAxis();
      return true;
    },
    [panStereoMapXFromChart, pulseChartXAxis, setFrequencyRange]
  );

  const onChartPointerUp = useCallback((e) => {
    const wasDragging = !!chartDragRef.current;
    chartDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch (_) {}
    if (wasDragging) {
      window.setTimeout(() => {
        suppressChartClickRef.current = false;
      }, 0);
    }
  }, []);

  const canCaptureCurrentSnapshot = historyChartInteractive && totalSamples > 0;
  const paletteKey = isSnapshot ? "snap" : "live";

  if (panelVisible === false) return null;
  if (isMono) {
    return (
      <div
        className={cn(
          !fitContainer && PANEL_MIN_SPECTRUM,
          "flex min-h-0 flex-1 flex-col overflow-hidden py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
          className
        )}
      >
        {panelNotice ? (
          <PanelNotice>{panelNotice}</PanelNotice>
        ) : (
          <SnapshotEmptyState message={STEREO_MAP_MONO_MESSAGE} />
        )}
      </div>
    );
  }

  if (snapshotMissing || snapshotReadState) {
    return (
      <div
        className={cn(
          !fitContainer && PANEL_MIN_SPECTRUM,
          "flex min-h-0 flex-1 flex-col overflow-hidden py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
          className
        )}
      >
        {panelNotice ? (
          <PanelNotice>{panelNotice}</PanelNotice>
        ) : (
          <SnapshotReadState state={snapshotReadState} />
        )}
      </div>
    );
  }

  return (
    <div
      data-chart-hud-boundary
      aria-busy={holding || undefined}
      className={cn(
        !fitContainer && PANEL_MIN_SPECTRUM,
        "relative flex min-h-0 flex-1 flex-col overflow-hidden py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
        className
      )}
    >
      <PanelNotice>{panelNotice}</PanelNotice>
      {holding && <SnapshotLoadingOverlay suppressed={!!panelNotice} />}
      <div className="flex min-h-0 flex-1 flex-col gap-0">
        <div
          className={cn(
            "grid min-h-0 flex-1 items-stretch",
            showAxes
              ? "grid-cols-[var(--ui-chart-y-axis-rail-w)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_var(--ui-chart-x-axis-row-h)] gap-x-[var(--ui-space-1)] gap-y-[var(--ui-space-1)]"
              : "grid-cols-1 grid-rows-[minmax(0,1fr)]"
          )}
        >
          {showAxes && (
            <AxisRail
              axis="y"
              labelPolicy={
                mode === STEREO_MAP_MODES.POSITION || mode === STEREO_MAP_MODES.CORRELATION
                  ? "fixed"
                  : "range"
              }
              referenceKey={
                mode === STEREO_MAP_MODES.MONO_LOSS_DB || mode === STEREO_MAP_MODES.MS_RATIO_DB
                  ? 0
                  : undefined
              }
              className={cn(W_SPECTRUM_Y_AXIS, "min-h-0 shrink-0")}
              interaction={yViewport ? editableYAxis : undefined}
              railRef={passiveYAxis.axisRef}
              ticks={yAxisTicks}
            />
          )}
          <div
            className="relative min-h-0 min-w-0"
            ref={showAxes ? undefined : stereoMapXAxis.axisRef}
          >
            <div
              data-testid="stereo-map-chart"
              ref={
                showAxes
                  ? undefined
                  : (node) => {
                      passiveYAxis.axisRef(node);
                      editableYAxis.axisRef(node);
                    }
              }
              className="relative min-h-0 h-full"
              onPointerLeave={(event) => {
                if (readOnly && event.pointerType === "touch") return;
                onLeave();
              }}
              onClick={(event) => {
                if (suppressChartClickRef.current) {
                  suppressChartClickRef.current = false;
                  return;
                }
                if (
                  clearHeld &&
                  hitsStereoMapEdge(event, mode, bandCentersHz, holdValues, xMinHz, xMaxHz, range)
                ) {
                  clearHeld();
                  return;
                }
                if (!canCaptureCurrentSnapshot) return;
                captureCurrentSnapshot?.();
              }}
              onDoubleClick={() => {
                if (!historyChartInteractive) return;
                setSelectedOffset?.(-1);
              }}
              onWheel={readOnly ? undefined : onChartWheel}
              onPointerDown={readOnly ? inspectChart(onMove, chartSvgRef) : onChartPointerDown}
              onPointerMove={(e) => {
                if (onChartPointerMove(e)) return;
                const r = chartSvgRef.current?.getBoundingClientRect();
                if (r) onMove(e.clientX, e.clientY, r);
              }}
              onPointerUp={onChartPointerUp}
              onPointerCancel={onChartPointerUp}
            >
              <div className="absolute inset-0 min-h-0 min-w-0" ref={chartSvgRef}>
                <StereoMapPlot
                  mode={mode}
                  bandCentersHz={bandCentersHz}
                  points={points}
                  holdValues={holdValues}
                  holdVisible={holdVisible}
                  range={range}
                  xMinHz={xMinHz}
                  xMaxHz={xMaxHz}
                  paletteKey={paletteKey}
                  sourceVersion={isSnapshot ? selectedOffset : liveHistoryVersion + reset}
                  energyFadePercent={normalizedPanelControls.stereoMapEnergyFadePercent}
                  colorBlendPercent={normalizedPanelControls.stereoMapColorBlendPercent}
                  gridVisible={gridVisible}
                  xTicks={xAxisTicks}
                  yTicks={yAxisTicks}
                />
              </div>
              {!holding && stereoMapHover ? (
                <div className="pointer-events-none absolute inset-0 z-10">
                  <ChartCrosshair leftPct={stereoMapHover.leftPct} />
                  <ChartHoverHud>
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {stereoMapHover.freqLabel}
                    </div>
                    <div>
                      {hudReading(
                        stereoMapHover.valueLabel,
                        stereoMapHover.point?.state === "invalid" ||
                          !Number.isFinite(stereoMapHover.point?.value)
                          ? undefined
                          : segmentColor(
                              mode,
                              stereoMapHover.point.value,
                              range,
                              hoverColors,
                              normalizedPanelControls.stereoMapColorBlendPercent
                            )
                      )}
                    </div>
                    {holdVisible &&
                      stereoHoldField(
                        maxHold,
                        mode,
                        holdValues,
                        stereoMapHover.segment,
                        range,
                        firstLabel,
                        secondLabel,
                        hoverColors,
                        normalizedPanelControls.stereoMapColorBlendPercent
                      )}
                  </ChartHoverHud>
                </div>
              ) : null}
            </div>
          </div>
          {showAxes && (
            <>
              <div />
              <AxisRail
                axis="x"
                className="h-[var(--ui-chart-x-axis-row-h)] w-full"
                interaction={stereoMapXAxis}
                active={chartXAxisActive}
                ticks={xAxisTicks}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

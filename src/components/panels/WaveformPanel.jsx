import { PanelNotice } from "./PanelNotice.jsx";
import { useHistoryColumns } from "../../hooks/useHistoryColumns.js";
import { WaveformSurface } from "./WaveformSurface.jsx";
import { waveformColorScale } from "./waveformColorScale.js";
import { ChartHoverHud } from "./ChartHoverHud.jsx";
import { panelOrientation, orientationSvgTransform } from "../../math/panelOrientation.js";
import { usePanelPresentation } from "../../workspace/AudioDataContext.jsx";
import { CHART_FILL_OPACITY } from "@/lib/chartFill.js";
import {
  useRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useCallback,
  useMemo,
} from "react";
import {
  useFrameData,
  useHistoryData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { cn } from "@/lib/utils";
import { PANEL_MIN_WAVEFORM, W_LOUDNESS_Y_AXIS } from "@/lib/shellLayout";
import { HISTORY_TIME_TICK_STEPS } from "../../math/historyMath";
import { TimeAxisRail, timeAxisInteraction } from "./AxisRail.jsx";
import { ChartCrosshair } from "./ChartCrosshair.jsx";
import { getPeakMeterChannelLabels } from "../../math/peakMeterChannelLabels.js";
import {
  createWaveformBlockProjector,
  sliceWaveformViewport,
  waveformBlockViewport,
} from "../../math/waveformMath.js";
import { inspectChart, useChartHover } from "../../hooks/useChartHover";
import { usePanelFrames } from "../../hooks/usePanelFrames.js";
import {
  applyCanvasBackingSize,
  useCanvasSizeObserver,
} from "../../hooks/useCanvasBackingStore.js";
import { canvasCssScale } from "../../lib/canvasCssScale.js";
import {
  fitChannelLabelRail,
  fitsChannelBoundary,
  measureChannelLabels,
} from "../../lib/channelLabelLayout.js";
import { ChannelLabel, ChannelLabelProbes } from "./ChannelLabel.jsx";
import { rowAt } from "../../lib/historyRow.js";
import { useAxisActivePulse } from "../../hooks/useAxisActivePulse";
import { useCtrlHoverState } from "../../hooks/useCtrlHoverState";
import { computeWaveformHoverPoint } from "../../math/hoverMath";
import { HIST_SAMPLE_SEC } from "../../hooks/useLoudnessHistory.js";
import { TimelineLatestEdgeHint } from "./TimelineLatestEdgeHint.jsx";
import { TimelineSelectionEdgeHint } from "./TimelineSelectionEdgeHint.jsx";
import { normalizePanelControls } from "../../lib/panelControls.js";
import {
  centroidYFraction,
  EMPTY_SPECTRAL_WAVEFORM_METRICS,
  sliceSpectralWaveformMetrics,
  waveformFrequencyRgbInto,
} from "../../math/spectralWaveformMath.js";
import {
  DEFAULT_WAVEFORM_CANVAS_COLORS,
  selectWaveformCanvasColors,
} from "../../theme/themeCanvasSelectors.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import { chartTraceWidth, chartEnvelopeWidth } from "../../theme/cssTokens.js";

const WAVEFORM_AXIS_WIDTH_VAR = "--ui-chart-y-axis-rail-w";
const WAVEFORM_CHART_LEFT = `calc(var(${WAVEFORM_AXIS_WIDTH_VAR}) + var(--ui-space-1))`;
const WAVEFORM_MAX_DEVICE_PIXEL_RATIO = 1;
const EMPTY_WAVEFORM_HISTORY = Object.freeze([]);
/**
 * @param {number} visibleSamples
 * @param {number} effectiveOffsetSamples
 */
function getWaveformHistoryWindowBounds(histSourceList, visibleSamples, effectiveOffsetSamples) {
  const total = histSourceList.length;
  if (total === 0) {
    return { startIndex: -1, endIndex: -1, startRow: null, endRow: null };
  }
  const windowSamples = Math.max(1, visibleSamples);
  const off = Math.max(0, Math.min(Math.max(0, total - 1), effectiveOffsetSamples));
  const newestVisible = total - 1 - off;
  const oldestVisible = newestVisible - windowSamples + 1;
  const startIndex = Math.max(0, Math.floor(oldestVisible));
  const endIndex = Math.min(total - 1, Math.ceil(newestVisible));
  if (endIndex < startIndex) {
    return { startIndex: -1, endIndex: -1, startRow: null, endRow: null };
  }
  const lowerIndex = Math.max(0, Math.min(total - 1, Math.floor(newestVisible)));
  const upperIndex = Math.max(0, Math.min(total - 1, Math.ceil(newestVisible)));
  const lowerTimestampMs = Number(rowAt(histSourceList, lowerIndex)?.timestampMs);
  const upperTimestampMs = Number(rowAt(histSourceList, upperIndex)?.timestampMs);
  const newestVisibleTimestampMs =
    Number.isFinite(lowerTimestampMs) && Number.isFinite(upperTimestampMs)
      ? lowerTimestampMs +
        (upperTimestampMs - lowerTimestampMs) * (newestVisible - Math.floor(newestVisible))
      : Number.isFinite(upperTimestampMs)
        ? upperTimestampMs
        : lowerTimestampMs;
  return {
    startIndex,
    endIndex,
    startRow: rowAt(histSourceList, startIndex) ?? null,
    endRow: rowAt(histSourceList, endIndex) ?? null,
    newestVisibleTimestampMs,
  };
}

export function drawWaveformCanvas(
  canvas,
  {
    orientation = "right-to-left",
    amplitudeScale = 1,
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket,
    lastBucket,
    gaps = null,
    selected,
    frequencyColor,
    lowMidSplitHz,
    midHighSplitHz,
    dominantFrequencyHz,
    spectralCentroidHz,
    tonality,
    centroid,
    themeColors = DEFAULT_WAVEFORM_CANVAS_COLORS,
  }
) {
  if (!canvas || canvas.width === 0 || canvas.height === 0) return;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const geometry = panelOrientation(orientation);
  const W = geometry.vertical ? canvas.height : canvas.width;
  const H = geometry.vertical ? canvas.width : canvas.height;
  // Keep the time grid in backing columns, but project the paths into CSS
  // coordinates so one pen transform covers all columns and the centroid.
  const scale = canvasCssScale(canvas);
  const width = canvas.width / scale.x;
  const height = canvas.height / scale.y;
  const moveTo = (x, y) => {
    const point = geometry.toScreen(x / W, 1 - y / H);
    ctx.moveTo(point.x * width, point.y * height);
  };
  const lineTo = (x, y) => {
    const point = geometry.toScreen(x / W, 1 - y / H);
    ctx.lineTo(point.x * width, point.y * height);
  };

  const strokeColor = selected ? themeColors.snapshot : themeColors.trace;
  const root = document.documentElement;
  const fillOpacity = CHART_FILL_OPACITY;
  // Stroke width is product-owned geometry and remains a CSS token.
  const envelopeWidth = chartEnvelopeWidth(root);
  const centroidColor = themeColors.centroid;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // No line is drawn at zero; the trace is still measured from it.
  const cy = H / 2;
  const amplitudePixels = cy * amplitudeScale;

  if (firstBucket < 0 || !bucketCount || !mins?.length || !maxes?.length) return;

  const xFor = (/** @type {number} */ j) => j - fracPhase; // one bucket per device pixel, sub-pixel phase
  // A Live gap had no audio at all. Break the trace there instead of drawing it as silence.
  const isGap = (/** @type {number} */ j) => gaps?.[j] === true;
  ctx.setTransform(scale.x, 0, 0, scale.y, 0, 0);
  if (frequencyColor) {
    // One colour per pixel column, so the split-derived anchors are resolved once here and the
    // result is written into a single reused array. See `https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/notes/perf/waveform.md` §2.1.
    const frequencyScale = waveformColorScale({
      lowMidSplitHz,
      midHighSplitHz,
      selected,
      themeColors,
    });
    const color = [0, 0, 0];
    ctx.lineWidth = envelopeWidth;
    ctx.globalAlpha = 1;
    let previousRgb = -1;
    for (let j = firstBucket; j <= lastBucket; j++) {
      if (isGap(j)) continue;
      const following = Math.min(lastBucket, j + 1);
      const next = isGap(following) ? j : following;
      waveformFrequencyRgbInto(
        frequencyScale,
        dominantFrequencyHz?.[j] ?? 0,
        tonality?.[j] ?? 0,
        color
      );
      const rgb = (color[0] << 16) | (color[1] << 8) | color[2];
      if (rgb !== previousRgb) {
        const colorCss = `rgb(${color[0]} ${color[1]} ${color[2]})`;
        ctx.fillStyle = colorCss;
        ctx.strokeStyle = colorCss;
        previousRgb = rgb;
      }
      const x = xFor(j);
      // The last bucket extends one column to the edge; one before a gap stops at its own column.
      const nextX = next !== j ? xFor(next) : following === j ? x + 1 : x;
      const yMax = cy - Math.max(0, maxes[j]) * amplitudePixels;
      const yMin = cy - Math.min(0, mins[j]) * amplitudePixels;
      const nextYMax = cy - Math.max(0, maxes[next]) * amplitudePixels;
      const nextYMin = cy - Math.min(0, mins[next]) * amplitudePixels;
      const fillLeft = x - 0.5;
      const fillRight = nextX + 0.5;
      ctx.beginPath();
      moveTo(fillLeft, yMax);
      lineTo(fillRight, nextYMax);
      lineTo(fillRight, nextYMin);
      lineTo(fillLeft, yMin);
      ctx.closePath();
      // Frequency Color is the waveform body, not a translucent overlay on the classic trace.
      ctx.fill();
      ctx.beginPath();
      moveTo(x, yMax);
      lineTo(nextX, nextYMax);
      moveTo(x, yMin);
      lineTo(nextX, nextYMin);
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    // One closed outline per run of buckets between Live gaps.
    for (let first = firstBucket; first <= lastBucket; first++) {
      if (isGap(first)) continue;
      let last = first;
      while (last < lastBucket && !isGap(last + 1)) last++;
      for (let j = first; j <= last; j++) {
        const x = xFor(j);
        const y = cy - maxes[j] * amplitudePixels;
        if (j === first) moveTo(x, y);
        else lineTo(x, y);
      }
      for (let j = last; j >= first; j--) {
        const x = xFor(j);
        const y = cy - mins[j] * amplitudePixels;
        lineTo(x, y);
      }
      ctx.closePath();
      first = last;
    }

    ctx.globalAlpha = fillOpacity;
    ctx.fillStyle = strokeColor;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = envelopeWidth;
    ctx.stroke();
  }

  if (centroid && spectralCentroidHz?.length) {
    ctx.strokeStyle = centroidColor;
    ctx.lineWidth = chartTraceWidth(root);
    ctx.beginPath();
    let drawing = false;
    for (let j = firstBucket; j <= lastBucket; j++) {
      const yFraction = isGap(j) ? null : centroidYFraction(spectralCentroidHz[j]);
      if (yFraction === null) {
        drawing = false;
        continue;
      }
      const x = xFor(j);
      const y = yFraction * H;
      if (drawing) lineTo(x, y);
      else moveTo(x, y);
      drawing = true;
    }
    ctx.stroke();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** @param {{compact?: boolean, showAxes?: boolean, className?: string}} props */
export function WaveformPanel({ showAxes: axesOverride, className } = {}) {
  const { showAxes, fitContainer } = usePanelPresentation(axesOverride);
  const themeColors = useResolvedTheme(selectWaveformCanvasColors);
  const frameData = useFrameData();
  const historyData = useHistoryData();
  const { panelVisible, panelControls, onPanelControlsChange } = usePanelInstanceData();
  const waveformControls = useMemo(() => normalizePanelControls(panelControls), [panelControls]);
  const panelData = useMemo(() => ({ ...historyData, ...frameData }), [frameData, historyData]);
  if (panelVisible === false) {
    return (
      <div
        className={cn(
          !fitContainer && PANEL_MIN_WAVEFORM,
          "@container relative flex min-h-0 flex-1 flex-col overflow-hidden",
          "py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
          className
        )}
      />
    );
  }

  return (
    <WaveformPanelContent
      fitContainer={fitContainer}
      showAxes={showAxes}
      className={className}
      audioData={panelData}
      controls={waveformControls}
      onPanelControlsChange={onPanelControlsChange}
      themeColors={themeColors}
    />
  );
}

function WaveformPanelContent({
  audioData,
  controls,
  onPanelControlsChange,
  themeColors,
  showAxes,
  fitContainer,
  className,
}) {
  const orientation = controls.waveformOrientation;
  const rangeDbfs = controls.waveformAmplitudeRangeDbfs;
  const amplitudeScale = 10 ** (-rangeDbfs / 20);
  const geometry = panelOrientation(orientation);
  const vertical = geometry.vertical;
  const amplitudeAxis = useAmplitudeAxis(rangeDbfs, vertical, (waveformAmplitudeRangeDbfs) => {
    const updated = normalizePanelControls({ ...controls, waveformAmplitudeRangeDbfs });
    if (updated.waveformAmplitudeRangeDbfs !== rangeDbfs) onPanelControlsChange?.(updated);
  });
  const {
    histSourceList,
    sourceMode,
    waveformHistoryIndex,
    fileTimeRange: fileRange,
    waveformBlocks,
    visualWaveformHist,
    visibleSamples,
    effectiveOffsetSamples,
    channelCount,
    peakLabelContext,
    historyTimeTicks,
    historyClock,
    readOnly,
    historyChartInteractive,
    historyTimeAxisHandlers,
    historyTimeAxisActive,
    selectedOffset,
    selLineX,
    showSelLine,
    selectionEdge,
    onHistoryPointerDown,
    onHistoryPointerMove,
    onHistoryPointerUp,
    onHistoryWheel,
    setSelectedOffset,
    holdHistoryHud,
    showHistoryHud,
  } = audioData;

  // Buckets are one per backing column, so their count is the lane canvas's own backing width,
  // reported by the lanes. Every lane has the same box, hence the same width.
  const [canvasW, setCanvasW] = useState(0);

  const waveformSourceList = histSourceList ?? EMPTY_WAVEFORM_HISTORY;
  const fileStart = fileRange?.startSec;
  const fileEnd = fileRange?.endSec;
  const tailScale = fileRange?.tailScale;
  const fileTimeRange = useMemo(
    () => (tailScale ? { startSec: fileStart, endSec: fileEnd, tailScale } : null),
    [fileStart, fileEnd, tailScale]
  );
  const waveformVisibleSamples = visibleSamples ?? 0;
  const waveformOffsetSamples = effectiveOffsetSamples ?? 0;
  const latestBlockMs = waveformBlocks?.latestMs;
  const timedWaveform = useMemo(
    () =>
      Number.isFinite(latestBlockMs)
        ? waveformBlockViewport(
            waveformBlocks,
            waveformVisibleSamples,
            waveformOffsetSamples,
            HIST_SAMPLE_SEC * 1000
          )
        : null,
    [waveformBlocks, latestBlockMs, waveformVisibleSamples, waveformOffsetSamples]
  );
  const effectiveChannels = channelCount >= 2 ? channelCount : Math.max(1, channelCount || 2);
  const labels = getPeakMeterChannelLabels(effectiveChannels, peakLabelContext ?? {});
  const labelsKey = JSON.stringify(labels);
  const [showBoundary, setShowBoundary] = useState(false);
  const lanesRef = useRef(null);
  // Idle lanes bypass the history overlay. Cancel native zoom on the shared plot instead.
  const onAmplitudeWheel = useEffectEvent((event) => {
    if (!event.ctrlKey && !event.target.closest("[data-waveform-label-rail]")) return;
    if (!event.deltaY) return;
    event.preventDefault();
    amplitudeAxis.step(Math.sign(event.deltaY));
  });
  useEffect(() => {
    const lanes = lanesRef.current;
    const wheel = (event) => onAmplitudeWheel(event);
    lanes.addEventListener("wheel", wheel, { passive: false });
    return () => lanes.removeEventListener("wheel", wheel);
  }, []);
  const labelProbesRef = useRef(null);
  const [visibleLabels, setVisibleLabels] = useState(null);
  const reserveLabelRail = showAxes && (!visibleLabels || visibleLabels.some(Boolean));
  const labelFooter = reserveLabelRail
    ? "calc(var(--ui-chart-x-axis-row-h) + var(--ui-space-1))"
    : "0px";
  const plotInsets = vertical
    ? { bottom: labelFooter }
    : { left: reserveLabelRail ? WAVEFORM_CHART_LEFT : 0 };
  useLayoutEffect(() => {
    const lanes = lanesRef.current;
    const probes = labelProbesRef.current;
    if (!showAxes || !lanes || !probes) return undefined;
    const rail = lanes.querySelector("[data-waveform-label-rail]");
    if (!rail) return undefined;
    const measure = () => {
      const bounds = lanes.getBoundingClientRect();
      const span = vertical ? bounds.width : bounds.height;
      if (span <= 0) return;
      const { metrics, overhang } = measureChannelLabels(probes);
      const boundary = rangeDbfs === 0 ? null : metrics.pop();
      const thickness = span / effectiveChannels;
      const widthLimit = rail.getBoundingClientRect().width + overhang;
      setShowBoundary(fitsChannelBoundary({ boundary, metrics, thickness, widthLimit, vertical }));
      const visible = fitChannelLabelRail({
        placement: vertical ? "bottom" : "left",
        span,
        thickness,
        widthLimit,
        metrics,
      });
      if (!visible) return;
      setVisibleLabels((previous) =>
        previous?.length === visible.length && previous.every((value, i) => value === visible[i])
          ? previous
          : visible
      );
    };
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(lanes);
    observer.observe(rail);
    for (const probe of probes.querySelectorAll("span")) observer.observe(probe);
    return () => observer.disconnect();
  }, [showAxes, vertical, labelsKey, effectiveChannels, rangeDbfs]);
  const waveformHistoryWindow = timedWaveform
    ? null
    : getWaveformHistoryWindowBounds(
        waveformSourceList,
        waveformVisibleSamples,
        waveformOffsetSamples
      );
  const startTimestampMs = timedWaveform?.startMs ?? waveformHistoryWindow?.startRow?.timestampMs;
  const endTimestampMs = timedWaveform?.endMs ?? waveformHistoryWindow?.endRow?.timestampMs;
  const columnVersion = useHistoryColumns(waveformBlocks);
  const projectBlocks = useMemo(
    () => createWaveformBlockProjector(waveformBlocks, effectiveChannels, canvasW),
    // A completed detail read invalidates buckets cached by the projector.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [waveformBlocks, effectiveChannels, canvasW, columnVersion]
  );
  const { mins, maxes, bucketCount, fracPhase, firstBucket, lastBucket, gaps, timestampAtBucket } =
    useMemo(
      () =>
        timedWaveform
          ? projectBlocks(timedWaveform)
          : sliceWaveformViewport(
              waveformSourceList,
              waveformHistoryIndex,
              waveformVisibleSamples,
              waveformOffsetSamples,
              effectiveChannels,
              canvasW,
              fileTimeRange
            ),
      // Legacy history mutates in place and needs explicit invalidation by its visible bounds.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [
        waveformSourceList,
        waveformHistoryIndex,
        waveformVisibleSamples,
        waveformOffsetSamples,
        effectiveChannels,
        canvasW,
        fileTimeRange,
        projectBlocks,
        timedWaveform,
        waveformHistoryWindow?.startIndex,
        waveformHistoryWindow?.endIndex,
        startTimestampMs,
        endTimestampMs,
      ]
    );
  // When both overlays are off, skip searching the visual ring and keep the lane inputs stable.
  const spectralOverlaysOn = Boolean(controls.waveformFrequencyColor || controls.waveformCentroid);
  const spectralMetrics = useMemo(
    () =>
      !spectralOverlaysOn
        ? EMPTY_SPECTRAL_WAVEFORM_METRICS
        : sliceSpectralWaveformMetrics(
            visualWaveformHist,
            startTimestampMs,
            endTimestampMs,
            bucketCount,
            effectiveChannels,
            timestampAtBucket
              ? { timestampAtBucket }
              : {
                  newestVisibleTimestampMs: waveformHistoryWindow?.newestVisibleTimestampMs,
                  visibleSamples: waveformVisibleSamples,
                  pixelWidth: canvasW,
                  fracPhase,
                  waveformRows: waveformSourceList,
                  effectiveOffsetSamples: effectiveOffsetSamples ?? 0,
                  nominalIntervalMs: HIST_SAMPLE_SEC * 1000,
                }
          ),
    // The spectral history ring also mutates in place; its version invalidates the derived metrics.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      spectralOverlaysOn,
      timestampAtBucket,
      visualWaveformHist,
      visualWaveformHist?.version,
      startTimestampMs,
      endTimestampMs,
      waveformHistoryWindow?.newestVisibleTimestampMs,
      bucketCount,
      fracPhase,
      waveformVisibleSamples,
      canvasW,
      effectiveChannels,
      effectiveOffsetSamples,
      waveformSourceList,
    ]
  );

  const {
    hover: waveformHover,
    onMove: onWaveformHoverMove,
    onLeave: onWaveformHoverLeave,
  } = useChartHover(
    (xFrac, yFrac) =>
      readOnly || historyChartInteractive
        ? computeWaveformHoverPoint(
            geometry.fromScreen(xFrac, yFrac).time,
            mins,
            maxes,
            bucketCount,
            effectiveOffsetSamples ?? 0,
            visibleSamples ?? 0,
            HIST_SAMPLE_SEC,
            labels,
            firstBucket,
            lastBucket,
            sourceMode === "file" ? waveformSourceList : null,
            gaps,
            timedWaveform || fileTimeRange
              ? { pixelWidth: canvasW, fracPhase, fileTimeRange }
              : null
          )
        : null,
    timedWaveform || selectedOffset < 0
      ? `${sourceMode}:${orientation}:${waveformHistoryWindow?.startIndex}:${waveformHistoryWindow?.endIndex}:${startTimestampMs ?? ""}:${endTimestampMs ?? ""}:${effectiveOffsetSamples ?? 0}:${visibleSamples ?? 0}:${bucketCount}:${fracPhase}:${firstBucket}:${lastBucket}`
      : `${sourceMode}:${orientation}`
  );
  const [chartDragging, setChartDragging] = useState(null);
  const { isCtrlHover, notePointerMove, notePointerLeave } = useCtrlHoverState();

  const [backend, setBackend] = useState(() =>
    import.meta.env.VITE_WAVEFORM_WEBGL === "0" || typeof WebGL2RenderingContext === "undefined"
      ? "canvas"
      : "webgl"
  );
  const selected = selectedOffset >= 0;
  const lanes = useMemo(
    () =>
      Array.from({ length: effectiveChannels }, (_, ch) => ({
        orientation,
        amplitudeScale,
        mins: mins[ch],
        maxes: maxes[ch],
        bucketCount,
        fracPhase,
        firstBucket,
        lastBucket,
        gaps: gaps ?? null,
        selected,
        frequencyColor: controls.waveformFrequencyColor,
        lowMidSplitHz: controls.waveformLowMidSplitHz,
        midHighSplitHz: controls.waveformMidHighSplitHz,
        dominantFrequencyHz: spectralMetrics.dominantFrequencyHz[ch],
        spectralCentroidHz: spectralMetrics.spectralCentroidHz[ch],
        tonality: spectralMetrics.tonality[ch],
        centroid: controls.waveformCentroid,
        themeColors,
        timePixels: canvasW,
      })),
    [
      effectiveChannels,
      amplitudeScale,
      orientation,
      mins,
      maxes,
      bucketCount,
      fracPhase,
      firstBucket,
      lastBucket,
      gaps,
      selected,
      controls.waveformFrequencyColor,
      controls.waveformLowMidSplitHz,
      controls.waveformMidHighSplitHz,
      controls.waveformCentroid,
      spectralMetrics,
      themeColors,
      canvasW,
    ]
  );

  return (
    <div
      data-chart-hud-boundary
      className={cn(
        !fitContainer && PANEL_MIN_WAVEFORM,
        "@container relative flex min-h-0 flex-1 flex-col gap-[var(--ui-space-1)] overflow-hidden",
        "py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
        className
      )}
    >
      <PanelNotice>{audioData.panelNotice}</PanelNotice>
      {/* Channel lanes + interaction overlay */}
      {showAxes && vertical && (
        <TimeAxisRail
          clock={historyClock}
          reverse={geometry.reversed}
          axis="y"
          className="absolute left-[var(--ui-space-2)] top-[var(--ui-space-1)] w-[var(--ui-chart-y-axis-rail-w)]"
          style={{ bottom: `calc(var(--ui-space-1) + ${labelFooter})` }}
          interaction={timeAxisInteraction(historyTimeAxisHandlers, true)}
          active={historyTimeAxisActive}
          ticks={(historyTimeTicks ?? []).map((label, i) => ({
            key: i,
            label,
            frac: geometry.timePosition(i / HISTORY_TIME_TICK_STEPS),
          }))}
        />
      )}
      <div
        ref={lanesRef}
        data-waveform-lanes
        data-tour-target="history"
        data-ui-part="history"
        className={cn(
          "relative isolate flex min-h-0 min-w-0 flex-1 gap-0",
          vertical ? "flex-row" : "flex-col"
        )}
        style={{ marginLeft: vertical && showAxes ? WAVEFORM_CHART_LEFT : undefined }}
      >
        {showAxes && (
          <ChannelLabelProbes
            names={rangeDbfs === 0 ? labels : [...labels, String(rangeDbfs)]}
            probesRef={labelProbesRef}
          />
        )}
        {lanes.map((lane, ch) => (
          <WaveformLane
            key={ch}
            orientation={orientation}
            boundary={
              showBoundary && rangeDbfs !== 0 && (ch === 0 || amplitudeAxis.showAllBoundaries)
                ? String(rangeDbfs)
                : null
            }
            amplitudeAxis={amplitudeAxis}
            showLabels={showAxes}
            reserveLabelRail={reserveLabelRail}
            labelVisible={visibleLabels?.[ch] !== false}
            label={labels[ch] ?? `Ch${ch + 1}`}
          >
            {backend !== "webgl" && <LaneCanvas {...lane} onBackingWidth={setCanvasW} />}
          </WaveformLane>
        ))}
        {backend !== "canvas" && (
          <div className="pointer-events-none absolute inset-0" style={plotInsets}>
            <WaveformSurface
              lanes={lanes}
              onBackingWidth={setCanvasW}
              onBackend={setBackend}
              lost={backend === "lost"}
              maxRatio={WAVEFORM_MAX_DEVICE_PIXEL_RATIO}
            />
          </div>
        )}

        <div className="pointer-events-none absolute inset-0" style={plotInsets}>
          <TimelineLatestEdgeHint
            active={(effectiveOffsetSamples ?? 0) > 0}
            edge={geometry.newestEdge}
            selectionEdge={selectionEdge}
          />
          <TimelineSelectionEdgeHint
            direction={
              selectionEdge === "left"
                ? geometry.oldestEdge
                : selectionEdge === "right"
                  ? geometry.newestEdge
                  : null
            }
            color={themeColors.selection}
          />
        </div>

        {/* Hover crosshair + popover 鈥?pointer-events-none so interaction overlay stays active */}
        {waveformHover && (
          <div className="pointer-events-none absolute inset-0 z-[25]" style={plotInsets}>
            <ChartCrosshair
              leftPct={
                vertical ? undefined : geometry.timePosition(waveformHover.leftPct / 100) * 100
              }
              topPct={
                vertical ? geometry.timePosition(waveformHover.leftPct / 100) * 100 : undefined
              }
            />
            {/* Popover */}
            <ChartHoverHud channelOverflow>
              <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                {waveformHover.timeLabel}
              </div>
              {waveformHover.channels.map(({ label, dbFs }) => (
                <div key={label}>
                  {label}{" "}
                  <span className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                    {dbFs != null ? `${dbFs.toFixed(1)} dBFS` : "-"}
                  </span>
                </div>
              ))}
            </ChartHoverHud>
          </div>
        )}

        {/* Selection line 鈥?aligned with canvas area, not the label column */}
        {selectedOffset >= 0 && showSelLine && (
          <div className="pointer-events-none absolute inset-0 z-20" style={plotInsets}>
            <svg viewBox="0 0 600 1" preserveAspectRatio="none" className="h-full w-full">
              <line
                transform={orientationSvgTransform(orientation, 600, 1)}
                x1={selLineX}
                x2={selLineX}
                y1={0}
                y2={1}
                stroke={themeColors.selection}
                strokeWidth="var(--ui-chart-guide-width)"
                strokeDasharray="var(--ui-chart-dash)"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>
        )}

        {/* Interaction overlay 鈥?covers canvas area only so pointer x maps correctly */}
        <div
          className="absolute inset-0 z-30"
          data-waveform-interaction-overlay
          style={{
            ...plotInsets,
            cursor: historyChartInteractive
              ? chartDragging === orientation
                ? "grabbing"
                : isCtrlHover
                  ? "grab"
                  : "crosshair"
              : "default",
            pointerEvents: readOnly || historyChartInteractive ? "auto" : "none",
          }}
          onContextMenu={(e) => e.preventDefault()}
          onDoubleClick={() => {
            if (!historyChartInteractive) return;
            setSelectedOffset(-1);
            holdHistoryHud(false);
            showHistoryHud(1200);
          }}
          onWheel={(event) => {
            if (historyChartInteractive && !event.ctrlKey) onHistoryWheel?.(event);
          }}
          onPointerDown={(e) => {
            if (readOnly) return inspectChart(onWaveformHoverMove)(e);
            if (e.ctrlKey && e.button === 0) setChartDragging(orientation);
            onHistoryPointerDown(e);
          }}
          onPointerMove={(e) => {
            notePointerMove(e);
            onHistoryPointerMove(e);
            onWaveformHoverMove(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
          }}
          onPointerLeave={(event) => {
            if (readOnly && event.pointerType === "touch") return;
            notePointerLeave();
            onWaveformHoverLeave();
          }}
          onPointerUp={(e) => {
            setChartDragging(null);
            onHistoryPointerUp(e);
          }}
          onPointerCancel={(e) => {
            setChartDragging(null);
            onHistoryPointerUp(e);
          }}
        />
      </div>

      {showAxes && !vertical && (
        <div className="flex h-[var(--ui-chart-x-axis-row-h)] shrink-0 items-start gap-[var(--ui-space-1)]">
          {reserveLabelRail && (
            <div data-waveform-x-axis-spacer className={cn(W_LOUDNESS_Y_AXIS, "shrink-0")} />
          )}
          <TimeAxisRail
            clock={historyClock}
            reverse={geometry.reversed}
            axis="x"
            className="h-full flex-1"
            interaction={timeAxisInteraction(historyTimeAxisHandlers)}
            active={historyTimeAxisActive}
            ticks={(historyTimeTicks ?? []).map((tick, i) => ({
              // Keyed by slot, not by text. A time label changes on almost every update, so a key
              // carrying it made React unmount and remount the tick instead of writing its text --
              // measured at 77 node mutations a second per panel, in three panels.
              key: i,
              label: tick,
              frac: geometry.timePosition(i / HISTORY_TIME_TICK_STEPS),
            }))}
          />
        </div>
      )}
    </div>
  );
}

// One shared scale for all lanes. Keep drag sensitivity independent of channel count.
const AMPLITUDE_DRAG_PX_PER_DB = 6;

function useAmplitudeAxis(range, vertical, change) {
  const drag = useRef(null);
  const [hovered, setHovered] = useState(false);
  const { active, pulse, hold, release } = useAxisActivePulse();
  const { active: lingering, pulse: linger } = useAxisActivePulse(false, 1000);
  const position = (event) => (vertical ? -event.clientX : event.clientY);
  const end = (event) => {
    if (!drag.current || drag.current.id !== event.pointerId) return;
    drag.current = null;
    release();
    linger();
  };
  return {
    active,
    showAllBoundaries: active || lingering,
    hovered,
    step(delta) {
      change(range + delta);
      if (!drag.current) {
        pulse();
        linger();
      }
    },
    handlers: {
      onPointerEnter: () => setHovered(true),
      onPointerLeave: () => setHovered(false),
      onDoubleClick() {
        change(0);
        pulse();
      },
      onPointerDown(event) {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, start: position(event), range };
        hold();
      },
      onPointerMove(event) {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        const delta = Math.round((position(event) - start.start) / AMPLITUDE_DRAG_PX_PER_DB);
        if (start.range + delta !== range) change(start.range + delta);
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    },
  };
}

function WaveformLane({
  boundary,
  amplitudeAxis,
  orientation,
  showLabels,
  reserveLabelRail,
  labelVisible,
  label,
  children,
}) {
  const vertical = panelOrientation(orientation).vertical;
  return (
    <div
      data-waveform-lane
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 items-stretch",
        reserveLabelRail && "gap-[var(--ui-space-1)]",
        vertical && "flex-col-reverse"
      )}
    >
      {showLabels && (
        <div
          data-waveform-label-rail
          {...amplitudeAxis.handlers}
          data-active={amplitudeAxis.active}
          data-hovered={amplitudeAxis.hovered}
          style={{ cursor: vertical ? "ew-resize" : "ns-resize" }}
          className={cn(
            vertical ? "h-[var(--ui-chart-x-axis-row-h)]" : W_LOUDNESS_Y_AXIS,
            "flex min-w-0 shrink-0 touch-none select-none items-center",
            amplitudeAxis.hovered && "bg-ui-hover",
            !vertical && "max-w-[calc(100%-var(--ui-space-1)-1px)]",
            // Keep the rail measurable so it can return after resizing.
            reserveLabelRail ? "relative" : "invisible absolute",
            !reserveLabelRail && vertical && "inset-x-0 bottom-0"
          )}
        >
          {boundary && labelVisible && (
            <ChannelLabel
              data-waveform-boundary
              text={boundary}
              rail={!vertical}
              className={cn(
                "cursor-[inherit]",
                amplitudeAxis.active && "text-foreground",
                vertical ? "absolute right-0 w-auto" : "absolute top-0"
              )}
            />
          )}
          {labelVisible && (
            <ChannelLabel
              data-waveform-channel-label
              text={label}
              rail={!vertical}
              className={cn(
                "cursor-[inherit]",
                amplitudeAxis.active && "text-foreground",
                vertical && "text-center"
              )}
            />
          )}
        </div>
      )}
      <div className="relative min-h-0 min-w-0 flex-1">{children}</div>
    </div>
  );
}

function LaneCanvas({
  amplitudeScale,
  orientation,
  mins,
  maxes,
  bucketCount,
  fracPhase,
  firstBucket,
  lastBucket,
  gaps,
  selected,
  frequencyColor,
  lowMidSplitHz,
  midHighSplitHz,
  dominantFrequencyHz,
  spectralCentroidHz,
  tonality,
  centroid,
  themeColors,
  timePixels,
  onBackingWidth,
}) {
  const vertical = panelOrientation(orientation).vertical;
  const canvasRef = useRef(null);
  const drawParamsRef = useRef(null);
  const sizeRef = useRef(null);
  const lastOrientation = useRef(null);
  const frames = usePanelFrames();
  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const drawParams = drawParamsRef.current;
    const size = sizeRef.current;
    if (!canvas || !drawParams || !size) return;
    const timePixels = panelOrientation(drawParams.orientation).vertical ? size.height : size.width;
    // Keep the previous pixels until the matching projection is ready. Even
    // assigning just one backing dimension clears the entire canvas.
    if (timePixels !== drawParams.timePixels) return;
    applyCanvasBackingSize(canvas, size);
    drawWaveformCanvas(canvas, drawParams);
    lastOrientation.current = drawParams.orientation;
  }, []);
  const scheduleDraw = useCallback(() => frames.request(paint), [frames, paint]);

  const onResize = useCallback(
    (size) => {
      sizeRef.current = size;
      onBackingWidth(vertical ? size.height : size.width);
      scheduleDraw();
    },
    [onBackingWidth, scheduleDraw, vertical]
  );
  useCanvasSizeObserver(canvasRef, {
    onResize,
    trackClientSize: true,
    // Cap width only: bucket count (decimation cost) tracks canvas width, so the fullscreen-perf
    // cap stays there. Height keeps full DPR so the near-zero envelope renders at real vertical
    // resolution instead of a sub-pixel hairline that flickers as it scrolls.
    maxDevicePixelRatioX: vertical ? undefined : WAVEFORM_MAX_DEVICE_PIXEL_RATIO,
    maxDevicePixelRatioY: vertical ? WAVEFORM_MAX_DEVICE_PIXEL_RATIO : undefined,
  });

  useLayoutEffect(() => {
    drawParamsRef.current = {
      amplitudeScale,
      timePixels,
      orientation,
      mins,
      maxes,
      bucketCount,
      fracPhase,
      firstBucket,
      lastBucket,
      gaps,
      selected,
      frequencyColor,
      lowMidSplitHz,
      midHighSplitHz,
      dominantFrequencyHz,
      spectralCentroidHz,
      tonality,
      centroid,
      themeColors,
    };
    // A rotated layout must not present the old trace stretched across its new axis.
    if (lastOrientation.current !== null && lastOrientation.current !== orientation) {
      frames.cancel(paint);
      paint();
    } else {
      scheduleDraw();
    }
  }, [
    frames,
    paint,
    amplitudeScale,
    timePixels,
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket,
    lastBucket,
    gaps,
    selected,
    frequencyColor,
    lowMidSplitHz,
    midHighSplitHz,
    dominantFrequencyHz,
    spectralCentroidHz,
    tonality,
    centroid,
    themeColors,
    scheduleDraw,
    orientation,
  ]);

  useEffect(() => () => frames.cancel(paint), [frames, paint]);

  return <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />;
}

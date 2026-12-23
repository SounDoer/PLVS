import { PanelNotice } from "./PanelNotice.jsx";
import { useHistoryColumns } from "../../hooks/useHistoryColumns.js";
import { ChartHoverHud } from "./ChartHoverHud.jsx";
import { panelOrientation, orientationSvgTransform } from "../../math/panelOrientation.js";
import { usePanelPresentation } from "../../workspace/AudioDataContext.jsx";
import { useCallback, useEffect, useRef, useMemo, useState } from "react";
import {
  useFrameData,
  useHistoryData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { cn } from "@/lib/utils";
import { PANEL_MIN_SPECTROGRAM, W_SPECTRUM_Y_AXIS } from "@/lib/shellLayout";
import { buildAdaptiveFreqTicks, rangedFreqToYFrac } from "../../config/scales";
import { useSpectrogramCanvas } from "../../hooks/useSpectrogramCanvas";
import { useSpectrogram3dCanvas } from "../../hooks/useSpectrogram3dCanvas";
import { AxisRail, TimeAxisRail, timeAxisInteraction } from "./AxisRail.jsx";
import { ChartCrosshair } from "./ChartCrosshair.jsx";
import { useAxisViewport } from "../../workspace/axisViewportHooks.js";
import { useAxisActivePulse } from "../../hooks/useAxisActivePulse";
import { useAxisInteraction } from "../../hooks/useAxisInteraction";
import { useCanvasSizeObserver } from "../../hooks/useCanvasBackingStore.js";
import { HISTORY_TIME_TICK_STEPS } from "../../math/historyMath";
import {
  anchorFromPointer,
  computeLogPan,
  panRange,
  zoomRange,
  FREQUENCY_VIEWPORT,
  ZOOM_IN_FACTOR,
  ZOOM_OUT_FACTOR,
} from "../../math/axisInteractionMath.js";
import { unprojectFloor } from "../../math/spectrogram3dProjection.js";
import { hzFromFrac } from "../../math/spectrogramMath.js";
import {
  spectrogramTimeWindow,
  spectrogramRenderTimeWindow,
  resolveStableSpectrogramSampleMs,
} from "../../math/spectrogramTimeline";
import { inspectChart, useChartHover } from "../../hooks/useChartHover";
import { useCtrlHoverState } from "../../hooks/useCtrlHoverState";
import { computeSpectrogramHoverPoint } from "../../math/hoverMath";
import { TimelineLatestEdgeHint } from "./TimelineLatestEdgeHint.jsx";
import { TimelineSelectionEdgeHint } from "./TimelineSelectionEdgeHint.jsx";
import { HIST_SAMPLE_SEC, VISUAL_HIST_SAMPLE_SEC } from "../../hooks/useLoudnessHistory.js";
import { buildSpectrogramLut } from "../../theme/spectrogramColormap.js";
import { selectSpectrogramCanvasTheme } from "../../theme/themeCanvasSelectors.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { EMPTY_SPECTRUM_VIEW } from "../../lib/SpectrumHistorySlab.js";
import { historyRowFraction } from "../../math/historyMath.js";
import { latestHistoryTimestampMs } from "../../lib/historyTimestamps.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import { useEffectiveChannelControls } from "./useEffectiveChannelControls.js";

// A right press already starts a rotation drag, so a right double-click has to be distinguished
// from "rotated out and came back". Both conditions are required: barely moved, and soon after the
// previous right release. The budget is spent within a single press, not between the two presses --
// unlike Win32, two stationary clicks anywhere on the canvas count. A reset is idempotent and
// visible, so the looser rule costs nothing.
const RIGHT_DOUBLE_CLICK_MS = 400;
const RIGHT_DOUBLE_CLICK_SLOP_PX = 4;
/** @param {{compact?: boolean, showAxes?: boolean, className?: string}} props */
export function SpectrogramPanel({ showAxes: axesOverride, className } = {}) {
  const { showAxes, fitContainer } = usePanelPresentation(axesOverride);
  const spectrogramTheme = useResolvedTheme(selectSpectrogramCanvasTheme);
  const { channelCount, spectrumChannelOptions } = useFrameData();
  const {
    panelNotice,
    frequencyMarkerIndex,
    effectiveOffsetSamples,
    visibleSamples,
    selectedOffset,
    setSelectedOffset,
    showSelLine,
    selectionEdge,
    selLineX,
    totalSamples,
    histSourceList,
    readOnly,
    historyChartInteractive,
    onHistoryPointerDown,
    onHistoryPointerMove,
    onHistoryPointerUp,
    onHistoryWheel,
    historyTimeAxisHandlers,
    historyTimeAxisActive,
    historyTimeTicks,
    historyClock,
    fileTimeRange,
    sourceMode,
    running,
    getSpectrogramSnapsForKey,
    snapshotSpectrumByKey,
  } = useHistoryData();
  const { panelControls, onPanelControlsChange, panelVisible } = usePanelInstanceData();
  const chartYDragRef = useRef(null);
  const rotateDragRef = useRef(null);
  const lastRightUpRef = useRef(null);
  // Published by useSpectrogram3dCanvas on every repaint; pointer handlers read it to unproject a
  // cursor position back onto the floor plane (see cursorToFloor below).
  const projectionRef = useRef(null);
  const normalizedPanelControls = useMemo(
    () => normalizePanelControls(panelControls),
    [panelControls]
  );
  const spectrogramMode = normalizedPanelControls.spectrogramMode;
  const is3d = spectrogramMode !== "heatmap";
  const orientation = is3d ? "right-to-left" : normalizedPanelControls.spectrogramOrientation;
  const geometry = panelOrientation(orientation);
  const vertical = geometry.vertical;
  // Only Surface moved to WebGL. Lines and the 2D heatmap keep the single 2D canvas, and no mode
  // may have two renderers live at once, so this canvas exists exactly while Surface is showing.
  const isGlSurface = spectrogramMode === "surface";
  const frequencyViewport = useAxisViewport("frequency", {
    minKey: "spectrogramYMinFreq",
    maxKey: "spectrogramYMaxFreq",
  });
  const yMinFreq = frequencyViewport.min;
  const yMaxFreq = frequencyViewport.max;
  const setFrequencyRange = frequencyViewport.setRange;
  const spectrogramYAxis = useAxisInteraction({
    axis: vertical ? "x" : "y",
    min: yMinFreq,
    max: yMaxFreq,
    ...FREQUENCY_VIEWPORT,
    defaultMin: FREQUENCY_VIEWPORT.absMin,
    defaultMax: FREQUENCY_VIEWPORT.absMax,
    onRangeChange: useCallback(
      (newMin, newMax) => {
        setFrequencyRange(newMin, newMax);
      },
      [setFrequencyRange]
    ),
  });
  const {
    active: chartYAxisActive,
    pulse: pulseChartYAxis,
    hold: holdChartYAxis,
    release: releaseChartYAxis,
  } = useAxisActivePulse();
  // Turns a pointer event into the floor-plane coordinate it lands on. Every handler below was
  // written against the 2D projection, where the horizontal screen axis is time and the vertical
  // one is frequency; under the rotated 3D floor neither holds, so interaction has to go through
  // the exact unprojection instead. Returns null outside 3D, or before the first 3D repaint has
  // published a projection.
  //
  // The projection works in the canvas's coordinate system, which the renderer sizes in
  // DEVICE pixels, while pointer events arrive in CSS pixels. Skipping this conversion leaves
  // everything offset on any scaled display.
  const cursorToFloor = useCallback(
    (e) => {
      if (!is3d) return null;
      const proj = projectionRef.current;
      if (!proj) return null;
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0) || !(rect.height > 0)) return null;
      const deviceX = (e.clientX - rect.left) * (canvas.width / rect.width);
      const deviceY = (e.clientY - rect.top) * (canvas.height / rect.height);
      return unprojectFloor(deviceX, deviceY, proj);
    },
    [is3d]
  );
  // useHistoryInteraction's handlers are shared with other panels and read time position straight
  // off clientX, i.e. the 2D-linear layout. In 3D, remap at this call site: translate the cursor
  // into the equivalent 2D horizontal position via the floor-plane tFrac before delegating, rather
  // than touching the shared hook. Object.create keeps currentTarget / button / ctrlKey /
  // preventDefault reachable through the prototype chain, which a shallow spread would drop.
  const toTimeProxyEvent = useCallback((e, floor) => {
    if (!floor) return e;
    const rect = e.currentTarget.getBoundingClientRect();
    const proxy = Object.create(e);
    proxy.clientX = rect.left + floor.tFrac * rect.width;
    return proxy;
  }, []);
  const onSpectrogramChartWheel = useCallback(
    (e) => {
      if (is3d && e.shiftKey && !e.ctrlKey) {
        e.preventDefault();
        // Chrome on Windows delivers a shifted wheel as deltaX, not deltaY -- the horizontal-scroll
        // convention. Reading only deltaY leaves this gesture dead in the shipped app while every
        // synthesised test still passes. Pick by magnitude rather than truthiness: a trackpad can
        // put a noise-scale value on the other axis, and `||` would let that decide the direction.
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (!delta) return;
        // Inverted relative to the other two wheel gestures, and deliberately so. Those zoom a
        // *range*, where scrolling up shrinks the window and the content appears to grow. This
        // scales a *multiplier*, so the same sign would make scrolling up flatten the surface --
        // verified backwards in the real app before this was flipped. Scroll up grows, as it does
        // everywhere else; the constants' names read wrong here for exactly that reason.
        const factor = delta > 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR;
        onPanelControlsChange?.(
          normalizePanelControls({
            ...normalizedPanelControls,
            // The 0.3-3 clamp lives in normalizeSpectrogram3dHeightGain; do not repeat it here.
            spectrogram3dHeightGain: normalizedPanelControls.spectrogram3dHeightGain * factor,
          })
        );
        return;
      }
      if (!e.ctrlKey) {
        onHistoryWheel?.(e);
        return;
      }
      e.preventDefault();
      const floor = cursorToFloor(e);
      // buildYToBand puts maxHz at fFrac 0 and minHz at fFrac 1 (see useSpectrogram3dCanvas), so
      // the anchor's frac is the mirror of fFrac.
      let anchor;
      if (floor) {
        anchor = hzFromFrac(1 - floor.fFrac, yMinFreq, yMaxFreq);
      } else {
        anchor = anchorFromPointer({
          rect: e.currentTarget.getBoundingClientRect(),
          clientY: e.clientY,
          clientX: e.clientX,
          axis: vertical ? "x" : "y",
          scale: FREQUENCY_VIEWPORT.scale,
          min: yMinFreq,
          max: yMaxFreq,
        });
      }
      const next = zoomRange({
        min: yMinFreq,
        max: yMaxFreq,
        ...FREQUENCY_VIEWPORT,
        anchor,
        factor: e.deltaY > 0 ? ZOOM_OUT_FACTOR : ZOOM_IN_FACTOR,
      });
      setFrequencyRange(next.min, next.max);
      pulseChartYAxis();
    },
    [
      cursorToFloor,
      is3d,
      normalizedPanelControls,
      onHistoryWheel,
      onPanelControlsChange,
      pulseChartYAxis,
      setFrequencyRange,
      yMaxFreq,
      yMinFreq,
      vertical,
    ]
  );
  const spectrogramFreqTicks = buildAdaptiveFreqTicks(yMinFreq, yMaxFreq, spectrogramYAxis.axisPx);
  // The y-axis label rail has a fixed width; above 10 kHz it labels only whole kilohertz values.
  const spectrogramRailTicks = buildAdaptiveFreqTicks(yMinFreq, yMaxFreq, spectrogramYAxis.axisPx, {
    wholeKilo: true,
  });
  // The Hardware Display shows the ticks this panel shows.
  // A right-drag rotation is only valid while 3D mode owns the canvas. If 3D View is switched off
  // mid-drag, the held button never delivers a pointerup to this component, so the ref would
  // otherwise strand itself set and keep gating pointer-move away from ordinary 2D handling.
  // Clearing it here -- on unmount too -- guarantees the next pointer move behaves normally.
  useEffect(() => {
    if (!is3d) rotateDragRef.current = null;
    return () => {
      rotateDragRef.current = null;
    };
  }, [is3d]);
  useEffect(
    () => () => {
      chartYDragRef.current = null;
    },
    [orientation]
  );
  const canvasRef = useRef(null);
  // Surface mode only. The terrain and the floor grid are drawn here, UNDER the 2D canvas, which
  // keeps the axis labels and every pointer handler: labels are text and belong on top, and moving
  // the handlers would rewrite interaction that has nothing to do with this renderer. Stacking is
  // DOM order -- this canvas is rendered first -- so it must stay the first child of the chart box.
  const glCanvasRef = useRef(null);
  const [canvasSize, setCanvasSize] = useState(null);
  const [chartDragging, setChartDragging] = useState(null);
  const { isCtrlHover, notePointerMove, notePointerLeave } = useCtrlHoverState();
  // Both modes share the overlay. Only the active painter may resize it.
  useCanvasSizeObserver(canvasRef, { onResize: setCanvasSize });

  // Spectrograms are request-keyed: resolve this panel's key once and read both the live rolling
  // history and the frozen snapshot history for that key only.
  const effectivePanelControls = useEffectiveChannelControls("spectrogram", panelControls);
  const spectrogramKey = spectrumRequestKeyFromControls(effectivePanelControls);
  const snapRef = useMemo(
    () => ({
      get current() {
        return getSpectrogramSnapsForKey?.(spectrogramKey) ?? EMPTY_SPECTRUM_VIEW;
      },
    }),
    [getSpectrogramSnapsForKey, spectrogramKey]
  );

  const selLineSvgX = (selLineX / 600) * 1000;

  let visibleFrequencyMarkers = [];
  const showFrequencyMarkers = channelCount > 2 && (spectrumChannelOptions?.length ?? 0) > 0;
  if (showFrequencyMarkers && frequencyMarkerIndex && visibleSamples > 0 && totalSamples > 0) {
    const newestVisible = totalSamples - 1 - effectiveOffsetSamples;
    const oldestVisible = newestVisible - visibleSamples + 1;
    visibleFrequencyMarkers = frequencyMarkerIndex
      .query(oldestVisible, newestVisible)
      .map(({ marker, logicalIndex }) => ({
        marker,
        x:
          historyRowFraction(
            histSourceList,
            logicalIndex,
            newestVisible,
            visibleSamples,
            sourceMode === "file" ? 0 : HIST_SAMPLE_SEC * 1000
          ) * 1000,
      }));
  }

  const spectrogramSnaps =
    selectedOffset >= 0
      ? (snapshotSpectrumByKey?.[spectrogramKey] ?? EMPTY_SPECTRUM_VIEW)
      : (snapRef.current ?? EMPTY_SPECTRUM_VIEW);
  useHistoryColumns(spectrogramSnaps);
  const activeSpectrogramTheme =
    selectedOffset >= 0 && sourceMode !== "file"
      ? {
          ...spectrogramTheme,
          intensityStops: spectrogramTheme.intensityStopsHistory,
          ink: spectrogramTheme.inkHistory,
          surfaceInk: spectrogramTheme.surfaceInkHistory,
        }
      : spectrogramTheme;
  const colormapLut = useMemo(
    () => buildSpectrogramLut(activeSpectrogramTheme.intensityStops),
    [activeSpectrogramTheme.intensityStops]
  );
  // The 3D waterfall quantises its decimation stride by this period, so it needs the cadence to hold
  // still between updates and matched to a producer's nominal cadence rather than using a raw
  // measurement -- see resolveStableSpectrogramSampleMs. The 2D painter needs it too: its gap test
  // scales with this period, and against the newest interval the same late row was a gap on one
  // repaint and not the next (see spectrogramFrameEndMs).
  const stableSampleMs = resolveStableSpectrogramSampleMs(
    spectrogramSnaps,
    VISUAL_HIST_SAMPLE_SEC * 1000
  );
  // Visible time window from the master (loudness history) timeline; frames are placed by timestamp.
  // Computed inline (not memoized): histSourceList is a stable, mutated-in-place ring reference in
  // live mode, so a useMemo keyed on it never recomputes as data arrives and would freeze the
  // window at its first (empty -> NaN) value. spectrogramTimeWindow is O(1), so recomputing each
  // render is free and keeps the window advancing with live capture.
  const timeWindow = fileTimeRange
    ? { oldestMs: fileTimeRange.startSec * 1000, newestMs: fileTimeRange.endSec * 1000 }
    : spectrogramTimeWindow(
        histSourceList ?? [],
        effectiveOffsetSamples,
        visibleSamples,
        sourceMode === "file" ? undefined : HIST_SAMPLE_SEC * 1000
      );
  const oldestMs = timeWindow?.oldestMs ?? NaN;
  const newestMs = timeWindow?.newestMs ?? NaN;
  const ageReferenceMs = latestHistoryTimestampMs(histSourceList) ?? newestMs;
  // The shared timeline advances at ~10 Hz, while this panel already receives timestamped visual
  // rows at 25 Hz. At the live edge only, let the canvas use that finer clock (bounded to one
  // history interval) so motion does not wait for the next master row. Axes, hover, markers, file
  // analysis, paused history, and scrubbed/offset views continue to use the unchanged master window.
  const canAdvancePaintWindow =
    sourceMode === "live" && running === true && selectedOffset < 0 && effectiveOffsetSamples <= 0;
  const paintTimeWindow = canAdvancePaintWindow
    ? spectrogramRenderTimeWindow(timeWindow, spectrogramSnaps, HIST_SAMPLE_SEC * 1000)
    : timeWindow;
  const paintOldestMs = paintTimeWindow?.oldestMs ?? NaN;
  const paintNewestMs = paintTimeWindow?.newestMs ?? NaN;
  const heatmapCache = useSpectrogramCanvas({
    onPaint: () => refreshSpectrogramHover(),
    orientation,
    canvasRef,
    snapRef,
    oldestMs: paintOldestMs,
    newestMs: paintNewestMs,
    sampleMs: stableSampleMs,
    selectedOffset,
    frozenSnaps: selectedOffset >= 0 ? spectrogramSnaps : null,
    colormapLut,
    minHz: yMinFreq,
    maxHz: yMaxFreq,
    dbFloor: normalizedPanelControls.spectrogramDbFloor,
    tiltDbPerOctave: normalizedPanelControls.spectrumTiltDbPerOctave,
    sourceVersion: spectrogramSnaps.version,
    canvasSize,
    enabled: !is3d && panelVisible !== false,
  });
  const surfaceUnavailable = useSpectrogram3dCanvas({
    canvasRef,
    glCanvasRef,
    snapRef,
    projectionRef,
    oldestMs: paintOldestMs,
    newestMs: paintNewestMs,
    sampleMs: stableSampleMs,
    selectedOffset,
    selectionXFrac: selLineX / 600,
    frozenSnaps: selectedOffset >= 0 ? spectrogramSnaps : null,
    colormapLut,
    minHz: yMinFreq,
    maxHz: yMaxFreq,
    dbFloor: normalizedPanelControls.spectrogramDbFloor,
    tiltDbPerOctave: normalizedPanelControls.spectrumTiltDbPerOctave,
    azimuthDeg: normalizedPanelControls.spectrogram3dAzimuthDeg,
    elevationDeg: normalizedPanelControls.spectrogram3dElevationDeg,
    heightGain: normalizedPanelControls.spectrogram3dHeightGain,
    colorize: normalizedPanelControls.spectrogram3dColorize,
    floor: normalizedPanelControls.spectrogram3dFloor,
    mode: spectrogramMode,
    themeColors: activeSpectrogramTheme,
    sourceVersion: spectrogramSnaps.version,
    canvasSize,
    enabled: is3d && panelVisible !== false,
  });
  const {
    hover: spectrogramHover,
    refresh: refreshSpectrogramHover,
    onMove: onSpectrogramHoverMove,
    onLeave: onSpectrogramHoverLeave,
  } = useChartHover((xFrac, yFrac) => {
    if (is3d) return null;
    if (!readOnly && !historyChartInteractive) return null;
    const markerNotes = [
      ...visibleFrequencyMarkers.map(({ marker, x }) => ({
        xFrac: x / 1000,
        label: `${marker.from} -> ${marker.to}`,
      })),
    ];
    return computeSpectrogramHoverPoint(
      geometry.fromScreen(xFrac, yFrac).time,
      1 - geometry.fromScreen(xFrac, yFrac).value,
      spectrogramSnaps,
      oldestMs,
      newestMs,
      stableSampleMs,
      markerNotes,
      yMinFreq,
      yMaxFreq,
      ageReferenceMs,
      sourceMode === "file",
      heatmapCache?.current,
      normalizedPanelControls.spectrumTiltDbPerOctave
    );
  }, `${sourceMode}:${orientation}:${is3d}:${spectrogramSnaps.version}:${oldestMs}:${newestMs}:${ageReferenceMs}:${stableSampleMs}:${yMinFreq}:${yMaxFreq}:${visibleFrequencyMarkers.length}:${normalizedPanelControls.spectrumTiltDbPerOctave}`);
  const onSpectrogramChartPointerDown = useCallback(
    (e) => {
      if (is3d && e.button === 2) {
        e.currentTarget.setPointerCapture(e.pointerId);
        rotateDragRef.current = {
          x: e.clientX,
          y: e.clientY,
          downX: e.clientX,
          downY: e.clientY,
          azimuthDeg: normalizedPanelControls.spectrogram3dAzimuthDeg,
          elevationDeg: normalizedPanelControls.spectrogram3dElevationDeg,
        };
        return;
      }
      const floor = cursorToFloor(e);
      if (e.ctrlKey && e.button === 0) {
        chartYDragRef.current = {
          startY: vertical ? e.clientX : e.clientY,
          // In 3D, floor.fFrac at drag start anchors the pan (see the pointer-move branch below);
          // in 2D this stays null and the branch there falls back to the plain pixel delta.
          startFFrac: floor ? floor.fFrac : null,
          min: yMinFreq,
          max: yMaxFreq,
        };
        setChartDragging(orientation);
        holdChartYAxis();
      }
      onHistoryPointerDown?.(toTimeProxyEvent(e, floor));
    },
    [
      cursorToFloor,
      holdChartYAxis,
      is3d,
      normalizedPanelControls.spectrogram3dAzimuthDeg,
      normalizedPanelControls.spectrogram3dElevationDeg,
      yMaxFreq,
      yMinFreq,
      onHistoryPointerDown,
      toTimeProxyEvent,
      vertical,
      orientation,
    ]
  );
  const onSpectrogramChartPointerMove = useCallback(
    (e) => {
      const rotate = rotateDragRef.current;
      if (rotate && is3d) {
        onPanelControlsChange?.(
          normalizePanelControls({
            ...normalizedPanelControls,
            spectrogram3dAzimuthDeg: rotate.azimuthDeg + (e.clientX - rotate.x) * 0.4,
            spectrogram3dElevationDeg: rotate.elevationDeg - (e.clientY - rotate.y) * 0.3,
          })
        );
        return;
      }
      notePointerMove(e);
      const floor = cursorToFloor(e);
      onHistoryPointerMove?.(toTimeProxyEvent(e, floor));
      const drag = chartYDragRef.current;
      if (drag) {
        let next;
        if (drag.startFFrac != null && floor) {
          // Same pan math as the 2D branch below (a rigid shift of the log-frequency range), but
          // driven by the floor-plane fFrac delta instead of a screen-pixel delta: fFrac runs 0 at
          // maxHz to 1 at minHz, the same orientation pixelToLogValue's frac uses inverted, so the
          // two are equivalent once deltaPx/axisPx is replaced by (fFracNow - fFracStart)/1.
          next = computeLogPan({
            min: drag.min,
            max: drag.max,
            absMin: FREQUENCY_VIEWPORT.absMin,
            absMax: FREQUENCY_VIEWPORT.absMax,
            deltaPx: floor.fFrac - drag.startFFrac,
            axisPx: 1,
          });
        } else {
          const rect = e.currentTarget.getBoundingClientRect();
          next = panRange({
            min: drag.min,
            max: drag.max,
            ...FREQUENCY_VIEWPORT,
            deltaPx: vertical ? drag.startY - e.clientX : e.clientY - drag.startY,
            axisPx: Math.max(1, vertical ? rect.width : rect.height),
          });
        }
        setFrequencyRange(next.min, next.max);
        holdChartYAxis();
        return;
      }
      onSpectrogramHoverMove(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
    },
    [
      cursorToFloor,
      holdChartYAxis,
      is3d,
      notePointerMove,
      normalizedPanelControls,
      onHistoryPointerMove,
      onPanelControlsChange,
      onSpectrogramHoverMove,
      setFrequencyRange,
      toTimeProxyEvent,
      vertical,
    ]
  );
  const onSpectrogramChartPointerUp = useCallback(
    (e) => {
      const rotate = rotateDragRef.current;
      rotateDragRef.current = null;
      chartYDragRef.current = null;
      setChartDragging(null);
      releaseChartYAxis();

      if (is3d && e.button === 2) {
        const moved =
          rotate == null ||
          Math.abs(e.clientX - rotate.downX) > RIGHT_DOUBLE_CLICK_SLOP_PX ||
          Math.abs(e.clientY - rotate.downY) > RIGHT_DOUBLE_CLICK_SLOP_PX;
        const now = Date.now();
        const previous = lastRightUpRef.current;
        lastRightUpRef.current = moved ? null : now;
        if (!moved && previous != null && now - previous <= RIGHT_DOUBLE_CLICK_MS) {
          lastRightUpRef.current = null;
          onPanelControlsChange?.(
            normalizePanelControls({
              ...normalizedPanelControls,
              spectrogram3dAzimuthDeg: DEFAULT_PANEL_CONTROLS.spectrogram3dAzimuthDeg,
              spectrogram3dElevationDeg: DEFAULT_PANEL_CONTROLS.spectrogram3dElevationDeg,
            })
          );
        }
        // Skipping onHistoryPointerUp is safe, not an oversight: the shared handler is left-button
        // driven, and in 3D the right-button pointer-down returns before onHistoryPointerDown ever
        // runs, so there is no drag mode for it to clear. Implicit pointer capture releases itself
        // when the button state empties.
        return;
      }

      onHistoryPointerUp?.(e);
    },
    [is3d, normalizedPanelControls, onHistoryPointerUp, onPanelControlsChange, releaseChartYAxis]
  );

  return (
    <div
      data-chart-hud-boundary
      className={cn(
        !fitContainer && PANEL_MIN_SPECTROGRAM,
        "relative flex min-h-0 flex-1 flex-col overflow-hidden py-[var(--ui-space-1)] pl-[var(--ui-space-2)] pr-[var(--ui-space-2)]",
        className
      )}
    >
      <PanelNotice unavailable={surfaceUnavailable ? "3D Surface unavailable" : undefined}>
        {panelNotice}
      </PanelNotice>
      <div className="flex min-h-0 flex-1 flex-col gap-0">
        <div
          className={cn(
            !showAxes && "!grid-cols-1 !grid-rows-[minmax(0,1fr)]",
            "grid min-h-0 flex-1 grid-cols-[var(--ui-chart-y-axis-rail-w)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_var(--ui-chart-x-axis-row-h)] gap-x-[var(--ui-space-1)] gap-y-[var(--ui-space-1)] items-stretch"
          )}
        >
          {/* Y-axis: frequency, in both view modes. In 3D the ticks state the range on screen and
              not a position -- the floor covers only part of the canvas height and sits at whatever
              azimuth the user has rotated to, so a tick's vertical position means nothing there.
              That is accepted, not an oversight; see the axes-and-gestures design. */}
          {showAxes && (
            <AxisRail
              axis={vertical ? "x" : "y"}
              style={vertical ? { gridColumn: 2, gridRow: 2 } : undefined}
              className={cn(!vertical && W_SPECTRUM_Y_AXIS, "min-h-0 shrink-0")}
              interaction={spectrogramYAxis}
              active={chartYAxisActive}
              ticks={(vertical ? spectrogramFreqTicks : spectrogramRailTicks).map(
                ({ v: hz, lb: label }) => ({
                  key: hz,
                  label,
                  frac: vertical
                    ? 1 - rangedFreqToYFrac(hz, yMinFreq, yMaxFreq)
                    : rangedFreqToYFrac(hz, yMinFreq, yMaxFreq),
                })
              )}
            />
          )}

          {/* Canvas chart */}
          <div
            className="relative min-h-0 min-w-0"
            style={{ gridColumn: showAxes ? 2 : 1, gridRow: 1 }}
            ref={showAxes ? undefined : spectrogramYAxis.axisRef}
          >
            <div className="relative min-h-0 h-full">
              {isGlSurface ? (
                <canvas
                  data-spectrogram-gl=""
                  ref={glCanvasRef}
                  className="pointer-events-none absolute inset-0 h-full w-full"
                />
              ) : null}
              <canvas
                ref={canvasRef}
                style={{
                  cursor: historyChartInteractive
                    ? chartDragging === orientation
                      ? "grabbing"
                      : isCtrlHover
                        ? "grab"
                        : "crosshair"
                    : "default",
                }}
                className={cn(
                  "absolute inset-0 h-full w-full",
                  !readOnly && !historyChartInteractive && "pointer-events-none"
                )}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={
                  readOnly ? inspectChart(onSpectrogramHoverMove) : onSpectrogramChartPointerDown
                }
                onPointerMove={
                  readOnly ? inspectChart(onSpectrogramHoverMove) : onSpectrogramChartPointerMove
                }
                onPointerLeave={(event) => {
                  if (readOnly && event.pointerType === "touch") return;
                  notePointerLeave();
                  onSpectrogramHoverLeave?.();
                }}
                onPointerUp={readOnly ? undefined : onSpectrogramChartPointerUp}
                onPointerCancel={readOnly ? undefined : onSpectrogramChartPointerUp}
                onWheel={readOnly ? undefined : onSpectrogramChartWheel}
                onDoubleClick={() => {
                  if (!historyChartInteractive) return;
                  setSelectedOffset(-1);
                }}
              />
              {!is3d &&
              ((selectedOffset >= 0 && showSelLine) || visibleFrequencyMarkers.length > 0) ? (
                <svg
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  <g transform={orientationSvgTransform(orientation, 1000, 1000)}>
                    {visibleFrequencyMarkers.map(({ marker, x }) => (
                      <line
                        key={`${x}-${marker.from}-${marker.to}`}
                        x1={x}
                        x2={x}
                        y1={0}
                        y2={1000}
                        data-frequency-change=""
                        stroke="var(--muted-foreground)"
                        strokeWidth="var(--ui-chart-guide-width)"
                        strokeDasharray="var(--ui-chart-dash)"
                        vectorEffect="non-scaling-stroke"
                      >
                        <title>{`Frequency channel changed: ${marker.from} -> ${marker.to}`}</title>
                      </line>
                    ))}
                    {selectedOffset >= 0 && showSelLine ? (
                      <line
                        x1={selLineSvgX}
                        x2={selLineSvgX}
                        y1={0}
                        y2={1000}
                        data-time-selection=""
                        stroke={spectrogramTheme.selection}
                        strokeWidth="var(--ui-chart-guide-width)"
                        strokeDasharray="var(--ui-chart-dash)"
                        vectorEffect="non-scaling-stroke"
                      />
                    ) : null}
                  </g>
                </svg>
              ) : null}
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
                color={spectrogramTheme.selection}
              />
              {spectrogramHover && (
                <div className="pointer-events-none absolute inset-0">
                  <ChartCrosshair
                    leftPct={
                      geometry.toScreen(
                        spectrogramHover.leftPct / 100,
                        1 - spectrogramHover.topPct / 100
                      ).x * 100
                    }
                    topPct={
                      geometry.toScreen(
                        spectrogramHover.leftPct / 100,
                        1 - spectrogramHover.topPct / 100
                      ).y * 100
                    }
                  />
                  {/* Popover */}
                  <ChartHoverHud>
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {spectrogramHover.timeLabel}
                    </div>
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {spectrogramHover.freqLabel}
                    </div>
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {spectrogramHover.dbLabel}
                    </div>
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {spectrogramHover.noteLabel}
                    </div>
                    {spectrogramHover.markerNoteLabel ? (
                      <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                        {spectrogramHover.markerNoteLabel}
                      </div>
                    ) : null}
                  </ChartHoverHud>
                </div>
              )}
            </div>
          </div>

          {showAxes && (
            <>
              <div style={{ gridColumn: 1, gridRow: 2 }} />
              <TimeAxisRail
                clock={historyClock}
                reverse={geometry.reversed}
                axis={vertical ? "y" : "x"}
                style={vertical ? { gridColumn: 1, gridRow: 1 } : { gridColumn: 2, gridRow: 2 }}
                className={vertical ? "min-h-0" : "h-[var(--ui-chart-x-axis-row-h)] w-full"}
                interaction={timeAxisInteraction(historyTimeAxisHandlers, vertical)}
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
            </>
          )}
        </div>
      </div>
    </div>
  );
}

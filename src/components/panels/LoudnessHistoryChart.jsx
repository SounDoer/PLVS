import { inspectChart } from "../../hooks/useChartHover.js";
import { ChartHoverHud } from "./ChartHoverHud.jsx";
import { panelOrientation, orientationSvgTransform } from "../../math/panelOrientation.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { loudnessTraceGradientStops } from "@/lib/loudnessTraceColor.js";
import { RuleGradient } from "./LoudnessRuleGradient.jsx";
import { buildAdaptiveDbTicks, loudnessFromTopFrac } from "../../config/scales";
import { useAxisActivePulse } from "../../hooks/useAxisActivePulse";
import { useAxisInteraction } from "../../hooks/useAxisInteraction";
import { useCtrlHoverState } from "../../hooks/useCtrlHoverState";
import { AxisRail, TimeAxisRail, timeAxisInteraction } from "./AxisRail.jsx";
import { ChartCrosshair } from "./ChartCrosshair.jsx";
import { TimelineLatestEdgeHint } from "./TimelineLatestEdgeHint.jsx";
import { TimelineSelectionEdgeHint } from "./TimelineSelectionEdgeHint.jsx";
import { ChartGrid } from "./ChartGrid.jsx";
import {
  anchorFromPointer,
  panRange,
  zoomRange,
  ZOOM_IN_FACTOR,
  ZOOM_OUT_FACTOR,
} from "../../math/axisInteractionMath.js";

// Both the y axis rail and the plot area edit this range, so the bounds live in one place.
const LOUDNESS_Y_VIEWPORT = { absMin: -64, absMax: 0, minSpan: 12, scale: "linear" };

const METRIC_NUMERIC = "font-[family-name:var(--ui-font-mono)] tabular-nums";

/**
 * @param {{
 *   orientation?: string,
 *   showAxes?: boolean,
 *   plotAreaRef: { current: any },
 *   historyYAxisTicks?: any[],
 *   suppressEmpty?: boolean,
 *   loudnessYMinDb?: number,
 *   loudnessYMaxDb?: number,
 *   onLoudnessYRangeChange: (...args: any[]) => any,
 *   readOnly?:boolean,
 *   historyChartInteractive: boolean,
 *   setSelectedOffset: (...args: any[]) => any,
 *   holdHistoryHud: (...args: any[]) => any,
 *   showHistoryHud: (...args: any[]) => any,
 *   onHistoryWheel: (...args: any[]) => any,
 *   onHistoryPointerDown: (...args: any[]) => any,
 *   onHistoryPointerMove: (...args: any[]) => any,
 *   onHistoryPointerUp: (...args: any[]) => any,
 *   historyTimeAxisHandlers: Record<string, any>,
 *   isTimeAxisActive?: boolean,
 *   loudnessHistoryVisibleLayerIds?: string[],
 *   gridVisible?: boolean,
 *   displayHistoryPathM: string,
 *   displayHistoryPathST: string,
 *   selectedOffset: number,
 *   showSelLine: boolean,
 *   selectionEdge: string | null,
 *   selLineX: number,
 *   historyHover: ReturnType<typeof import("../../math/hoverMath.js").computeHistoryHoverPoint>,
 *   historyTimeTicks: any[],
 *   historyClock?: (fraction:number)=>number,
 *   historyTickSteps: number,
 *   showLatestEdgeHint?: boolean,
 *   referenceLufs: number,
 *   momentaryRules: any[],
 *   shortTermRules: any[],
 *   onHistoryHoverMove: (...args: any[]) => any,
 *   onHistoryHoverLeave: (...args: any[]) => any,
 *   loudnessLayoutKnown: boolean,
 * }} props
 */
export function LoudnessHistoryChart({
  orientation = "right-to-left",
  showAxes = true,
  plotAreaRef,
  historyYAxisTicks: historyYAxisTicksProp,
  suppressEmpty = false,

  loudnessYMinDb = -64,
  loudnessYMaxDb = 0,
  onLoudnessYRangeChange,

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
  isTimeAxisActive = false,
  loudnessHistoryVisibleLayerIds = [],
  gridVisible = false,
  displayHistoryPathM,
  displayHistoryPathST,
  selectedOffset,
  showSelLine,
  selectionEdge,
  selLineX,
  historyHover: hover,
  historyTimeTicks,
  historyClock,
  historyTickSteps,
  showLatestEdgeHint = false,
  referenceLufs,
  momentaryRules,
  shortTermRules,
  onHistoryHoverMove,
  onHistoryHoverLeave,
  loudnessLayoutKnown: _loudnessLayoutKnown,
}) {
  const geometry = panelOrientation(orientation);
  const vertical = geometry.vertical;
  const visibleLayerIds = Array.isArray(loudnessHistoryVisibleLayerIds)
    ? loudnessHistoryVisibleLayerIds
    : [];
  const showMomentary = visibleLayerIds.includes("momentary");
  const showShortTerm = visibleLayerIds.includes("shortTerm");
  // With no active profile there is no reference to draw, so a stale `ref` id must not count as
  // a selected layer -- otherwise the empty state hides behind a layer that renders nothing.
  const referenceSelected = visibleLayerIds.includes("ref") && Number.isFinite(referenceLufs);
  const hasSelectedLayer = showMomentary || showShortTerm || referenceSelected;
  const showReference =
    referenceSelected && referenceLufs >= loudnessYMinDb && referenceLufs <= loudnessYMaxDb;
  const historyHover = showMomentary || showShortTerm ? hover : null;
  const timePct = historyHover
    ? geometry.timePosition(historyHover.leftPct / 100) * 100
    : undefined;
  const valuePct = historyHover?.topPct ?? undefined;
  const plotId = useId();
  const loudnessYRange = useMemo(
    () => ({ min: loudnessYMinDb, max: loudnessYMaxDb }),
    [loudnessYMinDb, loudnessYMaxDb]
  );
  const loudnessYAxis = useAxisInteraction({
    axis: vertical ? "x" : "y",
    min: loudnessYMinDb,
    max: loudnessYMaxDb,
    ...LOUDNESS_Y_VIEWPORT,
    defaultMin: LOUDNESS_Y_VIEWPORT.absMin,
    defaultMax: LOUDNESS_Y_VIEWPORT.absMax,
    onRangeChange: onLoudnessYRangeChange,
  });
  const {
    active: chartYAxisActive,
    pulse: pulseChartYAxis,
    hold: holdChartYAxis,
    release: releaseChartYAxis,
  } = useAxisActivePulse();
  const onChartWheel = useCallback(
    (e) => {
      if (!e.ctrlKey || typeof onLoudnessYRangeChange !== "function") {
        onHistoryWheel?.(e);
        return;
      }
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const next = zoomRange({
        min: loudnessYMinDb,
        max: loudnessYMaxDb,
        ...LOUDNESS_Y_VIEWPORT,
        anchor: anchorFromPointer({
          rect,
          clientY: e.clientY,
          clientX: e.clientX,
          axis: vertical ? "x" : "y",
          scale: LOUDNESS_Y_VIEWPORT.scale,
          min: loudnessYMinDb,
          max: loudnessYMaxDb,
        }),
        factor: e.deltaY > 0 ? ZOOM_OUT_FACTOR : ZOOM_IN_FACTOR,
      });
      onLoudnessYRangeChange(next.min, next.max);
      pulseChartYAxis();
    },
    [
      loudnessYMaxDb,
      loudnessYMinDb,
      onHistoryWheel,
      onLoudnessYRangeChange,
      pulseChartYAxis,
      vertical,
    ]
  );
  const adaptiveHistoryYAxisTicks = useMemo(
    () => buildAdaptiveDbTicks(loudnessYMinDb, loudnessYMaxDb, loudnessYAxis.axisPx),
    [loudnessYMinDb, loudnessYMaxDb, loudnessYAxis.axisPx]
  );
  const historyYAxisTicks = historyYAxisTicksProp ?? adaptiveHistoryYAxisTicks;

  const referenceKey = showReference ? referenceLufs : undefined;
  const [hiddenTicks, setHiddenTicks] = useState(() => new Set());
  const valueTicks = useMemo(() => {
    const ticks = historyYAxisTicks.filter(({ v }) => v !== referenceKey);
    if (referenceKey !== undefined) {
      ticks.push({ v: referenceKey, lb: String(referenceKey) });
      ticks.sort((a, b) => b.v - a.v);
    }
    return ticks.map(({ v, lb }) => ({
      key: v,
      label: lb,
      frac: loudnessFromTopFrac(v, loudnessYRange),
      className: v === referenceKey ? "text-[color:var(--ui-loudness-reference)]" : undefined,
    }));
  }, [historyYAxisTicks, loudnessYRange, referenceKey]);
  const historyGridTicks = useMemo(
    () =>
      valueTicks.filter(({ key }) => key !== referenceKey && (!showAxes || !hiddenTicks.has(key))),
    [valueTicks, referenceKey, showAxes, hiddenTicks]
  );

  const isSnap = selectedOffset >= 0;
  const mStrokeNormal = isSnap
    ? "var(--ui-loudness-momentary-snap)"
    : "var(--ui-loudness-momentary)";
  const stStrokeNormal = isSnap
    ? "var(--ui-loudness-shortterm-snap)"
    : "var(--ui-loudness-shortterm)";
  const refTopFrac = Number.isFinite(referenceLufs)
    ? loudnessFromTopFrac(referenceLufs, loudnessYRange)
    : null;

  // A trace tints where its own rules breach; with no rules (all built-ins) it stays plain.
  const mStops = useMemo(
    () => loudnessTraceGradientStops(momentaryRules, loudnessYRange, mStrokeNormal),
    [momentaryRules, loudnessYRange, mStrokeNormal]
  );
  const stStops = useMemo(
    () => loudnessTraceGradientStops(shortTermRules, loudnessYRange, stStrokeNormal),
    [shortTermRules, loudnessYRange, stStrokeNormal]
  );
  const mGradId = useId().replace(/:/g, "");
  const stGradId = useId().replace(/:/g, "");

  const chartYDragRef = useRef(null);
  const [chartDragging, setChartDragging] = useState(null);
  useEffect(
    () => () => {
      chartYDragRef.current = null;
    },
    [orientation]
  );
  const { isCtrlHover, notePointerMove, notePointerLeave } = useCtrlHoverState();

  const onChartPointerDown = useCallback(
    (e) => {
      if (e.ctrlKey && e.button === 0 && typeof onLoudnessYRangeChange === "function") {
        chartYDragRef.current = {
          startY: vertical ? e.clientX : e.clientY,
          min: loudnessYMinDb,
          max: loudnessYMaxDb,
        };
        setChartDragging(orientation);
        holdChartYAxis();
      }
      onHistoryPointerDown?.(e);
    },
    [
      holdChartYAxis,
      loudnessYMaxDb,
      loudnessYMinDb,
      onHistoryPointerDown,
      onLoudnessYRangeChange,
      vertical,
      orientation,
    ]
  );

  const onChartPointerMove = useCallback(
    (e) => {
      notePointerMove(e);
      onHistoryPointerMove?.(e);
      const drag = chartYDragRef.current;
      if (drag && typeof onLoudnessYRangeChange === "function") {
        const rect = e.currentTarget.getBoundingClientRect();
        const next = panRange({
          min: drag.min,
          max: drag.max,
          ...LOUDNESS_Y_VIEWPORT,
          deltaPx: vertical ? drag.startY - e.clientX : e.clientY - drag.startY,
          axisPx: Math.max(1, vertical ? rect.width : rect.height),
        });
        onLoudnessYRangeChange(next.min, next.max);
        holdChartYAxis();
        return;
      }
      onHistoryHoverMove?.(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
    },
    [
      holdChartYAxis,
      notePointerMove,
      onHistoryHoverMove,
      onHistoryPointerMove,
      onLoudnessYRangeChange,
      vertical,
    ]
  );

  const onChartPointerUp = useCallback(
    (e) => {
      chartYDragRef.current = null;
      setChartDragging(null);
      releaseChartYAxis();
      onHistoryPointerUp?.(e);
    },
    [onHistoryPointerUp, releaseChartYAxis]
  );

  return (
    <div
      data-chart-hud-boundary
      className={cn(
        !showAxes && "!grid-cols-1 !grid-rows-[minmax(0,1fr)]",
        "relative grid min-h-0 h-full grid-cols-[minmax(var(--ui-chart-y-axis-rail-w),max-content)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_var(--ui-chart-x-axis-row-h)] gap-x-[var(--ui-space-1)] gap-y-[var(--ui-space-1)] items-stretch"
      )}
    >
      {/* The invisible copy sizes the left rail for fractional references. */}
      {showAxes && (
        <AxisRail
          axis={vertical ? "x" : "y"}
          style={vertical ? { gridColumn: 2, gridRow: 2 } : undefined}
          inset={!vertical}
          className={cn(
            !vertical &&
              showReference &&
              "before:invisible before:content-[attr(data-axis-reference-key)]",
            "min-h-0 shrink-0"
          )}
          labelPolicy="loudness"
          referenceKey={referenceKey}
          onHiddenChange={setHiddenTicks}
          interaction={loudnessYAxis}
          active={chartYAxisActive}
          ticks={
            vertical ? valueTicks.map((tick) => ({ ...tick, frac: 1 - tick.frac })) : valueTicks
          }
        />
      )}

      {/* Chart area */}
      <div
        data-tour-target="history"
        data-ui-part="history"
        ref={(node) => {
          if (plotAreaRef) plotAreaRef.current = node;
          if (!showAxes) loudnessYAxis.axisRef(node);
        }}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1",
          !readOnly && !historyChartInteractive && "pointer-events-none"
        )}
        style={{
          gridColumn: showAxes ? 2 : 1,
          gridRow: 1,
          cursor: historyChartInteractive
            ? chartDragging === orientation
              ? "grabbing"
              : isCtrlHover
                ? "grab"
                : "crosshair"
            : "default",
        }}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={() => {
          if (!historyChartInteractive) return;
          setSelectedOffset(-1);
          holdHistoryHud(false);
          showHistoryHud(1200);
        }}
        onWheel={readOnly ? undefined : onChartWheel}
        onPointerDown={readOnly ? inspectChart(onHistoryHoverMove) : onChartPointerDown}
        onPointerMove={readOnly ? inspectChart(onHistoryHoverMove) : onChartPointerMove}
        onPointerUp={readOnly ? undefined : onChartPointerUp}
        onPointerCancel={readOnly ? undefined : onChartPointerUp}
        onPointerLeave={(event) => {
          if (readOnly && event.pointerType === "touch") return;
          notePointerLeave();
          onHistoryHoverLeave?.();
        }}
      >
        {/* SVG paths + selection line */}
        <svg
          viewBox="0 0 600 220"
          preserveAspectRatio="none"
          className={cn(
            "relative z-[1] h-full w-full",
            !vertical && "pt-[var(--ui-chart-inset-top)] pb-[var(--ui-space-0)]"
          )}
        >
          <g
            clipPath={`url(#${plotId})`}
            transform={orientationSvgTransform(orientation, 600, 220)}
          >
            <defs>
              <clipPath id={plotId}>
                <rect width="600" height="220" />
              </clipPath>
              {mStops ? <RuleGradient id={mGradId} stops={mStops} /> : null}
              {stStops ? <RuleGradient id={stGradId} stops={stStops} /> : null}
            </defs>
            <ChartGrid
              visible={gridVisible}
              yTicks={historyGridTicks}
              width={600}
              height={220}
              stroke="var(--ui-loudness-grid)"
              name="loudness"
            />
            {/* Reference guide line: the profile's target loudness, drawn only when the `ref` layer
              is on. It judges nothing -- it is a place to aim the eye. Keep it before both data
              traces so collisions preserve the M > ST > Reference visual priority. */}
            {showReference && refTopFrac != null ? (
              <line
                data-testid="loudness-reference-line"
                x1={0}
                x2={600}
                y1={refTopFrac * 220}
                y2={refTopFrac * 220}
                stroke="var(--ui-loudness-reference)"
                strokeWidth="var(--ui-chart-guide-width)"
                strokeDasharray="var(--ui-chart-dash)"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
            {showShortTerm && displayHistoryPathST && (
              <path
                data-testid="loudness-short-term-path"
                d={displayHistoryPathST}
                fill="none"
                stroke={stStops ? `url(#${stGradId})` : stStrokeNormal}
                strokeWidth="var(--ui-chart-trace-width)"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {showMomentary && displayHistoryPathM && (
              <path
                data-testid="loudness-momentary-path"
                d={displayHistoryPathM}
                fill="none"
                stroke={mStops ? `url(#${mGradId})` : mStrokeNormal}
                strokeWidth="var(--ui-chart-trace-width)"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {selectedOffset >= 0 && showSelLine ? (
              <line
                x1={selLineX}
                x2={selLineX}
                y1={0}
                y2={220}
                stroke="var(--ui-loudness-selection)"
                strokeWidth="var(--ui-chart-guide-width)"
                strokeDasharray="var(--ui-chart-dash)"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
          </g>
        </svg>

        {/* Overlays: hover crosshair and inspect HUD */}
        <div
          data-testid="loudness-chart-overlay"
          className={cn(
            "pointer-events-none absolute inset-x-0 z-10",
            vertical ? "inset-y-0" : "top-[var(--ui-chart-inset-top)] bottom-[var(--ui-space-0)]"
          )}
        >
          <TimelineLatestEdgeHint
            active={showLatestEdgeHint}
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
          />
          {!suppressEmpty && !hasSelectedLayer ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[length:var(--ui-font-m)] font-normal text-[color:var(--ui-text-annotation)]">
              No layers selected
            </div>
          ) : null}
          <ChartCrosshair
            leftPct={vertical ? (valuePct == null ? undefined : 100 - valuePct) : timePct}
            topPct={vertical ? timePct : valuePct}
          />
          {historyHover ? (
            <ChartHoverHud>
              <div>
                <span className={METRIC_NUMERIC}>{historyHover.offsetLabel}</span>
              </div>
              {showMomentary && (
                <div style={{ color: mStrokeNormal }}>
                  M{" "}
                  <span className={METRIC_NUMERIC}>
                    {historyHover.momentary != null
                      ? `${historyHover.momentary.toFixed(1)} LUFS`
                      : "-"}
                  </span>
                </div>
              )}
              {showShortTerm && (
                <div style={{ color: stStrokeNormal }}>
                  ST{" "}
                  <span className={METRIC_NUMERIC}>
                    {historyHover.shortTerm != null
                      ? `${historyHover.shortTerm.toFixed(1)} LUFS`
                      : "-"}
                  </span>
                </div>
              )}
            </ChartHoverHud>
          ) : null}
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
            className={vertical ? "min-h-0" : "h-[var(--ui-chart-x-axis-row-h)]"}
            interaction={timeAxisInteraction(historyTimeAxisHandlers, vertical)}
            active={isTimeAxisActive}
            ticks={historyTimeTicks.map((tick, i) => ({
              // Keyed by slot, not by text. A time label changes on almost every update, so a key
              // carrying it made React unmount and remount the tick instead of writing its text --
              // measured at 77 node mutations a second per panel, in three panels.
              key: i,
              label: tick,
              frac: geometry.timePosition(i / historyTickSteps),
            }))}
          />
        </>
      )}
    </div>
  );
}

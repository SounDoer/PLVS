import { useHistoryData, usePanelPresentation } from "../../workspace/AudioDataContext.jsx";
import { Fragment, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { useFrameData, usePanelInstanceData } from "../../workspace/AudioDataContext.jsx";
import { usePeakEnvelope } from "../../hooks/usePeakEnvelope.js";
import { Button } from "../ui/button.jsx";
import { cn } from "@/lib/utils";
import { useHoverTip } from "@/components/HoverTip";
import { W_PEAK_TICKS } from "@/lib/shellLayout";
import {
  LOUDNESS_DB_MAX,
  LOUDNESS_DB_MIN,
  PEAK_DB_MAX,
  PEAK_DB_MIN,
  buildAdaptiveDbTicks,
  rangedFromTopFrac,
} from "../../config/scales";
import { getPeakChannels } from "../../math/peakChannelMath";
import { fmtMetric } from "../../math/formatMath";
import {
  LEVEL_METER_READOUT_OPTIONS,
  levelMeterAxisValue,
  levelMeterChannelReadouts,
  readLevelMeterChoices,
} from "../../lib/levelMeterReadouts.js";
import { normalizePanelControls } from "../../lib/panelControls.js";
import { useAxisInteraction } from "../../hooks/useAxisInteraction";
import {
  useLevelMeterPlaybackMax,
  useLevelMeterPlaybackMaxChannels,
} from "../../hooks/useLevelMeterPlaybackMax.js";
import { useLoudnessProfile } from "../../hooks/LoudnessProfileContext.jsx";
import { levelMeterBackground, levelMeterMarkerStatus } from "../../lib/levelMeterColors.js";
import { loudnessMeterMarkerClass } from "../../lib/loudnessProfileStatusClasses.js";
import {
  axisLabelCenterPx,
  tickOpacityNearMarker,
  holdOpacityNearReadout,
  HOLD_HALF_PX,
} from "../../lib/axisMarkerFade.js";
import { AxisRail, tickPosition } from "./AxisRail.jsx";
import { ChannelLabel, ChannelLabelProbes } from "./ChannelLabel.jsx";
import { useLevelMeterChannelLayout, verticalReadoutOverhang } from "./levelMeterChannelLayout.js";
import { usePanelGestures } from "../../uiNavigation/usePanelGestures.js";

const LEVEL_MODE_META = {
  peak: { label: "Peak", unit: "dBFS" },
  rms: { label: "RMS", unit: "dBFS", field: "rmsDb" },
  momentary: { label: "Momentary", meterLabel: "M", unit: "LUFS", field: "momentary" },
  shortTerm: { label: "Short-term", meterLabel: "ST", unit: "LUFS", field: "shortTerm" },
};

// The marker is placed by an inline `top`, so the endpoints shift the label off that anchor with
// a transform rather than a second positioning property, which would fight the inline one.
const LEVEL_METER_VALUE_MARKER_POSITION = {
  start: "translate-y-0",
  middle: "-translate-y-1/2",
  end: "-translate-y-full",
};

const LEVEL_MARKER_TEXT =
  "whitespace-nowrap font-[family-name:var(--ui-font-mono)] leading-none tabular-nums select-none";
const LEVEL_MARKER_DISPLAY = "text-[length:var(--ui-fs-display)]";
const LEVEL_MARKER_AXIS = "text-[length:var(--ui-fs-axis)]";
const HORIZONTAL_MARKER_EDGE_PX = 1;
// Sized in the marker's own font, not the rail's: five monospace characters at 0.6em each, the
// widest reading fmtMetric prints ("-16.9"). Like the tick labels, the marker may run into the
// panel's left padding and ends half the axis gap into the gap, so the rail holds only the rest.
const LEVEL_METER_Y_AXIS_WITH_MARKER =
  "w-[max(var(--ui-chart-y-axis-rail-w),calc(var(--ui-fs-display)*3-var(--ui-panel-pad-x)-var(--ui-chart-axis-gap)*0.5))] max-w-[100cqw]";
const LEVEL_METER_BAR_INSET_X = "0.1rem";
// One font size step, then nothing: a smaller reading would not be legible. 3em holds the widest
// reading fmtMetric prints, as above; each container's em is the font size it is named for. Bars
// share their width, so every readout of a panel steps together.
const LEVEL_METER_GRID =
  "grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-[var(--ui-chart-axis-gap)]";

/**
 * The number on a bar. It takes the endpoint tick's height, so their centres share a line whatever
 * the two font sizes are.
 *
 * @param {{ text: string, align: string, className?: string, size?: string, reset?: () => void, resetLabel?: string } & Record<string, unknown>} props
 */
function LevelReadout({ text, align, className, reset, resetLabel, size = "display", ...props }) {
  if (size === "hidden") return null;
  const Text = reset ? "button" : "span";
  return (
    <div
      {...props}
      className={cn("@container/readout-axis text-[length:var(--ui-fs-axis)]", className)}
    >
      <div
        className={cn(
          "@container/readout-display flex h-[var(--ui-fs-axis)] items-center text-[length:var(--ui-fs-display)]",
          align
        )}
      >
        <Text
          data-meter-number=""
          {...(reset
            ? {
                type: "button",
                "aria-label": resetLabel,
                onClick: (event) => {
                  event.stopPropagation();
                  reset();
                },
              }
            : {})}
          className={cn(
            reset ? "cursor-pointer" : "cursor-default",
            "select-none whitespace-nowrap font-[family-name:var(--ui-font-mono)] leading-none tabular-nums text-[color:var(--ui-text-annotation)]",
            "hidden text-[length:var(--ui-fs-axis)] @min-[3em]/readout-axis:inline-block",
            size === "display" && "@min-[3em]/readout-display:text-[length:var(--ui-fs-display)]"
          )}
        >
          {text}
        </Text>
      </div>
    </div>
  );
}

// The end of a vertical bar the readout stands at, level with that end's tick.
const LEVEL_READOUT_END = "absolute inset-x-0 top-[var(--ui-chart-inset-top)]";
const LEVEL_READOUT_END_REVERSED = "absolute inset-x-0 bottom-[var(--ui-chart-inset-bottom)]";

function ChannelLayoutProbes({ probesRef, names }) {
  return (
    <div
      ref={probesRef}
      aria-hidden="true"
      className="pointer-events-none invisible absolute inset-0 overflow-hidden"
    >
      <span className="block w-[var(--ui-chart-axis-gap)]" />
      <span className="block w-[var(--ui-chart-y-axis-rail-w)]" />
      <span className="block h-[var(--ui-fs-axis)]" />
      <span className="block h-[var(--ui-fs-display)]" />
      <ChannelLabelProbes names={names} />
    </div>
  );
}

// Clip a full track so layout rounding of the hit target cannot snap the line.
function holdClip(position, horizontal, reversed) {
  const inset = (fraction) =>
    `clamp(0px, ${fraction * 100}% - ${HOLD_HALF_PX}px, 100% - ${2 * HOLD_HALF_PX}px)`;
  const start = inset(reversed ? 1 - position : position);
  const end = inset(reversed ? position : 1 - position);
  return horizontal ? `inset(0 ${end} 0 ${start})` : `inset(${end} 0 ${start} 0)`;
}

function LevelFill({
  value,
  min,
  max,
  background,
  horizontal = false,
  reversed = false,
  lineOpacity = 1,
  peak = undefined,
  clear = undefined,
  profileActive = false,
}) {
  const fraction = (db) => Math.max(0, Math.min(1, (db - min) / (max - min)));
  const level = peak?.bar ?? value;
  const scale = Number.isFinite(level) ? fraction(level) : 0;
  const position = fraction(peak?.line ?? -Infinity);
  const side = horizontal ? (reversed ? "right" : "left") : reversed ? "top" : "bottom";
  const clip = (1 - scale) * 100 + "%";
  const clipPath = horizontal
    ? reversed
      ? `inset(0 0 0 ${clip})`
      : `inset(0 ${clip} 0 0)`
    : reversed
      ? `inset(0 0 ${clip} 0)`
      : `inset(${clip} 0 0 0)`;
  const stop = (e) => e.stopPropagation();
  return (
    <>
      {Number.isFinite(level) && (
        <div className="absolute inset-0 overflow-hidden">
          <div
            data-level-meter-gradient={background}
            className="absolute inset-0"
            style={{ clipPath, backgroundImage: background }}
          />
        </div>
      )}
      {position > scale && (
        <>
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-0 z-10",
              profileActive ? "bg-foreground" : "bg-primary"
            )}
            data-hold-line=""
            style={{ opacity: lineOpacity, clipPath: holdClip(position, horizontal, reversed) }}
          />
          {lineOpacity > 0 && clear && (
            <Button
              variant="ghost"
              aria-label="reset max hold"
              data-hold-target=""
              className={cn(
                "absolute z-10 flex cursor-pointer items-center justify-center border-0 bg-transparent p-0 hover:bg-transparent",
                horizontal ? "inset-y-0 h-full w-3" : "inset-x-0 h-3 w-full"
              )}
              style={{ [side]: `calc(clamp(1px, ${position * 100}%, 100% - 1px) - 0.375rem)` }}
              onMouseDown={stop}
              onPointerDown={stop}
              onDoubleClick={stop}
              onClick={(e) => {
                stop(e);
                clear?.();
              }}
            />
          )}
        </>
      )}
    </>
  );
}

// Keep the hit surface stable while the number fades. Moving from the number
// onto the revealed line must not close the preview or reset a different metric.
function ChannelBar({
  channel,
  peak,
  clear,
  resetReading,
  holdMode,
  range,
  geometry,
  reading,
  readout,
  profileActive,
  reversed,
  background,
  horizontal = false,
  size = "display",
  replaced = false,
  overhang = 0,
}) {
  const [hover, setHover] = useState(null);
  const opacity = holdOpacityNearReadout(peak, range, geometry);
  const lineFaded = opacity < 1;
  const showLine =
    Math.min(peak?.line ?? -Infinity, range.max) > Math.max(peak?.bar ?? -Infinity, range.min);
  const canReset = Boolean(resetReading) && Number.isFinite(reading);
  const hasTip = (hover === "line" && showLine) || (hover === "number" && (lineFaded || canReset));
  const text = formatLevelValue(reading);
  const unit = readout === "truePeakMax" ? "dBTP" : "dBFS";
  const label = LEVEL_METER_READOUT_OPTIONS.find((option) => option.id === readout)?.label;
  const sharedLine = holdMode === "hold";
  const lineLabel = sharedLine ? "Sample Peak Max" : "Decay";
  const includeLine = showLine && (hover === "line" || lineFaded);
  const includeReading = !includeLine || (lineFaded && label !== lineLabel);
  const resetNumber = hover === "number" && canReset;
  const resetLine = clear && includeLine;
  const hint =
    resetNumber || (resetLine && sharedLine)
      ? "Click to reset across all meters"
      : resetLine
        ? "Click to reset"
        : null;
  const tip = hasTip
    ? [
        channel.label,
        includeReading ? label + "  " + text + " " + unit : null,
        includeLine ? lineLabel + "  " + formatLevelValue(peak.line) + " dBFS" : null,
        hint,
      ]
        .filter(Boolean)
        .join("\n")
    : undefined;
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip,
    tipClassName: "whitespace-pre tabular-nums",
  });
  const preview = lineFaded && Boolean(tipNode);
  // A partially faded line still has clearance from the number.
  const hideNumber = preview && opacity === 0;
  const leave = () => {
    setHover(null);
    hideTip();
  };

  function enter(event) {
    const target = event.target.closest("[data-hold-target], [data-meter-number]");
    if (!target) {
      if (hover) leave();
      return;
    }
    const line = target.hasAttribute("data-hold-target");
    if (!line && !lineFaded && !canReset) {
      if (hover) leave();
      return;
    }
    anchorRef.current = target;
    setHover(line ? "line" : "number");
    showTip();
  }
  const fill = (
    <LevelFill
      peak={peak}
      clear={
        clear
          ? () => {
              leave();
              clear();
            }
          : undefined
      }
      lineOpacity={preview ? 1 : opacity}
      profileActive={profileActive}
      horizontal={horizontal}
      reversed={reversed}
      value={channel.valueDb}
      min={range.min}
      max={range.max}
      background={background}
    />
  );
  const number = (
    <LevelReadout
      {...(horizontal ? { "data-level-value": true } : { "data-peak-value": true })}
      size={size}
      resetLabel={"reset " + label?.toLowerCase() + " from readout"}
      reset={
        canReset
          ? () => {
              leave();
              resetReading();
            }
          : undefined
      }
      style={{ opacity: hideNumber ? 0 : 1, marginInline: overhang ? -overhang : undefined }}
      text={text}
      align={horizontal ? (reversed ? "justify-start" : "justify-end") : "justify-center"}
      className={horizontal ? "w-full" : reversed ? LEVEL_READOUT_END_REVERSED : LEVEL_READOUT_END}
    />
  );
  return (
    <div
      className={
        horizontal
          ? "@container relative min-h-0 min-w-0"
          : "@container relative h-full min-h-0 p-0"
      }
      data-level-meter-bar-region={horizontal || undefined}
      onMouseOver={enter}
      onMouseLeave={leave}
      onBlur={leave}
      onFocus={enter}
    >
      {horizontal ? (
        fill
      ) : (
        <div
          data-level-meter-bar-fill
          data-level-meter-fill-value={formatLevelValue(channel.valueDb)}
          className="absolute inset-x-0 bottom-[var(--ui-chart-inset-bottom)] top-[var(--ui-chart-inset-top)]"
        >
          {fill}
        </div>
      )}
      {!replaced &&
        (horizontal ? (
          <div data-level-readout-wrap className="relative flex h-full items-center px-1">
            {number}
          </div>
        ) : (
          number
        ))}
      {tipNode}
    </div>
  );
}

/**
 * @param {number} value
 */
function formatLevelValue(value) {
  return fmtMetric(value);
}

/// Where a readout marker sits on the axis, or null for a reading with nothing printable --
/// silence, or the out-of-range sentinel -- which has no position worth pinning. A printable
/// value outside the axis range keeps a position at the nearest endpoint.
function axisMarkerPlacement(value, yRange, reversed = false) {
  if (!Number.isFinite(value) || formatLevelValue(value) === "-") return null;
  const clamped = Math.max(yRange.min, Math.min(yRange.max, value));
  const frac = rangedFromTopFrac(clamped, yRange.min, yRange.max);
  return {
    frac: reversed ? 1 - frac : frac,
    position: clamped === value ? "middle" : value > yRange.max !== reversed ? "start" : "end",
  };
}

/** @typedef {{ size: "display" | "axis" | "hidden", width: number }} LevelMarkerFit */

function useLevelMarkerFit(edgePx = 0, constrainHeight = false) {
  const [probes, probeRef] = useState(/** @type {HTMLSpanElement | null} */ (null));
  const [fit, setFit] = useState(/** @type {LevelMarkerFit | null} */ (null));

  useLayoutEffect(() => {
    if (!probes) return undefined;
    const rail = probes.parentElement;
    const [display, axis] = probes.children;
    const measure = () => {
      const displayRect = display.getBoundingClientRect();
      const axisRect = axis.getBoundingClientRect();
      const displayWidth = displayRect.width;
      const axisWidth = axisRect.width;
      if (!(displayWidth > 0 && axisWidth > 0)) return;
      const { width, height } = rail.getBoundingClientRect();
      const available = width - 2 * edgePx;
      const size =
        displayWidth <= available && (!constrainHeight || displayRect.height <= height)
          ? "display"
          : axisWidth <= available && (!constrainHeight || axisRect.height <= height)
            ? "axis"
            : "hidden";
      const fittedWidth = size === "display" ? displayWidth : size === "axis" ? axisWidth : 0;
      setFit((current) =>
        current?.size === size && current.width === fittedWidth
          ? current
          : { size, width: fittedWidth }
      );
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(rail);
    observer?.observe(display);
    observer?.observe(axis);
    return () => observer?.disconnect();
  }, [probes, edgePx, constrainHeight]);

  return { probeRef, fit: probes ? fit : null };
}

/** @param {{ text: string, arrow?: string, arrowFirst?: boolean, edge?: string, measure?: boolean }} props */
function LevelMarkerLabel({ text, arrow, arrowFirst, edge, measure }) {
  const value = measure ? (
    <span data-glyph={text} className="before:content-[attr(data-glyph)]" />
  ) : (
    text
  );
  const indicator = arrow ? (
    <span
      aria-hidden="true"
      data-marker-out-of-range={measure ? undefined : edge}
      data-glyph={measure ? arrow : undefined}
      className={cn(
        arrowFirst ? "mr-[0.3ch]" : "ml-[0.3ch]",
        measure && "before:content-[attr(data-glyph)]"
      )}
    >
      {measure ? null : arrow}
    </span>
  ) : null;

  return arrowFirst ? (
    <>
      {indicator}
      {value}
    </>
  ) : (
    <>
      {value}
      {indicator}
    </>
  );
}

/** @param {{ probeRef: import("react").Ref<HTMLSpanElement>, label: Parameters<typeof LevelMarkerLabel>[0] }} props */
function LevelMarkerProbes({ probeRef, label }) {
  // Intrinsic widths stay measurable at both sizes, even when the actual marker is hidden.
  return (
    <span
      ref={probeRef}
      aria-hidden="true"
      data-level-marker-probes=""
      className="pointer-events-none invisible absolute left-0 top-0 size-0 overflow-hidden"
    >
      {[LEVEL_MARKER_DISPLAY, LEVEL_MARKER_AXIS].map((size) => (
        <span key={size} className={cn("absolute left-0 top-0 w-max", size, LEVEL_MARKER_TEXT)}>
          <LevelMarkerLabel {...label} measure />
        </span>
      ))}
    </span>
  );
}

/// Measures the vertical track for marker fading. Both label kinds are
/// `leading-none`, so each is exactly as tall as its font size; reading those off the track keeps
/// the fade in step with the interface size setting. Pass `trackRef` as the track's ref.
function useAxisTrackMetrics() {
  const [track, trackRef] = useState(null);
  const [metrics, setMetrics] = useState(null);

  useLayoutEffect(() => {
    if (!track) return undefined;
    const measure = () => {
      const style = getComputedStyle(track);
      const trackPx = track.getBoundingClientRect().height;
      const tickPx = parseFloat(style.fontSize);
      const markerPx = parseFloat(style.getPropertyValue("--ui-fs-display"));
      if (!(trackPx > 0 && tickPx > 0 && markerPx > 0)) return;
      setMetrics((prev) =>
        prev?.trackPx === trackPx && prev.tickPx === tickPx && prev.markerPx === markerPx
          ? prev
          : { trackPx, tickPx, markerPx }
      );
    };
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    // A font size change also resizes the track: the rail it fills is sized in `ch`.
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
  }, [track]);

  return { trackRef, metrics };
}

/// The marker shares the ticks' right-aligned column, so a tick near the reading would print
/// underneath it. Those ticks fade by how far they clear the marker -- continuously, so a live
/// reading drifting around a tick never makes it blink.
function levelMeterAxisTicks(ticks, yRange, marker, metrics, reversed, fit) {
  const markerPx = fit?.size === "axis" ? metrics?.tickPx : metrics?.markerPx;
  const markerCenterPx =
    marker && metrics && fit?.size !== "hidden"
      ? axisLabelCenterPx(marker.position, marker.frac, metrics.trackPx, markerPx)
      : null;
  const fraction = (value) => {
    const top = rangedFromTopFrac(value, yRange.min, yRange.max);
    return reversed ? 1 - top : top;
  };
  return ticks.map(({ v, lb }, index) => {
    const frac = fraction(v);
    const tick = { key: v, label: lb, frac };
    if (markerCenterPx == null) return tick;
    const tickCenterPx = axisLabelCenterPx(
      tickPosition(index, frac, ticks.length),
      frac,
      metrics.trackPx,
      metrics.tickPx
    );
    const opacity = tickOpacityNearMarker(tickCenterPx, metrics.tickPx, markerCenterPx, markerPx);
    return opacity < 1 ? { ...tick, opacity: Math.round(opacity * 100) / 100 } : tick;
  });
}

/**
 * @param {{
 *   value: number,
 *   reversed?: boolean,
 *   yRange: { min: number, max: number },
 *   dataAttribute?: string,
 *   className: string,
 *   fit: LevelMarkerFit | null,
 *   probeRef: import("react").Ref<HTMLSpanElement>,
 *   loudnessStatus?: string,
 *   onReset?: (...args: any[]) => any,
 *   tooltip?: string,
 * }} props
 */
function AxisValueMarker({
  reversed = false,
  value,
  yRange,
  dataAttribute = "data-level-value-marker",
  className,
  fit,
  probeRef,
  loudnessStatus,
  onReset,
  tooltip,
}) {
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip: fit?.size !== "hidden" ? tooltip : undefined,
    side: "bottom",
  });
  const placement = axisMarkerPlacement(value, yRange, reversed);
  if (!placement) return null;
  const { frac, position } = placement;
  const outOfRange = position !== "middle";
  const label = {
    text: formatLevelValue(value),
    ...(outOfRange && {
      arrow: value > yRange.max !== reversed ? "▲" : "▼",
      edge: value > yRange.max ? "above" : "below",
    }),
  };

  // Stops the click from reaching the y-axis drag/zoom handlers underneath.
  const stopAxisInteraction = onReset ? (e) => e.stopPropagation() : undefined;

  return (
    <span
      className={cn(
        // The marker's room: the rail, the panel's left padding and half the axis gap, as the tick
        // labels have.
        "pointer-events-none absolute inset-y-0 -left-[var(--ui-panel-pad-x)] font-semibold",
        // An endpoint arrow can use the space before the bar without changing the tick column.
        outOfRange
          ? "w-[calc(100%+var(--ui-panel-pad-x)+var(--ui-chart-axis-gap))]"
          : "w-[calc(100%+var(--ui-panel-pad-x)+var(--ui-chart-axis-gap)*0.5)]"
      )}
    >
      <LevelMarkerProbes probeRef={probeRef} label={label} />
      {fit?.size !== "hidden" && (
        <span
          {...{ [dataAttribute]: "" }}
          data-level-marker-size={fit?.size ?? "display"}
          data-loudness-status={loudnessStatus}
          ref={tooltip ? anchorRef : undefined}
          role={onReset ? "button" : undefined}
          tabIndex={onReset ? 0 : undefined}
          aria-label={tooltip}
          className={cn(
            tooltip && "pointer-events-auto",
            onReset && "cursor-pointer",
            "absolute right-0 z-10 text-right text-primary",
            fit?.size === "axis" ? LEVEL_MARKER_AXIS : LEVEL_MARKER_DISPLAY,
            LEVEL_MARKER_TEXT,
            LEVEL_METER_VALUE_MARKER_POSITION[position],
            className
          )}
          style={{ top: `${frac * 100}%` }}
          onMouseDown={stopAxisInteraction}
          onDoubleClick={stopAxisInteraction}
          onClick={
            onReset
              ? (e) => {
                  e.stopPropagation();
                  onReset(e);
                }
              : undefined
          }
          onKeyDown={(event) => {
            if (onReset && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              event.stopPropagation();
              onReset(event);
            }
          }}
          onMouseEnter={tooltip ? showTip : undefined}
          onMouseLeave={tooltip ? hideTip : undefined}
        >
          <LevelMarkerLabel {...label} />
          {tipNode}
        </span>
      )}
    </span>
  );
}

/** @param {{compact?: boolean, showAxes?: boolean, className?: string}} props */
export function LevelMeterPanel({ showAxes: axesOverride, className } = {}) {
  const { showAxes } = usePanelPresentation(axesOverride);
  const {
    displayAudio,
    peakLabelContext,
    hasTpMaxValue,
    onResetTpMax,
    onResetSamplePeakMax,
    peakRuntime,
    livePanelPeaks,
    peakFrozen,
    snapshotPlaybackMax,
    measurementResetEpoch,
  } = useFrameData();
  const { panelId, panelControls, onPanelControlsChange, panelVisible } = usePanelInstanceData();
  const { document: loudnessProfileDocument } = useLoudnessProfile();
  // With no profile the readout markers keep their accent colour; under one they follow the same
  // status the Stats panel shows, so a metric never reads as fine here and hot there.
  const profileActive = Boolean(loudnessProfileDocument);
  const normalizedPanelControls = useMemo(
    () => normalizePanelControls(panelControls),
    [panelControls]
  );
  const levelMeterMode = normalizedPanelControls.levelMeterMode;
  const { readout, axisMarker } = readLevelMeterChoices(normalizedPanelControls);
  const showPlaybackMax = readout === "playbackMax";
  const truePeakMarker =
    axisMarker === "truePeakMax" || (axisMarker === "readout" && readout === "truePeakMax");
  const modeMeta = LEVEL_MODE_META[levelMeterMode] ?? LEVEL_MODE_META.peak;
  const isPeak = levelMeterMode === "peak";
  const isRms = levelMeterMode === "rms";
  const isPeakFamily = isPeak || isRms;
  const onResetTpMaxClick =
    truePeakMarker && onResetTpMax
      ? () => void Promise.resolve(onResetTpMax()).catch(() => {})
      : null;
  // Peak-family modes keep their own dBFS range; the loudness-family modes (M/ST) share the
  // LoudnessPanel's LUFS Y range so zooming one rescales the other.
  const modeDefaults = isPeakFamily
    ? { min: PEAK_DB_MIN, max: PEAK_DB_MAX }
    : { min: LOUDNESS_DB_MIN, max: LOUDNESS_DB_MAX };
  const levelMeterYRange = isPeakFamily
    ? {
        min: normalizedPanelControls.levelMeterYMinDb,
        max: normalizedPanelControls.levelMeterYMaxDb,
      }
    : {
        min: normalizedPanelControls.loudnessYMinDb,
        max: normalizedPanelControls.loudnessYMaxDb,
      };
  const direction = normalizedPanelControls.levelMeterOrientation;
  const horizontal = direction === "left-to-right" || direction === "right-to-left";
  const reversed = direction === "right-to-left" || direction === "top-to-bottom";
  const fillBackground = levelMeterBackground({
    direction: horizontal ? (reversed ? "to left" : "to right") : reversed ? "to bottom" : "to top",
    mode: levelMeterMode,
    controls: normalizedPanelControls,
    profileDocument: loudnessProfileDocument,
    viewMin: levelMeterYRange.min,
    viewMax: levelMeterYRange.max,
  });
  const levelMeterYAxis = useAxisInteraction({
    axis: "y",
    reversed,
    min: levelMeterYRange.min,
    max: levelMeterYRange.max,
    absMin: modeDefaults.min,
    absMax: modeDefaults.max,
    defaultMin: modeDefaults.min,
    defaultMax: modeDefaults.max,
    minSpan: 12,
    scale: "linear",
    onRangeChange: useCallback(
      (newMin, newMax) => {
        const rangeKeys = isPeakFamily
          ? { levelMeterYMinDb: newMin, levelMeterYMaxDb: newMax }
          : { loudnessYMinDb: newMin, loudnessYMaxDb: newMax };
        onPanelControlsChange?.(
          normalizePanelControls({ ...normalizedPanelControls, ...rangeKeys })
        );
      },
      [isPeakFamily, normalizedPanelControls, onPanelControlsChange]
    ),
  });
  const { trackRef: levelMeterTrackRef, metrics: levelMeterTrackMetrics } = useAxisTrackMetrics();
  const { probeRef: verticalMarkerProbe, fit: verticalMarkerFit } = useLevelMarkerFit();
  const levelMeterTicks = buildAdaptiveDbTicks(
    levelMeterYRange.min,
    levelMeterYRange.max,
    levelMeterYAxis.axisPx
  );
  const liveLevelValue = displayAudio?.[modeMeta.field];
  const frozenMax = showPlaybackMax ? snapshotPlaybackMax?.(levelMeterMode) : null;
  const managedPlayback = livePanelPeaks && panelId;
  const playback =
    managedPlayback && !peakFrozen && showPlaybackMax
      ? livePanelPeaks.read(panelId, levelMeterMode)?.tracker?.playbackMax
      : null;
  const playbackMaxValue = useLevelMeterPlaybackMax({
    frozen: !!snapshotPlaybackMax || !!managedPlayback,
    enabled: !isPeakFamily && showPlaybackMax,
    mode: levelMeterMode,
    value: liveLevelValue,
    displayAudio,
  });
  const channels = useMemo(
    () => getPeakChannels(displayAudio, peakLabelContext, isRms ? "rmsDb" : "peakDb"),
    [displayAudio, peakLabelContext, isRms]
  );
  const verticalNames = isPeakFamily
    ? channels.map(({ label }) => label)
    : [modeMeta.meterLabel ?? modeMeta.label];
  const verticalLayout = useLevelMeterChannelLayout(verticalNames, false, !horizontal);
  const labelVisibility = verticalLayout.fit?.visible;
  const showChannelNames = showAxes && (!labelVisibility || labelVisibility.some(Boolean));
  const verticalAxisStyle = {
    maxWidth: `max(0px, calc(100cqw - ${verticalNames.length}px - var(--ui-chart-axis-gap)))`,
  };
  const channelValues = useMemo(() => channels.map((channel) => channel.valueDb), [channels]);
  const holdMode = normalizedPanelControls.levelMeterMaxHold;
  const history = useHistoryData()?.livePeakFrames;
  const motion = usePeakEnvelope({
    history,
    panelId,
    epoch: measurementResetEpoch,
    enabled: isPeak,
    runtime: peakRuntime,
    visible: panelVisible !== false,
    frozen: peakFrozen,
    values: channelValues,
    measurement: displayAudio?.peakDb ?? displayAudio,
    samplePeaks: holdMode === "hold" ? displayAudio?.samplePeakMaxByChannel : undefined,
    release: normalizedPanelControls.levelMeterRelease,
    hold: normalizedPanelControls.levelMeterMaxHold,
    min: levelMeterYRange.min,
  });
  const livePeak = isPeak && !peakFrozen;
  const resetSample =
    livePeak && (holdMode === "hold" || readout === "samplePeakMax") ? onResetSamplePeakMax : null;
  const resetTrue = livePeak && (truePeakMarker || readout === "truePeakMax") ? onResetTpMax : null;
  const clearLine =
    livePeak && holdMode === "decay" ? motion.clear : holdMode === "hold" ? resetSample : null;
  usePanelGestures({
    resetTruePeakMax: resetTrue,
    resetSamplePeakMax: resetSample,
    clearMaxHold: clearLine,
  });
  // The runtime reports failures to the user. Agent Control receives the original rejection.
  const click = (action) => (action ? () => void Promise.resolve(action()).catch(() => {}) : null);
  const peakMotion = {
    levels: motion.levels,
    holdMode,
    clear: click(clearLine),
    resetReading: click(
      readout === "samplePeakMax" ? resetSample : readout === "truePeakMax" ? resetTrue : null
    ),
  };

  const channelPlaybackMax = useLevelMeterPlaybackMaxChannels({
    frozen: !!snapshotPlaybackMax || !!managedPlayback,
    enabled: isPeakFamily && showPlaybackMax,
    mode: levelMeterMode,
    values: channelValues,
  });

  const readoutValue = showPlaybackMax
    ? (frozenMax ?? playback ?? (managedPlayback ? liveLevelValue : playbackMaxValue))
    : liveLevelValue;
  const readings = isPeakFamily
    ? levelMeterChannelReadouts(
        readout,
        channels,
        frozenMax ?? playback ?? (managedPlayback ? [] : channelPlaybackMax),
        displayAudio?.truePeakMaxByChannel,
        displayAudio?.samplePeakMaxByChannel
      )
    : [readoutValue];
  const markerValue = levelMeterAxisValue(
    axisMarker,
    readings,
    hasTpMaxValue ? displayAudio?.tpMax : undefined
  );
  const markerFollowsProfile = truePeakMarker || !isPeakFamily;
  const markerStatus = markerFollowsProfile
    ? levelMeterMarkerStatus(
        loudnessProfileDocument,
        truePeakMarker ? "truePeak" : levelMeterMode,
        markerValue
      )
    : undefined;
  const markerUsesProfile = profileActive && markerFollowsProfile;
  const markerClassName = loudnessMeterMarkerClass(markerStatus, profileActive) ?? "text-primary";
  const markerLoudnessStatus = markerUsesProfile ? (markerStatus ?? "neutral") : "off";
  const markerTooltip = truePeakMarker
    ? `True Peak Max: ${formatLevelValue(markerValue)} dBTP${onResetTpMaxClick ? " · Click to reset" : ""}`
    : undefined;

  if (horizontal)
    return (
      <HorizontalLevelMeter
        {...{
          showAxes,
          className,
          onResetTpMax: onResetTpMaxClick,
          normalizedPanelControls,
          onPanelControlsChange,
          channels,
          peakMotion,
          readout,
          profileActive,
          readings,
          markerValue,
          markerClassName,
          markerLoudnessStatus,
          markerTooltip,
          truePeakMarker,
          liveLevelValue,
          modeMeta,
          isPeakFamily,
          levelMeterYRange,
          modeDefaults,
          fillBackground,
        }}
      />
    );

  if (!isPeakFamily) {
    const placement = axisMarkerPlacement(markerValue, levelMeterYRange, reversed);
    const showMarker = placement !== null;
    const markerVisible = showMarker && verticalMarkerFit?.size !== "hidden";
    const yAxisWidthClass = showMarker
      ? LEVEL_METER_Y_AXIS_WITH_MARKER
      : showAxes
        ? W_PEAK_TICKS
        : "w-0";
    return (
      <div
        className={cn(
          "@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden py-[var(--ui-panel-pad-y)] pl-[var(--ui-panel-pad-x)] pr-[var(--ui-panel-pad-x)]",
          className
        )}
      >
        <ChannelLayoutProbes probesRef={verticalLayout.probesRef} names={verticalNames} />
        <div className="flex min-h-0 flex-1 flex-col gap-0">
          <div
            data-level-meter-grid
            className={cn(LEVEL_METER_GRID, !showAxes && !showMarker && "gap-x-0")}
          >
            <AxisRail
              axis="y"
              referenceKey={isPeakFamily ? 0 : undefined}
              inset
              data-level-meter-y-axis
              scaleProps={{ "data-level-meter-y-axis-scale": true, ref: levelMeterTrackRef }}
              className={cn(yAxisWidthClass, "min-h-0 h-full shrink-0 overflow-visible text-right")}
              style={verticalAxisStyle}
              interaction={showAxes ? levelMeterYAxis : undefined}
              ticks={
                showAxes
                  ? levelMeterAxisTicks(
                      levelMeterTicks,
                      levelMeterYRange,
                      placement,
                      levelMeterTrackMetrics,
                      reversed,
                      verticalMarkerFit
                    )
                  : []
              }
            >
              {showMarker ? (
                <AxisValueMarker
                  reversed={reversed}
                  value={readoutValue}
                  yRange={levelMeterYRange}
                  fit={verticalMarkerFit}
                  probeRef={verticalMarkerProbe}
                  className={markerClassName}
                  loudnessStatus={markerLoudnessStatus}
                />
              ) : null}
            </AxisRail>
            <div
              ref={verticalLayout.barsRef}
              data-level-meter-bar-region
              className="grid grid-cols-[minmax(0,1fr)]"
            >
              <div className="@container relative h-full min-h-0 p-0">
                <div
                  data-level-meter-bar-fill
                  data-level-meter-fill-value={formatLevelValue(liveLevelValue)}
                  className="absolute inset-x-[var(--ui-level-meter-bar-inset-x)] bottom-[var(--ui-chart-inset-bottom)] top-[var(--ui-chart-inset-top)]"
                  style={{
                    "--ui-level-meter-bar-inset-x": LEVEL_METER_BAR_INSET_X,
                  }}
                >
                  <LevelFill
                    reversed={reversed}
                    value={liveLevelValue}
                    min={levelMeterYRange.min}
                    max={levelMeterYRange.max}
                    background={fillBackground}
                  />
                </div>
                {!markerVisible && (
                  <LevelReadout
                    data-level-value
                    text={formatLevelValue(readoutValue)}
                    align="justify-center"
                    className={reversed ? LEVEL_READOUT_END_REVERSED : LEVEL_READOUT_END}
                  />
                )}
              </div>
            </div>
            {showChannelNames && (
              <div data-level-meter-channel-axis className="col-start-2">
                <ChannelLabel
                  data-level-mode-label
                  text={modeMeta.meterLabel ?? modeMeta.label}
                  className="text-center"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const showMarker = Number.isFinite(markerValue);
  const peakYAxisWidthClass =
    axisMarker !== "off" ? LEVEL_METER_Y_AXIS_WITH_MARKER : showAxes ? W_PEAK_TICKS : "w-0";
  const channelGap = verticalLayout.fit
    ? `${verticalLayout.fit.gap}px`
    : "var(--ui-chart-axis-gap)";
  const columns = `repeat(${channels.length}, minmax(0, 1fr))`;
  return (
    <div
      className={cn(
        "@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden py-[var(--ui-panel-pad-y)] pl-[var(--ui-panel-pad-x)] pr-[var(--ui-panel-pad-x)]",
        className
      )}
    >
      <ChannelLayoutProbes probesRef={verticalLayout.probesRef} names={verticalNames} />
      <div className="flex min-h-0 flex-1 flex-col gap-0">
        <div
          data-level-meter-grid
          className={cn(LEVEL_METER_GRID, !showAxes && axisMarker === "off" && "gap-x-0")}
        >
          <AxisRail
            axis="y"
            referenceKey={isPeakFamily ? 0 : undefined}
            inset
            data-level-meter-y-axis
            scaleProps={{ "data-level-meter-y-axis-scale": true, ref: levelMeterTrackRef }}
            className={cn(
              peakYAxisWidthClass,
              "min-h-0 h-full shrink-0 overflow-visible text-right"
            )}
            style={verticalAxisStyle}
            interaction={showAxes ? levelMeterYAxis : undefined}
            ticks={
              showAxes
                ? levelMeterAxisTicks(
                    levelMeterTicks,
                    levelMeterYRange,
                    showMarker
                      ? axisMarkerPlacement(markerValue, levelMeterYRange, reversed)
                      : null,
                    levelMeterTrackMetrics,
                    reversed,
                    verticalMarkerFit
                  )
                : []
            }
          >
            {showMarker ? (
              <AxisValueMarker
                reversed={reversed}
                value={markerValue}
                yRange={levelMeterYRange}
                fit={verticalMarkerFit}
                probeRef={verticalMarkerProbe}
                dataAttribute={truePeakMarker ? "data-level-tp-max-marker" : undefined}
                className={markerClassName}
                loudnessStatus={markerLoudnessStatus}
                onReset={onResetTpMaxClick}
                tooltip={markerTooltip}
              />
            ) : null}
          </AxisRail>
          <div
            ref={verticalLayout.barsRef}
            data-level-meter-bar-region
            data-level-meter-channel-grid
            className="grid min-w-0"
            style={{ gridTemplateColumns: columns, columnGap: channelGap }}
          >
            {channels.map((c, idx) => (
              <ChannelBar
                key={`${idx}-${c.label}`}
                channel={c}
                peak={peakMotion.levels[idx]}
                clear={peakMotion.clear}
                resetReading={peakMotion.resetReading}
                holdMode={peakMotion.holdMode}
                range={levelMeterYRange}
                geometry={verticalLayout.fit?.readoutGeometry}
                overhang={verticalReadoutOverhang(verticalLayout.fit?.gap ?? 0)}
                reading={readings[idx]}
                readout={readout}
                profileActive={profileActive}
                reversed={reversed}
                background={fillBackground}
              />
            ))}
          </div>
          {showChannelNames && (
            <div
              data-level-meter-channel-axis
              className="col-start-2 grid min-w-0"
              style={{ gridTemplateColumns: columns, columnGap: channelGap }}
            >
              {channels.map((channel, index) => (
                <div key={index} className="relative h-[var(--ui-fs-axis)] min-w-0">
                  {labelVisibility?.[index] !== false && (
                    <ChannelLabel
                      data-peak-channel-label
                      text={channel.label}
                      className="text-center"
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function HorizontalLevelMeter({
  showAxes,
  className,
  onResetTpMax,
  normalizedPanelControls: controls,
  peakMotion,
  readout,
  profileActive,
  onPanelControlsChange,
  channels,
  readings,
  markerValue: value,
  markerClassName,
  markerLoudnessStatus,
  markerTooltip,
  truePeakMarker,
  liveLevelValue,
  modeMeta,
  isPeakFamily,
  levelMeterYRange: range,
  modeDefaults,
  fillBackground,
}) {
  const reversed = controls.levelMeterOrientation === "right-to-left";
  const axis = useAxisInteraction({
    reversed,
    axis: "x",
    min: range.min,
    max: range.max,
    absMin: modeDefaults.min,
    absMax: modeDefaults.max,
    defaultMin: modeDefaults.min,
    defaultMax: modeDefaults.max,
    minSpan: 12,
    scale: "linear",
    onRangeChange: (min, max) =>
      onPanelControlsChange?.(
        normalizePanelControls({
          ...controls,
          ...(isPeakFamily
            ? { levelMeterYMinDb: min, levelMeterYMaxDb: max }
            : { loudnessYMinDb: min, loudnessYMaxDb: max }),
        })
      ),
  });
  const ticks = buildAdaptiveDbTicks(range.min, range.max, axis.axisPx);
  const candidates = ticks.map(({ v, lb }) => ({
    key: v,
    label: lb,
    frac: reversed
      ? 1 - (v - range.min) / (range.max - range.min)
      : (v - range.min) / (range.max - range.min),
  }));
  const rows = isPeakFamily ? channels : [{ label: modeMeta.meterLabel, valueDb: liveLevelValue }];
  const names = rows.map(({ label }) => label);
  const { barsRef, probesRef, fit: channelFit } = useLevelMeterChannelLayout(names, true);
  const labelVisibility = channelFit?.visible;
  const showChannelNames = showAxes && (!labelVisibility || labelVisibility.some(Boolean));
  const channelGap = channelFit ? `${channelFit.gap}px` : "var(--ui-chart-axis-gap)";
  const placement = axisMarkerPlacement(value, range);
  const { probeRef, fit } = useLevelMarkerFit(HORIZONTAL_MARKER_EDGE_PX, true);
  const markerVisible = placement && fit?.size !== "hidden";
  // Legacy horizontal loudness panels displayed both numbers. Preserve that for old presets.
  const replacesReadout =
    !isPeakFamily &&
    markerVisible &&
    controls.levelMeterAxisMarkerByMode[controls.levelMeterMode] === "readout";
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip: markerVisible ? markerTooltip : undefined,
    side: "top",
  });
  const markerPercent = placement ? (reversed ? placement.frac : 1 - placement.frac) * 100 : 0;
  const markerWidth = fit?.width ?? 0;
  const label = {
    text: formatLevelValue(value),
    ...(value < range.min && { arrow: reversed ? "▶" : "◀", edge: "below", arrowFirst: true }),
    ...(value > range.max && { arrow: reversed ? "◀" : "▶", edge: "above" }),
  };
  return (
    <div
      style={{
        "--level-label-rail": showChannelNames ? "var(--ui-chart-y-axis-rail-w)" : "0px",
        "--level-min-bar-space": `${rows.length}px`,
        "--level-axis-height": showAxes ? "var(--ui-chart-x-axis-row-h)" : "0px",
        columnGap: showChannelNames ? undefined : 0,
      }}
      data-level-meter-orientation={controls.levelMeterOrientation}
      className={cn(
        "relative grid min-h-0 min-w-0 flex-1 grid-cols-[var(--level-label-rail)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-x-[var(--ui-chart-axis-gap)] overflow-hidden px-[var(--ui-panel-pad-x)] py-[var(--ui-panel-pad-y)] [container-type:size]",
        className
      )}
    >
      <ChannelLayoutProbes probesRef={probesRef} names={names} />
      <div
        ref={barsRef}
        data-level-meter-horizontal-rows
        style={{
          columnGap: showChannelNames ? undefined : 0,
          rowGap: channelGap,
          gridTemplateRows: `repeat(${rows.length}, minmax(0, 1fr))`,
        }}
        className="col-span-2 grid min-h-0 grid-cols-[var(--level-label-rail)_minmax(0,1fr)] gap-x-[var(--ui-chart-axis-gap)]"
      >
        {rows.map((row, i) => (
          <Fragment key={i}>
            <div className="relative min-w-0">
              {showChannelNames && labelVisibility?.[i] !== false && (
                <span
                  data-level-meter-channel-axis
                  className="absolute inset-x-0 top-1/2 -translate-y-1/2"
                >
                  <ChannelLabel
                    data-peak-channel-label={isPeakFamily ? "" : undefined}
                    data-level-mode-label={!isPeakFamily ? "" : undefined}
                    text={row.label}
                    rail
                  />
                </span>
              )}
            </div>
            <ChannelBar
              horizontal
              channel={row}
              peak={peakMotion.levels[i]}
              clear={peakMotion.clear}
              resetReading={peakMotion.resetReading}
              holdMode={peakMotion.holdMode}
              range={range}
              geometry={channelFit?.readoutGeometry}
              size={channelFit?.readoutSize}
              reading={readings[i]}
              readout={readout}
              profileActive={profileActive}
              reversed={reversed}
              background={fillBackground}
              replaced={replacesReadout}
            />
          </Fragment>
        ))}
      </div>
      {placement && (
        <div
          className="relative col-start-2 h-[var(--ui-fs-display)] shrink-0"
          style={{
            maxHeight:
              "max(0px, calc(100cqh - var(--level-min-bar-space) - var(--level-axis-height)))",
          }}
          data-level-meter-horizontal-marker
        >
          <LevelMarkerProbes probeRef={probeRef} label={label} />
          {markerVisible && (
            <span
              role={onResetTpMax ? "button" : undefined}
              tabIndex={onResetTpMax ? 0 : undefined}
              aria-label={markerTooltip}
              onKeyDown={(event) => {
                if (onResetTpMax && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onResetTpMax?.();
                }
              }}
              onClick={onResetTpMax ?? undefined}
              ref={anchorRef}
              onMouseEnter={markerTooltip ? showTip : undefined}
              onMouseLeave={markerTooltip ? hideTip : undefined}
              data-level-tp-max-marker={truePeakMarker ? "" : undefined}
              data-level-value-marker={!truePeakMarker ? "" : undefined}
              data-level-marker-size={fit?.size ?? "display"}
              data-loudness-status={markerLoudnessStatus}
              className={cn(
                "absolute",
                onResetTpMax ? "cursor-pointer" : "cursor-default",
                fit?.size === "axis" ? LEVEL_MARKER_AXIS : LEVEL_MARKER_DISPLAY,
                LEVEL_MARKER_TEXT,
                markerClassName
              )}
              style={{
                // Clamp the entire label, including an out-of-range arrow, before either edge.
                // The proportional transform is an in-bounds fallback before the first measurement.
                left: markerWidth
                  ? `clamp(${HORIZONTAL_MARKER_EDGE_PX}px, calc(${markerPercent}% - ${markerWidth / 2}px), calc(100% - ${markerWidth + HORIZONTAL_MARKER_EDGE_PX}px))`
                  : `${markerPercent}%`,
                transform: markerWidth ? undefined : `translateX(-${markerPercent}%)`,
              }}
            >
              <LevelMarkerLabel {...label} />
              {tipNode}
            </span>
          )}
        </div>
      )}
      {showAxes && (
        <AxisRail
          axis="x"
          referenceKey={isPeakFamily ? 0 : undefined}
          className="col-start-2 h-[var(--level-axis-height)] shrink-0 overflow-hidden"
          style={{ maxHeight: "max(0px, calc(100cqh - var(--level-min-bar-space)))" }}
          interaction={axis}
          ticks={candidates}
        />
      )}
    </div>
  );
}

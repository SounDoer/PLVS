import { CHART_FILL_OPACITY } from "../../lib/chartFill.js";
import { livePolarDecay } from "../../math/maxHold.js";
import { useLayoutEffect, useMemo, useRef } from "react";

import {
  aggregatePolarLevel,
  polarPeaks,
  smoothPolarBins,
  polarSampleAlpha,
  POLAR_LEVEL_WINDOW_MS,
  POLAR_SAMPLE_WINDOW_MS,
  projectPairToPolar,
  updatePolarLevelEnvelope,
  updatePolarMaxHold,
  polarRadiusFraction,
  POLAR_SIGNAL_FLOOR_LINEAR as SIGNAL_FLOOR_LINEAR,
} from "../../math/vectorscopePolarMath.js";
import { selectVectorscopeCanvasColors } from "../../theme/themeCanvasSelectors.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import { chartTraceWidth, chartGuideWidth } from "../../theme/cssTokens.js";
import { useCanvasBackingStoreSize } from "../../hooks/useCanvasBackingStore.js";
import { cn } from "../../lib/utils.js";

// Only what the marks themselves overhang: half a stroke on the arc and baseline, a sample dot at
// full scale. Room for pair labels belongs to whoever draws them, not to the plot.
const PLOT_PADDING_CSS_PX = 2;
const POINT_RADIUS_CSS_PX = 1;

/**
 * @param {number} width
 * @param {number} height
 * @param {number} padding
 */
function plotGeometry(width, height, padding) {
  const radius = Math.max(1, Math.min(width / 2 - padding, height - padding * 2));
  return { centerX: width / 2, baselineY: height - padding, radius };
}

/**
 * @param {number} lineWidth
 */
function drawGrid(ctx, geometry, color, lineWidth) {
  const { centerX, baselineY, radius } = geometry;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = 1;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(centerX, baselineY, radius, Math.PI, 0);
  ctx.moveTo(centerX - radius, baselineY);
  ctx.lineTo(centerX + radius, baselineY);
  ctx.stroke();
  ctx.restore();
}

/**
 * @param {number} value
 */
function fixedDbRadius(value, geometry) {
  return polarRadiusFraction(value) * geometry.radius;
}

function projectedSamplePoint(point, geometry) {
  const radius = fixedDbRadius(point.radius, geometry);
  return {
    x: geometry.centerX + Math.sin(point.angle) * radius,
    y: geometry.baselineY - Math.cos(point.angle) * radius,
  };
}

/**
 * @param {number} dpr
 * @param {boolean} snapshot
 * @param {number} persistenceMs
 */
function drawPolarSample(ctx, rows, geometry, color, dpr, snapshot, persistenceMs) {
  ctx.fillStyle = color;
  const pointRadius = POINT_RADIUS_CSS_PX * dpr;
  for (const row of rows) {
    ctx.globalAlpha = snapshot ? 1 : polarSampleAlpha(row.ageMs, persistenceMs);
    for (let index = 0; index + 1 < row.pairs.length; index += 2) {
      const point = projectPairToPolar(row.pairs[index], row.pairs[index + 1]);
      if (point.radius <= SIGNAL_FLOOR_LINEAR) continue;
      const projected = projectedSamplePoint(point, geometry);
      ctx.beginPath();
      ctx.arc(projected.x, projected.y, pointRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function polarLevelRadius(value, geometry) {
  // Use the exact same fixed dB transfer as Polar Sample. With per-direction peak aggregation this
  // makes the level fan the filled outer envelope of the Sample dot cloud: identical radial scale,
  // so the two modes are visually consistent. dB (not linear) compresses the wide dynamic range so
  // quiet material still reaches out instead of collapsing to a tiny central blob.
  return fixedDbRadius(value, geometry);
}

/**
 * @param {number} index
 * @param {number} count
 */
function envelopePoint(index, value, count, geometry) {
  const angle = -Math.PI / 2 + (index / Math.max(1, count - 1)) * Math.PI;
  const radius = polarLevelRadius(value, geometry);
  return {
    x: geometry.centerX + Math.sin(angle) * radius,
    y: geometry.baselineY - Math.cos(angle) * radius,
  };
}

function traceLevelFan(ctx, envelope, geometry) {
  if (!envelope?.length) return false;

  ctx.beginPath();
  ctx.moveTo(geometry.centerX, geometry.baselineY);
  for (let index = 0; index < envelope.length; index += 1) {
    const point = envelopePoint(index, envelope[index], envelope.length, geometry);
    ctx.lineTo(point.x, point.y);
  }
  ctx.lineTo(geometry.centerX, geometry.baselineY);
  ctx.closePath();
  return true;
}

function traceEnvelope(ctx, envelope, geometry) {
  if (!envelope?.length) return false;

  ctx.beginPath();
  const first = envelopePoint(0, envelope[0], envelope.length, geometry);
  ctx.moveTo(first.x, first.y);
  for (let index = 1; index < envelope.length; index += 1) {
    const point = envelopePoint(index, envelope[index], envelope.length, geometry);
    ctx.lineTo(point.x, point.y);
  }
  return true;
}

/**
 * @param {number} lineWidth
 */
function drawPolarLevel(ctx, envelope, held, geometry, wedgeColor, lineWidth) {
  ctx.fillStyle = wedgeColor;
  ctx.lineWidth = lineWidth;
  ctx.globalAlpha = CHART_FILL_OPACITY;
  if (traceLevelFan(ctx, held ?? envelope, geometry)) {
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.lineJoin = "round";
  if (traceEnvelope(ctx, envelope, geometry)) {
    ctx.strokeStyle = wedgeColor;
    ctx.stroke();
  }
}

// Match the open boundary of the fan. The closing radii and silent origin are not targets.
// Work in CSS pixels so the tolerance is independent of backing resolution.
function hitsFanEdge(event, held) {
  if (!held?.length) return false;
  const rect = event.currentTarget.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const geometry = plotGeometry(rect.width, rect.height, PLOT_PADDING_CSS_PX);
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const tolerance = 5;
  if (Math.hypot(x - geometry.centerX, y - geometry.baselineY) <= tolerance) return false;
  let a = envelopePoint(0, held[0], held.length, geometry);
  for (let i = 1; i < held.length; i++) {
    const b = envelopePoint(i, held[i], held.length, geometry);
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared > 0) {
      const fraction = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared));
      if (Math.hypot(x - a.x - fraction * dx, y - a.y - fraction * dy) <= tolerance) return true;
    }
    a = b;
  }
  return false;
}

export function VectorscopePolarPlot({
  mode,
  rows = [],
  history = null,
  snapshotPairs = null,
  snapshotEnvelope = null,
  snapshotMaxHold = null,
  initialMaxHold = null,
  livePolar = null,
  maxHoldEnabled = false,
  maxHoldDecay = false,
  maxHoldResetKey = 0,
  onClearMaxHold = undefined,
  persistenceMs = POLAR_SAMPLE_WINDOW_MS,
  resetEpoch = 0,
  identityKey = "",
  fileDisplayIntake = null,
  colors: colorsOverride = null,
  enabled = true,
}) {
  const resolvedColors = useResolvedTheme(selectVectorscopeCanvasColors);
  const colors = colorsOverride ?? resolvedColors;
  const canvasRef = useRef(null);
  const envelopeRef = useRef(null);
  const maxHoldRef = useRef(null);
  const rawHoldRef = useRef(null);
  const decayRef = useRef(null);
  const lastModeRef = useRef({ maxHoldEnabled, maxHoldDecay });
  const lastTimestampRef = useRef(null);
  const stateIdentityRef = useRef("");
  const fileIntakeRef = useRef(null);
  const maxHoldResetKeyRef = useRef(maxHoldResetKey);
  // File replay replaces these arrays on a stable tracker. Its last
  // publication can arrive after the final history row has been drawn.
  const liveEnvelope = livePolar?.envelope;
  const liveHeld = livePolar?.held;
  const snapshot = snapshotPairs != null;
  const effectiveRows = useMemo(
    () => (snapshot ? [{ pairs: snapshotPairs, ageMs: 0, timestampMs: 0 }] : rows),
    [rows, snapshot, snapshotPairs]
  );
  const canvasSize = useCanvasBackingStoreSize(canvasRef, enabled);
  // Changing the fill source must not disturb the live envelope, and
  // updatePolarMaxHold already discards held values when disabled and reseeds from the current
  // row when re-enabled. So it stays out of the state-reset identity (including it here would
  // wipe envelopeRef on every toggle and pop the live fill). It still affects the drawn output, so
  // it is part of the redraw signature below.
  const stateIdentity = `${mode}:${identityKey}:${resetEpoch}`;

  useLayoutEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;
    const { dpr, width, height } = canvasSize;
    if (width <= 0 || height <= 0) return;

    if (stateIdentityRef.current !== stateIdentity || fileIntakeRef.current !== fileDisplayIntake) {
      stateIdentityRef.current = stateIdentity;
      fileIntakeRef.current = fileDisplayIntake;
      envelopeRef.current = null;
      decayRef.current = null;
      rawHoldRef.current = null;
      maxHoldRef.current = null;
      lastTimestampRef.current = null;
    }

    // A per-instance reset nonce clears only the Max Hold — the live envelope and timestamp are
    // left alone so the fan does not jump. Only new observations can seed Hold.
    if (
      !snapshot &&
      (maxHoldResetKeyRef.current !== maxHoldResetKey ||
        lastModeRef.current.maxHoldEnabled !== maxHoldEnabled ||
        lastModeRef.current.maxHoldDecay !== maxHoldDecay)
    ) {
      lastModeRef.current = { maxHoldEnabled, maxHoldDecay };
      decayRef.current = null;
      maxHoldResetKeyRef.current = maxHoldResetKey;
      rawHoldRef.current = null;
      maxHoldRef.current = null;
    }

    const traceColor = snapshot ? colors.snapshot : colors.trace;
    const guideColor = colors.guides;
    const lineWidth = chartTraceWidth(canvas) * dpr;
    const newestTimestamp = effectiveRows.at(-1)?.timestampMs;

    const geometry = plotGeometry(width, height, PLOT_PADDING_CSS_PX * dpr);
    ctx.clearRect(0, 0, width, height);
    // 1 CSS px, the same grid weight as every other chart; it does not follow the trace token.
    drawGrid(ctx, geometry, guideColor, chartGuideWidth(canvas) * dpr);

    // A remote follower receives the already accumulated fan without its source rows.
    const preparedFan = !snapshot && mode === "polarLevel" && livePolar?.prepared && liveEnvelope;
    if (effectiveRows.length === 0 && !preparedFan) return;
    if (mode === "polarSample") {
      drawPolarSample(ctx, effectiveRows, geometry, traceColor, dpr, snapshot, persistenceMs);
      return;
    }

    if (snapshot) {
      // A historical fan never advances the live instrument. Static preview
      // fixtures may provide only a single pair row.
      const fan = snapshotEnvelope ?? aggregatePolarLevel(effectiveRows);
      const held = maxHoldEnabled ? (snapshotMaxHold ?? null) : null;
      drawPolarLevel(ctx, fan, held, geometry, traceColor, lineWidth);
      return;
    }

    if (livePolar) {
      maxHoldRef.current = maxHoldEnabled ? liveHeld : null;
      drawPolarLevel(ctx, liveEnvelope, maxHoldRef.current, geometry, traceColor, lineWidth);
      return;
    }

    const now = Number.isFinite(newestTimestamp) ? newestTimestamp : performance.now();
    const elapsedMs = Number.isFinite(lastTimestampRef.current)
      ? Math.max(0, now - lastTimestampRef.current)
      : 0;
    lastTimestampRef.current = now;

    const levelRows = effectiveRows.filter(
      (row) => !Number.isFinite(row.ageMs) || row.ageMs <= POLAR_LEVEL_WINDOW_MS
    );
    const targetEnvelope = aggregatePolarLevel(levelRows);
    envelopeRef.current = updatePolarLevelEnvelope(envelopeRef.current, targetEnvelope, elapsedMs);
    if (maxHoldDecay) {
      decayRef.current = livePolarDecay(
        decayRef.current,
        history,
        levelRows,
        envelopeRef.current,
        now
      );
      maxHoldRef.current = decayRef.current.values;
    } else {
      rawHoldRef.current = maxHoldEnabled
        ? updatePolarMaxHold(rawHoldRef.current, polarPeaks(levelRows.slice(-1)), { enabled: true })
        : null;
      const held = rawHoldRef.current ? smoothPolarBins(rawHoldRef.current) : null;
      maxHoldRef.current =
        held && initialMaxHold?.length
          ? updatePolarMaxHold(held, initialMaxHold, { enabled: true })
          : held;
    }
    drawPolarLevel(ctx, envelopeRef.current, maxHoldRef.current, geometry, traceColor, lineWidth);
  }, [
    canvasSize,
    colors,
    effectiveRows,
    history,
    enabled,
    initialMaxHold,
    livePolar,
    liveEnvelope,
    liveHeld,
    maxHoldEnabled,
    maxHoldDecay,
    maxHoldResetKey,
    mode,
    persistenceMs,
    snapshot,
    snapshotEnvelope,
    snapshotMaxHold,
    stateIdentity,
    fileDisplayIntake,
  ]);

  const interactive =
    enabled &&
    mode === "polarLevel" &&
    maxHoldEnabled &&
    !snapshot &&
    effectiveRows.length > 0 &&
    Boolean(onClearMaxHold);
  useLayoutEffect(() => {
    if (!interactive && canvasRef.current) canvasRef.current.style.cursor = "";
  }, [interactive]);
  return (
    <div data-vectorscope-polar={mode} className="absolute inset-0">
      <canvas
        ref={canvasRef}
        className="block h-full w-full"
        aria-hidden
        onPointerMove={
          interactive
            ? (event) => {
                event.currentTarget.style.cursor = hitsFanEdge(event, maxHoldRef.current)
                  ? "pointer"
                  : "";
              }
            : undefined
        }
        onPointerLeave={(event) => {
          event.currentTarget.style.cursor = "";
        }}
        onClick={
          interactive
            ? (event) => {
                if (hitsFanEdge(event, maxHoldRef.current)) onClearMaxHold();
              }
            : undefined
        }
      />
    </div>
  );
}

/**
 * Height a polar stage keeps free below itself for its pair labels. The baseline already sits the
 * plot padding above the stage's bottom edge, so that much of the gap is not reserved again.
 *
 * @param {number} labelPx
 * @param {number} gapPx
 */
export function polarLabelStripPx(labelPx, gapPx) {
  return labelPx + gapPx - PLOT_PADDING_CSS_PX;
}

/**
 * The area a polar plot draws in, with its pair labels hung under the ends of the semicircle's
 * baseline. The plot is as large as the stage's width or height allows, whichever runs out first,
 * so the labels follow the semicircle's own width instead of the stage's: they stay under the
 * baseline ends however the surrounding layout is proportioned.
 *
 * @param {{
 *   labelSize?: string | null,
 *   labelGap?: string,
 *   labelClassName?: string,
 *   firstLabel?: string,
 *   secondLabel?: string,
 *   stageProps?: Record<string, any>,
 *   labelProps?: Record<string, any>,
 *   children?: import("react").ReactNode,
 * }} props `labelSize` is the labels' CSS font size, `labelGap` the CSS distance from the baseline
 *   down to them; leave `labelSize` out to show no labels.
 */
export function VectorscopePolarStage({
  labelSize = null,
  labelGap,
  labelClassName,
  firstLabel,
  secondLabel,
  stageProps,
  labelProps,
  children,
}) {
  const labelTop = `calc(${labelGap} - ${PLOT_PADDING_CSS_PX}px)`;
  return (
    <div
      {...stageProps}
      className="absolute inset-x-0 top-0"
      style={{
        bottom: labelSize ? `calc(${labelSize} + ${labelTop})` : 0,
        containerType: "size",
      }}
    >
      {children}
      {labelSize ? (
        <div
          {...labelProps}
          className={cn(
            "pointer-events-none absolute left-1/2 flex -translate-x-1/2 select-none justify-between leading-none",
            labelClassName
          )}
          style={{
            top: `calc(100% + ${labelTop})`,
            fontSize: labelSize,
            // The semicircle's diameter plus its padding on both sides; see plotGeometry.
            width: `min(100cqw, calc(200cqh - ${2 * PLOT_PADDING_CSS_PX}px))`,
          }}
        >
          <span className="max-w-[45%] truncate">{firstLabel}</span>
          <span className="max-w-[45%] truncate text-right">{secondLabel}</span>
        </div>
      ) : null}
    </div>
  );
}

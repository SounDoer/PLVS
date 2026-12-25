import {
  clamp01,
  normalizedChannelPosition,
  energyFadeOpacity,
  withAlpha,
  rgbToCss,
  segmentColor,
  gradientStopColor,
  resolveColors,
} from "../../lib/stereoMapColors.js";
import { useLayoutEffect, useRef } from "react";

import { STEREO_MAP_MODES, projectStereoHold } from "../../math/stereoMapMath.js";
import { selectStereoMapCanvasColors } from "../../theme/themeCanvasSelectors.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import { chartTraceWidth, chartGuideWidth } from "../../theme/cssTokens.js";
import { useCanvasBackingStoreSize } from "../../hooks/useCanvasBackingStore.js";
import { interiorGridTicks } from "./ChartGrid.jsx";

// Same viewBox convention as Spectrum's inline SVG (and this component's own former SVG
// implementation), so the curve, grid, and hover overlay all share one coordinate system across
// panels. Canvas needs real pixel dimensions rather than a viewBox, so these virtual units are
// mapped to the backing store's physical pixels at draw time (see scaleX/scaleY below).
const VIEW_W = 1000;
const VIEW_H = 260;

/**
 * @param {number} hz
 * @param {number} xMinHz
 * @param {number} xMaxHz
 */
function xFor(hz, xMinHz, xMaxHz) {
  return (Math.log(hz / xMinHz) / Math.log(xMaxHz / xMinHz)) * VIEW_W;
}

/**
 * @param {number} value
 */
function yFor(value, range) {
  return ((range.upperBound - value) / (range.upperBound - range.lowerBound)) * VIEW_H;
}

// Draw synchronously from canvas-local scratch. Live and both Hold lobes coexist
// until the last stroke, so each vertex gets its own slot for this draw.
function preparePlot(scratch, centers, minHz, maxHz) {
  scratch.used = 0;
  if (
    scratch.minHz !== minHz ||
    scratch.maxHz !== maxHz ||
    scratch.centers?.length !== centers.length ||
    !scratch.centers.every((hz, i) => hz === centers[i])
  ) {
    scratch.minHz = minHz;
    scratch.maxHz = maxHz;
    scratch.centers = Array.from(centers);
    scratch.x = scratch.centers.map((hz) => xFor(hz, minHz, maxHz));
  }
  return scratch;
}

function vertex(scratch, index, value, range, opacity) {
  const slot = scratch.used++;
  const point = (scratch.vertices[slot] ??= {});
  point.x = scratch.x[index];
  point.y = yFor(value, range);
  point.value = value;
  point.opacity = opacity;
  return point;
}

/**
 * Splits a per-band point/value list into runs broken at invalid points — each run is one
 * continuous stretch to be drawn; a break between runs is a real curve break (no interpolation
 * across an invalid band).
 * @param {number} energyFadePercent
 */
function buildRuns(scratch, points, range, energyFadePercent) {
  const runs = [];
  let current = null;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (!point || point.state === "invalid") {
      current = null;
      continue;
    }
    if (!current) {
      current = [];
      runs.push(current);
    }
    const opacity = energyFadeOpacity(
      Number.isFinite(point.opacity) ? point.opacity : 1,
      energyFadePercent
    );
    current.push(vertex(scratch, index, point.value, range, opacity));
  }
  return runs;
}

/** Same run-splitting as {@link buildRuns}, for a raw Hold extrema array (number|null per band). */
function buildHoldRuns(scratch, values, range, sign, points, fade) {
  if (!values) return [];
  const runs = [];
  let current = null;
  for (let index = 0; index < values.length; index += 1) {
    // A quiet band can still show its live fill without entering history.
    const live = values[index] == null && points?.[index]?.opacity < 1 ? points[index] : null;
    const raw = values[index] ?? live?.value;
    if (raw === null || raw === undefined || Number.isNaN(raw)) {
      current = null;
      continue;
    }
    const clipped = projectStereoHold(raw, range, sign);
    if (!current) {
      current = [];
      runs.push(current);
    }
    current.push(
      vertex(scratch, index, clipped, range, live ? energyFadeOpacity(live.opacity, fade) : 1)
    );
  }
  return runs;
}

/**
 * Draws one continuous run (Position/Correlation/Mono Loss) as a single fill path + single stroke
 * path, colored with a canvas `CanvasGradient` carrying one stop per band plus any Position blend
 * boundaries crossed between bands. A per-segment
 * `fillStyle`/`strokeStyle` reassignment forces the canvas backend to re-resolve the style on every
 * single draw call — cheap when consecutive segments happen to resolve to the same color (a calm,
 * slowly-varying region), but a real per-call cost when they don't (a region where the value swings
 * a lot band-to-band keeps producing a genuinely different color string every time). A gradient
 * bakes the whole run's color variation into one style object that costs the same to paint
 * regardless of how much the underlying values actually swing.
 * @param {string} mode
 * @param {number} baselineY
 * @param {number} fillOpacity
 * @param {number} colorBlendPercent
 * @param {number} scaleX
 * @param {number} scaleY
 */
function drawGradientRun(
  ctx,
  run,
  mode,
  range,
  colors,
  baselineY,
  fillOpacity,
  colorBlendPercent,
  scaleX,
  scaleY,
  stroke,
  opaqueColors
) {
  if (run.length < 2) return;
  const x0 = run[0].x * scaleX;
  const x1 = run[run.length - 1].x * scaleX;
  const span = x1 - x0;

  const soleColor = (alpha) =>
    withAlpha(segmentColor(mode, run[0].value, range, colors, colorBlendPercent), alpha);
  // One gradient serves both passes. The stops carry the opacity that varies along the run, which
  // is the part a per-draw alpha could not express; the constant fill factor rides on globalAlpha,
  // which the canvas multiplies with each stop's alpha for the same result. Building it twice cost
  // an addColorStop and a colour string per point per pass, and a renderer profile put
  // addColorStop at 2% of its time.
  let gradient = null;
  if (span > 0) {
    gradient = ctx.createLinearGradient(x0, 0, x1, 0);
    const addPointStop = (point) => {
      const t = clamp01((point.x * scaleX - x0) / span);
      gradient.addColorStop(
        t,
        gradientStopColor(
          mode,
          point.value,
          range,
          colors,
          colorBlendPercent,
          point.opacity,
          opaqueColors
        )
      );
    };
    const blendWidth = clamp01(colorBlendPercent / 100);
    const rising = [-blendWidth, blendWidth];
    const falling = [blendWidth, -blendWidth];
    const split = [0];
    addPointStop(run[0]);
    for (let index = 1; index < run.length; index += 1) {
      const previous = run[index - 1];
      const point = run[index];
      if (mode === STEREO_MAP_MODES.POSITION) {
        const previousPosition = normalizedChannelPosition(previous.value, range);
        const position = normalizedChannelPosition(point.value, range);
        const positionSpan = position - previousPosition;
        if (positionSpan !== 0) {
          const hardSplitCrossed =
            blendWidth === 0 &&
            ((previousPosition < 0 && position >= 0) || (previousPosition >= 0 && position < 0));
          // Emit stops in x order without allocating and sorting an array per band.
          const boundaries = hardSplitCrossed ? split : positionSpan > 0 ? rising : falling;
          for (let i = 0; i < boundaries.length; i++) {
            const boundary = boundaries[i];
            if (
              !hardSplitCrossed &&
              (boundary <= Math.min(previousPosition, position) ||
                boundary >= Math.max(previousPosition, position))
            )
              continue;
            const fraction = (boundary - previousPosition) / positionSpan;
            const boundaryX = previous.x + (point.x - previous.x) * fraction;
            const boundaryOffset = clamp01((boundaryX * scaleX - x0) / span);
            const boundaryOpacity =
              previous.opacity + (point.opacity - previous.opacity) * fraction;
            if (hardSplitCrossed) {
              const beforeColor = positionSpan > 0 ? colors.secondaryCss : colors.primaryCss;
              const afterColor = positionSpan > 0 ? colors.primaryCss : colors.secondaryCss;
              gradient.addColorStop(boundaryOffset, withAlpha(beforeColor, boundaryOpacity));
              // When the boundary is the current point, addPointStop below supplies the color on
              // the far side. Otherwise a duplicate-position stop creates Canvas's hard edge.
              if (fraction < 1) {
                gradient.addColorStop(boundaryOffset, withAlpha(afterColor, boundaryOpacity));
              }
            } else {
              const boundaryColor = boundary < 0 ? colors.secondaryCss : colors.primaryCss;
              gradient.addColorStop(boundaryOffset, withAlpha(boundaryColor, boundaryOpacity));
            }
          }
        }
      }
      addPointStop(point);
    }
  }

  if (fillOpacity) {
    ctx.globalAlpha = gradient ? fillOpacity : 1;
    ctx.fillStyle = gradient ?? soleColor(fillOpacity);
    ctx.beginPath();
    ctx.moveTo(x0, baselineY);
    for (let i = 0; i < run.length; i++) {
      const point = run[i];
      ctx.lineTo(point.x * scaleX, point.y * scaleY);
    }
    ctx.lineTo(x1, baselineY);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (!stroke) return;
  ctx.strokeStyle = gradient ?? soleColor(run[0].opacity);
  ctx.beginPath();
  ctx.moveTo(run[0].x * scaleX, run[0].y * scaleY);
  for (let index = 1; index < run.length; index += 1) {
    ctx.lineTo(run[index].x * scaleX, run[index].y * scaleY);
  }
  ctx.stroke();
}

/**
 * Draws one run for a binary-colored mode (M/S Ratio's primary/secondary split by sign, or the
 * single flat fallback color): merges consecutive segments that resolve to the exact same color and
 * opacity into one path instead of one draw call per segment. Real audio content rarely flips sign
 * every single band, so this collapses most of a run into a handful of draws; a gradient is not used
 * here because the sign switch is a hard edge, not a continuous blend.
 * @param {number} baselineY
 * @param {number} fillOpacity
 * @param {number} scaleX
 * @param {number} scaleY
 */
function drawBinaryRun(
  ctx,
  run,
  mode,
  range,
  colors,
  baselineY,
  fillOpacity,
  scaleX,
  scaleY,
  stroke
) {
  const segmentCount = run.length - 1;
  let i = 0;
  while (i < segmentCount) {
    const baseColor = segmentColor(mode, (run[i].value + run[i + 1].value) / 2, range, colors);
    const opacity = Math.min(run[i].opacity, run[i + 1].opacity);
    let j = i;
    while (j + 1 < segmentCount) {
      const nextColor = segmentColor(
        mode,
        (run[j + 1].value + run[j + 2].value) / 2,
        range,
        colors
      );
      const nextOpacity = Math.min(run[j + 1].opacity, run[j + 2].opacity);
      if (nextColor !== baseColor || nextOpacity !== opacity) break;
      j += 1;
    }

    const first = run[i];
    const last = run[j + 1];
    if (fillOpacity) {
      ctx.globalAlpha = opacity * fillOpacity;
      ctx.fillStyle = baseColor;
      ctx.beginPath();
      ctx.moveTo(first.x * scaleX, baselineY);
      for (let k = i; k <= j + 1; k += 1) ctx.lineTo(run[k].x * scaleX, run[k].y * scaleY);
      ctx.lineTo(last.x * scaleX, baselineY);
      ctx.closePath();
      ctx.fill();
    }
    if (stroke) {
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = baseColor;
      ctx.beginPath();
      ctx.moveTo(first.x * scaleX, first.y * scaleY);
      for (let k = i + 1; k <= j + 1; k += 1) ctx.lineTo(run[k].x * scaleX, run[k].y * scaleY);
      ctx.stroke();
    }
    i = j + 1;
  }
  ctx.globalAlpha = 1;
}

/**
 * @param {string} mode
 */
function heldRuns(mode, scratch, hold, range, points = null, fade = 0) {
  if (!hold) return [];
  const runs = (values, sign) => buildHoldRuns(scratch, values, range, sign, points, fade);
  const all =
    mode === STEREO_MAP_MODES.MONO_LOSS_DB
      ? runs(hold, -1)
      : [...runs(hold.maximum, 1), ...runs(hold.minimum, -1)];
  return all.filter((run) => run.length > 1 && run.some((p) => p.value !== 0));
}

// Hit the exact clipped polyline in CSS pixels. Neither the baseline nor gaps can clear history.
export function hitsStereoMapEdge(event, mode, centers, hold, minHz, maxHz, range) {
  const rect = event.currentTarget.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const x = event.clientX - rect.left,
    y = event.clientY - rect.top;
  const sx = rect.width / VIEW_W,
    sy = rect.height / VIEW_H;
  const scratch = preparePlot({ vertices: [] }, centers, minHz, maxHz);
  for (const run of heldRuns(mode, scratch, hold, range)) {
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1],
        b = run[i];
      if (!a.value && !b.value) continue;
      const ax = a.x * sx,
        ay = a.y * sy,
        dx = b.x * sx - ax,
        dy = b.y * sy - ay;
      if (!(dx > 0) || x < ax - 5 || x > ax + dx + 5) continue;
      // Intersect the original line with the plot before measuring CSS distance.
      let lo = Math.max(0, -ax / dx),
        hi = Math.min(1, (rect.width - ax) / dx);
      if (dy === 0) {
        if (ay < 0 || ay > rect.height) continue;
      } else {
        const top = -ay / dy,
          bottom = (rect.height - ay) / dy;
        lo = Math.max(lo, Math.min(top, bottom));
        hi = Math.min(hi, Math.max(top, bottom));
      }
      if (hi <= lo) continue;
      const t = Math.max(lo, Math.min(hi, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      if (Math.hypot(x - ax - t * dx, y - ay - t * dy) <= 5) return true;
    }
  }
  return false;
}

function hashNumArray(arr) {
  if (!arr) return "null";
  let h = arr.length;
  for (let index = 0; index < arr.length; index += 1) {
    const v = arr[index];
    h =
      (h * 33 +
        (Number.isFinite(v)
          ? Math.round(v * 1000)
          : v === Infinity
            ? 2147483647
            : v === -Infinity
              ? -2147483647
              : -2147483648)) |
      0;
  }
  return h;
}

function hashPoints(points) {
  let h = points.length;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (!point) {
      h = (h * 33 + 7) | 0;
      continue;
    }
    const value = Number.isFinite(point.value) ? Math.round(point.value * 1000) : -999999;
    const opacity = Number.isFinite(point.opacity) ? Math.round(point.opacity * 1000) : 1000;
    const state = point.state === "invalid" ? 1 : 0;
    h = (h * 33 + value) | 0;
    h = (h * 33 + opacity) | 0;
    h = (h * 33 + state) | 0;
  }
  return h;
}

/**
 * @param {string} mode
 */
function hashHoldValues(mode, holdValues) {
  if (!holdValues) return "null";
  if (mode !== STEREO_MAP_MODES.MONO_LOSS_DB) {
    return `${hashNumArray(holdValues.maximum)}:${hashNumArray(holdValues.minimum)}`;
  }
  return String(hashNumArray(holdValues));
}

function tickSignature(ticks) {
  return interiorGridTicks(ticks)
    .map((tick) => `${tick.key}:${tick.frac}`)
    .join(",");
}

/**
 * @param {number} width
 * @param {number} height
 * @param {number} gridWidth
 * @param {string} color
 */
function drawGrid(ctx, xTicks, yTicks, width, height, gridWidth, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = gridWidth;
  ctx.beginPath();
  for (const tick of interiorGridTicks(xTicks)) {
    const x = tick.frac * width;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (const tick of interiorGridTicks(yTicks)) {
    const y = tick.frac * height;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
}

/**
 * Renders one Stereo Map curve on canvas: filled area to the zero baseline, per-segment Good/Warn/
 * Bad or channel-blend coloring, low-energy opacity fade, curve breaks at invalid bands, and
 * optional directional Hold fills. Pure presentation — every value here is already derived by the caller
 * (`stereoMapMath.js` / `stereoMapHold.js`); this component does no DSP.
 *
 * Canvas instead of per-band SVG elements: with up to ~958 bands the old SVG built ~2 DOM nodes per
 * band (a filled polygon + a stroked line), rebuilt from scratch on every render — during snapshot
 * scrubbing that happens on nearly every mouse-move tick and was the source of visible jank. Canvas
 * draw calls are O(bands) work but O(1) DOM nodes, and a redraw-skip signature (mirroring
 * VectorscopePolarPlot) avoids repainting entirely when nothing that affects the picture changed.
 *
 * Reading `canvas.clientWidth`/`clientHeight` or calling `getComputedStyle` forces a synchronous
 * layout/style flush — doing that unconditionally on every render (even ones the signature ends up
 * skipping) reintroduces the same class of cost the canvas rewrite was meant to remove, and is
 * disproportionately expensive here given how many draw calls a redraw performs. Size comes from
 * `useCanvasBackingStoreSize`, which reads layout once on mount and then only from ResizeObserver
 * entries. Colors arrive as a resolved theme bundle and never require a style read; computed style
 * is retained only for non-color drawing geometry.
 */
/**
 * @param {{
 *   mode: string,
 *   bandCentersHz?: ArrayLike<number>,
 *   points?: any[],
 *   holdValues?: any,
 *   holdVisible?: boolean,
 *   range: { lowerBound: number, upperBound: number },
 *   xMinHz?: number,
 *   xMaxHz?: number,
 *   paletteKey?: string,
 *   themeColors?: ReturnType<typeof import("../../theme/themeCanvasSelectors.js").selectStereoMapCanvasColors>,
 *   sourceVersion?: number,
 *   energyFadePercent?: number,
 *   colorBlendPercent?: number,
 *   gridVisible?: boolean,
 *   xTicks?: any[],
 *   yTicks?: any[],
 * }} props
 */
export function StereoMapPlot({
  mode,
  bandCentersHz = [],
  points = [],
  holdValues = null,
  holdVisible = false,
  range,
  xMinHz = 20,
  xMaxHz = 20000,
  paletteKey = "live",
  themeColors: themeColorsOverride,
  sourceVersion = 0,
  energyFadePercent = 75,
  colorBlendPercent = 50,
  gridVisible = false,
  xTicks = [],
  yTicks = [],
}) {
  const resolvedThemeColors = useResolvedTheme(selectStereoMapCanvasColors);
  const themeColors = themeColorsOverride ?? resolvedThemeColors;
  const canvasRef = useRef(null);
  const scratchRef = useRef(null);
  const redrawRef = useRef({
    signature: null,
    bandCentersHz: null,
    points: null,
    holdValues: null,
    bandHash: null,
    pointHash: null,
    holdHash: null,
  });
  const { dpr, width, height } = useCanvasBackingStoreSize(canvasRef);
  const geometryStyleRef = useRef(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;

    const colors = resolveColors(themeColors, paletteKey);
    geometryStyleRef.current ??= {
      strokeWidthCss: chartTraceWidth(canvas),
      gridWidthCss: chartGuideWidth(canvas),
    };
    const { strokeWidthCss, gridWidthCss } = geometryStyleRef.current;
    const gridWidth = gridWidthCss * dpr;
    const fillOpacity = colors.fillOpacity;
    const fadeStrength = Math.max(0, Math.min(100, energyFadePercent));
    const colorBlend = Math.max(0, Math.min(100, colorBlendPercent));
    const lineWidth = strokeWidthCss * dpr;

    // Skip the full redraw when nothing that affects the picture has changed. Parent components
    // (Panel/Dock) rebuild `points`/`bandCentersHz`/`holdValues` as fresh arrays on every render, so
    // reference equality would never hold; hashing them is still far cheaper than the draw calls it
    // guards (color resolution + path building per segment), which is the actual cost being skipped.
    const signature = [
      mode,
      paletteKey,
      holdVisible,
      range.lowerBound,
      range.upperBound,
      xMinHz,
      xMaxHz,
      width,
      height,
      dpr,
      colors.primaryCss,
      colors.secondaryCss,
      rgbToCss(colors.warn),
      rgbToCss(colors.bad),
      rgbToCss(colors.good),
      rgbToCss(colors.grid),
      gridVisible,
      gridWidth,
      tickSignature(xTicks),
      tickSignature(yTicks),
      fillOpacity,
      fadeStrength,
      colorBlend,
      lineWidth,
      sourceVersion,
    ].join("|");
    const sameSignature = redrawRef.current.signature === signature;
    if (sameSignature) {
      if (
        redrawRef.current.bandCentersHz === bandCentersHz &&
        redrawRef.current.points === points &&
        redrawRef.current.holdValues === holdValues
      ) {
        return;
      }
      // Compatibility fallback for callers that rebuild equal arrays. The panel's live path now
      // memoizes its derived arrays, so steady-state frame renders take the reference fast path and
      // never pay these O(bands) hashes.
      const bandHash = hashNumArray(bandCentersHz);
      const pointHash = hashPoints(points);
      const holdHash = hashHoldValues(mode, holdValues);
      if (
        redrawRef.current.bandHash === bandHash &&
        redrawRef.current.pointHash === pointHash &&
        redrawRef.current.holdHash === holdHash
      ) {
        redrawRef.current = {
          ...redrawRef.current,
          bandCentersHz,
          points,
          holdValues,
        };
        return;
      }
    }
    redrawRef.current = {
      signature,
      bandCentersHz,
      points,
      holdValues,
      bandHash: hashNumArray(bandCentersHz),
      pointHash: hashPoints(points),
      holdHash: hashHoldValues(mode, holdValues),
    };

    const scaleX = width / VIEW_W;
    const scaleY = height / VIEW_H;

    ctx.clearRect(0, 0, width, height);

    if (gridVisible) {
      drawGrid(ctx, xTicks, yTicks, width, height, gridWidth, rgbToCss(colors.grid));
    }

    // No line is drawn at zero, but the runs still fill down to it.
    const baselineY = yFor(0, range) * scaleY;

    scratchRef.current ??= { vertices: [], opaqueColors: new Map() };
    const scratch = preparePlot(scratchRef.current, bandCentersHz, xMinHz, xMaxHz);
    const runs = buildRuns(scratch, points, range, fadeStrength);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    // Position/Correlation/Mono Loss vary continuously and are drawn with one gradient-colored path
    // per run; M/S Ratio is a hard binary split and is drawn with merged same-color paths instead —
    // see drawGradientRun/drawBinaryRun.
    const isGradientMode =
      mode === STEREO_MAP_MODES.POSITION ||
      mode === STEREO_MAP_MODES.CORRELATION ||
      mode === STEREO_MAP_MODES.MONO_LOSS_DB;
    function draw(run, alpha, stroke) {
      if (isGradientMode)
        drawGradientRun(
          ctx,
          run,
          mode,
          range,
          colors,
          baselineY,
          alpha,
          colorBlend,
          scaleX,
          scaleY,
          stroke,
          scratch.opaqueColors
        );
      else drawBinaryRun(ctx, run, mode, range, colors, baselineY, alpha, scaleX, scaleY, stroke);
    }
    const history = holdVisible && holdValues;
    if (history) {
      for (const run of heldRuns(mode, scratch, holdValues, range, points, fadeStrength))
        draw(run, fillOpacity, false);
    }
    for (const run of runs) draw(run, history ? 0 : fillOpacity, true);
    ctx.globalAlpha = 1;
  });

  return (
    <div data-stereo-map-plot={mode} className="block h-full w-full">
      <canvas ref={canvasRef} className="block h-full w-full" aria-hidden />
    </div>
  );
}

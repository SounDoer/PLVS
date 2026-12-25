import { CHART_FILL_OPACITY } from "./chartFill.js";
import { STEREO_MAP_MODES } from "../math/stereoMapMath.js";

const FALLBACK_COLOR = { r: 128, g: 128, b: 128 };

/**
 * @param {number} t
 */
export function clamp01(t) {
  return Math.max(0, Math.min(1, t));
}

/**
 * @param {number} value
 */
export function normalizedChannelPosition(value, range) {
  const span = range.upperBound - range.lowerBound;
  if (!(span > 0)) return 0;
  return clamp01((value - range.lowerBound) / span) * 2 - 1;
}

/**
 * @param {number} strengthPercent
 */
export function energyFadeOpacity(opacity, strengthPercent) {
  const base = clamp01(opacity);
  if (base === 0 || base === 1) return base;
  return base ** (Math.max(0, Math.min(100, strengthPercent)) / 100);
}

// Position: 0 at the second channel, 1 at the first channel. Blend controls how much of the
// normalized -1..+1 position range is used as the transition around center; zero is a hard split.
/**
 * @param {number} blendPercent
 */
function channelBlendT(value, range, blendPercent) {
  const normalizedPosition = normalizedChannelPosition(value, range);
  const blendWidth = clamp01(blendPercent / 100);
  if (blendWidth === 0) return normalizedPosition >= 0 ? 1 : 0;
  return clamp01((normalizedPosition + blendWidth) / (2 * blendWidth));
}

// Correlation: -1 (anti-phase) is Bad, +1 (in phase) is Good.
/**
 * @param {number} value
 */
function correlationColorT(value) {
  return clamp01((value + 1) / 2);
}

// Mono Loss: the range's lower bound is Bad, 0 dB is Good.
/**
 * @param {number} value
 */
function monoLossColorT(value, range) {
  const span = 0 - range.lowerBound;
  if (!(span > 0)) return 1;
  return clamp01((value - range.lowerBound) / span);
}

/** Parses a resolved CSS color (hex or rgb()/rgba()) into {r,g,b}. Returns null if unparseable. */
function parseColor(raw) {
  const value = (raw ?? "").trim();
  if (!value) return null;
  let match = /^#([0-9a-f]{3})$/i.exec(value);
  if (match) {
    const [r, g, b] = match[1];
    return { r: parseInt(r + r, 16), g: parseInt(g + g, 16), b: parseInt(b + b, 16) };
  }
  match = /^#([0-9a-f]{6})$/i.exec(value);
  if (match) {
    const hex = match[1];
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  match = /^#([0-9a-f]{8})$/i.exec(value);
  if (match) {
    const hex = match[1];
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (match) return { r: +match[1], g: +match[2], b: +match[3] };
  return null;
}

export function rgbToCss({ r, g, b }) {
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * `"rgb(r, g, b)"` -> `"rgba(r, g, b, alpha)"`. Falls back to the input unchanged if unparseable.
 * @param {string} rgbCss
 */
export function withAlpha(rgbCss, alpha) {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgbCss);
  if (!match) return rgbCss;
  return `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${clamp01(alpha)})`;
}

// Keep the rounded channels as scalars all the way to CSS. A plot can
// request a live color and two Hold colors at every band.
function mixColors(pctOfA, colorA, colorB, alpha, opaqueColors) {
  const t = clamp01(pctOfA / 100);
  const r = Math.round(colorA.r * t + colorB.r * (1 - t));
  const g = Math.round(colorA.g * t + colorB.g * (1 - t));
  const b = Math.round(colorA.b * t + colorB.b * (1 - t));
  return colorCss(r, g, b, alpha, opaqueColors);
}

function segmentCss(mode, value, range, colors, colorBlendPercent, alpha, opaqueColors) {
  if (mode === STEREO_MAP_MODES.POSITION) {
    const t = channelBlendT(value, range, colorBlendPercent);
    return mixColors(t * 100, colors.primary, colors.secondary, alpha, opaqueColors);
  }

  if (mode === STEREO_MAP_MODES.CORRELATION || mode === STEREO_MAP_MODES.MONO_LOSS_DB) {
    // Continuous Bad -> Warn -> Good with Warn at the midpoint.
    const t =
      mode === STEREO_MAP_MODES.CORRELATION
        ? correlationColorT(value)
        : monoLossColorT(value, range);
    return t <= 0.5
      ? mixColors((t / 0.5) * 100, colors.warn, colors.bad, alpha, opaqueColors)
      : mixColors(((t - 0.5) / 0.5) * 100, colors.good, colors.warn, alpha, opaqueColors);
  }

  const { r, g, b } =
    mode === STEREO_MAP_MODES.MS_RATIO_DB && value >= 0 ? colors.secondary : colors.primary;
  return colorCss(r, g, b, alpha, opaqueColors);
}

export function segmentColor(mode, value, range, colors, colorBlendPercent = 100) {
  // Side-dominant M/S uses Spectrum's secondary token. Mid uses primary.
  if (mode === STEREO_MAP_MODES.MS_RATIO_DB)
    return value >= 0 ? colors.secondaryCss : colors.primaryCss;
  return segmentCss(mode, value, range, colors, colorBlendPercent, undefined, undefined);
}

export function gradientStopColor(
  mode,
  value,
  range,
  colors,
  colorBlendPercent,
  alpha,
  opaqueColors
) {
  return segmentCss(mode, value, range, colors, colorBlendPercent, alpha, opaqueColors);
}

function colorCss(r, g, b, alpha, opaqueColors) {
  if (alpha === undefined) return `rgb(${r}, ${g}, ${b})`;
  // Gradient blends produce integer RGB. Cache the final color, never a rounded
  // signal or opacity. Fades stay exact and cannot grow the cache.
  if (opaqueColors && alpha === 1 && (r & 255) === r && (g & 255) === g && (b & 255) === b) {
    const key = (r << 16) | (g << 8) | b;
    const cached = opaqueColors.get(key);
    if (cached) return cached;
    if (opaqueColors.size >= 2048) opaqueColors.clear();
    const css = `rgba(${r}, ${g}, ${b}, 1)`;
    opaqueColors.set(key, css);
    return css;
  }
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha)})`;
}

/**
 * @param {string} paletteKey
 */
export function resolveColors(themeColors, paletteKey) {
  const primary =
    parseColor(paletteKey === "snap" ? themeColors.primarySnapshot : themeColors.primary) ||
    FALLBACK_COLOR;
  const secondary =
    parseColor(paletteKey === "snap" ? themeColors.secondarySnapshot : themeColors.secondary) ||
    FALLBACK_COLOR;
  const history = paletteKey === "snap";
  const warn =
    parseColor(history ? themeColors.warningHistory : themeColors.warning) || FALLBACK_COLOR;
  const bad =
    parseColor(history ? themeColors.criticalHistory : themeColors.critical) || FALLBACK_COLOR;
  const good = parseColor(history ? themeColors.goodHistory : themeColors.good) || FALLBACK_COLOR;
  const grid = parseColor(themeColors.grid) || FALLBACK_COLOR;
  return {
    primary,
    secondary,
    warn,
    bad,
    good,
    grid,
    primaryCss: rgbToCss(primary),
    secondaryCss: rgbToCss(secondary),
    fillOpacity: CHART_FILL_OPACITY,
  };
}

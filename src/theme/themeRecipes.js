import { mixOpaqueColors as mixHex } from "./colorMix.js";
import { hexToOklch, oklchToHex } from "./colorTransform.js";

export const THEME_VALUE_KINDS = Object.freeze({
  SOLID_COLOR: "solidColor",
  COLOR_EFFECT: "colorEffect",
  COLOR_SCALE: "colorScale",
});

/**
 * @param {string} hex
 */
function hexChannels(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function channelsHex(channels) {
  return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

// Shared by the compiler and the editor's source descriptions.
export const TEXT_MIX = Object.freeze({
  "surface-muted": 0.04,
  "surface-raised": 0.08,
  "surface-control": 0.12,
  "text-annotation": 0.8,
  "text-secondary": 0.65,
  border: 0.16,
  grid: 0.08,
});

function historyColor(hex, surface, palette = false) {
  const { L, C, H } = hexToOklch(hex);
  return oklchToHex({
    L: L + (hexToOklch(surface).L - L) * (palette ? 0.1 : 0.2),
    C: palette ? C : C * 0.85,
    H: palette || C < 0.02 ? H : H + 30,
  });
}

/**
 * @param {string} hex
 */
function desaturate(hex) {
  return oklchToHex({ ...hexToOklch(hex), C: 0 });
}

/**
 * @param {number} opacity
 */
function effect(color, opacity) {
  return { color, opacity };
}

const SOLID = THEME_VALUE_KINDS.SOLID_COLOR;
const EFFECT = THEME_VALUE_KINDS.COLOR_EFFECT;

/**
 * @param {string} outputKind
 */
function recipe(inputKinds, outputKind, resolve) {
  return Object.freeze({ inputKinds, outputKind, resolve });
}

function neutral(key) {
  return recipe([[SOLID, SOLID]], SOLID, ([surface, text]) => mixHex(surface, text, TEXT_MIX[key]));
}

/**
 * The executable recipe catalog is also the compiler contract. `$output` means
 * the recipe preserves the registered role's value kind.
 */
export const THEME_RECIPES = Object.freeze({
  identity: recipe([[], ["$output"]], "$output", ([value]) => structuredClone(value)),
  "surface-panel": recipe([[SOLID]], SOLID, ([surface]) => surface),
  "surface-raised": neutral("surface-raised"),
  "surface-control": neutral("surface-control"),
  "surface-muted": neutral("surface-muted"),
  "text-primary": recipe([[SOLID]], SOLID, ([text]) => text),
  "text-secondary": neutral("text-secondary"),
  "text-annotation": neutral("text-annotation"),
  border: neutral("border"),
  "focus-ring": recipe([[SOLID]], SOLID, ([accent]) => accent),
  shadow: recipe([[]], EFFECT, (_, context) =>
    effect("#000000", context.colorScheme === "dark" ? 0.5 : 0.18)
  ),
  semantic: recipe([[SOLID]], SOLID, ([color]) => color),
  history: recipe([[SOLID, SOLID]], SOLID, ([source, surface]) => historyColor(source, surface)),
  "history-palette-color": recipe([[SOLID, SOLID]], SOLID, ([source, surface]) =>
    historyColor(source, surface, true)
  ),
  "history-color-scale": recipe(
    [[THEME_VALUE_KINDS.COLOR_SCALE, SOLID]],
    THEME_VALUE_KINDS.COLOR_SCALE,
    ([stops, surface]) =>
      stops.map((stop) => ({
        ...stop,
        color: historyColor(stop.color, surface, true),
      }))
  ),
  selection: recipe([[SOLID]], SOLID, ([accent]) => accent),
  grid: neutral("grid"),
  "frequency-neutral": recipe([[SOLID, SOLID, SOLID, SOLID]], SOLID, ([surface, low, mid, high]) =>
    mixHex(
      surface,
      desaturate(
        channelsHex(
          [low, mid, high]
            .map(hexChannels)
            .reduce((sum, color) => sum.map((value, index) => value + color[index] / 3), [0, 0, 0])
        )
      ),
      0.5
    )
  ),
  centroid: recipe([[SOLID, SOLID]], SOLID, ([text]) => text),
});

export function recipeContract(recipeName, roleValueKind) {
  const definition = THEME_RECIPES[recipeName];
  if (!definition) return null;
  const resolveKind = (/** @type {string} */ kind) => (kind === "$output" ? roleValueKind : kind);
  return {
    inputKinds: definition.inputKinds.map((signature) => signature.map(resolveKind)),
    outputKind: resolveKind(definition.outputKind),
  };
}

/**
 * @param {string} kind
 */
export function isThemeValueOfKind(value, kind) {
  if (kind === THEME_VALUE_KINDS.SOLID_COLOR) {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
  }
  if (kind === THEME_VALUE_KINDS.COLOR_EFFECT) {
    return (
      value != null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      isThemeValueOfKind(value.color, THEME_VALUE_KINDS.SOLID_COLOR) &&
      typeof value.opacity === "number" &&
      Number.isFinite(value.opacity) &&
      value.opacity >= 0 &&
      value.opacity <= 1
    );
  }
  if (kind === THEME_VALUE_KINDS.COLOR_SCALE) {
    return (
      Array.isArray(value) &&
      value.length >= 2 &&
      value.every(
        (stop) =>
          stop != null &&
          typeof stop === "object" &&
          typeof stop.position === "number" &&
          Number.isFinite(stop.position) &&
          isThemeValueOfKind(stop.color, THEME_VALUE_KINDS.SOLID_COLOR)
      )
    );
  }
  return false;
}

export function rgbaCssValue(effectValue) {
  const [r, g, b] = hexChannels(effectValue.color);
  return `rgba(${r}, ${g}, ${b}, ${effectValue.opacity})`;
}

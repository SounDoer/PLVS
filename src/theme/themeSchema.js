import { relativeLuminance } from "./colorMetrics.js";
import { normalizeOpaqueColor } from "./themeColorMath.js";

export const THEME_FORMAT_VERSION = 2;
export const THEME_SEMANTICS_VERSION = 6;
export const THEME_NAME_MAX_LENGTH = 64;

export const CORE_COLOR_KEYS = Object.freeze([
  "workspace",
  "surface",
  "text",
  "interfaceAccent",
  "primaryData",
  "secondaryData",
]);

export const STATUS_COLOR_KEYS = Object.freeze(["safe", "warning", "critical"]);
export const INTERFACE_COLOR_KEYS = Object.freeze(["success", "warning", "danger"]);
export const FREQUENCY_COLOR_KEYS = Object.freeze(["low", "mid", "high"]);
export const THEME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function normalizeThemeName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  return name && name.length <= THEME_NAME_MAX_LENGTH ? name : null;
}

export function normalizeThemeId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return THEME_ID_PATTERN.test(id) ? id : null;
}

function normalizeColorRecord(raw, keys) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const result = {};
  for (const key of keys) {
    const color = normalizeOpaqueColor(raw[key]);
    if (!color) return null;
    result[key] = color;
  }
  return result;
}

/**
 * @param {string} raw
 */
function normalizePresetId(raw) {
  if (raw == null || raw === "") return null;
  return normalizeThemeId(raw);
}

function normalizeIntensity(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.stops) || raw.stops.length < 2) {
    return null;
  }
  const stops = [];
  let previous = -1;
  for (const stop of raw.stops) {
    if (!stop || typeof stop !== "object") return null;
    const position = stop.position;
    const color = normalizeOpaqueColor(stop.color);
    if (
      typeof position !== "number" ||
      !Number.isFinite(position) ||
      position < 0 ||
      position > 1 ||
      position <= previous ||
      !color
    ) {
      return null;
    }
    stops.push({ position, color });
    previous = position;
  }
  if (stops[0].position !== 0 || stops.at(-1).position !== 1) return null;
  const presetId = normalizePresetId(raw.presetId);
  if (raw.presetId != null && raw.presetId !== "" && !presetId) return null;
  return { presetId, stops };
}

function normalizeSimplePalette(raw, keys) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const colors = normalizeColorRecord(raw, keys);
  if (!colors) return null;
  const presetId = normalizePresetId(raw.presetId);
  if (raw.presetId != null && raw.presetId !== "" && !presetId) return null;
  return { presetId, ...colors };
}

function normalizeOverrides(raw) {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const result = {};
  for (const [rawRoleId, rawOverride] of Object.entries(raw)) {
    const roleId = normalizeThemeId(rawRoleId);
    if (!roleId || !rawOverride || typeof rawOverride !== "object") return null;
    if (rawOverride.kind === "color") {
      const value = normalizeOpaqueColor(rawOverride.value);
      if (!value) return null;
      result[roleId] = { kind: "color", value };
      continue;
    }
    if (rawOverride.kind === "reference") {
      const source = normalizeThemeId(rawOverride.source);
      if (!source) return null;
      result[roleId] = { kind: "reference", source };
      continue;
    }
    if (rawOverride.kind === "effect") {
      const color = normalizeOpaqueColor(rawOverride.color);
      const opacity = rawOverride.opacity;
      if (
        !color ||
        typeof opacity !== "number" ||
        !Number.isFinite(opacity) ||
        opacity < 0 ||
        opacity > 1
      ) {
        return null;
      }
      result[roleId] = { kind: "effect", color, opacity };
      continue;
    }
    return null;
  }
  return result;
}

/**
 * A theme as it is authored and stored: the core colors, the four palettes, and per-role
 * overrides on top of what those derive.
 * @typedef {{
 *   formatVersion: number,
 *   semanticsVersion: number,
 *   id: string,
 *   name: string,
 *   appearanceMode?: "auto",
 *   colorScheme: "light" | "dark",
 *   core: Record<string, any>,
 *   palettes: { status: any, intensity: any, frequency: any, interface: any },
 *   overrides: Record<string, any>,
 * }} ThemeDocument
 */

// Absence of the optional flag preserves the explicit scheme in existing libraries.
export function resolveThemeAppearance(theme) {
  if (theme.appearanceMode !== "auto") return theme;
  const panel = theme.overrides["interface.surface.panel"]?.value ?? theme.core.surface;
  const text = theme.overrides["interface.text.primary"]?.value ?? theme.core.text;
  const difference = relativeLuminance(panel) - relativeLuminance(text);
  if (!difference) return theme;
  return { ...theme, colorScheme: difference < 0 ? "dark" : "light" };
}

export function setThemeAppearance(theme, mode) {
  if (mode === "auto") return resolveThemeAppearance({ ...theme, appearanceMode: "auto" });
  const next = { ...theme, colorScheme: mode };
  delete next.appearanceMode;
  return next;
}

/**
 * Normalize the current Theme authoring shape. Registry compatibility is a separate boundary;
 * this function validates only declared versions and color/palette structure.
 *
 * @param {unknown} raw
 * @returns {ThemeDocument | null}
 */
export function normalizeThemeDocumentShape(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  // An object, and nothing more is known: each field goes through its own validator below.
  const doc = /** @type {Record<string, unknown>} */ (raw);
  const palettes = /** @type {Record<string, unknown> | null | undefined} */ (doc.palettes);
  if (
    (doc.appearanceMode !== undefined && doc.appearanceMode !== "auto") ||
    doc.formatVersion !== THEME_FORMAT_VERSION ||
    doc.semanticsVersion !== THEME_SEMANTICS_VERSION
  ) {
    return null;
  }
  const id = normalizeThemeId(doc.id);
  const name = normalizeThemeName(doc.name);
  const colorScheme =
    doc.colorScheme === "light" || doc.colorScheme === "dark" ? doc.colorScheme : null;
  const core = normalizeColorRecord(doc.core, CORE_COLOR_KEYS);
  const status = normalizeSimplePalette(palettes?.status, STATUS_COLOR_KEYS);
  const intensity = normalizeIntensity(palettes?.intensity);
  const frequency = normalizeSimplePalette(palettes?.frequency, FREQUENCY_COLOR_KEYS);
  const overrides = normalizeOverrides(doc.overrides);
  if (!id || !name || !colorScheme || !core || !status || !intensity || !frequency || !overrides) {
    return null;
  }
  const interfacePalette = normalizeSimplePalette(palettes?.interface, INTERFACE_COLOR_KEYS);
  if (!interfacePalette) return null;
  return resolveThemeAppearance({
    formatVersion: THEME_FORMAT_VERSION,
    semanticsVersion: THEME_SEMANTICS_VERSION,
    id,
    name,
    colorScheme,
    ...(doc.appearanceMode === "auto" ? { appearanceMode: "auto" } : {}),
    core,
    palettes: { status, intensity, frequency, interface: interfacePalette },
    overrides,
  });
}

export function isCurrentThemeDocument(raw) {
  return normalizeThemeDocumentShape(raw) !== null;
}

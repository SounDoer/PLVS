import { DEFAULT_REFERENCE_LUFS as LOUDNESS_DEFAULT_REFERENCE_LUFS } from "../config/loudnessReferenceProfiles.js";
import { DEFAULT_FOCUS_VIEW, normalizeFocusView } from "../lib/focusView.js";
import {
  DEFAULT_DIALOGUE_VAD_ENGINE as DIALOGUE_VAD_ENGINE_FALLBACK,
  normalizeDialogueVadEngine as normalizeDialogueVadEngineValue,
} from "../lib/dialogueVadEngines.js";

export const DEFAULT_REFERENCE_LUFS = LOUDNESS_DEFAULT_REFERENCE_LUFS;
export const DEFAULT_CLOSE_ACTION = "ask";
export const CLOSE_ACTION_OPTIONS = Object.freeze(["ask", "tray", "quit"]);
export const DEFAULT_SURFACE_OPACITY = 100;
export const DEFAULT_GLASS_ENABLED = false;
export const DEFAULT_HISTORY_RETENTION_SEC = 600;
export const DEFAULT_DIALOGUE_VAD_ENGINE = DIALOGUE_VAD_ENGINE_FALLBACK;
export const HISTORY_RETENTION_OPTIONS_SEC = [0, 600, 1800, 3600, 7200, 14400];
export const DEFAULT_THEME_EDITOR_POS = Object.freeze({ x: 80, y: 80 });
export const DEFAULT_INTERFACE_SIZE = "default";
export const INTERFACE_SIZE_OPTIONS = Object.freeze([
  { id: "small", label: "Small" },
  { id: "default", label: "Default" },
  { id: "large", label: "Large" },
  { id: "extra-large", label: "Extra Large" },
]);

export function normalizeReferenceLufs(raw) {
  if (raw == null || (typeof raw === "string" && raw.trim() === "")) {
    return DEFAULT_REFERENCE_LUFS;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n >= -70 && n <= 0 ? n : DEFAULT_REFERENCE_LUFS;
}

/**
 * @param {string} raw
 */
export function normalizeCloseAction(raw) {
  return CLOSE_ACTION_OPTIONS.includes(raw) ? raw : DEFAULT_CLOSE_ACTION;
}

export function normalizeSettingsFocusView(raw) {
  return normalizeFocusView(raw ?? DEFAULT_FOCUS_VIEW);
}

export function normalizeThemeEditorPos(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_THEME_EDITOR_POS;
  const { x, y } = raw;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : DEFAULT_THEME_EDITOR_POS;
}

export function normalizeSurfaceOpacity(raw) {
  if (raw == null) return DEFAULT_SURFACE_OPACITY;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SURFACE_OPACITY;
  return Math.round(Math.max(0, Math.min(100, n)));
}

export function normalizeGlassEnabled(raw) {
  return raw === true;
}

export function crossesHistoryOff(previous, next) {
  return (previous === 0) !== (next === 0);
}

export function normalizeHistoryRetentionSec(raw) {
  return HISTORY_RETENTION_OPTIONS_SEC.includes(raw) ? raw : DEFAULT_HISTORY_RETENTION_SEC;
}

/**
 * @param {string} raw
 */
export function normalizeDialogueVadEngine(raw) {
  return normalizeDialogueVadEngineValue(raw);
}

/**
 * @param {string} raw
 */
export function normalizeInterfaceSize(raw) {
  return INTERFACE_SIZE_OPTIONS.some(({ id }) => id === raw) ? raw : DEFAULT_INTERFACE_SIZE;
}

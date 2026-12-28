import { normalizeKeyboardShortcuts } from "../data/keyboardShortcutActions.js";
import { LOUDNESS_PROFILE_OFF, parseSelection } from "../lib/loudnessProfileCatalog.js";
import { normalizeLoudnessProfiles } from "../lib/loudnessProfileNormalize.js";
import { sanitizeChannelLabelOverrides } from "../math/channelRoles.js";
import { normalizeFileSummaryMetrics } from "../lib/fileSummaryPreferences.js";
import {
  normalizeSurfaceOpacity,
  normalizeReferenceLufs,
  normalizeInterfaceSize,
  normalizeSettingsFocusView,
  normalizeThemeEditorPos,
} from "../settings/defaults.js";
import { normalizeThemeDocument } from "../theme/migrations/migrateV1Theme.js";
import { mixInputs, validMixRoles } from "../lib/mixRouting.js";
import { isSourceMixId, readSourceMixes } from "../lib/sourceMixes.js";
import { hasKnownModulesOnly } from "../workspace/panelInstances.js";

export const PROFILE_APP = "PLVS";
export const PROFILE_KIND = "configuration-profile";
export const PROFILE_VERSION = 3;
export const PROFILE_EXTENSION = "plvsconfig";

export class ProfileValidationError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = "ProfileValidationError";
  }
}

/** @returns {value is Record<string, any>} */
function isPlainObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function clonePlainObject(value) {
  return isPlainObject(value) ? { ...value } : {};
}

/**
 * @param {string} value
 */
function normalizeCaptureDeviceId(value) {
  if (value === "default") return "default";
  if (typeof value !== "string") return "default";
  return /^(in|out):\d+$/.test(value) || /^(lb|cap|app)-[0-9a-f]{32}$/.test(value)
    ? value
    : "default";
}

function normalizeWindowBounds(value) {
  if (!isPlainObject(value)) return null;
  const { x, y, width, height, isMaximized } = value;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    isMaximized: isMaximized === true,
    ...(isPlainObject(value.relative) ? { relative: { ...value.relative } } : {}),
  };
}

function normalizeSettings(settings) {
  const next = clonePlainObject(settings);
  if ("referenceLufs" in next) next.referenceLufs = normalizeReferenceLufs(next.referenceLufs);
  if ("focusView" in next) next.focusView = normalizeSettingsFocusView(next.focusView);
  if (!("surfaceOpacity" in next) && "panelOpacity" in next) {
    next.surfaceOpacity = next.panelOpacity;
  }
  delete next.panelOpacity;
  if ("surfaceOpacity" in next) {
    next.surfaceOpacity = normalizeSurfaceOpacity(next.surfaceOpacity);
  }
  if ("dockSurfaceOpacity" in next) {
    next.dockSurfaceOpacity = normalizeSurfaceOpacity(next.dockSurfaceOpacity);
  }
  if ("themeEditorPos" in next) next.themeEditorPos = normalizeThemeEditorPos(next.themeEditorPos);
  if ("interfaceSize" in next) next.interfaceSize = normalizeInterfaceSize(next.interfaceSize);
  if ("fileSummaryMetrics" in next)
    next.fileSummaryMetrics = normalizeFileSummaryMetrics(next.fileSummaryMetrics);
  if ("channelLabelOverrides" in next) {
    next.channelLabelOverrides = sanitizeChannelLabelOverrides(next.channelLabelOverrides);
  }
  if ("loudnessProfiles" in next) {
    next.loudnessProfiles = normalizeLoudnessProfiles(next.loudnessProfiles);
  }
  if ("appearance" in next && next.appearance !== "fixed" && next.appearance !== "system") {
    delete next.appearance;
  }
  if ("themeId" in next && next.themeId != null && typeof next.themeId !== "string") {
    delete next.themeId;
  }
  return next;
}

function normalizePresets(presets, loudnessProfiles) {
  if (!isPlainObject(presets)) return { list: [], activeId: null };
  const profileIds = new Set((loudnessProfiles?.profiles ?? []).map((profile) => profile.id));
  const list = (Array.isArray(presets.list) ? presets.list : [])
    .filter(
      (preset) =>
        isPlainObject(preset) &&
        typeof preset.id === "string" &&
        typeof preset.name === "string" &&
        hasKnownModulesOnly(preset)
    )
    .map((preset) => {
      const { kind, id } = parseSelection(preset.loudnessProfileActive);
      const { panelOpacity: _panelOpacity, ...rest } = preset;
      if ("surfaceOpacity" in preset || "panelOpacity" in preset) {
        rest.surfaceOpacity = normalizeSurfaceOpacity(preset.surfaceOpacity ?? preset.panelOpacity);
      }
      return {
        ...rest,
        loudnessProfileActive:
          kind === "profile" && profileIds.has(id)
            ? preset.loudnessProfileActive
            : LOUDNESS_PROFILE_OFF,
      };
    });
  const activeId =
    typeof presets.activeId === "string" && list.some((preset) => preset.id === presets.activeId)
      ? presets.activeId
      : null;
  return { list, activeId };
}

function normalizeThemes(raw) {
  if (!isPlainObject(raw)) return { themes: {}, order: [] };
  const rawThemes = isPlainObject(raw.themes) ? raw.themes : {};
  const themes = {};
  for (const [id, theme] of Object.entries(rawThemes)) {
    const normalized = normalizeThemeDocument(theme);
    if (normalized) themes[id] = normalized;
  }
  const order = (Array.isArray(raw.order) ? raw.order : []).filter(
    (id) => typeof id === "string" && themes[id]
  );
  for (const id of Object.keys(themes)) {
    if (!order.includes(id)) order.push(id);
  }
  return { themes, order };
}

// A disconnected source is valid. Reject damaged records before replacing any Library item.
function configurationMixes(raw, importing) {
  const invalid = () => new ProfileValidationError("This configuration contains an invalid Mix.");
  if (!isPlainObject(raw) || !Array.isArray(raw.list)) throw invalid();
  const ids = new Set();
  for (const mix of raw.list) {
    if (
      !isPlainObject(mix) ||
      !isSourceMixId(mix.id) ||
      ids.has(mix.id) ||
      !Array.isArray(mix.members) ||
      !mix.members.every((item) => isPlainObject(item) && typeof item.id === "string") ||
      !mixInputs(mix).every((item) => isPlainObject(item) && typeof item.id === "string") ||
      (mix.output != null && (!isPlainObject(mix.output) || typeof mix.output.id !== "string")) ||
      (mix.input != null && mix.inputs != null) ||
      (mix.referenceRoles != null && !validMixRoles(mix.referenceRoles)) ||
      (mix.output?.referenceRoles != null && !validMixRoles(mix.output.referenceRoles))
    )
      throw invalid();
    ids.add(mix.id);
    const apps = new Set(mix.members.map((member) => member.id));
    if (
      mix.applicationRoles != null &&
      (!isPlainObject(mix.applicationRoles) ||
        Object.entries(mix.applicationRoles).some(
          ([id, roles]) => !apps.has(id) || !validMixRoles(roles)
        ))
    )
      throw invalid();
    if (mix.routes != null) {
      if (!isPlainObject(mix.routes)) throw invalid();
      for (const [id, lanes] of Object.entries(mix.routes)) {
        const input = mixInputs(mix).find((item) => item.id === id);
        if (
          (!input && !apps.has(id) && mix.output?.id !== id) ||
          !isPlainObject(lanes) ||
          (importing && Object.values(lanes).some(Array.isArray)) ||
          Object.keys(lanes).some((lane) =>
            input
              ? !Array.isArray(input.channels) ||
                !input.channels.some((channel) => String(channel) === lane)
              : !validMixRoles([lane])
          )
        )
          throw invalid();
      }
    }
  }
  const list = readSourceMixes(raw);
  if (list.length !== raw.list.length) throw invalid();
  return { list };
}

export function buildProfileSnapshot(
  raw = {},
  { exportedAt = new Date().toISOString(), legacy = false, importing = false } = {}
) {
  // Keep legacy imports at v2 across Agent Control's validation and subsequent import.
  // Absence means preserve the local collection. An explicit empty v3 list clears it.
  const sourceMixes = legacy
    ? undefined
    : configurationMixes(raw.sourceMixes ?? { list: [] }, importing);
  const selectedMix = sourceMixes?.list.some((mix) => mix.id === raw.captureDeviceId);
  const settings = normalizeSettings(raw.settings);
  return {
    app: PROFILE_APP,
    kind: PROFILE_KIND,
    version: legacy ? 2 : PROFILE_VERSION,
    ...(sourceMixes && { sourceMixes }),
    exportedAt,
    settings,
    workspace: clonePlainObject(raw.workspace),
    presets: normalizePresets(raw.presets, settings.loudnessProfiles),
    themes: normalizeThemes(raw.themes),
    windowBounds: normalizeWindowBounds(raw.windowBounds),
    captureDeviceId: selectedMix
      ? raw.captureDeviceId
      : normalizeCaptureDeviceId(raw.captureDeviceId),
    keyboardShortcuts: normalizeKeyboardShortcuts(raw.keyboardShortcuts, {
      clearShortcut: raw.clearShortcut,
      clearGlobal: raw.clearGlobal,
    }),
  };
}

export function normalizeImportedProfile(raw) {
  if (!isPlainObject(raw)) {
    throw new ProfileValidationError("Choose a PLVS configuration file.");
  }
  if (raw.app !== PROFILE_APP || raw.kind !== PROFILE_KIND) {
    throw new ProfileValidationError("This is not a PLVS configuration file.");
  }
  if (!Number.isInteger(raw.version) || raw.version < 1) {
    throw new ProfileValidationError("This PLVS configuration file is missing a version.");
  }
  if (raw.version > PROFILE_VERSION) {
    throw new ProfileValidationError("This PLVS configuration file was made by a newer version.");
  }
  if (
    (raw.version >= 3 && !Array.isArray(raw.sourceMixes?.list)) ||
    !isPlainObject(raw.settings) ||
    !isPlainObject(raw.workspace) ||
    !Array.isArray(raw.presets?.list) ||
    !isPlainObject(raw.themes?.themes) ||
    ("loudnessProfiles" in raw.settings && !Array.isArray(raw.settings.loudnessProfiles?.profiles))
  ) {
    throw new ProfileValidationError(
      "This PLVS configuration is incomplete. Choose a complete configuration export."
    );
  }
  const opts = typeof raw.exportedAt === "string" ? { exportedAt: raw.exportedAt } : undefined;
  const snapshot = buildProfileSnapshot(raw, { ...opts, legacy: raw.version < 3, importing: true });
  if (
    raw.version >= 3 &&
    typeof raw.captureDeviceId === "string" &&
    raw.captureDeviceId.startsWith("mix-") &&
    snapshot.captureDeviceId !== raw.captureDeviceId
  ) {
    throw new ProfileValidationError("The selected Mix is missing from this configuration.");
  }
  return snapshot;
}

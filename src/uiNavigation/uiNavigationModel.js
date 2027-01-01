import { statusActionTarget, statusDismissTarget, statusHelpTarget } from "../lib/appStatus.js";
import { randomUuid } from "../lib/randomUuid.js";

export const UI_SETTINGS_SECTIONS = Object.freeze([
  "behavior",
  "shortcuts",
  "appearance",
  "analysis",
  "transfer",
  "agent-control",
  "hardware-display",
  "about",
]);

export const TOOLBAR_MENUS = Object.freeze([
  "sources",
  "loudness-profile",
  "panels",
  "views",
  "presets",
  "status",
]);

export const UI_SURFACE_KINDS = Object.freeze([
  "settings",
  "remoteDisplay",
  "panelSettings",
  "themeEditor",
  "loudnessProfileEditor",
  "sourceMixEditor",
  "feedback",
  "update",
  "crashReport",
  "closeConfirmation",
  "libraryConflict",
  "confirmation",
  "libraryExport",
  "fileAudioTrack",
  "fileStatistics",
  "importReview",
  "importComplete",
  "status",
  "quickTour",
  "toolbarMenu",
  "dockToolbar",
  "panelHelp",
  "panelFullscreen",
  "addPanel",
  "sourceGroup",
  "dropdown",
]);

export const UI_SURFACE_ORIGINS = Object.freeze(["navigable", "event", "nested"]);
export const UI_SURFACE_ACTIONS = Object.freeze(["close", "cancel"]);
export const UI_NAVIGATION_ERROR_CODES = Object.freeze([
  "uiGenerationConflict",
  "uiSurfaceNotFound",
  "uiTargetNotFound",
  "uiTargetNotVisible",
  "surfaceUnavailable",
  "uiActionUnavailable",
  "uiConflict",
  "uiBusy",
  "editorActive",
  "uiNotSettled",
]);

const UI_ERROR_MESSAGES = Object.freeze({
  uiGenerationConflict: "The visible UI changed after it was inspected.",
  uiSurfaceNotFound: "The requested UI surface is no longer open.",
  uiTargetNotFound: "The requested UI target does not exist.",
  uiTargetNotVisible: "The requested UI target is not currently visible.",
  surfaceUnavailable: "The requested UI surface is unavailable in the current window form.",
  uiActionUnavailable: "The requested action is unavailable for this UI surface.",
  uiConflict: "Another UI surface prevents this navigation action.",
  uiBusy: "The requested UI surface is busy.",
  editorActive: "A different authoring editor is already open.",
  uiNotSettled: "The requested UI surface did not settle in time.",
});

const UI_ERROR_DETAIL_FIELDS = Object.freeze([
  "expectedUiGeneration",
  "currentUiGeneration",
  "surfaceId",
  "kind",
  "action",
  "panelId",
  "themeId",
  "profileId",
  "mixId",
  "section",
  "menu",
  "group",
  "control",
  "windowForm",
  "editors",
]);

export function createUiNavigationError(reason, details = {}) {
  if (!UI_NAVIGATION_ERROR_CODES.includes(reason)) {
    throw new Error(`Unknown UI Navigation error: ${reason}`);
  }
  const publicDetails = {};
  for (const field of UI_ERROR_DETAIL_FIELDS) {
    const value = details[field];
    if (typeof value === "number" && Number.isFinite(value)) publicDetails[field] = value;
    if (typeof value === "string" && value.length <= 128) publicDetails[field] = value;
    if (field === "editors" && Array.isArray(value)) {
      publicDetails.editors = value
        .filter((editor) => typeof editor === "string" && editor.length <= 64)
        .slice(0, 8);
    }
  }
  return Object.assign(new Error(UI_ERROR_MESSAGES[reason]), {
    reason,
    details: publicDetails,
  });
}

export function createUiNavigationState() {
  return Object.freeze({ uiGeneration: 0, surfaces: Object.freeze([]) });
}

/** @param {() => string} [makeUuid] */
export function createUiSurfaceId(makeUuid = randomUuid) {
  const entropy = String(makeUuid())
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 60);
  if (entropy.length < 16) throw new Error("UI surface entropy is invalid.");
  return `ui-${entropy}`;
}

const PUBLIC_TARGET_FIELDS = Object.freeze([
  "intent",
  "panelId",
  "themeId",
  "profileId",
  "draftId",
  "section",
  "page",
  "phase",
  "step",
  "menu",
  "group",
  "control",
  "presentation",
  "purpose",
  "editorKind",
  "editorSurfaceId",
]);

function projectTarget(target) {
  const projected = {};
  for (const field of PUBLIC_TARGET_FIELDS) {
    if (target?.[field] !== undefined) projected[field] = target[field];
  }
  return projected;
}

function projectSurface(surface) {
  if (!UI_SURFACE_KINDS.includes(surface.kind)) throw new Error("UI surface kind is invalid.");
  if (!UI_SURFACE_ORIGINS.includes(surface.origin))
    throw new Error("UI surface origin is invalid.");
  if (!/^ui-[a-z0-9-]{16,60}$/.test(surface.surfaceId ?? "")) {
    throw new Error("UI surface ID is invalid.");
  }
  const projected = {
    surfaceId: surface.surfaceId,
    kind: surface.kind,
    origin: surface.origin,
    blocking: Boolean(surface.blocking),
  };
  for (const field of ["dirty", "stale", "busy"]) {
    if (surface[field] !== undefined) projected[field] = Boolean(surface[field]);
  }
  projected.dismissible = Boolean(surface.dismissible);
  projected.supportedActions = Object.freeze(
    [
      ...new Set(
        (surface.supportedActions ?? []).filter((action) => UI_SURFACE_ACTIONS.includes(action))
      ),
    ].sort()
  );
  if (surface.generationKey !== undefined) projected.generationKey = surface.generationKey;
  if (surface.choices) projected.choices = Object.freeze(surface.choices.map(Object.freeze));
  projected.target = Object.freeze(projectTarget(surface.target));
  return Object.freeze(projected);
}

export function mountUiSurface(state, surface) {
  const projected = projectSurface(surface);
  const existingIndex = state.surfaces.findIndex(
    (candidate) => candidate.surfaceId === projected.surfaceId
  );
  if (
    existingIndex >= 0 &&
    JSON.stringify(state.surfaces[existingIndex]) === JSON.stringify(projected)
  ) {
    return state;
  }
  const surfaces = [...state.surfaces];
  if (existingIndex >= 0) surfaces[existingIndex] = projected;
  else surfaces.push(projected);
  return Object.freeze({
    uiGeneration: state.uiGeneration + 1,
    surfaces: Object.freeze(surfaces),
  });
}

export function unmountUiSurface(state, surfaceId) {
  if (!state.surfaces.some((surface) => surface.surfaceId === surfaceId)) return state;
  return Object.freeze({
    uiGeneration: state.uiGeneration + 1,
    surfaces: Object.freeze(state.surfaces.filter((surface) => surface.surfaceId !== surfaceId)),
  });
}

export function focusUiSurface(state, surfaceId) {
  const index = state.surfaces.findIndex((surface) => surface.surfaceId === surfaceId);
  if (index < 0 || index === state.surfaces.length - 1) return state;
  const surfaces = [...state.surfaces];
  const [surface] = surfaces.splice(index, 1);
  surfaces.push(surface);
  return Object.freeze({
    uiGeneration: state.uiGeneration + 1,
    surfaces: Object.freeze(surfaces),
  });
}

export const UI_STATUS_IDS = Object.freeze([
  "panel-placement",
  "notice",
  "configuration-restart",
  "audio-drop",
  "audio-interruption",
  "mix-capture",
  "channel-layout",
  "channel-layout-inferred",
  "firmware",
  "update",
]);

/** The status entry's conditions by identity and kind only; texts and details stay private. */
export function projectUiStatus(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => UI_STATUS_IDS.includes(item?.id))
    .map((item) => {
      const dismiss = statusDismissTarget(item);
      const help = statusHelpTarget(item);
      const action = statusActionTarget(item);
      return {
        id: item.id,
        kind: String(item.kind ?? "info"),
        ...(dismiss && { dismissTarget: dismiss }),
        ...(item.dismissed && { dismissed: true }),
        ...(item.id === "firmware" && { phase: item.phase }),
        ...(help && { helpTopic: item.helpTopic, helpTarget: help }),
        ...(action && { action: item.action, actionTarget: action }),
      };
    });
}

export function projectUiInspection(
  state,
  { workbench, window, activeBlockingEditors, status = [] }
) {
  return {
    uiGeneration: state.uiGeneration,
    workbench,
    window,
    activeBlockingEditors,
    status: projectUiStatus(status),
    topSurfaceId: state.surfaces.at(-1)?.surfaceId ?? null,
    surfaces: state.surfaces,
  };
}

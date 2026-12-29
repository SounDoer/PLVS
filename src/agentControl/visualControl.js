import { isUiTargetId } from "../uiNavigation/uiTargets.js";

export const VISUAL_SCREENSHOT_TARGET_KINDS = Object.freeze([
  "main",
  "named",
  "workspace",
  "panel",
  "dockHeader",
  "dockEditor",
  "dockUpdate",
  "dockImport",
  "dockSettings",
  "tray",
  "hardwareDisplay",
]);
/** `dock` records the strip with its toolbar and editor as one screen region. */
export const VISUAL_RECORDING_TARGET_KINDS = Object.freeze(["main", "workspace", "dock"]);
export const VISUAL_TARGET_KINDS = Object.freeze([...VISUAL_SCREENSHOT_TARGET_KINDS, "dock"]);
export const VISUAL_AUDIO_SOURCES = Object.freeze(["none", "measuredSource"]);

/** Room above (or below) the strip for the Dock toolbar and the tallest Dock editor, in CSS px. */
export const DOCK_RECORDING_EXTENT_PX = 36 + 640;

/**
 * The screen region a Dock recording covers, in the strip's own CSS pixels: the strip plus the
 * toolbar and editor that open toward the middle of the screen. Fixed for the whole take, so an
 * editor opening or closing never changes the video size.
 *
 * @param {{ rect: any, viewport: { width: number, height: number } }} strip
 * @param {string} edge
 */
export function dockRecordingRegion(strip, edge) {
  const { width, height } = strip.viewport;
  return {
    rect:
      edge === "top"
        ? { x: 0, y: 0, width, height: height + DOCK_RECORDING_EXTENT_PX }
        : { x: 0, y: -DOCK_RECORDING_EXTENT_PX, width, height: height + DOCK_RECORDING_EXTENT_PX },
    viewport: strip.viewport,
  };
}
export const VISUAL_CURSOR_MODES = Object.freeze(["none", "visible"]);
export const VISUAL_RECORDING_PERMISSIONS = Object.freeze(["granted", "required", "unsupported"]);
export const VISUAL_RECORDING_STATES = Object.freeze([
  "starting",
  "recording",
  "stopping",
  "completed",
  "failed",
]);

export const VISUAL_SCREENSHOT_METHODS = Object.freeze([
  ...commandEntriesForFeatureGate("visual").map(({ wireMethod }) => wireMethod),
  ...commandEntriesForFeatureGate("visual.screenshot").map(({ wireMethod }) => wireMethod),
]);
export const VISUAL_RECORDING_METHODS = Object.freeze(
  commandEntriesForFeatureGate("visual.recording").map(({ wireMethod }) => wireMethod)
);

const SCREENSHOT_FORMAT = "png";
const RECORDING_CONTAINER = "mp4";
const RECORDING_VIDEO_CODEC = "h264";
const SUPPORTED_FPS = Object.freeze([15, 30, 60]);

function isPlainJsonObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function normalizeVisualTarget(value) {
  if (!isPlainJsonObject(value)) {
    return {
      ok: false,
      path: "",
      message: "target must be a plain semantic target object.",
    };
  }

  const allowedFields =
    value.kind === "panel"
      ? new Set(["kind", "panelId"])
      : value.kind === "named"
        ? new Set(["kind", "targetId"])
        : new Set(["kind"]);
  const extraField = Object.keys(value).find((key) => !allowedFields.has(key));
  if (extraField) {
    return {
      ok: false,
      path: `.${extraField}`,
      message: `Unknown target field: ${extraField}.`,
    };
  }
  if (!VISUAL_TARGET_KINDS.includes(value.kind)) {
    return {
      ok: false,
      path: ".kind",
      message: `target.kind must be one of: ${VISUAL_TARGET_KINDS.join(", ")}.`,
    };
  }
  if (value.kind === "panel") {
    if (typeof value.panelId !== "string" || value.panelId.trim() === "") {
      return {
        ok: false,
        path: ".panelId",
        message: "target.panelId must be a non-empty string for a Panel target.",
      };
    }
    return { ok: true, target: { kind: value.kind, panelId: value.panelId } };
  }
  if (value.kind === "named") {
    if (!isUiTargetId(value.targetId)) {
      return {
        ok: false,
        path: ".targetId",
        message: "target.targetId must be a named UI target.",
      };
    }
    return { ok: true, target: { kind: value.kind, targetId: value.targetId } };
  }
  return { ok: true, target: { kind: value.kind } };
}

const RECORDING_UNAVAILABLE_REASONS = Object.freeze([
  "visualUnavailable",
  "recordingEncoderUnavailable",
]);

/**
 * Why recording is unavailable, as the native layer reported it, or a generic platform reason.
 * The same object is the failure a recording start returns, so describe and start agree.
 */
export function recordingUnavailability(platform) {
  if (platform?.recording?.available === true) return null;
  const native = platform?.recording?.unavailable;
  if (
    isPlainJsonObject(native) &&
    RECORDING_UNAVAILABLE_REASONS.includes(native.reason) &&
    typeof native.message === "string"
  ) {
    return {
      reason: native.reason,
      message: native.message,
      details: isPlainJsonObject(native.details) ? native.details : null,
    };
  }
  return {
    reason: "visualUnavailable",
    message: "Visual recording is unavailable on this platform.",
    details: null,
  };
}

function retainKnown(values, allowed) {
  if (!Array.isArray(values)) return [];
  return allowed.filter((value) => values.includes(value));
}

export function buildVisualDescription({ revision, platform, runtime }) {
  const screenshotAvailable = platform?.screenshot?.available === true;
  const recordingAvailable = platform?.recording?.available === true;
  const screenshotTargets = screenshotAvailable
    ? screenshotTargetsWithNamed(platform.screenshot.targets)
    : [];
  const recordingTargets = recordingAvailable
    ? retainKnown(platform.recording.targets, VISUAL_RECORDING_TARGET_KINDS)
    : [];
  const audioSources = recordingAvailable
    ? retainKnown(platform.recording.audioSources, VISUAL_AUDIO_SOURCES)
    : [];
  const cursorModes = recordingAvailable
    ? retainKnown(platform.recording.cursorModes, VISUAL_CURSOR_MODES)
    : [];
  const sourceMode = runtime?.sourceMode === "file" ? "file" : "live";
  const preferredAudioSource = sourceMode === "live" ? "measuredSource" : "none";
  const defaultAudioSource = audioSources.includes(preferredAudioSource)
    ? preferredAudioSource
    : (audioSources[0] ?? "none");
  const permission = VISUAL_RECORDING_PERMISSIONS.includes(platform?.recording?.permission)
    ? platform.recording.permission
    : "unsupported";

  return {
    revision,
    platform: String(platform?.platform ?? "unknown"),
    screenshot: {
      available: screenshotAvailable,
      targets: screenshotTargets,
      format: SCREENSHOT_FORMAT,
      maxConcurrent: 1,
    },
    recording: {
      available: recordingAvailable,
      unavailable: recordingUnavailability(platform),
      permission,
      targets: recordingTargets,
      container: RECORDING_CONTAINER,
      videoCodec: RECORDING_VIDEO_CODEC,
      audioSources,
      defaultAudioSource,
      cursorModes,
      defaultCursorMode: "none",
      indicatorModes: ["visible", "hidden"],
      defaultIndicatorMode: "visible",
      defaultFps: 30,
      supportedFps: [...SUPPORTED_FPS],
      defaultMaxDurationSeconds: 60,
      maximumDurationSeconds: 1800,
      maximumArtifactBytes: 2 * 1024 * 1024 * 1024,
      maxConcurrent: 1,
    },
    runtime: {
      windowForm: runtime?.windowForm === "dock" ? "dock" : "normal",
      sourceMode,
      availableScreenshotTargets: retainKnown(
        screenshotTargetsWithNamed(runtime?.availableScreenshotTargets),
        screenshotTargets
      ),
      availableAudioSources: retainKnown(runtime?.availableAudioSources, audioSources),
    },
  };
}

function screenshotTargetsWithNamed(targets) {
  const known = retainKnown(targets, VISUAL_SCREENSHOT_TARGET_KINDS);
  return known.includes("main") && !known.includes("named") ? [...known, "named"] : known;
}
import { commandEntriesForFeatureGate } from "./commandManifest.js";

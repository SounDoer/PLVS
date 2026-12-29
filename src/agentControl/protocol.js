import { normalizeDockRequest } from "./requestValidation/dock.js";
import {
  error,
  invalidParams,
  isPlainJsonObject,
  unknownField,
  validateExpectedRevision,
} from "./requestValidation/common.js";
import {
  VISUAL_RECORDING_TARGET_KINDS,
  VISUAL_SCREENSHOT_TARGET_KINDS,
  normalizeVisualTarget,
} from "./visualControl.js";
import { commandEntriesForFamily } from "./commandManifest.js";
import { normalizeMeasurementPredicate } from "./measurementPredicates.js";
import { WINDOW_OFFSET_MAX, WINDOW_SIZE_MAX, WINDOW_SIZE_MIN } from "./windowControl.js";
import { isUiTargetId } from "../uiNavigation/uiTargets.js";
import { isSourceMixId } from "../lib/sourceMixes.js";

const SOURCE_GROUPS = Object.freeze(["channels", "mixes", "output", "input", "applications"]);
import { POINTER_DURATION_MAX_MS } from "./handlers/pointer.js";
import { HOLD_SLOW_MAX_MS } from "./handlers/gestures.js";
import {
  SPECTRUM_READOUT_DEFAULT_RESOLUTION,
  SPECTRUM_READOUT_RESOLUTIONS,
} from "./spectrumReadout.js";
import { TOOLBAR_MENUS, UI_SETTINGS_SECTIONS } from "../uiNavigation/uiNavigationModel.js";

const requiredOptionActions = new Map(
  [
    ...commandEntriesForFamily("display"),
    ...commandEntriesForFamily("desktop"),
    ...commandEntriesForFamily("firmware"),
    ...commandEntriesForFamily("panel"),
  ]
    .filter(
      ({ id }) =>
        (id.startsWith("display.") && id !== "display.inspect") ||
        id.startsWith("desktop.") ||
        (id.startsWith("firmware.") && id !== "firmware.inspect") ||
        id === "panel.add" ||
        id === "panel.confirmPlacement" ||
        id === "panel.rename" ||
        id === "panel.resetTitle"
    )
    .map((entry) => [entry.wireMethod, entry.wireParams])
);

const REQUEST_FIELDS = new Set(["jsonrpc", "id", "method", "params"]);
const TRANSPORT_ACTIONS = new Set([
  "transport.live.start",
  "transport.live.stop",
  "transport.file.analyze",
  "transport.file.reanalyze",
  "transport.file.restore",
  "transport.file.stop",
]);
const LIBRARY_EXPORT_METHODS = new Set(["preset.export", "theme.export", "loudnessProfile.export"]);
const LIBRARY_IMPORT_METHODS = new Set(["preset.import", "theme.import", "loudnessProfile.import"]);
export const DEVICE_CONTROL_METHODS = Object.freeze(
  commandEntriesForFamily("device").map(({ wireMethod }) => wireMethod)
);

/**
 * @param {string} method
 */
export function isDeviceQuery(method) {
  return method === "device.list" || method === "device.inspect";
}

/**
 * @param {string} method
 */
export function isDeviceMutation(method) {
  return method === "device.select";
}

/**
 * @param {string} method
 */
export function isTransportAction(method) {
  return TRANSPORT_ACTIONS.has(method);
}

function validateExpectedUiGeneration(params) {
  if (params.expectedUiGeneration === undefined) {
    return error(
      "uiGenerationRequired",
      "$.params.expectedUiGeneration",
      "expectedUiGeneration is required for every UI action.",
      -32602
    );
  }
  if (!Number.isSafeInteger(params.expectedUiGeneration) || params.expectedUiGeneration < 0) {
    return invalidParams(
      "$.params.expectedUiGeneration",
      "expectedUiGeneration must be a non-negative safe integer."
    );
  }
  return null;
}

function validateExpectedDraftGeneration(params) {
  if (params.expectedDraftGeneration === undefined) {
    return error(
      "draftGenerationRequired",
      "$.params.expectedDraftGeneration",
      "expectedDraftGeneration is required for every editor draft mutation.",
      -32602
    );
  }
  if (!Number.isSafeInteger(params.expectedDraftGeneration) || params.expectedDraftGeneration < 0) {
    return invalidParams(
      "$.params.expectedDraftGeneration",
      "expectedDraftGeneration must be a non-negative safe integer."
    );
  }
  return null;
}

/** Methods whose change can be applied as evenly spaced steps, so a recording shows motion. */
export const PACED_METHODS = Object.freeze([
  "axis.shared.update",
  "axis.panel.update",
  "panel.update",
  "transport.snapshot.select",
]);
export const PACED_STEPS_MAX = 60;
export const PACED_DURATION_MAX_MS = 10000;

/**
 * `steps` and `durationMs` are validated here and taken off the request, so each paced method's own
 * validation stays unchanged; they are put back on the normalized params afterwards.
 */
function normalizePacedRequest(input) {
  const { steps, durationMs, ...params } = input.params;
  if (steps !== undefined && (!Number.isInteger(steps) || steps < 2 || steps > PACED_STEPS_MAX)) {
    return invalidParams(
      "$.params.steps",
      `steps must be an integer from 2 to ${PACED_STEPS_MAX}.`
    );
  }
  if (
    durationMs !== undefined &&
    (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > PACED_DURATION_MAX_MS)
  ) {
    return invalidParams(
      "$.params.durationMs",
      `durationMs must be an integer from 0 to ${PACED_DURATION_MAX_MS}.`
    );
  }
  if (durationMs !== undefined && steps === undefined) {
    return invalidParams("$.params.durationMs", "durationMs requires steps.");
  }
  if (steps !== undefined && params.dryRun === true) {
    return invalidParams("$.params.steps", "steps cannot be combined with dryRun.");
  }
  const normalized = normalizeAgentControlRequest({ ...input, params });
  if (!normalized.ok || steps === undefined) return normalized;
  normalized.request.params = { ...normalized.request.params, steps, durationMs: durationMs ?? 0 };
  return normalized;
}

export function normalizeAgentControlRequest(input) {
  if (
    isPlainJsonObject(input) &&
    PACED_METHODS.includes(input.method) &&
    isPlainJsonObject(input.params) &&
    ("steps" in input.params || "durationMs" in input.params)
  ) {
    return normalizePacedRequest(input);
  }
  if (!isPlainJsonObject(input)) {
    return error("invalidRequest", "$", "Request must be a plain JSON object.", -32600);
  }
  const extraRequestField = unknownField(input, REQUEST_FIELDS);
  if (extraRequestField) {
    return error(
      "invalidRequest",
      `$.${extraRequestField}`,
      `Unknown request field: ${extraRequestField}.`,
      -32600
    );
  }
  if (
    input.jsonrpc !== "2.0" ||
    typeof input.id !== "string" ||
    input.id === "" ||
    typeof input.method !== "string"
  ) {
    return error("invalidRequest", "$", "Invalid JSON-RPC request envelope.", -32600);
  }
  if (!isPlainJsonObject(input.params)) {
    return invalidParams("$.params", "Request params must be a plain JSON object.");
  }

  const simpleAction = requiredOptionActions.get(input.method);
  if (simpleAction) {
    const extra = unknownField(input.params, new Set(simpleAction.required));
    if (extra) return invalidParams(`$.params.${extra}`, "Unexpected action parameter.");
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    for (const field of simpleAction.required) {
      if (field === "expectedRevision") continue;
      if (field === "expectedUiGeneration") {
        const error = validateExpectedUiGeneration(input.params);
        if (error) return error;
        continue;
      }
      const value = input.params[field];
      const choices = simpleAction.properties[field].enum;
      if (choices && !choices.includes(value))
        return invalidParams(`$.params.${field}`, `Expected one of ${choices.join(", ")}.`);
      if (typeof value !== "string" || !value.trim())
        return invalidParams(`$.params.${field}`, "Expected a non-empty string.");
    }
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: { ...input.params } },
    };
  }

  if (["mix.list", "mix.rename", "mix.delete"].includes(input.method)) {
    const list = input.method === "mix.list";
    const rename = input.method === "mix.rename";
    const allowed = new Set(
      list ? [] : ["mixId", "expectedRevision", "dryRun", ...(rename ? ["name"] : [])]
    );
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (!list) {
      const revisionError = validateExpectedRevision(input.params);
      if (revisionError) return revisionError;
      if (!isSourceMixId(input.params.mixId))
        return invalidParams("$.params.mixId", "mixId must be a saved Mix ID.");
      if (
        rename &&
        (typeof input.params.name !== "string" ||
          !input.params.name.trim() ||
          input.params.name.length > 512)
      )
        return invalidParams("$.params.name", "name must contain 1 to 512 characters.");
      if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean")
        return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { ...input.params, ...(rename && { name: input.params.name.trim() }) },
      },
    };
  }

  if (input.method === "editorDraft.describe" || input.method === "editorDraft.inspect") {
    const allowed =
      input.method === "editorDraft.describe" ? new Set(["kind"]) : new Set(["kind", "surfaceId"]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (!["theme", "loudness-profile", "feedback", "welcome", "mix"].includes(input.params.kind)) {
      return invalidParams("$.params.kind", "Unknown editor draft kind.");
    }
    if (
      input.method === "editorDraft.inspect" &&
      !/^ui-[a-z0-9-]{16,60}$/.test(input.params.surfaceId ?? "")
    ) {
      return invalidParams("$.params.surfaceId", "surfaceId must be an exact UI surface ID.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          kind: input.params.kind,
          ...(input.method === "editorDraft.inspect" ? { surfaceId: input.params.surfaceId } : {}),
        },
      },
    };
  }

  if (
    [
      "editorDraft.patch",
      "editorDraft.undo",
      "editorDraft.redo",
      "editorDraft.discard",
      "editorDraft.save",
    ].includes(input.method)
  ) {
    const actionField =
      input.method === "editorDraft.patch"
        ? "patch"
        : input.method === "editorDraft.discard"
          ? "decisionSurfaceId"
          : null;
    const allowed = new Set([
      "kind",
      "surfaceId",
      "expectedRevision",
      "expectedUiGeneration",
      "expectedDraftGeneration",
      ...(actionField ? [actionField] : []),
    ]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      !["theme", "loudness-profile"].includes(input.params.kind) &&
      !(
        input.method === "editorDraft.patch" &&
        ["feedback", "welcome", "mix"].includes(input.params.kind)
      ) &&
      !(input.method === "editorDraft.save" && input.params.kind === "mix")
    ) {
      return invalidParams("$.params.kind", "Editor draft kind is unavailable for this command.");
    }
    if (!/^ui-[a-z0-9-]{16,60}$/.test(input.params.surfaceId ?? "")) {
      return invalidParams("$.params.surfaceId", "surfaceId must be an exact UI surface ID.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const uiGenerationError = validateExpectedUiGeneration(input.params);
    if (uiGenerationError) return uiGenerationError;
    const draftGenerationError = validateExpectedDraftGeneration(input.params);
    if (draftGenerationError) return draftGenerationError;
    if (input.method === "editorDraft.patch" && !isPlainJsonObject(input.params.patch)) {
      return invalidParams("$.params.patch", "patch must be a plain JSON object.");
    }
    if (
      input.method === "editorDraft.discard" &&
      !/^ui-[a-z0-9-]{16,60}$/.test(input.params.decisionSurfaceId ?? "")
    ) {
      return invalidParams(
        "$.params.decisionSurfaceId",
        "decisionSurfaceId must be an exact UI surface ID."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          kind: input.params.kind,
          surfaceId: input.params.surfaceId,
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
          expectedDraftGeneration: input.params.expectedDraftGeneration,
          ...(actionField ? { [actionField]: input.params[actionField] } : {}),
        },
      },
    };
  }

  if (input.method === "ui.inspect") {
    const field = Object.keys(input.params)[0];
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    return { ok: true, request: { id: input.id, method: input.method, params: {} } };
  }

  if (input.method === "ui.show.themeEditor") {
    const field = unknownField(
      input.params,
      new Set(["mode", "themeId", "page", "expectedRevision", "expectedUiGeneration"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const generationError = validateExpectedUiGeneration(input.params);
    if (generationError) return generationError;
    if (!["create", "edit", "customize", "duplicate"].includes(input.params.mode)) {
      return invalidParams("$.params.mode", "mode must be create, edit, customize, or duplicate.");
    }
    const needsThemeId = input.params.mode !== "create";
    if (
      needsThemeId !==
      (typeof input.params.themeId === "string" && input.params.themeId.trim() !== "")
    ) {
      return invalidParams(
        "$.params.themeId",
        needsThemeId
          ? "themeId is required for this authoring mode."
          : "themeId is not valid for create mode."
      );
    }
    if (
      input.params.page !== undefined &&
      !["core", "palettes", "advanced"].includes(input.params.page)
    ) {
      return invalidParams("$.params.page", "page must be core, palettes, or advanced.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          mode: input.params.mode,
          ...(needsThemeId ? { themeId: input.params.themeId } : {}),
          ...(input.params.page === undefined ? {} : { page: input.params.page }),
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
        },
      },
    };
  }

  if (input.method === "ui.show.loudnessProfileEditor") {
    const field = unknownField(
      input.params,
      new Set(["mode", "profileId", "expectedRevision", "expectedUiGeneration"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const generationError = validateExpectedUiGeneration(input.params);
    if (generationError) return generationError;
    if (!["create", "edit"].includes(input.params.mode)) {
      return invalidParams("$.params.mode", "mode must be create or edit.");
    }
    const needsProfileId = input.params.mode === "edit";
    if (
      needsProfileId !==
      (typeof input.params.profileId === "string" && input.params.profileId.trim() !== "")
    ) {
      return invalidParams(
        "$.params.profileId",
        needsProfileId
          ? "profileId is required for edit mode."
          : "profileId is not valid for create mode."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          mode: input.params.mode,
          ...(needsProfileId ? { profileId: input.params.profileId } : {}),
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
        },
      },
    };
  }

  if (input.method === "ui.show.toolbarMenu") {
    const field = unknownField(
      input.params,
      new Set(["menu", "expectedRevision", "expectedUiGeneration"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const generationError = validateExpectedUiGeneration(input.params);
    if (generationError) return generationError;
    if (!TOOLBAR_MENUS.includes(input.params.menu)) {
      return invalidParams("$.params.menu", `menu must be one of ${TOOLBAR_MENUS.join(", ")}.`);
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          menu: input.params.menu,
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
        },
      },
    };
  }

  if (
    [
      "ui.show.panelHelp",
      "ui.show.panelFullscreen",
      "ui.show.sourceGroup",
      "ui.show.dropdown",
      "ui.action",
    ].includes(input.method)
  ) {
    const name =
      input.method === "ui.show.panelHelp" || input.method === "ui.show.panelFullscreen"
        ? "panelId"
        : input.method === "ui.show.sourceGroup"
          ? "group"
          : input.method === "ui.action"
            ? "target"
            : "control";
    const field = unknownField(
      input.params,
      new Set([name, "expectedRevision", "expectedUiGeneration"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const generationError = validateExpectedUiGeneration(input.params);
    if (generationError) return generationError;
    const value = input.params[name];
    const valid =
      name === "group"
        ? SOURCE_GROUPS.includes(value)
        : name === "control" || name === "target"
          ? isUiTargetId(value)
          : typeof value === "string" && value.trim() !== "";
    if (!valid) return invalidParams(`$.params.${name}`, `${name} is invalid.`);
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          [name]: value,
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
        },
      },
    };
  }

  if (input.method === "measurement.spectrum") {
    const field = unknownField(input.params, new Set(["panelId", "resolution"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (typeof input.params.panelId !== "string" || input.params.panelId.trim() === "") {
      return invalidParams("$.params.panelId", "panelId must be a non-empty string.");
    }
    const { resolution } = input.params;
    if (resolution !== undefined && !Object.hasOwn(SPECTRUM_READOUT_RESOLUTIONS, resolution)) {
      return invalidParams(
        "$.params.resolution",
        `resolution must be one of ${Object.keys(SPECTRUM_READOUT_RESOLUTIONS).join(", ")}.`
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          panelId: input.params.panelId,
          resolution: resolution ?? SPECTRUM_READOUT_DEFAULT_RESOLUTION,
        },
      },
    };
  }

  if (input.method === "ui.scroll" || input.method === "ui.reveal") {
    const destinations = input.method === "ui.scroll" ? ["to", "by", "percent"] : [];
    const params = input.params;
    const field = unknownField(
      params,
      new Set([
        "target",
        "durationMs",
        "expectedRevision",
        "expectedUiGeneration",
        ...destinations,
        ...(destinations.length ? ["axis"] : []),
      ])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const conflict = validateExpectedRevision(params) ?? validateExpectedUiGeneration(params);
    if (conflict) return conflict;
    if (!isUiTargetId(params.target))
      return invalidParams("$.params.target", "Expected a named UI target.");
    if (
      destinations.length &&
      destinations.filter((key) => Object.hasOwn(params, key)).length !== 1
    )
      return invalidParams("$.params", "Choose exactly one of to, by or percent.");
    if ("axis" in params && !["x", "y"].includes(params.axis))
      return invalidParams("$.params.axis", "Expected x or y.");
    if ("to" in params && !["top", "bottom", "left", "right"].includes(params.to))
      return invalidParams("$.params.to", "Expected top, bottom, left or right.");
    if (params.to && params.axis && (params.axis === "x") !== ["left", "right"].includes(params.to))
      return invalidParams("$.params.axis", "Destination conflicts with axis.");
    for (const [key, min, max] of [
      ["durationMs", 0, 3000],
      ["percent", 0, 100],
      ["by", -2147483648, 2147483647],
    ]) {
      if (
        key in params &&
        (!Number.isInteger(params[key]) || params[key] < min || params[key] > max)
      )
        return invalidParams(`$.params.${key}`, `Expected an integer from ${min} to ${max}.`);
    }
    return { ok: true, request: { id: input.id, method: input.method, params } };
  }

  if (input.method === "ui.locate") {
    const field = unknownField(input.params, new Set(["target"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (!isUiTargetId(input.params.target)) {
      return invalidParams("$.params.target", "target must be a declared UI target id.");
    }
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: { target: input.params.target } },
    };
  }

  if (
    [
      "measurement.resetHold",
      "measurement.resetTruePeakMax",
      "measurement.resetSamplePeakMax",
      "panel.holdSlow",
      "panel.pin",
      "panel.unpin",
    ].includes(input.method)
  ) {
    const hold = input.method === "panel.holdSlow";
    const field = unknownField(
      input.params,
      new Set(["panelId", ...(hold ? ["durationMs"] : []), "expectedRevision"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (typeof input.params.panelId !== "string" || input.params.panelId.trim() === "") {
      return invalidParams("$.params.panelId", "panelId must be a non-empty string.");
    }
    const { durationMs } = input.params;
    if (
      hold &&
      (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > HOLD_SLOW_MAX_MS)
    ) {
      return invalidParams(
        "$.params.durationMs",
        `durationMs must be an integer from 100 to ${HOLD_SLOW_MAX_MS}.`
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          panelId: input.params.panelId,
          ...(hold ? { durationMs } : {}),
          expectedRevision: input.params.expectedRevision,
        },
      },
    };
  }

  if (input.method === "pointer.move") {
    const field = unknownField(input.params, new Set(["target", "durationMs", "expectedRevision"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (!isUiTargetId(input.params.target)) {
      return invalidParams("$.params.target", "target must be a declared UI target id.");
    }
    const { durationMs } = input.params;
    if (
      durationMs !== undefined &&
      (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > POINTER_DURATION_MAX_MS)
    ) {
      return invalidParams(
        "$.params.durationMs",
        `durationMs must be an integer from 0 to ${POINTER_DURATION_MAX_MS}.`
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          target: input.params.target,
          ...(durationMs === undefined ? {} : { durationMs }),
          expectedRevision: input.params.expectedRevision,
        },
      },
    };
  }

  if (
    input.method === "ui.show.feedback" ||
    input.method === "ui.show.dockToolbar" ||
    input.method === "ui.show.addPanel" ||
    ["ui.quickTour.start", "ui.quickTour.next", "ui.quickTour.back"].includes(input.method)
  ) {
    const field = unknownField(input.params, new Set(["expectedRevision", "expectedUiGeneration"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const generationError = validateExpectedUiGeneration(input.params);
    if (generationError) return generationError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
        },
      },
    };
  }

  if (input.method === "ui.decide") {
    const field = unknownField(
      input.params,
      new Set(["surfaceId", "choice", "expectedRevision", "expectedUiGeneration", "dryRun"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const tokenError =
      validateExpectedRevision(input.params) ?? validateExpectedUiGeneration(input.params);
    if (tokenError) return tokenError;
    const { surfaceId, choice, dryRun } = input.params;
    if (typeof surfaceId !== "string" || !/^ui-[a-z0-9-]{16,60}$/.test(surfaceId)) {
      return invalidParams("$.params.surfaceId", "surfaceId must be an exact UI surface ID.");
    }
    if (typeof choice !== "string" || !/^[a-z0-9][a-zA-Z0-9:_-]{0,127}$/.test(choice)) {
      return invalidParams("$.params.choice", "choice must be a declared choice ID.");
    }
    if (dryRun !== undefined && typeof dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return { ok: true, request: { id: input.id, method: input.method, params: input.params } };
  }

  if (
    ["ui.show.settings", "ui.show.panelSettings", "ui.close", "ui.cancel"].includes(input.method)
  ) {
    const targetField =
      input.method === "ui.show.settings"
        ? "section"
        : input.method === "ui.show.panelSettings"
          ? "panelId"
          : "surfaceId";
    const field = unknownField(
      input.params,
      new Set([targetField, "expectedRevision", "expectedUiGeneration"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    const generationError = validateExpectedUiGeneration(input.params);
    if (generationError) return generationError;
    if (targetField === "section" && !UI_SETTINGS_SECTIONS.includes(input.params.section)) {
      return invalidParams(
        "$.params.section",
        `section must be one of: ${UI_SETTINGS_SECTIONS.join(", ")}.`
      );
    }
    if (
      targetField === "panelId" &&
      (typeof input.params.panelId !== "string" || input.params.panelId.length === 0)
    ) {
      return invalidParams("$.params.panelId", "panelId must be a non-empty string.");
    }
    if (
      targetField === "surfaceId" &&
      (typeof input.params.surfaceId !== "string" ||
        !/^ui-[a-z0-9-]{16,60}$/.test(input.params.surfaceId))
    ) {
      return invalidParams("$.params.surfaceId", "surfaceId must be an exact UI surface ID.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          [targetField]: input.params[targetField],
          expectedRevision: input.params.expectedRevision,
          expectedUiGeneration: input.params.expectedUiGeneration,
        },
      },
    };
  }

  if (input.method === "visual.describe") {
    const field = Object.keys(input.params)[0];
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: {} },
    };
  }

  if (input.method === "visual.screenshot") {
    const field = unknownField(
      input.params,
      new Set(["target", "expectedRevision", "expectedUiGeneration"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const normalizedTarget = normalizeVisualTarget(input.params.target);
    if (!normalizedTarget.ok) {
      return invalidParams(`$.params.target${normalizedTarget.path}`, normalizedTarget.message);
    }
    if (!VISUAL_SCREENSHOT_TARGET_KINDS.includes(normalizedTarget.target.kind)) {
      return invalidParams(
        "$.params.target.kind",
        `Screenshot target.kind must be one of: ${VISUAL_SCREENSHOT_TARGET_KINDS.join(", ")}.`
      );
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (
      input.params.expectedUiGeneration !== undefined &&
      (!Number.isSafeInteger(input.params.expectedUiGeneration) ||
        input.params.expectedUiGeneration < 0)
    ) {
      return invalidParams(
        "$.params.expectedUiGeneration",
        "expectedUiGeneration must be a non-negative safe integer."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          target: normalizedTarget.target,
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.expectedUiGeneration !== undefined
            ? { expectedUiGeneration: input.params.expectedUiGeneration }
            : {}),
        },
      },
    };
  }

  if (input.method === "visual.recording.start") {
    const field = unknownField(
      input.params,
      new Set([
        "target",
        "audio",
        "cursor",
        "indicator",
        "fps",
        "maxDurationSeconds",
        "expectedRevision",
      ])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const normalizedTarget = normalizeVisualTarget(input.params.target);
    if (!normalizedTarget.ok) {
      return invalidParams(`$.params.target${normalizedTarget.path}`, normalizedTarget.message);
    }
    if (!VISUAL_RECORDING_TARGET_KINDS.includes(normalizedTarget.target.kind)) {
      return invalidParams(
        "$.params.target.kind",
        `Recording target.kind must be one of: ${VISUAL_RECORDING_TARGET_KINDS.join(", ")}.`
      );
    }
    if (
      input.params.audio !== undefined &&
      !["none", "measuredSource"].includes(input.params.audio)
    ) {
      return invalidParams("$.params.audio", "audio must be none or measuredSource.");
    }
    const cursor = input.params.cursor ?? "none";
    if (!["none", "visible"].includes(cursor)) {
      return invalidParams("$.params.cursor", "cursor must be none or visible.");
    }
    const indicator = input.params.indicator ?? "visible";
    if (!["visible", "hidden"].includes(indicator)) {
      return invalidParams("$.params.indicator", "indicator must be visible or hidden.");
    }
    const fps = input.params.fps ?? 30;
    if (![15, 30, 60].includes(fps)) {
      return invalidParams("$.params.fps", "fps must be one of: 15, 30, 60.");
    }
    const maxDurationSeconds = input.params.maxDurationSeconds ?? 60;
    if (
      !Number.isInteger(maxDurationSeconds) ||
      maxDurationSeconds < 1 ||
      maxDurationSeconds > 1800
    ) {
      return invalidParams(
        "$.params.maxDurationSeconds",
        "maxDurationSeconds must be an integer from 1 through 1800."
      );
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          target: normalizedTarget.target,
          ...(input.params.audio !== undefined ? { audio: input.params.audio } : {}),
          cursor,
          indicator,
          fps,
          maxDurationSeconds,
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
        },
      },
    };
  }

  if (["visual.recording.inspect", "visual.recording.stop"].includes(input.method)) {
    const field = unknownField(input.params, new Set(["recordingId"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      typeof input.params.recordingId !== "string" ||
      !/^rec-[0-9a-f]{32}$/.test(input.params.recordingId)
    ) {
      return invalidParams("$.params.recordingId", "recordingId must be an exact recording ID.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { recordingId: input.params.recordingId },
      },
    };
  }

  if (input.method === "visual.recording.wait") {
    const field = unknownField(input.params, new Set(["recordingId", "timeoutMs"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      typeof input.params.recordingId !== "string" ||
      !/^rec-[0-9a-f]{32}$/.test(input.params.recordingId)
    ) {
      return invalidParams("$.params.recordingId", "recordingId must be an exact recording ID.");
    }
    const timeoutMs = input.params.timeoutMs ?? 30000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
      return invalidParams(
        "$.params.timeoutMs",
        "timeoutMs must be an integer from 100 through 300000."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { recordingId: input.params.recordingId, timeoutMs },
      },
    };
  }

  if (
    input.method === "app.capabilities" ||
    input.method === "app.inspect" ||
    input.method === "measurement.describe" ||
    input.method === "measurement.inspect" ||
    input.method === "view.describe" ||
    input.method === "view.inspect" ||
    input.method === "module.list" ||
    input.method === "axis.describe" ||
    input.method === "axis.inspect" ||
    input.method === "preset.list" ||
    input.method === "theme.list" ||
    input.method === "theme.inspect" ||
    input.method === "loudnessProfile.list" ||
    input.method === "config.export" ||
    input.method === "settings.describe" ||
    input.method === "settings.inspect" ||
    input.method === "display.inspect" ||
    input.method === "firmware.inspect" ||
    isDeviceQuery(input.method) ||
    input.method === "transport.inspect" ||
    input.method === "dock.describe" ||
    input.method === "dock.inspect" ||
    input.method === "window.inspect" ||
    input.method === "update.inspect" ||
    input.method === "tray.inspect" ||
    input.method === "ui.targets"
  ) {
    const field = Object.keys(input.params)[0];
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: {} },
    };
  }

  if (["tray.open", "tray.close", "tray.activate"].includes(input.method)) {
    const allowsItem = input.method !== "tray.close";
    const field = unknownField(
      input.params,
      new Set(["expectedRevision", "expectedUiGeneration", ...(allowsItem ? ["item"] : [])])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const guardError =
      validateExpectedRevision(input.params) ?? validateExpectedUiGeneration(input.params);
    if (guardError) return guardError;
    if (
      (input.params.item !== undefined || input.method === "tray.activate") &&
      (typeof input.params.item !== "string" || input.params.item.trim() === "")
    ) {
      return invalidParams("$.params.item", "item must be a Tray menu key from tray inspect.");
    }
    return { ok: true, request: { id: input.id, method: input.method, params: input.params } };
  }

  if (input.method === "update.install" || input.method === "update.showDetails") {
    const details = input.method === "update.showDetails";
    const field = unknownField(
      input.params,
      new Set(["version", "expectedRevision", ...(details ? ["expectedUiGeneration"] : [])])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError =
      validateExpectedRevision(input.params) ??
      (details ? validateExpectedUiGeneration(input.params) : null);
    if (revisionError) return revisionError;
    if (
      typeof input.params.version !== "string" ||
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(input.params.version)
    ) {
      return invalidParams("$.params.version", "version must be a version such as 0.27.0.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: input.params,
      },
    };
  }

  if (input.method === "window.move") {
    const field = unknownField(input.params, new Set(["monitor", "x", "y", "expectedRevision"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (typeof input.params.monitor !== "string" || input.params.monitor.trim() === "") {
      return invalidParams("$.params.monitor", "monitor must be a non-empty monitor ID.");
    }
    for (const axis of ["x", "y"]) {
      const value = input.params[axis];
      if (!Number.isInteger(value) || value < 0 || value > WINDOW_OFFSET_MAX) {
        return invalidParams(
          `$.params.${axis}`,
          `${axis} must be an integer from 0 to ${WINDOW_OFFSET_MAX}.`
        );
      }
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          monitor: input.params.monitor,
          x: input.params.x,
          y: input.params.y,
          expectedRevision: input.params.expectedRevision,
        },
      },
    };
  }

  if (
    [
      "window.resize",
      "window.hide",
      "window.show",
      "window.locate",
      "window.maximize",
      "window.unmaximize",
      "window.minimize",
      "update.check",
      "workbench.quitAll",
      "workbench.quit",
      "workbench.open",
    ].includes(input.method)
  ) {
    const resize = input.method === "window.resize";
    const field = unknownField(
      input.params,
      new Set([...(resize ? ["width", "height"] : []), "expectedRevision"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (resize) {
      for (const dimension of ["width", "height"]) {
        const value = input.params[dimension];
        if (!Number.isInteger(value) || value < WINDOW_SIZE_MIN || value > WINDOW_SIZE_MAX) {
          return invalidParams(
            `$.params.${dimension}`,
            `${dimension} must be an integer from ${WINDOW_SIZE_MIN} to ${WINDOW_SIZE_MAX}.`
          );
        }
      }
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(resize ? { width: input.params.width, height: input.params.height } : {}),
          expectedRevision: input.params.expectedRevision,
        },
      },
    };
  }

  if (input.method === "module.describe") {
    const field = unknownField(input.params, new Set(["moduleId"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (typeof input.params.moduleId !== "string" || input.params.moduleId.trim() === "") {
      return invalidParams("$.params.moduleId", "moduleId must be a non-empty string.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { moduleId: input.params.moduleId },
      },
    };
  }

  if (isDeviceMutation(input.method)) {
    const field = unknownField(
      input.params,
      new Set([
        "deviceId",
        "expectedRevision",
        "expectedGeneration",
        "allowMeasurementRestart",
        "dryRun",
      ])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      typeof input.params.deviceId !== "string" ||
      input.params.deviceId.trim() === "" ||
      Array.from(input.params.deviceId).length > 256
    ) {
      return invalidParams(
        "$.params.deviceId",
        "deviceId must be a non-empty string of at most 256 Unicode scalar values."
      );
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (
      !Number.isSafeInteger(input.params.expectedGeneration) ||
      input.params.expectedGeneration < 0
    ) {
      return invalidParams(
        "$.params.expectedGeneration",
        "expectedGeneration must be a non-negative safe integer."
      );
    }
    if (
      input.params.allowMeasurementRestart !== undefined &&
      typeof input.params.allowMeasurementRestart !== "boolean"
    ) {
      return invalidParams(
        "$.params.allowMeasurementRestart",
        "allowMeasurementRestart must be a boolean."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          deviceId: input.params.deviceId,
          expectedRevision: input.params.expectedRevision,
          expectedGeneration: input.params.expectedGeneration,
          ...(input.params.allowMeasurementRestart !== undefined
            ? { allowMeasurementRestart: input.params.allowMeasurementRestart }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (input.method === "config.reset") {
    const field = unknownField(input.params, new Set(["expectedRevision", "dryRun"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return { ok: true, request: { id: input.id, method: input.method, params: input.params } };
  }

  if (input.method === "config.import") {
    const field = unknownField(
      input.params,
      new Set(["configuration", "expectedRevision", "dryRun"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (!isPlainJsonObject(input.params.configuration)) {
      return invalidParams("$.params.configuration", "configuration must be a plain JSON object.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          configuration: input.params.configuration,
          expectedRevision: input.params.expectedRevision,
          dryRun: input.params.dryRun === true,
        },
      },
    };
  }

  if (input.method === "preset.describe") {
    const field = unknownField(input.params, new Set(["presetId"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (typeof input.params.presetId !== "string" || input.params.presetId.trim() === "") {
      return invalidParams("$.params.presetId", "presetId must be a non-empty string.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          presetId: input.params.presetId,
        },
      },
    };
  }

  if (input.method === "loudnessProfile.describe") {
    const field = unknownField(input.params, new Set(["profileId"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      typeof input.params.profileId !== "string" ||
      input.params.profileId.trim() === "" ||
      input.params.profileId === "off"
    ) {
      return invalidParams(
        "$.params.profileId",
        "profileId must be a non-empty Profile ID other than off."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { profileId: input.params.profileId },
      },
    };
  }

  if (input.method === "theme.describe") {
    const field = unknownField(input.params, new Set(["themeId"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      typeof input.params.themeId !== "string" ||
      input.params.themeId.trim() === "" ||
      input.params.themeId.length > 256
    ) {
      return invalidParams(
        "$.params.themeId",
        "themeId must be a non-empty string of at most 256 characters."
      );
    }
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: { themeId: input.params.themeId } },
    };
  }

  const themeMutations = new Set([
    "theme.select",
    "theme.followSystem",
    "theme.create",
    "theme.update",
    "theme.rename",
    "theme.duplicate",
    "theme.delete",
    "theme.reorder",
  ]);
  if (themeMutations.has(input.method)) {
    const select = input.method === "theme.select";
    const create = input.method === "theme.create";
    const update = input.method === "theme.update";
    const rename = input.method === "theme.rename";
    const duplicate = input.method === "theme.duplicate";
    const reorder = input.method === "theme.reorder";
    const hasThemeId = select || update || rename || duplicate || input.method === "theme.delete";
    const allowed = new Set([
      ...(hasThemeId ? ["themeId"] : []),
      ...(create || update ? ["document"] : []),
      ...(rename || duplicate ? ["name"] : []),
      ...(reorder ? ["themeIds"] : []),
      "expectedRevision",
      "dryRun",
    ]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (
      hasThemeId &&
      (typeof input.params.themeId !== "string" ||
        input.params.themeId.trim() === "" ||
        input.params.themeId.length > 256)
    ) {
      return invalidParams(
        "$.params.themeId",
        "themeId must be a non-empty string of at most 256 characters."
      );
    }
    if ((create || update) && !isPlainJsonObject(input.params.document)) {
      return invalidParams("$.params.document", "document must be a plain JSON object.");
    }
    if (
      (rename || duplicate) &&
      (typeof input.params.name !== "string" ||
        input.params.name.trim() === "" ||
        input.params.name.length > 64)
    ) {
      return invalidParams(
        "$.params.name",
        "name must be a non-empty string of at most 64 characters."
      );
    }
    if (reorder && !Array.isArray(input.params.themeIds)) {
      return invalidParams("$.params.themeIds", "themeIds must be an array.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(hasThemeId ? { themeId: input.params.themeId } : {}),
          ...(create || update ? { document: input.params.document } : {}),
          ...(rename || duplicate ? { name: input.params.name } : {}),
          ...(reorder ? { themeIds: input.params.themeIds } : {}),
          expectedRevision: input.params.expectedRevision,
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  const loudnessProfileMutations = new Set([
    "loudnessProfile.select",
    "loudnessProfile.create",
    "loudnessProfile.update",
    "loudnessProfile.rename",
    "loudnessProfile.delete",
    "loudnessProfile.reorder",
  ]);
  if (loudnessProfileMutations.has(input.method)) {
    const create = input.method === "loudnessProfile.create";
    const update = input.method === "loudnessProfile.update";
    const rename = input.method === "loudnessProfile.rename";
    const reorder = input.method === "loudnessProfile.reorder";
    const select = input.method === "loudnessProfile.select";
    const hasProfileId = !create && !reorder;
    const allowed = new Set([
      ...(hasProfileId ? ["profileId"] : []),
      ...(create || update ? ["document"] : []),
      ...(rename ? ["name"] : []),
      ...(reorder ? ["profileIds"] : []),
      "expectedRevision",
      "dryRun",
    ]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (
      hasProfileId &&
      (typeof input.params.profileId !== "string" || input.params.profileId.trim() === "")
    ) {
      return invalidParams("$.params.profileId", "profileId must be a non-empty string.");
    }
    if (hasProfileId && !select && input.params.profileId === "off") {
      return invalidParams("$.params.profileId", "off is only valid for Profile selection.");
    }
    if ((create || update) && !isPlainJsonObject(input.params.document)) {
      return invalidParams("$.params.document", "document must be a plain JSON object.");
    }
    if (rename && typeof input.params.name !== "string") {
      return invalidParams("$.params.name", "name must be a string.");
    }
    if (reorder && !Array.isArray(input.params.profileIds)) {
      return invalidParams("$.params.profileIds", "profileIds must be an array.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }

    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(hasProfileId ? { profileId: input.params.profileId } : {}),
          ...(create || update ? { document: input.params.document } : {}),
          ...(rename ? { name: input.params.name } : {}),
          ...(reorder ? { profileIds: input.params.profileIds } : {}),
          expectedRevision: input.params.expectedRevision,
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (
    input.method === "preset.rename" ||
    input.method === "preset.delete" ||
    input.method === "preset.reorder"
  ) {
    const isRename = input.method === "preset.rename";
    const isReorder = input.method === "preset.reorder";
    const allowed = new Set([
      ...(isReorder ? ["presetIds"] : ["presetId"]),
      ...(isRename ? ["name"] : []),
      "expectedRevision",
      "dryRun",
    ]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (
      !isReorder &&
      (typeof input.params.presetId !== "string" || input.params.presetId.trim() === "")
    ) {
      return invalidParams("$.params.presetId", "presetId must be a non-empty string.");
    }
    if (isRename && typeof input.params.name !== "string") {
      return invalidParams("$.params.name", "name must be a string.");
    }
    if (isReorder && !Array.isArray(input.params.presetIds)) {
      return invalidParams("$.params.presetIds", "presetIds must be an array.");
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(isReorder
            ? { presetIds: input.params.presetIds }
            : { presetId: input.params.presetId }),
          ...(isRename ? { name: input.params.name } : {}),
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (
    input.method === "preset.save" ||
    input.method === "preset.update" ||
    input.method === "preset.apply"
  ) {
    const isSave = input.method === "preset.save";
    const targetKey = isSave ? "name" : "presetId";
    const field = unknownField(input.params, new Set([targetKey, "expectedRevision", "dryRun"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (typeof input.params[targetKey] !== "string" || input.params[targetKey].trim() === "") {
      return invalidParams(`$.params.${targetKey}`, `${targetKey} must be a non-empty string.`);
    }
    for (const revisionKey of ["expectedRevision"]) {
      if (
        input.params[revisionKey] !== undefined &&
        (!Number.isSafeInteger(input.params[revisionKey]) || input.params[revisionKey] < 0)
      ) {
        return invalidParams(
          `$.params.${revisionKey}`,
          `${revisionKey} must be a non-negative safe integer.`
        );
      }
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          [targetKey]: input.params[targetKey],
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (input.method === "workspace.reset") {
    const field = unknownField(input.params, new Set(["expectedRevision", "dryRun"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          expectedRevision: input.params.expectedRevision,
          ...(input.params.dryRun === undefined ? {} : { dryRun: input.params.dryRun }),
        },
      },
    };
  }

  if (input.method === "workspace.applyLayout") {
    const field = unknownField(input.params, new Set(["layout", "expectedRevision", "dryRun"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (input.params.layout !== null && !isPlainJsonObject(input.params.layout)) {
      return invalidParams("$.params.layout", "Layout must be a plain JSON object or null.");
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          layout: input.params.layout,
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (input.method === "settings.update") {
    const field = unknownField(
      input.params,
      new Set(["patch", "expectedRevision", "allowMeasurementRestart", "dryRun"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (!isPlainJsonObject(input.params.patch)) {
      return invalidParams("$.params.patch", "patch must be a plain JSON object.");
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (
      input.params.allowMeasurementRestart !== undefined &&
      typeof input.params.allowMeasurementRestart !== "boolean"
    ) {
      return invalidParams(
        "$.params.allowMeasurementRestart",
        "allowMeasurementRestart must be a boolean."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          patch: input.params.patch,
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.allowMeasurementRestart !== undefined
            ? { allowMeasurementRestart: input.params.allowMeasurementRestart }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (input.method === "view.update" || input.method === "view.reset") {
    const update = input.method === "view.update";
    const field = unknownField(
      input.params,
      new Set([...(update ? ["patch"] : []), "expectedRevision", "dryRun"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (update && !isPlainJsonObject(input.params.patch)) {
      return invalidParams("$.params.patch", "patch must be a plain JSON object.");
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(update ? { patch: input.params.patch } : {}),
          expectedRevision: input.params.expectedRevision,
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (input.method === "app.wait") {
    const field = unknownField(input.params, new Set(["afterRevision", "timeoutMs"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (!Number.isSafeInteger(input.params.afterRevision) || input.params.afterRevision < 0) {
      return invalidParams(
        "$.params.afterRevision",
        "afterRevision must be a non-negative safe integer."
      );
    }
    const timeoutMs = input.params.timeoutMs ?? 30000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
      return invalidParams(
        "$.params.timeoutMs",
        "timeoutMs must be an integer from 100 to 300000."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { afterRevision: input.params.afterRevision, timeoutMs },
      },
    };
  }

  if (input.method === "measurement.wait") {
    const field = unknownField(
      input.params,
      new Set(["afterGeneration", "afterSequence", "timeoutMs"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (!Number.isSafeInteger(input.params.afterGeneration) || input.params.afterGeneration < 0) {
      return invalidParams(
        "$.params.afterGeneration",
        "afterGeneration must be a non-negative safe integer."
      );
    }
    if (
      input.params.afterSequence !== undefined &&
      (!Number.isSafeInteger(input.params.afterSequence) || input.params.afterSequence < 0)
    ) {
      return invalidParams(
        "$.params.afterSequence",
        "afterSequence must be a non-negative safe integer when provided."
      );
    }
    const timeoutMs = input.params.timeoutMs ?? 30000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
      return invalidParams(
        "$.params.timeoutMs",
        "timeoutMs must be an integer from 100 to 300000."
      );
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          afterGeneration: input.params.afterGeneration,
          ...(input.params.afterSequence !== undefined
            ? { afterSequence: input.params.afterSequence }
            : {}),
          timeoutMs,
        },
      },
    };
  }

  if (input.method === "measurement.waitUntil") {
    const field = unknownField(input.params, new Set(["predicate", "timeoutMs"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const normalizedPredicate = normalizeMeasurementPredicate(input.params.predicate);
    if (!normalizedPredicate.ok) {
      return invalidParams(normalizedPredicate.path, normalizedPredicate.message);
    }
    const timeoutMs = input.params.timeoutMs ?? 30000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
      return invalidParams(
        "$.params.timeoutMs",
        "timeoutMs must be an integer from 100 to 300000."
      );
    }
    if ((normalizedPredicate.predicate.holdMs ?? 0) > timeoutMs) {
      return invalidParams("$.params.predicate.holdMs", "holdMs must not exceed timeoutMs.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { predicate: normalizedPredicate.predicate, timeoutMs },
      },
    };
  }

  if (input.method.startsWith("transport.file.batch.")) {
    const action = input.method.split(".").at(-1);
    const fields = new Set(action === "inspect" ? [] : ["expectedRevision"]);
    if (action === "enqueue") fields.add("paths");
    if (action === "chooseTrack" || action === "stop") fields.add("itemId");
    if (action === "chooseTrack") fields.add("trackIndex");
    const field = unknownField(input.params, fields);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const { expectedRevision, paths, itemId, trackIndex } = input.params;
    if (
      fields.has("expectedRevision") &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (
      fields.has("paths") &&
      (!Array.isArray(paths) ||
        paths.length < 1 ||
        paths.length > 128 ||
        !paths.every((path) => typeof path === "string" && path.trim()))
    ) {
      return invalidParams(
        "$.params.paths",
        "paths must contain between 1 and 128 non-empty paths."
      );
    }
    if (fields.has("itemId") && (!Number.isSafeInteger(itemId) || itemId < 1)) {
      return invalidParams("$.params.itemId", "itemId must be a positive safe integer.");
    }
    if (
      fields.has("trackIndex") &&
      (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex > 0xffffffff)
    ) {
      return invalidParams("$.params.trackIndex", "trackIndex must be an unsigned 32-bit integer.");
    }
    return { ok: true, request: { id: input.id, method: input.method, params: input.params } };
  }

  if (input.method === "transport.file.wait") {
    const field = unknownField(input.params, new Set(["sessionId", "runId", "timeoutMs"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const { sessionId, runId, timeoutMs = 30000 } = input.params;
    if (typeof sessionId !== "string" || sessionId.trim() === "") {
      return invalidParams("$.params.sessionId", "sessionId must be a non-empty string.");
    }
    if (!Number.isSafeInteger(runId) || runId <= 0) {
      return invalidParams("$.params.runId", "runId must be a positive safe integer.");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
      return invalidParams(
        "$.params.timeoutMs",
        "timeoutMs must be an integer from 100 to 300000."
      );
    }
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: { sessionId, runId, timeoutMs } },
    };
  }

  if (input.method === "transport.file.exportStatistics") {
    const field = unknownField(input.params, new Set(["sessionIds"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    const { sessionIds } = input.params;
    if (
      !Array.isArray(sessionIds) ||
      sessionIds.length === 0 ||
      !sessionIds.every((id) => typeof id === "string" && id.trim()) ||
      new Set(sessionIds).size !== sessionIds.length
    ) {
      return invalidParams(
        "$.params.sessionIds",
        "sessionIds must contain distinct non-empty session IDs."
      );
    }
    return { ok: true, request: { id: input.id, method: input.method, params: { sessionIds } } };
  }

  if (input.method === "transport.file.report") {
    const field = unknownField(input.params, new Set(["sessionId", "reportFormat"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (typeof input.params.sessionId !== "string" || input.params.sessionId.trim() === "") {
      return invalidParams("$.params.sessionId", "sessionId must be a non-empty string.");
    }
    if (
      input.params.reportFormat !== undefined &&
      !["json", "markdown"].includes(input.params.reportFormat)
    ) {
      return invalidParams("$.params.reportFormat", "reportFormat must be json or markdown.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          sessionId: input.params.sessionId,
          ...(input.params.reportFormat !== undefined
            ? { reportFormat: input.params.reportFormat }
            : {}),
        },
      },
    };
  }

  const transportCommands = new Set([
    "transport.source.live",
    "transport.source.file",
    "transport.live.start",
    "transport.live.stop",
    "transport.live.clear",
    "transport.snapshot.select",
    "transport.snapshot.clear",
    "transport.file.analyze",
    "transport.file.reanalyze",
    "transport.file.restore",
    "transport.file.stop",
    "transport.file.select",
    "transport.file.remove",
    "transport.file.clear",
  ]);
  if (transportCommands.has(input.method)) {
    const isAction = isTransportAction(input.method);
    const needsPath = input.method === "transport.file.analyze";
    const needsOffset = input.method === "transport.snapshot.select";
    const needsSession = [
      "transport.file.reanalyze",
      "transport.file.restore",
      "transport.file.stop",
      "transport.file.select",
      "transport.file.remove",
    ].includes(input.method);
    const allowsStopFileAnalysis = ["transport.source.live", "transport.live.start"].includes(
      input.method
    );
    const allowed = new Set([
      ...(needsPath ? ["path", "trackIndex"] : []),
      ...(needsSession ? ["sessionId"] : []),
      ...(needsOffset ? ["offsetSec"] : []),
      ...(allowsStopFileAnalysis ? ["allowStopFileAnalysis"] : []),
      "expectedRevision",
      ...(!isAction ? ["dryRun"] : []),
    ]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    const targetKey = needsPath ? "path" : needsSession ? "sessionId" : null;
    if (
      targetKey &&
      (typeof input.params[targetKey] !== "string" || input.params[targetKey].trim() === "")
    ) {
      return invalidParams(`$.params.${targetKey}`, `${targetKey} must be a non-empty string.`);
    }
    if (
      input.params.trackIndex !== undefined &&
      (!Number.isSafeInteger(input.params.trackIndex) || input.params.trackIndex < 0)
    ) {
      return invalidParams("$.params.trackIndex", "trackIndex must be a non-negative integer.");
    }
    if (needsOffset && (!Number.isFinite(input.params.offsetSec) || input.params.offsetSec < 0)) {
      return invalidParams("$.params.offsetSec", "offsetSec must be a finite non-negative number.");
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (
      input.params.allowStopFileAnalysis !== undefined &&
      typeof input.params.allowStopFileAnalysis !== "boolean"
    ) {
      return invalidParams(
        "$.params.allowStopFileAnalysis",
        "allowStopFileAnalysis must be a boolean."
      );
    }
    if (
      !isAction &&
      input.params.dryRun !== undefined &&
      typeof input.params.dryRun !== "boolean"
    ) {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(targetKey ? { [targetKey]: input.params[targetKey] } : {}),
          ...(needsOffset ? { offsetSec: input.params.offsetSec } : {}),
          ...(input.params.trackIndex !== undefined ? { trackIndex: input.params.trackIndex } : {}),
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.allowStopFileAnalysis !== undefined
            ? { allowStopFileAnalysis: input.params.allowStopFileAnalysis }
            : {}),
          ...(!isAction && input.params.dryRun !== undefined
            ? { dryRun: input.params.dryRun }
            : {}),
        },
      },
    };
  }

  const dockRequest = normalizeDockRequest(input);
  if (dockRequest) return dockRequest;

  if (input.method === "panel.describe") {
    const field = unknownField(input.params, new Set(["panelId"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);
    if (typeof input.params.panelId !== "string" || input.params.panelId.trim() === "") {
      return invalidParams("$.params.panelId", "panelId must be a non-empty string.");
    }
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: { panelId: input.params.panelId },
      },
    };
  }

  if (
    input.method === "axis.shared.update" ||
    input.method === "axis.shared.reset" ||
    input.method === "axis.panel.update" ||
    input.method === "axis.panel.reset"
  ) {
    const panelTarget = input.method.startsWith("axis.panel.");
    const update = input.method.endsWith(".update");
    const payloadKey = panelTarget ? "patch" : "range";
    const allowed = new Set([
      ...(panelTarget ? ["panelId"] : []),
      "kind",
      ...(update ? [payloadKey] : []),
      "expectedRevision",
      "dryRun",
    ]);
    const field = unknownField(input.params, allowed);
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (
      panelTarget &&
      (typeof input.params.panelId !== "string" || input.params.panelId.trim() === "")
    ) {
      return invalidParams("$.params.panelId", "panelId must be a non-empty string.");
    }
    if (typeof input.params.kind !== "string" || input.params.kind.trim() === "") {
      return invalidParams("$.params.kind", "kind must be a non-empty string.");
    }
    if (update && !isPlainJsonObject(input.params[payloadKey])) {
      return invalidParams(`$.params.${payloadKey}`, `${payloadKey} must be a plain JSON object.`);
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          ...(panelTarget ? { panelId: input.params.panelId } : {}),
          kind: input.params.kind,
          ...(update ? { [payloadKey]: input.params[payloadKey] } : {}),
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (input.method === "panel.update" || input.method === "panel.reset") {
    const isUpdate = input.method === "panel.update";
    const field = unknownField(
      input.params,
      new Set(["panelId", ...(isUpdate ? ["patch"] : []), "expectedRevision", "dryRun"])
    );
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (typeof input.params.panelId !== "string" || input.params.panelId.trim() === "") {
      return invalidParams("$.params.panelId", "panelId must be a non-empty string.");
    }
    if (isUpdate && !isPlainJsonObject(input.params.patch)) {
      return invalidParams("$.params.patch", "patch must be a plain JSON object.");
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          panelId: input.params.panelId,
          ...(isUpdate ? { patch: input.params.patch } : {}),
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  if (LIBRARY_EXPORT_METHODS.has(input.method)) {
    const field = unknownField(input.params, new Set(["ids"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (input.params.ids === undefined) {
      return {
        ok: true,
        request: { id: input.id, method: input.method, params: { ids: null } },
      };
    }
    // An explicit empty array is a caller asking for nothing, and is rejected rather than
    // quietly exporting the whole library.
    if (
      !Array.isArray(input.params.ids) ||
      input.params.ids.length === 0 ||
      input.params.ids.some((id) => typeof id !== "string" || id.trim() === "")
    ) {
      return invalidParams("$.params.ids", "ids must be a non-empty array of non-empty strings.");
    }
    return {
      ok: true,
      request: { id: input.id, method: input.method, params: { ids: input.params.ids } },
    };
  }

  if (LIBRARY_IMPORT_METHODS.has(input.method)) {
    const field = unknownField(input.params, new Set(["pack", "expectedRevision", "dryRun"]));
    if (field) return invalidParams(`$.params.${field}`, `Unknown parameter: ${field}.`);

    if (!isPlainJsonObject(input.params.pack)) {
      return invalidParams("$.params.pack", "pack must be a plain JSON object.");
    }
    if (
      input.params.expectedRevision !== undefined &&
      (!Number.isSafeInteger(input.params.expectedRevision) || input.params.expectedRevision < 0)
    ) {
      return invalidParams(
        "$.params.expectedRevision",
        "expectedRevision must be a non-negative safe integer."
      );
    }
    if (input.params.dryRun !== undefined && typeof input.params.dryRun !== "boolean") {
      return invalidParams("$.params.dryRun", "dryRun must be a boolean.");
    }
    const revisionError = validateExpectedRevision(input.params);
    if (revisionError) return revisionError;
    return {
      ok: true,
      request: {
        id: input.id,
        method: input.method,
        params: {
          pack: input.params.pack,
          ...(input.params.expectedRevision !== undefined
            ? { expectedRevision: input.params.expectedRevision }
            : {}),
          ...(input.params.dryRun !== undefined ? { dryRun: input.params.dryRun } : {}),
        },
      },
    };
  }

  return error(
    "methodNotFound",
    "$.method",
    `Unknown agent-control method: ${input.method}.`,
    -32601
  );
}

export function agentControlRpcError(errorValue) {
  const fallback = {
    reason: "internalError",
    path: "$",
    message: "The PLVS frontend could not process the request.",
    code: -32603,
  };
  const value = isPlainJsonObject(errorValue) ? { ...fallback, ...errorValue } : fallback;
  return {
    code: Number.isInteger(value.code) ? value.code : fallback.code,
    message: typeof value.message === "string" ? value.message : fallback.message,
    data: {
      reason: typeof value.reason === "string" ? value.reason : fallback.reason,
      ...(typeof value.path === "string" ? { path: value.path } : {}),
      ...(isPlainJsonObject(value.details) ? { details: value.details } : {}),
    },
  };
}

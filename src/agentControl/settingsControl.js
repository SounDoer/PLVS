import { normalizeAccelerator, reservedAcceleratorLabel } from "../lib/accelerator.js";
import {
  KEYBOARD_SHORTCUT_ACTIONS,
  KEYBOARD_SHORTCUT_ACTION_IDS,
  configuredShortcutConflict,
  normalizeKeyboardShortcuts,
} from "../data/keyboardShortcutActions.js";
import { DIALOGUE_VAD_ENGINE_OPTIONS } from "../lib/dialogueVadEngines.js";
import { FILE_METRICS } from "../lib/fileAnalysisMeasurements.js";
import { normalizeFileSummaryMetrics } from "../lib/fileSummaryPreferences.js";
import { CHANNEL_ROLE_VOCABULARY, roleTokensToLoudnessWeights } from "../math/channelRoles.js";
import {
  layoutIdForRoles,
  layoutsForChannelCount,
  rolesForLayout,
} from "../math/channelLayoutTable.js";
import {
  crossesHistoryOff,
  CLOSE_ACTION_OPTIONS,
  DEFAULT_CLOSE_ACTION,
  DEFAULT_DIALOGUE_VAD_ENGINE,
  DEFAULT_HISTORY_RETENTION_SEC,
  DEFAULT_INTERFACE_SIZE,
  HISTORY_RETENTION_OPTIONS_SEC,
  INTERFACE_SIZE_OPTIONS,
} from "../settings/defaults.js";
import {
  DEFAULT_HARDWARE_DISPLAY,
  hardwarePresetValue,
  patchHardwareDisplay,
} from "../hardwareDisplay/hardwareDisplay.js";
import { PUBLIC_SETTINGS_FIELDS } from "./settingsSurfaceCatalog.js";

export const PUBLIC_FIELDS = PUBLIC_SETTINGS_FIELDS;
// Every option list and default below is the app's own, not a copy: a value the GUI offers that
// Agent Control would reject is the failure this indirection exists to make impossible.
const CLOSE_BEHAVIORS = CLOSE_ACTION_OPTIONS;
const INTERFACE_SIZES = INTERFACE_SIZE_OPTIONS.map(({ id }) => id);
const HISTORY_LENGTHS = HISTORY_RETENTION_OPTIONS_SEC;
const VAD_ENGINES = DIALOGUE_VAD_ENGINE_OPTIONS.map(({ id }) => id);
const FILE_METRIC_IDS = FILE_METRICS.map(({ id }) => id);
const CHANNEL_ROLES = new Set(CHANNEL_ROLE_VOCABULARY.map(({ id }) => id));
/** @type {Set<string>} */
const SHORTCUT_ACTION_IDS = new Set(KEYBOARD_SHORTCUT_ACTION_IDS);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {string} code
 * @param {string} path
 * @param {string} message
 */
function issue(code, path, message) {
  return { code, path, message };
}

/**
 * @param {string} path
 */
function changedValue(changed, path, before, after) {
  if (JSON.stringify(before) !== JSON.stringify(after)) changed.push(path);
}

export function buildPublicSettings(settings, context) {
  return {
    openAtLogin: context.autostartReady === false ? null : settings.autostartEnabled === true,
    closeBehavior: settings.closeAction,
    keyboardShortcuts: normalizeKeyboardShortcuts(settings.keyboardShortcuts),
    interfaceSize: settings.interfaceSize,
    historyRetentionSec: settings.historyRetentionSec,
    dialogueVadEngine: settings.dialogueVadEngine,
    liveDialogueDetection: settings.liveDialogueDetection !== false,
    fileDialogueDetection: settings.fileDialogueDetection === true,
    fileSummaryMetrics: normalizeFileSummaryMetrics(settings.fileSummaryMetrics),
    hardwareDisplay: {
      enabled: settings.hardwareDisplay?.enabled === true,
      displayId: settings.hardwareDisplay?.displayId ?? null,
      workbenchId: settings.hardwareDisplay?.workbenchId ?? null,
      preset: hardwarePresetValue(settings.hardwareDisplay ?? DEFAULT_HARDWARE_DISPLAY),
    },
    // The update preferences exist only where Settings shows them: in the workbench that updates
    // this identity. Elsewhere they are another workbench's, or there are none.
    updates:
      context.updatesAvailable === true
        ? {
            autoCheck: settings.updatePreferences?.autoCheck === true,
            autoDownload: settings.updatePreferences?.autoDownload === true,
          }
        : null,
    askToSendCrashReports: context.askToSendCrashReports === true,
    channelLabels: {
      channelCount: context.channelCount,
      mode: context.channelLabelMode,
      layout: layoutIdForRoles(context.channelLabelRoles) ?? "custom",
      roles: [...context.channelLabelRoles],
    },
  };
}

export function buildSettingsSchema(settings, context) {
  const inspection = buildSettingsInspection(settings, context);
  return {
    openAtLogin: {
      type: "boolean",
      default: false,
      current: settings.openAtLogin,
      availability: inspection.availability.openAtLogin,
    },
    closeBehavior: {
      type: "enum",
      default: DEFAULT_CLOSE_ACTION,
      current: settings.closeBehavior,
      options: CLOSE_BEHAVIORS,
    },
    keyboardShortcuts: {
      type: "object",
      properties: Object.fromEntries(
        KEYBOARD_SHORTCUT_ACTIONS.map((action) => [
          action.id,
          {
            type: "object",
            label: action.label,
            properties: {
              accelerator: {
                type: ["accelerator", "null"],
                default: action.defaultAccelerator,
                current: settings.keyboardShortcuts[action.id].accelerator,
              },
              global: {
                type: "boolean",
                default: false,
                current: settings.keyboardShortcuts[action.id].global,
              },
            },
          },
        ])
      ),
      availability: inspection.availability.keyboardShortcuts,
    },
    interfaceSize: {
      type: "enum",
      default: DEFAULT_INTERFACE_SIZE,
      current: settings.interfaceSize,
      options: INTERFACE_SIZES,
    },
    historyRetentionSec: {
      type: "enum",
      default: DEFAULT_HISTORY_RETENTION_SEC,
      current: settings.historyRetentionSec,
      options: HISTORY_LENGTHS,
      unit: "s",
    },
    dialogueVadEngine: {
      type: "enum",
      default: DEFAULT_DIALOGUE_VAD_ENGINE,
      current: settings.dialogueVadEngine,
      options: VAD_ENGINES,
    },
    liveDialogueDetection: {
      type: "boolean",
      default: true,
      current: settings.liveDialogueDetection,
    },
    fileDialogueDetection: {
      type: "boolean",
      default: false,
      current: settings.fileDialogueDetection,
    },
    fileSummaryMetrics: {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(normalizeFileSummaryMetrics(null)).map(([key, value]) => [
          key,
          {
            type: "array",
            default: value,
            current: settings.fileSummaryMetrics?.[key],
            items: { type: "enum", options: FILE_METRIC_IDS },
          },
        ])
      ),
    },
    hardwareDisplay: {
      type: "object",
      properties: {
        enabled: {
          type: "boolean",
          default: DEFAULT_HARDWARE_DISPLAY.enabled,
          current: settings.hardwareDisplay?.enabled ?? DEFAULT_HARDWARE_DISPLAY.enabled,
        },
        displayId: {
          type: ["string", "null"],
          default: DEFAULT_HARDWARE_DISPLAY.displayId,
          current: settings.hardwareDisplay?.displayId ?? DEFAULT_HARDWARE_DISPLAY.displayId,
        },
        preset: {
          type: "string",
          default: "follow",
          current: settings.hardwareDisplay?.preset ?? "follow",
          options: ["follow", ...(context.hardwarePresetIds ?? []).map((id) => "preset:" + id)],
          writable:
            !context.hardwarePresetsBlocked &&
            !!settings.hardwareDisplay?.displayId &&
            context.hardwareDisplayAvailable !== false,
        },
        workbenchId: {
          type: ["string", "null"],
          default: DEFAULT_HARDWARE_DISPLAY.workbenchId,
          current: settings.hardwareDisplay?.workbenchId ?? DEFAULT_HARDWARE_DISPLAY.workbenchId,
        },
      },
    },
    updates: {
      type: ["object", "null"],
      properties: {
        autoCheck: {
          type: "boolean",
          default: false,
          current: settings.updates?.autoCheck ?? null,
        },
        autoDownload: {
          type: "boolean",
          default: false,
          current: settings.updates?.autoDownload ?? null,
          requires: "autoCheck",
        },
      },
      availability: inspection.availability.updates,
    },
    askToSendCrashReports: {
      type: "boolean",
      default: true,
      current: settings.askToSendCrashReports,
    },
    channelLabels: {
      type: "object",
      properties: {
        channelCount: { type: "integer", current: settings.channelLabels.channelCount },
        mode: { type: "enum", current: settings.channelLabels.mode, options: ["auto", "custom"] },
        layout: {
          type: "enum",
          current: settings.channelLabels.layout,
          options: [
            ...layoutsForChannelCount(context.channelCount).map((layout) => layout.id),
            "custom",
          ],
        },
        roles: {
          type: "array",
          current: settings.channelLabels.roles,
          items: {
            type: "enum",
            options: CHANNEL_ROLE_VOCABULARY.map(({ id, label }) => ({ id, name: label })),
          },
        },
      },
      availability: inspection.availability.channelLabels,
    },
  };
}

function channelLabelsUnavailable(settings, context) {
  if (context.sourceMode === "file") return "liveOnly";
  if (context.channelLayoutLocked) return "mixFormatControlsLayout";
  return settings.channelLabels.channelCount > 0 ? null : "noChannels";
}

/** The link's status as Settings shows it; read-only, and not part of the revision. */
function hardwareDisplayRuntime(status, workbench) {
  return {
    status: status?.id ?? "off",
    detail: status?.detail ?? null,
    display: status?.display ?? null,
    screenOn: status?.screen?.on ?? null,
    workbenchId: workbench?.workspaceId ?? null,
  };
}

export function buildSettingsInspection(settings, context) {
  const autostartWritable = context.autostartReady === true;
  const shortcutWritable = context.shortcutCapturing !== true;
  const channelReason = channelLabelsUnavailable(settings, context);
  const updatesWritable = context.updatesAvailable === true;
  const hardwareDisplayWritable = context.hardwareDisplayAvailable !== false;
  return {
    settings,
    runtime: {
      keyboardShortcuts: Object.fromEntries(
        KEYBOARD_SHORTCUT_ACTIONS.map(({ id }) => [
          id,
          {
            globalRegistration: !settings.keyboardShortcuts[id].global
              ? "notRequested"
              : context.shortcutsReady !== true || context.shortcutRegistrationErrors?.[id]
                ? "unavailable"
                : "active",
          },
        ])
      ),
      hardwareDisplay: hardwareDisplayRuntime(
        context.hardwareDisplayStatus,
        context.hardwareDisplayWorkbench
      ),
      dialogueDetection: {
        requested:
          context.dialogueDetectionRequested === true || context.dialogueDetectionActive === true,
        active: context.dialogueDetectionActive === true,
        engine: context.dialogueDetectionActive === true ? settings.dialogueVadEngine : null,
      },
    },
    availability: {
      openAtLogin: {
        writable: autostartWritable,
        reason: autostartWritable ? null : "autostartUnavailable",
      },
      keyboardShortcuts: {
        writable: shortcutWritable,
        reason: shortcutWritable ? null : "shortcutCaptureActive",
      },
      channelLabels: {
        writable: channelReason === null,
        reason: channelReason,
      },
      updates: {
        writable: updatesWritable,
        reason: updatesWritable ? null : "updatesUnavailable",
        autoDownloadWritable: updatesWritable && context.updateInstallationSupported === true,
      },
      hardwareDisplay: {
        writable: hardwareDisplayWritable,
        reason: hardwareDisplayWritable ? null : "hardwareDisplayUnavailable",
      },
    },
  };
}

export function planSettingsUpdate(current, patch, context, options = {}) {
  const issues = [];
  const unknown = Object.keys(patch).filter((key) => !PUBLIC_FIELDS.includes(key));
  for (const key of unknown) {
    issues.push(issue("unknownControl", `$.${key}`, `Unknown Settings control: ${key}.`));
  }

  if ("openAtLogin" in patch && typeof patch.openAtLogin !== "boolean") {
    issues.push(issue("invalidType", "$.openAtLogin", "openAtLogin must be a boolean."));
  }
  if ("closeBehavior" in patch && !CLOSE_BEHAVIORS.includes(patch.closeBehavior)) {
    issues.push(issue("invalidOption", "$.closeBehavior", "closeBehavior is not supported."));
  }

  if ("askToSendCrashReports" in patch && typeof patch.askToSendCrashReports !== "boolean") {
    issues.push(
      issue("invalidType", "$.askToSendCrashReports", "askToSendCrashReports must be a boolean.")
    );
  }
  let nextUpdates = current.updates;
  if ("updates" in patch) {
    if (!isObject(patch.updates)) {
      issues.push(issue("invalidType", "$.updates", "updates must be an object."));
    } else {
      for (const key of Object.keys(patch.updates)) {
        if (key !== "autoCheck" && key !== "autoDownload") {
          issues.push(
            issue("unknownControl", `$.updates.${key}`, `Unknown update control: ${key}.`)
          );
        } else if (typeof patch.updates[key] !== "boolean") {
          issues.push(issue("invalidType", `$.updates.${key}`, `${key} must be a boolean.`));
        }
      }
      if (current.updates) {
        const autoCheck = patch.updates.autoCheck ?? current.updates.autoCheck;
        // As in Settings, turning checking off also turns downloading off; downloading needs it.
        const autoDownload =
          patch.updates.autoDownload ?? (autoCheck ? current.updates.autoDownload : false);
        if (autoDownload && !autoCheck) {
          issues.push(
            issue(
              "invalidCombination",
              "$.updates.autoDownload",
              "autoDownload requires autoCheck, as Auto Download Updates requires Auto Check."
            )
          );
        }
        nextUpdates = { autoCheck, autoDownload };
      }
    }
  }
  let nextKeyboardShortcuts = current.keyboardShortcuts;
  if ("keyboardShortcuts" in patch) {
    if (!isObject(patch.keyboardShortcuts)) {
      issues.push(
        issue("invalidType", "$.keyboardShortcuts", "keyboardShortcuts must be an object.")
      );
    } else {
      nextKeyboardShortcuts = normalizeKeyboardShortcuts(current.keyboardShortcuts);
      for (const actionId of Object.keys(patch.keyboardShortcuts)) {
        if (!SHORTCUT_ACTION_IDS.has(actionId)) {
          issues.push(
            issue(
              "unknownControl",
              `$.keyboardShortcuts.${actionId}`,
              `Unknown shortcut action: ${actionId}.`
            )
          );
          continue;
        }
        const value = patch.keyboardShortcuts[actionId];
        if (!isObject(value)) {
          issues.push(
            issue(
              "invalidType",
              `$.keyboardShortcuts.${actionId}`,
              `${actionId} must be an object.`
            )
          );
          continue;
        }
        for (const key of Object.keys(value)) {
          if (!new Set(["accelerator", "global"]).has(key)) {
            issues.push(
              issue(
                "unknownControl",
                `$.keyboardShortcuts.${actionId}.${key}`,
                `Unknown shortcut control: ${key}.`
              )
            );
          }
        }
        const requestedAccelerator = Object.hasOwn(value, "accelerator")
          ? value.accelerator
          : nextKeyboardShortcuts[actionId].accelerator;
        const accelerator = normalizeAccelerator(requestedAccelerator);
        if (
          requestedAccelerator !== null &&
          (accelerator === null || reservedAcceleratorLabel(accelerator))
        ) {
          issues.push(
            issue(
              "invalidShortcut",
              `$.keyboardShortcuts.${actionId}.accelerator`,
              "accelerator must be null or a valid, unreserved Tauri accelerator."
            )
          );
        }
        if ("global" in value && typeof value.global !== "boolean") {
          issues.push(
            issue(
              "invalidType",
              `$.keyboardShortcuts.${actionId}.global`,
              `${actionId}.global must be a boolean.`
            )
          );
        }
        nextKeyboardShortcuts = {
          ...nextKeyboardShortcuts,
          [actionId]: {
            ...nextKeyboardShortcuts[actionId],
            ...value,
            accelerator,
            ...(accelerator === null ? { global: false } : null),
          },
        };
      }
      for (const { id } of KEYBOARD_SHORTCUT_ACTIONS) {
        if (
          configuredShortcutConflict(
            nextKeyboardShortcuts,
            id,
            nextKeyboardShortcuts[id].accelerator
          )
        ) {
          issues.push(
            issue(
              "invalidShortcut",
              `$.keyboardShortcuts.${id}.accelerator`,
              "accelerator duplicates another configured shortcut."
            )
          );
        }
      }
    }
  }
  if ("interfaceSize" in patch && !INTERFACE_SIZES.includes(patch.interfaceSize)) {
    issues.push(issue("invalidOption", "$.interfaceSize", "interfaceSize is not supported."));
  }

  if ("historyRetentionSec" in patch && !HISTORY_LENGTHS.includes(patch.historyRetentionSec)) {
    issues.push(
      issue("invalidOption", "$.historyRetentionSec", "historyRetentionSec is not supported.")
    );
  }
  if ("dialogueVadEngine" in patch && !VAD_ENGINES.includes(patch.dialogueVadEngine)) {
    issues.push(
      issue("invalidOption", "$.dialogueVadEngine", "dialogueVadEngine is not supported.")
    );
  }
  let nextHardwareDisplay = current.hardwareDisplay;
  if ("hardwareDisplay" in patch) {
    const value = patch.hardwareDisplay;
    if (!isObject(value)) {
      issues.push(issue("invalidType", "$.hardwareDisplay", "hardwareDisplay must be an object."));
    } else {
      for (const key of Object.keys(value)) {
        if (key === "enabled") {
          if (typeof value.enabled !== "boolean") {
            issues.push(
              issue("invalidType", "$.hardwareDisplay.enabled", "enabled must be a boolean.")
            );
          }
        } else if (key === "preset") {
          if (
            value.preset !== "follow" &&
            !(context.hardwarePresetIds ?? []).some((id) => value.preset === "preset:" + id)
          )
            issues.push(
              issue(
                "invalidValue",
                "$.hardwareDisplay.preset",
                "Choose follow or an existing preset:<id>."
              )
            );
        } else if (key === "displayId" || key === "workbenchId") {
          if (value[key] !== null && (typeof value[key] !== "string" || value[key].trim() === "")) {
            issues.push(
              issue(
                "invalidType",
                `$.hardwareDisplay.${key}`,
                key === "displayId"
                  ? "displayId must be a display's USB serial number or null."
                  : "workbenchId must be a Workbench's workspaceId or null."
              )
            );
          }
        } else {
          issues.push(
            issue(
              "unknownControl",
              `$.hardwareDisplay.${key}`,
              `Unknown Hardware Display control: ${key}.`
            )
          );
        }
      }
      const routed = patchHardwareDisplay(
        context.hardwareRouting ?? current.hardwareDisplay,
        value,
        context.mainWorkspaceId ?? null
      );
      const restored = context.hardwareRouting
        ? hardwarePresetValue(routed)
        : routed.displayId === current.hardwareDisplay.displayId
          ? (current.hardwareDisplay.preset ?? "follow")
          : "follow";
      if ("preset" in value && !routed.displayId && value.preset !== "follow")
        issues.push(
          issue("invalidValue", "$.hardwareDisplay.preset", "Choose a USB display first.")
        );
      nextHardwareDisplay = {
        enabled: routed.enabled,
        displayId: routed.displayId,
        workbenchId: routed.workbenchId,
        preset: value.preset ?? restored,
      };
    }
  }
  if ("liveDialogueDetection" in patch && typeof patch.liveDialogueDetection !== "boolean") {
    issues.push(
      issue("invalidType", "$.liveDialogueDetection", "liveDialogueDetection must be a boolean.")
    );
  }
  if ("fileDialogueDetection" in patch && typeof patch.fileDialogueDetection !== "boolean") {
    issues.push(
      issue("invalidType", "$.fileDialogueDetection", "fileDialogueDetection must be a boolean.")
    );
  }
  if ("fileSummaryMetrics" in patch) {
    const metrics = patch.fileSummaryMetrics;
    if (!isObject(metrics)) {
      issues.push(
        issue("invalidType", "$.fileSummaryMetrics", "fileSummaryMetrics must be an object.")
      );
    } else {
      for (const [key, value] of Object.entries(metrics)) {
        const path = `$.fileSummaryMetrics.${key}`;
        if (key !== "order" && key !== "visible") {
          issues.push(issue("unknownControl", path, "Unknown File Summary Metrics field."));
        } else if (
          !Array.isArray(value) ||
          !value.every((id) => FILE_METRIC_IDS.includes(id)) ||
          new Set(value).size !== value.length
        ) {
          issues.push(
            issue("invalidOption", path, "Expected an array of distinct File metric IDs.")
          );
        }
      }
    }
  }

  let nextChannelLabels = current.channelLabels;
  if ("channelLabels" in patch) {
    const value = patch.channelLabels;
    if (!isObject(value)) {
      issues.push(issue("invalidType", "$.channelLabels", "channelLabels must be an object."));
    } else {
      const allowed = new Set(["channelCount", "mode", "layout", "roles"]);
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) {
          issues.push(
            issue("unknownControl", `$.channelLabels.${key}`, `Unknown channel control: ${key}.`)
          );
        }
      }
      if (!Number.isInteger(value.channelCount) || value.channelCount < 0) {
        issues.push(
          issue("invalidChannelCount", "$.channelLabels.channelCount", "channelCount is invalid.")
        );
      }
      if ("layout" in value && "roles" in value) {
        issues.push(
          issue("invalidOption", "$.channelLabels.layout", "layout and roles cannot both be set.")
        );
      }
      const layoutRoles = "layout" in value ? rolesForLayout(value.layout) : null;
      if (!new Set(["auto", "custom"]).has(value.mode)) {
        issues.push(
          issue("invalidOption", "$.channelLabels.mode", "channelLabels.mode is invalid.")
        );
      } else if (value.mode === "auto" && ("roles" in value || "layout" in value)) {
        issues.push(
          issue(
            "rolesNotAllowed",
            "layout" in value ? "$.channelLabels.layout" : "$.channelLabels.roles",
            "Automatic labels must omit roles."
          )
        );
      } else if (
        value.mode === "custom" &&
        "layout" in value &&
        layoutRoles.length !== value.channelCount
      ) {
        issues.push(
          issue(
            "invalidOption",
            "$.channelLabels.layout",
            "The layout channel count does not match channelLabels.channelCount."
          )
        );
      } else if (
        value.mode === "custom" &&
        !("layout" in value) &&
        (!Array.isArray(value.roles) || value.roles.length !== value.channelCount)
      ) {
        issues.push(
          issue(
            "invalidRoles",
            "$.channelLabels.roles",
            "Custom labels require one role per channel."
          )
        );
      } else if (
        value.mode === "custom" &&
        "roles" in value &&
        !value.roles.every((role) => CHANNEL_ROLES.has(role))
      ) {
        issues.push(
          issue("invalidChannelRole", "$.channelLabels.roles", "A channel role is not supported.")
        );
      }
      nextChannelLabels = {
        channelCount: value.channelCount,
        mode: value.mode,
        layout:
          value.mode === "custom"
            ? (layoutIdForRoles(layoutRoles ?? value.roles) ?? "custom")
            : (layoutIdForRoles(context.channelAutoRoles) ?? "custom"),
        roles:
          value.mode === "custom"
            ? (layoutRoles ?? value.roles)
            : Array.isArray(context.channelAutoRoles) &&
                context.channelAutoRoles.length === value.channelCount
              ? context.channelAutoRoles
              : current.channelLabels.roles,
      };
    }
  }

  if (issues.length > 0) {
    return { settings: current, changed: [], effects: [], warnings: [], issues, refusal: null };
  }
  if ("openAtLogin" in patch && context.autostartReady !== true) {
    return {
      settings: current,
      changed: [],
      effects: [],
      warnings: [],
      issues: [],
      refusal: { code: "controlUnavailable", reason: "autostartUnavailable" },
    };
  }
  if ("hardwareDisplay" in patch && context.hardwareDisplayAvailable === false) {
    return {
      settings: current,
      changed: [],
      effects: [],
      warnings: [],
      issues: [],
      refusal: { code: "controlUnavailable", reason: "hardwareDisplayUnavailable" },
    };
  }
  if (
    patch.hardwareDisplay &&
    "preset" in patch.hardwareDisplay &&
    context.hardwarePresetsBlocked
  ) {
    return {
      settings: current,
      changed: [],
      effects: [],
      warnings: [],
      issues: [],
      refusal: { code: "controlUnavailable", reason: "editorOpen" },
    };
  }
  if ("updates" in patch && context.updatesAvailable !== true) {
    return {
      settings: current,
      changed: [],
      effects: [],
      warnings: [],
      issues: [],
      refusal: { code: "controlUnavailable", reason: "updatesUnavailable" },
    };
  }
  if (
    nextUpdates?.autoDownload === true &&
    current.updates?.autoDownload !== true &&
    context.updateInstallationSupported !== true
  ) {
    return {
      settings: current,
      changed: [],
      effects: [],
      warnings: [],
      issues: [],
      refusal: { code: "controlUnavailable", reason: "updateInstallationUnsupported" },
    };
  }
  if ("keyboardShortcuts" in patch && context.shortcutCapturing === true) {
    return {
      settings: current,
      changed: [],
      effects: [],
      warnings: [],
      issues: [],
      refusal: { code: "controlUnavailable", reason: "shortcutCaptureActive" },
    };
  }
  if ("channelLabels" in patch) {
    const reason = channelLabelsUnavailable(current, context);
    if (reason) {
      return {
        settings: current,
        changed: [],
        effects: [],
        warnings: [],
        issues: [],
        refusal: { code: "controlUnavailable", reason },
      };
    }
    if (nextChannelLabels.channelCount !== current.channelLabels.channelCount) {
      return {
        settings: current,
        changed: [],
        effects: [],
        warnings: [],
        issues: [],
        refusal: {
          code: "channelConfigurationChanged",
          currentChannelCount: current.channelLabels.channelCount,
        },
      };
    }
  }

  const settings = {
    ...current,
    ...(Object.hasOwn(patch, "openAtLogin") ? { openAtLogin: patch.openAtLogin } : {}),
    ...(Object.hasOwn(patch, "closeBehavior") ? { closeBehavior: patch.closeBehavior } : {}),
    ...(Object.hasOwn(patch, "keyboardShortcuts")
      ? { keyboardShortcuts: nextKeyboardShortcuts }
      : {}),
    ...(Object.hasOwn(patch, "interfaceSize") ? { interfaceSize: patch.interfaceSize } : {}),
    ...(Object.hasOwn(patch, "historyRetentionSec")
      ? { historyRetentionSec: patch.historyRetentionSec }
      : {}),
    ...(Object.hasOwn(patch, "dialogueVadEngine")
      ? { dialogueVadEngine: patch.dialogueVadEngine }
      : {}),
    ...(Object.hasOwn(patch, "liveDialogueDetection")
      ? { liveDialogueDetection: patch.liveDialogueDetection }
      : {}),
    ...(Object.hasOwn(patch, "fileDialogueDetection")
      ? { fileDialogueDetection: patch.fileDialogueDetection }
      : {}),
    ...(Object.hasOwn(patch, "fileSummaryMetrics")
      ? {
          fileSummaryMetrics: normalizeFileSummaryMetrics({
            ...current.fileSummaryMetrics,
            ...patch.fileSummaryMetrics,
          }),
        }
      : {}),
    ...(Object.hasOwn(patch, "channelLabels") ? { channelLabels: nextChannelLabels } : {}),
    ...(Object.hasOwn(patch, "hardwareDisplay") ? { hardwareDisplay: nextHardwareDisplay } : {}),
    ...(Object.hasOwn(patch, "updates") ? { updates: nextUpdates } : {}),
    ...(Object.hasOwn(patch, "askToSendCrashReports")
      ? { askToSendCrashReports: patch.askToSendCrashReports }
      : {}),
  };
  const changed = [];
  changedValue(changed, "settings.openAtLogin", current.openAtLogin, settings.openAtLogin);
  changedValue(changed, "settings.closeBehavior", current.closeBehavior, settings.closeBehavior);
  changedValue(changed, "settings.updates", current.updates, settings.updates);
  changedValue(
    changed,
    "settings.askToSendCrashReports",
    current.askToSendCrashReports,
    settings.askToSendCrashReports
  );
  for (const { id } of KEYBOARD_SHORTCUT_ACTIONS) {
    changedValue(
      changed,
      `settings.keyboardShortcuts.${id}.accelerator`,
      current.keyboardShortcuts[id].accelerator,
      settings.keyboardShortcuts[id].accelerator
    );
    changedValue(
      changed,
      `settings.keyboardShortcuts.${id}.global`,
      current.keyboardShortcuts[id].global,
      settings.keyboardShortcuts[id].global
    );
  }
  changedValue(changed, "settings.interfaceSize", current.interfaceSize, settings.interfaceSize);
  changedValue(
    changed,
    "settings.historyRetentionSec",
    current.historyRetentionSec,
    settings.historyRetentionSec
  );
  changedValue(
    changed,
    "settings.dialogueVadEngine",
    current.dialogueVadEngine,
    settings.dialogueVadEngine
  );
  changedValue(changed, "settings.channelLabels", current.channelLabels, settings.channelLabels);
  changedValue(
    changed,
    "settings.hardwareDisplay",
    current.hardwareDisplay,
    settings.hardwareDisplay
  );
  changedValue(
    changed,
    "settings.liveDialogueDetection",
    current.liveDialogueDetection,
    settings.liveDialogueDetection
  );
  changedValue(
    changed,
    "settings.fileDialogueDetection",
    current.fileDialogueDetection,
    settings.fileDialogueDetection
  );
  changedValue(
    changed,
    "settings.fileSummaryMetrics",
    current.fileSummaryMetrics,
    settings.fileSummaryMetrics
  );

  const effects = [];
  if (
    changed.includes("settings.liveDialogueDetection") ||
    crossesHistoryOff(current.historyRetentionSec, settings.historyRetentionSec) ||
    (changed.includes("settings.dialogueVadEngine") && settings.liveDialogueDetection !== false)
  ) {
    effects.push("measurementRestart");
  }
  if (changed.includes("settings.channelLabels")) {
    const weightsChanged =
      JSON.stringify(roleTokensToLoudnessWeights(current.channelLabels.roles)) !==
      JSON.stringify(roleTokensToLoudnessWeights(settings.channelLabels.roles));
    if (weightsChanged && context.sourceMode === "live") effects.push("loudnessMeasurementRestart");
  }
  const requiresRestart = effects.some((effect) => effect.endsWith("Restart"));
  const confirmation =
    requiresRestart && options.allowMeasurementRestart !== true
      ? { requiredFlag: "allowMeasurementRestart" }
      : null;
  const warnings = [];
  if (context.sourceMode === "file" && effects.includes("measurementRestart")) {
    warnings.push({ code: "liveResetOnReturn" });
  }
  if (settings.historyRetentionSec < current.historyRetentionSec) {
    warnings.push({
      code: "historyRetentionReduced",
      previous: current.historyRetentionSec,
      target: settings.historyRetentionSec,
    });
  }
  if (
    context.hasCompletedFileAnalysis === true &&
    (changed.includes("settings.dialogueVadEngine") ||
      changed.includes("settings.fileDialogueDetection"))
  ) {
    warnings.push({ code: "fileReanalysisRequired" });
  }
  return { settings, changed, effects, warnings, issues: [], refusal: null, confirmation };
}

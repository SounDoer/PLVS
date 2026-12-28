import { describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { normalizeFileSummaryMetrics } from "../lib/fileSummaryPreferences.js";
import {
  buildPublicSettings,
  buildSettingsInspection,
  buildSettingsSchema,
  planSettingsUpdate,
} from "./settingsControl.js";

const current = {
  openAtLogin: false,
  closeBehavior: "ask",
  keyboardShortcuts: {
    toggleLiveCapture: { accelerator: "CmdOrCtrl+1", global: false },
    toggleLiveSnapshot: { accelerator: "CmdOrCtrl+2", global: false },
    clear: { accelerator: "CmdOrCtrl+3", global: false },
  },
  interfaceSize: "default",
  historyRetentionSec: 3600,
  dialogueVadEngine: "firered",
  liveDialogueDetection: true,
  fileDialogueDetection: false,
  fileSummaryMetrics: normalizeFileSummaryMetrics(null),
  channelLabels: { channelCount: 2, mode: "auto", layout: "stereo", roles: ["L", "R"] },
  hardwareDisplay: { enabled: false, displayId: null, workbenchId: null, preset: "follow" },
};

const context = {
  autostartReady: true,
  shortcutsReady: true,
  shortcutCapturing: false,
  shortcutRegistrationErrors: {},
  dialogueDetectionActive: false,
  sourceMode: "live",
  channelAutoRoles: ["L", "R"],
};

describe("Settings Control", () => {
  it("normalizes modifier order before saving and detecting conflicts", () => {
    const binding = { accelerator: "Shift+CmdOrCtrl+g", global: true };
    const planned = planSettingsUpdate(current, { keyboardShortcuts: { clear: binding } }, context);
    expect(planned.issues).toEqual([]);
    expect(planned.settings.keyboardShortcuts.clear.accelerator).toBe("CmdOrCtrl+Shift+G");
    const conflict = planSettingsUpdate(
      planned.settings,
      {
        keyboardShortcuts: { toggleLiveCapture: { accelerator: "CmdOrCtrl+Shift+G" } },
      },
      context
    );
    expect(conflict.issues).toContainEqual(expect.objectContaining({ code: "invalidShortcut" }));
  });

  it("merges File Summary Metrics with the same order and visibility rules as the toolbar", () => {
    const planned = planSettingsUpdate(
      current,
      {
        fileSummaryMetrics: {
          order: ["truePeak", "integrated"],
          visible: ["integrated", "truePeak"],
        },
      },
      context
    );
    expect(planned.changed).toEqual(["settings.fileSummaryMetrics"]);
    expect(planned.settings.fileSummaryMetrics.order.slice(0, 2)).toEqual([
      "truePeak",
      "integrated",
    ]);
    expect(planned.settings.fileSummaryMetrics.visible).toEqual(["truePeak", "integrated"]);
    expect(
      planSettingsUpdate(
        current,
        {
          fileSummaryMetrics: { visible: ["truePeak", "truePeak"], order: ["unknown"] },
        },
        context
      ).issues.map(({ path }) => path)
    ).toEqual(["$.fileSummaryMetrics.visible", "$.fileSummaryMetrics.order"]);
  });

  it("maps the application hook state into the public Settings shape", () => {
    expect(
      buildPublicSettings(
        {
          autostartEnabled: true,
          closeAction: "tray",
          keyboardShortcuts: {
            ...current.keyboardShortcuts,
            clear: { accelerator: "CmdOrCtrl+L", global: true },
          },
          interfaceSize: "large",
          historyRetentionSec: 7200,
          dialogueVadEngine: "silero",
        },
        { channelCount: 2, channelLabelMode: "custom", channelLabelRoles: ["L", "R"] }
      )
    ).toEqual({
      openAtLogin: true,
      closeBehavior: "tray",
      keyboardShortcuts: {
        ...current.keyboardShortcuts,
        clear: { accelerator: "CmdOrCtrl+L", global: true },
      },
      interfaceSize: "large",
      historyRetentionSec: 7200,
      dialogueVadEngine: "silero",
      liveDialogueDetection: true,
      fileDialogueDetection: false,
      fileSummaryMetrics: normalizeFileSummaryMetrics(null),
      hardwareDisplay: { enabled: false, displayId: null, workbenchId: null, preset: "follow" },
      updates: null,
      askToSendCrashReports: false,
      channelLabels: {
        channelCount: 2,
        mode: "custom",
        layout: "stereo",
        roles: ["L", "R"],
      },
    });
  });

  it("never exposes the Agent Control toggle to agents", () => {
    const publicSettings = buildPublicSettings(
      { agentControlEnabled: true, referenceLufs: -23 },
      { channelCount: 2, channelLabelMode: "custom", channelLabelRoles: ["L", "R"] }
    );
    expect(publicSettings).not.toHaveProperty("agentControlEnabled");
  });

  it("describes dynamic Channel Role options without Appearance", () => {
    const schema = buildSettingsSchema(current, context);
    expect(schema).not.toHaveProperty("appearance");
    expect(schema.channelLabels.properties.roles.items.options).toContainEqual({
      id: "LFE",
      name: "LFE",
    });
    expect(schema.historyRetentionSec).toMatchObject({
      type: "enum",
      default: 600,
      current: 3600,
      options: [0, 600, 1800, 3600, 7200, 14400],
      unit: "s",
    });
  });

  it("reads the derived layout and writes roles from a layout", () => {
    const roles = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs", "Ltf", "Rtf", "Ltr", "Rtr"];
    const settings = buildPublicSettings(current, {
      channelCount: 12,
      channelLabelMode: "custom",
      channelLabelRoles: roles,
    });
    expect(settings.channelLabels.layout).toBe("7.1.4");

    const tenChannelSettings = buildPublicSettings(current, {
      channelCount: 10,
      channelLabelMode: "custom",
      channelLabelRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs", "Ltf", "Rtf"],
    });
    const applied = planSettingsUpdate(
      tenChannelSettings,
      { channelLabels: { channelCount: 10, mode: "custom", layout: "5.1.4" } },
      { ...context, channelAutoRoles: tenChannelSettings.channelLabels.roles }
    );
    expect(applied.issues).toEqual([]);
    expect(applied.settings.channelLabels.roles).toEqual([
      "L",
      "R",
      "C",
      "LFE",
      "Ls",
      "Rs",
      "Ltf",
      "Rtf",
      "Ltr",
      "Rtr",
    ]);
  });

  it("refuses a patch that sets both layout and roles", () => {
    const applied = planSettingsUpdate(
      current,
      {
        channelLabels: {
          channelCount: 2,
          mode: "custom",
          layout: "stereo",
          roles: ["L", "R"],
        },
      },
      context
    );
    expect(applied.issues.map((item) => item.path)).toContain("$.channelLabels.layout");
  });

  it("refuses a layout whose channel count does not match", () => {
    const applied = planSettingsUpdate(
      { ...current, channelLabels: { ...current.channelLabels, channelCount: 12 } },
      { channelLabels: { channelCount: 12, mode: "custom", layout: "5.1" } },
      context
    );
    expect(applied.issues.map((item) => item.code)).toContain("invalidOption");
  });

  it("separates configured settings from runtime and availability", () => {
    expect(buildSettingsInspection(current, context)).toEqual({
      settings: current,
      runtime: {
        keyboardShortcuts: {
          toggleLiveCapture: { globalRegistration: "notRequested" },
          toggleLiveSnapshot: { globalRegistration: "notRequested" },
          clear: { globalRegistration: "notRequested" },
        },
        hardwareDisplay: {
          status: "off",
          detail: null,
          display: null,
          screenOn: null,
          workbenchId: null,
        },
        dialogueDetection: { requested: false, active: false, engine: null },
      },
      availability: {
        openAtLogin: { writable: true, reason: null },
        keyboardShortcuts: { writable: true, reason: null },
        channelLabels: { writable: true, reason: null },
        updates: { writable: false, reason: "updatesUnavailable", autoDownloadWritable: false },
        hardwareDisplay: { writable: true, reason: null },
      },
    });
  });

  it("refuses Hardware Display in a build that does not offer it", () => {
    const unavailable = { ...context, hardwareDisplayAvailable: false };
    expect(buildSettingsInspection(current, unavailable).availability.hardwareDisplay).toEqual({
      writable: false,
      reason: "hardwareDisplayUnavailable",
    });
    const planned = planSettingsUpdate(
      current,
      { hardwareDisplay: { enabled: true } },
      unavailable
    );
    expect(planned.changed).toEqual([]);
    expect(planned.refusal).toEqual({
      code: "controlUnavailable",
      reason: "hardwareDisplayUnavailable",
    });
  });

  it("turns the Hardware Display on and chooses a display, refusing anything else", () => {
    const planned = planSettingsUpdate(
      current,
      { hardwareDisplay: { enabled: true, displayId: "94:A9:90:F3:F7:78" } },
      context
    );
    expect(planned.issues).toEqual([]);
    expect(planned.changed).toEqual(["settings.hardwareDisplay"]);
    expect(planned.settings.hardwareDisplay).toEqual({
      enabled: true,
      displayId: "94:A9:90:F3:F7:78",
      workbenchId: null,
      preset: "follow",
    });
    // Match the first selection and preserve an existing choice on re-enable.
    expect(
      planSettingsUpdate(
        current,
        { hardwareDisplay: { enabled: true } },
        { ...context, mainWorkspaceId: "workspace-a" }
      ).settings.hardwareDisplay
    ).toEqual({ enabled: true, displayId: null, workbenchId: "workspace-a", preset: "follow" });
    expect(
      planSettingsUpdate(
        { ...current, hardwareDisplay: { ...current.hardwareDisplay, workbenchId: "closed" } },
        { hardwareDisplay: { enabled: true } },
        { ...context, mainWorkspaceId: "workspace-a" }
      ).settings.hardwareDisplay.workbenchId
    ).toBe("closed");
    expect(
      planSettingsUpdate(current, { hardwareDisplay: { workbenchId: "" } }, context).issues.map(
        ({ path }) => path
      )
    ).toEqual(["$.hardwareDisplay.workbenchId"]);
    expect(
      planSettingsUpdate(current, { hardwareDisplay: { enabled: false } }, context).changed
    ).toEqual([]);
    expect(
      planSettingsUpdate(
        current,
        { hardwareDisplay: { enabled: "yes", displayId: " ", status: "connected" } },
        context
      ).issues.map(({ path }) => path)
    ).toEqual([
      "$.hardwareDisplay.enabled",
      "$.hardwareDisplay.displayId",
      "$.hardwareDisplay.status",
    ]);
    expect(buildSettingsSchema(current, context).hardwareDisplay.properties).toMatchObject({
      enabled: { type: "boolean", default: false, current: false },
      displayId: { type: ["string", "null"], default: null, current: null },
    });
  });

  it("reports the Hardware Display's connection as runtime, not as a setting", () => {
    const status = {
      id: "connected",
      label: "Connected",
      screen: { on: false, connectionId: 42 },
      detail: "Firmware 0.6.0 · 800×480",
      display: { id: "94:A9", model: "m", firmware: "0.6.0", resolution: [800, 480] },
    };
    expect(
      buildSettingsInspection(current, { ...context, hardwareDisplayStatus: status }).runtime
        .hardwareDisplay
    ).toEqual({
      status: "connected",
      detail: status.detail,
      display: status.display,
      screenOn: false,
      workbenchId: null,
    });
  });

  it("strictly validates every supplied field before planning any mutation", () => {
    const planned = planSettingsUpdate(
      current,
      {
        closeBehavior: "minimize",
        interfaceSize: "huge",
        historyRetentionSec: "1800",
        dialogueVadEngine: "other",
        appearance: { mode: "fixed" },
        keyboardShortcuts: { clear: { accelerator: "K" } },
        unknown: true,
      },
      context
    );
    expect(planned.changed).toEqual([]);
    expect(planned.issues.map(({ code }) => code)).toEqual([
      "unknownControl",
      "unknownControl",
      "invalidOption",
      "invalidShortcut",
      "invalidOption",
      "invalidOption",
      "invalidOption",
    ]);
  });

  it("merge-patches nested values and reports reduction warnings", () => {
    const planned = planSettingsUpdate(
      current,
      {
        closeBehavior: "tray",
        keyboardShortcuts: { clear: { global: true } },
        historyRetentionSec: 1800,
      },
      context
    );
    expect(planned.issues).toEqual([]);
    expect(planned.settings).toMatchObject({
      closeBehavior: "tray",
      keyboardShortcuts: {
        clear: { accelerator: "CmdOrCtrl+3", global: true },
      },
      historyRetentionSec: 1800,
    });
    expect(planned.changed).toEqual([
      "settings.closeBehavior",
      "settings.keyboardShortcuts.clear.global",
      "settings.historyRetentionSec",
    ]);
    expect(planned.warnings).toEqual([
      {
        code: "historyRetentionReduced",
        previous: 3600,
        target: 1800,
      },
    ]);
  });

  it("supports removal and rejects duplicate or unknown shortcut actions atomically", () => {
    const removed = planSettingsUpdate(
      current,
      { keyboardShortcuts: { clear: { accelerator: null, global: true } } },
      context
    );
    expect(removed.issues).toEqual([]);
    expect(removed.settings.keyboardShortcuts.clear).toEqual({
      accelerator: null,
      global: false,
    });

    const invalid = planSettingsUpdate(
      current,
      {
        keyboardShortcuts: {
          toggleLiveSnapshot: { accelerator: "CmdOrCtrl+3" },
          futureAction: { accelerator: "CmdOrCtrl+J" },
        },
      },
      context
    );
    expect(invalid.changed).toEqual([]);
    expect(invalid.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unknownControl",
          path: "$.keyboardShortcuts.futureAction",
        }),
        expect.objectContaining({ code: "invalidShortcut" }),
      ])
    );
  });

  it("rejects Appearance as an unknown control and still refuses shortcut capture", () => {
    expect(planSettingsUpdate(current, { appearance: { mode: "system" } }, context).issues).toEqual(
      [expect.objectContaining({ code: "unknownControl", path: "$.appearance" })]
    );
    expect(
      planSettingsUpdate(
        current,
        { keyboardShortcuts: { clear: { global: false } } },
        {
          ...context,
          shortcutCapturing: true,
        }
      ).refusal
    ).toEqual({ code: "controlUnavailable", reason: "shortcutCaptureActive" });
  });

  it("confirms one Live reset for either toggle direction and preserves completed File results", () => {
    for (const enabled of [true, false]) {
      const previous = { ...current, liveDialogueDetection: !enabled };
      const patch = { liveDialogueDetection: enabled };
      const plan = planSettingsUpdate(previous, patch, context);
      expect(plan.effects).toEqual(["measurementRestart"]);
      expect(plan.confirmation).toEqual({ requiredFlag: "allowMeasurementRestart" });
      expect(plan.settings.fileDialogueDetection).toBe(false);
      expect(planSettingsUpdate(plan.settings, patch, context).effects).toEqual([]);
      const file = planSettingsUpdate(previous, patch, {
        ...context,
        sourceMode: "file",
        hasCompletedFileAnalysis: true,
      });
      expect(file.effects).toEqual(["measurementRestart"]);
      expect(file.confirmation).toEqual({ requiredFlag: "allowMeasurementRestart" });
      expect(file.warnings).toEqual([{ code: "liveResetOnReturn" }]);
    }
    expect(
      planSettingsUpdate(current, { liveDialogueDetection: "off" }, context).issues[0].code
    ).toBe("invalidType");
    expect(
      planSettingsUpdate(
        { ...current, liveDialogueDetection: false },
        { dialogueVadEngine: "silero" },
        context
      ).effects
    ).toEqual([]);
  });

  it("requires confirmation only for effective measurement restarts", () => {
    const unconfirmed = planSettingsUpdate(
      current,
      { dialogueVadEngine: "silero" },
      { ...context, dialogueDetectionActive: true }
    );
    expect(unconfirmed.effects).toEqual(["measurementRestart"]);
    expect(unconfirmed.confirmation).toEqual({ requiredFlag: "allowMeasurementRestart" });
    expect(
      planSettingsUpdate(
        current,
        { dialogueVadEngine: "silero" },
        { ...context, dialogueDetectionActive: true },
        { allowMeasurementRestart: true }
      ).confirmation
    ).toBeNull();
  });

  it.each([
    [600, 0],
    [0, 3600],
  ])("requires Live restart consent for %s to %s seconds", (from, to) => {
    const before = { ...current, historyRetentionSec: from };
    const patch = { historyRetentionSec: to };
    const plan = planSettingsUpdate(before, patch, context);
    expect(plan.effects).toEqual(["measurementRestart"]);
    expect(plan.confirmation).toEqual({ requiredFlag: "allowMeasurementRestart" });
    expect(
      planSettingsUpdate(before, patch, context, { allowMeasurementRestart: true }).confirmation
    ).toBeNull();
    const file = planSettingsUpdate(before, patch, { ...context, sourceMode: "file" });
    expect(file.effects).toEqual(["measurementRestart"]);
    expect(file.warnings).toContainEqual({ code: "liveResetOnReturn" });
    expect(file.confirmation).toEqual({ requiredFlag: "allowMeasurementRestart" });
    expect(planSettingsUpdate(before, { historyRetentionSec: from }, context).effects).toEqual([]);
  });

  it("requires consent for a deferred detector change only when Live detection is enabled", () => {
    const file = { ...context, sourceMode: "file" };
    const patch = { dialogueVadEngine: "silero" };
    const plan = planSettingsUpdate(current, patch, file);
    expect(plan.confirmation).toEqual({ requiredFlag: "allowMeasurementRestart" });
    expect(plan.warnings).toContainEqual({ code: "liveResetOnReturn" });
    expect(
      planSettingsUpdate({ ...current, liveDialogueDetection: false }, patch, file).effects
    ).toEqual([]);
    expect(planSettingsUpdate(plan.settings, patch, file).effects).toEqual([]);
  });

  it("changes timed History Length choices without restarting measurement", () => {
    const unconfirmed = planSettingsUpdate(
      current,
      { historyRetentionSec: 7200 },
      { ...context, sourceMode: "live" }
    );
    expect(unconfirmed.effects).toEqual([]);
    expect(unconfirmed.confirmation).toBeNull();

    const file = planSettingsUpdate(
      current,
      { historyRetentionSec: 7200 },
      { ...context, sourceMode: "file" }
    );
    expect(file.effects).toEqual([]);
    expect(file.confirmation).toBeNull();
  });

  it("warns that completed FILE results need reanalysis when the VAD engine changes", () => {
    const planned = planSettingsUpdate(
      current,
      { dialogueVadEngine: "silero" },
      { ...context, hasCompletedFileAnalysis: true }
    );
    expect(planned.warnings).toContainEqual({ code: "fileReanalysisRequired" });
  });

  it("validates complete channel-role updates against the live channel count", () => {
    expect(
      planSettingsUpdate(
        current,
        { channelLabels: { channelCount: 1, mode: "custom", roles: ["M"] } },
        context
      ).refusal
    ).toEqual({ code: "channelConfigurationChanged", currentChannelCount: 2 });
    expect(
      planSettingsUpdate(
        current,
        { channelLabels: { channelCount: 2, mode: "custom", roles: ["L", "wat"] } },
        context
      ).issues
    ).toEqual([expect.objectContaining({ code: "invalidChannelRole" })]);
  });

  it("projects automatic Live labels and refuses overrides in File mode or for a Mix", () => {
    const custom = {
      ...current,
      channelLabels: { channelCount: 2, mode: "custom", roles: ["M", "M"] },
    };
    const auto = planSettingsUpdate(
      custom,
      { channelLabels: { channelCount: 2, mode: "auto" } },
      { ...context, sourceMode: "live" },
      { allowMeasurementRestart: true }
    );
    expect(auto.settings.channelLabels).toEqual({
      channelCount: 2,
      mode: "auto",
      layout: "stereo",
      roles: ["L", "R"],
    });
    for (const { source, reason } of [
      { source: { sourceMode: "file" }, reason: "liveOnly" },
      {
        source: { sourceMode: "live", channelLayoutLocked: true },
        reason: "mixFormatControlsLayout",
      },
    ]) {
      const locked = { ...context, ...source };
      expect(buildSettingsInspection(current, locked).availability.channelLabels).toEqual({
        writable: false,
        reason,
      });
      const planned = planSettingsUpdate(
        current,
        { channelLabels: { channelCount: 2, mode: "custom", roles: ["R", "L"] } },
        locked
      );
      expect(planned.refusal).toEqual({ code: "controlUnavailable", reason });
      expect(planned.settings).toBe(current);
    }
  });

  describe("update and crash-report preferences", () => {
    const context = {
      autostartReady: true,
      updatesAvailable: true,
      updateInstallationSupported: true,
      askToSendCrashReports: true,
      channelCount: 2,
      channelLabelMode: "auto",
      channelLabelRoles: ["L", "R"],
      channelAutoRoles: ["L", "R"],
    };
    const current = (updatePreferences, overrides = {}) =>
      buildPublicSettings(
        {
          closeAction: "tray",
          keyboardShortcuts: {},
          updatePreferences: { choiceMade: true, ...updatePreferences },
        },
        { ...context, ...overrides }
      );

    it("turns Auto Download off with Auto Check, as Settings does", () => {
      const planned = planSettingsUpdate(
        current({ autoCheck: true, autoDownload: true }),
        { updates: { autoCheck: false } },
        context
      );
      expect(planned.issues).toEqual([]);
      expect(planned.settings.updates).toEqual({ autoCheck: false, autoDownload: false });
      expect(planned.changed).toEqual(["settings.updates"]);
    });

    it("rejects Auto Download without Auto Check", () => {
      const planned = planSettingsUpdate(
        current({ autoCheck: false, autoDownload: false }),
        { updates: { autoDownload: true } },
        context
      );
      expect(planned.issues).toMatchObject([
        { code: "invalidCombination", path: "$.updates.autoDownload" },
      ]);
    });

    it("refuses update preferences where this workbench does not own them", () => {
      const planned = planSettingsUpdate(
        current({}, { updatesAvailable: false }),
        { updates: { autoCheck: true } },
        { ...context, updatesAvailable: false }
      );
      expect(planned.refusal).toEqual({ code: "controlUnavailable", reason: "updatesUnavailable" });
    });

    it("refuses Auto Download on a copy that cannot stage updates", () => {
      const planned = planSettingsUpdate(
        current({ autoCheck: true, autoDownload: false }),
        { updates: { autoDownload: true } },
        { ...context, updateInstallationSupported: false }
      );
      expect(planned.refusal).toEqual({
        code: "controlUnavailable",
        reason: "updateInstallationUnsupported",
      });
    });

    it("changes the Crash Report Prompt", () => {
      const planned = planSettingsUpdate(
        current({ autoCheck: true }),
        { askToSendCrashReports: false },
        context
      );
      expect(planned.settings.askToSendCrashReports).toBe(false);
      expect(planned.changed).toEqual(["settings.askToSendCrashReports"]);
    });
  });
});

it("plans hardware Presets against the selected serial and the guarded Library", () => {
  const context = { hardwarePresetIds: ["mobile"], mainWorkspaceId: "main" };
  const plan = (patch, extra = {}) =>
    planSettingsUpdate(current, { hardwareDisplay: patch }, { ...context, ...extra });
  const patch = { enabled: true, displayId: "serial", preset: "preset:mobile" };
  expect(plan(patch).settings.hardwareDisplay).toEqual({ ...patch, workbenchId: "main" });
  expect(plan({ ...patch, preset: "preset:unknown" }).issues[0].path).toBe(
    "$.hardwareDisplay.preset"
  );
  expect(plan({ ...patch, displayId: null }).issues[0].path).toBe("$.hardwareDisplay.preset");
  expect(plan(patch, { hardwarePresetsBlocked: true }).refusal).toMatchObject({
    code: "controlUnavailable",
  });
  const hardwareRouting = {
    ...patch,
    devices: [
      {
        displayId: "second",
        workbenchId: "other",
        view: {
          presetId: "mobile",
          current: { workspace: DEFAULT_WORKSPACE_STATE, panelPresentation: { workspace: {} } },
        },
      },
    ],
  };
  expect(plan({ displayId: "second" }, { hardwareRouting }).settings.hardwareDisplay).toMatchObject(
    { workbenchId: "other", preset: "preset:mobile" }
  );
});

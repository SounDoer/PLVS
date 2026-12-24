/** @vitest-environment jsdom */
import {
  goldenResult,
  adapter,
  publicSettings,
  settingsContext,
  makeTheme,
  seedThemeLibrary,
  readThemeLibrary,
  request,
  Harness,
  mount,
  waitUntilReady,
  send,
  createDeferred,
} from "./agentControlBridgeTestHarness.jsx";
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { presetsStore, settingsStore } from "../persistence/index.js";
import { getAdapter } from "../transfer/libraryAdapters.js";
import { useThemeSettings } from "../hooks/useThemeSettings.js";
import { SceneOperationBlockedError } from "../lib/sceneOperations.js";
import { standIn } from "../testing/standIn.js";

describe("useAgentControlBridge", () => {
  it("inspects and describes focused Settings with an independent revision", async () => {
    mount();
    await waitUntilReady();

    const inspected = await send(request("settings.inspect", {}, "settings-inspect"));
    const described = await send(request("settings.describe", {}, "settings-describe"));

    expect(inspected.result).toMatchObject({
      revision: 0,
      settings: publicSettings,
      availability: { openAtLogin: { writable: true, reason: null } },
    });
    expect(inspected.result).not.toHaveProperty("schema");
    expect(described.result).toMatchObject({
      revision: 0,
      settings: publicSettings,
      schema: {
        historyRetentionSec: { type: "enum", current: 3600, unit: "s" },
      },
    });
  });

  it("refuses both live and dry-run display changes during installation before other settings mutate", async () => {
    const hardwareDisplay = {
      enabled: true,
      displayId: "unit",
      workbenchId: "main",
      preset: "follow",
    };
    const firmwareInstallBusy = vi.fn(async () => true);
    const applyAgentSettings = vi.fn();
    const flush = vi.fn();
    mount({
      agentSettings: { ...publicSettings, hardwareDisplay },
      agentSettingsContext: { ...settingsContext, firmwareInstallBusy },
      applyAgentSettings,
      flush,
    });
    await waitUntilReady();
    const patch = { hardwareDisplay: { enabled: false }, interfaceSize: "large" };
    for (const dryRun of [true, false]) {
      const result = await send(
        request("settings.update", { patch, dryRun, expectedRevision: 0 }, "busy-" + dryRun)
      );
      expect(result.error?.data).toMatchObject({
        reason: "controlUnavailable",
        details: { reason: "firmwareBusy", revision: 0 },
      });
    }
    const stale = await send(
      request("settings.update", { patch, dryRun: true, expectedRevision: 1 }, "stale")
    );
    expect(stale.error.data.reason).toBe("revisionConflict");
    expect(firmwareInstallBusy).toHaveBeenCalledTimes(2);
    const current = await send(request("settings.inspect", {}, "after-busy"));
    expect(current.result).toMatchObject({
      revision: 0,
      settings: { hardwareDisplay, interfaceSize: "default" },
    });
    expect(applyAgentSettings).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    firmwareInstallBusy.mockResolvedValue(false);
    const preview = await send(
      request(
        "settings.update",
        { patch, dryRun: true, expectedRevision: 0 },
        "after-install-preview"
      )
    );
    expect(preview.result).toMatchObject({ revision: 0, dryRun: true, changed: true });
    expect(applyAgentSettings).not.toHaveBeenCalled();
  });

  it("updates Settings atomically and returns its final state", async () => {
    const flush = vi.fn(async () => {});
    mount({ flush });
    await waitUntilReady();

    const response = await send(
      request(
        "settings.update",
        {
          patch: { closeBehavior: "tray", interfaceSize: "large" },
          expectedRevision: 0,
        },
        "settings-update"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      state: {
        settings: { closeBehavior: "tray", interfaceSize: "large" },
        availability: { openAtLogin: { writable: true, reason: null } },
      },
      effects: [],
      warnings: [],
    });
    expect(response.result).not.toHaveProperty("settings");
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("previews and saves File Dialogue Detection independently of Live detection", async () => {
    const flush = vi.fn(async () => {});
    mount({
      agentSettings: { ...publicSettings, fileDialogueDetection: false },
      agentSettingsContext: {
        ...settingsContext,
        dialogueDetectionActive: true,
        hasCompletedFileAnalysis: true,
      },
      flush,
    });
    await waitUntilReady();

    const update = (id, fileDialogueDetection, expectedRevision, dryRun = false) =>
      send(
        request(
          "settings.update",
          { patch: { fileDialogueDetection }, expectedRevision, dryRun },
          id
        )
      );
    const preview = await update("file-dialogue-preview", true, 0, true);
    expect(preview.result).toMatchObject({
      dryRun: true,
      changed: true,
      revision: 0,
      effects: [],
      warnings: [{ code: "fileReanalysisRequired" }],
      state: { settings: { fileDialogueDetection: true } },
    });
    expect(flush).not.toHaveBeenCalled();
    const initial = await send(request("settings.inspect", {}, "file-dialogue-initial"));
    expect(initial.result.settings.fileDialogueDetection).toBe(false);

    const saved = await update("file-dialogue-update", true, 0);
    expect(saved.result).toMatchObject({
      changed: true,
      revision: 1,
      effects: [],
      state: {
        settings: { fileDialogueDetection: true },
        runtime: { dialogueDetection: { active: true } },
      },
    });
    const inspected = await send(request("settings.inspect", {}, "file-dialogue-saved"));
    expect(inspected.result.settings.fileDialogueDetection).toBe(true);
    expect((await update("file-dialogue-noop", true, 1)).result).toMatchObject({
      changed: false,
      revision: 1,
    });
    expect(
      (await update("file-dialogue-invalid", "false", 1)).error.data.details.issues
    ).toMatchObject([{ code: "invalidType", path: "$.fileDialogueDetection" }]);
    expect(flush).toHaveBeenCalledTimes(1);
    expect((await update("file-dialogue-disable", false, 1)).result).toMatchObject({
      changed: true,
      revision: 2,
      effects: [],
      state: { settings: { fileDialogueDetection: false } },
    });
  });

  it("rejects Appearance through Settings without applying or persisting it", async () => {
    const apply = vi.fn(async () => {});
    const flush = vi.fn(async () => {});
    mount({ applyAgentSettings: apply, flush });
    await waitUntilReady();

    const response = await send(
      request(
        "settings.update",
        { patch: { appearance: { mode: "fixed", themeId: "plvs-light" } }, expectedRevision: 0 },
        "settings-appearance-removed"
      )
    );

    expect(response.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidSettings",
        details: {
          issues: [expect.objectContaining({ code: "unknownControl", path: "$.appearance" })],
        },
      },
    });
    expect(apply).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("reports Settings application failures at the global revision", async () => {
    const view = mount({
      applyAgentSettings: vi.fn(async () => Promise.reject(new Error("setting refused"))),
    });
    await waitUntilReady();

    act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
    const inspected = await send(request("app.inspect", {}, "workspace-before-settings-failure"));
    expect(inspected.result.revision).toBe(1);

    const response = await send(
      request(
        "settings.update",
        { patch: { interfaceSize: "large" }, expectedRevision: 1 },
        "settings-application-failure"
      )
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "applicationFailed",
        details: { revision: 1 },
      },
    });
  });

  it("previews a required Settings restart without demanding confirmation", async () => {
    mount({
      agentSettingsContext: { ...settingsContext, dialogueDetectionActive: true },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "settings.update",
        { patch: { dialogueVadEngine: "silero" }, dryRun: true },
        "settings-restart-dry"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      effects: ["measurementRestart"],
      confirmation: { requiredFlag: "allowMeasurementRestart" },
      state: { settings: { dialogueVadEngine: "silero" } },
    });
  });

  it("does not count initial Settings capability hydration as a revision", async () => {
    const view = mount({
      agentSettingsContext: {
        ...settingsContext,
        autostartReady: false,
        shortcutsReady: false,
      },
    });
    await waitUntilReady();
    view.rerender(
      <WorkspaceProvider>
        <Harness
          agentSettings={{ ...publicSettings, openAtLogin: true }}
          agentSettingsContext={{
            ...settingsContext,
            autostartReady: true,
            shortcutsReady: true,
          }}
          controlledAgentSettings
        />
      </WorkspaceProvider>
    );
    const inspected = await send(request("settings.inspect", {}, "settings-hydrated"));
    expect(inspected.result.revision).toBe(0);
  });

  it.each([
    [
      "autostart",
      { autostartReady: false, shortcutsReady: true },
      { interfaceSize: "large" },
      { interfaceSize: "large" },
    ],
    [
      "clear shortcut",
      { autostartReady: true, shortcutsReady: false },
      { closeBehavior: "tray" },
      { closeBehavior: "tray" },
    ],
  ])(
    "tracks ordinary Settings while %s capability hydration is unavailable",
    async (capability, readiness, patch, expectedSettings) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const flush = vi.fn(async () => {});
        mount({
          flush,
          agentSettingsContext: { ...settingsContext, ...readiness },
        });
        await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));
        const waitRequest = request(
          "app.wait",
          { afterRevision: 0, timeoutMs: 1000 },
          `settings-${capability}-wait`
        );
        const updateRequest = request(
          "settings.update",
          { patch, expectedRevision: 0 },
          `settings-${capability}-update`
        );

        act(() => adapter.handler(waitRequest));
        act(() => adapter.handler(updateRequest));
        await vi.waitFor(
          () =>
            expect(adapter.responses.some(({ requestId }) => requestId === updateRequest.id)).toBe(
              true
            ),
          { timeout: 7000 }
        );

        const response = adapter.responses.find(({ requestId }) => requestId === updateRequest.id);
        expect(response?.error).toBeUndefined();
        expect(response?.result).toMatchObject({
          revision: 1,
          changed: true,
          state: { settings: expectedSettings },
        });
        expect(
          adapter.responses.find(({ requestId }) => requestId === waitRequest.id)?.result
        ).toEqual({
          outcome: "changed",
          matchedImmediately: false,
          revision: 1,
        });
        expect(flush).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("bumps the revision when the theme library changes outside a command", async () => {
    const view = mount({ customThemes: { "t-1": makeTheme("t-1", "Studio") } });
    await waitUntilReady();
    const before = (await send(request("app.capabilities", {}, "theme-before"))).result.revision;

    view.rerender(
      <WorkspaceProvider>
        <Harness
          customThemes={{
            "t-1": makeTheme("t-1", "Studio"),
            "t-2": makeTheme("t-2", "Night"),
          }}
        />
      </WorkspaceProvider>
    );

    const after = (await send(request("app.capabilities", {}, "theme-after"))).result.revision;
    expect(after).toBe(before + 1);
  });

  it("tracks Appearance, custom order, and complete Theme documents but not system resolution", async () => {
    const first = makeTheme("custom-a", "A");
    const second = makeTheme("custom-b", "B");
    const system = {
      appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
      themes: [first, second],
    };
    const view = mount({ themeState: system });
    await waitUntilReady();
    const initialRevision = (await send(request("app.capabilities", {}, "theme-state-start")))
      .result.revision;
    expect(initialRevision).toBe(0);

    const rerender = async (themeState, id) => {
      view.rerender(
        <WorkspaceProvider>
          <Harness themeState={themeState} />
        </WorkspaceProvider>
      );
      return (await send(request("app.capabilities", {}, id))).result.revision;
    };

    let revision = await rerender(
      { ...system, appearance: { ...system.appearance, resolvedThemeId: "plvs-light" } },
      "theme-resolution"
    );
    expect(revision).toBe(0);

    const fixed = {
      ...system,
      appearance: { mode: "fixed", selectedThemeId: "custom-a", resolvedThemeId: "custom-a" },
    };
    revision = await rerender(fixed, "theme-selection");
    expect(revision).toBe(1);

    const edited = {
      ...fixed,
      themes: [{ ...first, core: { ...first.core, workspace: "#111111" } }, second],
    };
    revision = await rerender(edited, "theme-document");
    expect(revision).toBe(2);

    revision = await rerender({ ...edited, themes: [...edited.themes].reverse() }, "theme-order");
    expect(revision).toBe(3);
  });

  it("increments the global revision once for a simultaneous Theme library and Appearance commit", async () => {
    const before = {
      appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
      themes: [],
    };
    const view = mount({ themeState: before });
    await waitUntilReady();
    const created = makeTheme("custom-created", "Created");
    view.rerender(
      <WorkspaceProvider>
        <Harness
          themeState={{
            appearance: {
              mode: "fixed",
              selectedThemeId: created.id,
              resolvedThemeId: created.id,
            },
            themes: [created],
          }}
        />
      </WorkspaceProvider>
    );

    const revision = (await send(request("app.capabilities", {}, "theme-cross-store"))).result
      .revision;
    expect(revision).toBe(1);
  });

  it("bumps the revision when the loudness profile library changes outside a command", async () => {
    const view = mount({ loudnessProfiles: [{ id: "p-1", name: "EBU R128", rules: [] }] });
    await waitUntilReady();
    const before = (await send(request("app.capabilities", {}, "loudness-before"))).result.revision;

    view.rerender(
      <WorkspaceProvider>
        <Harness
          loudnessProfiles={[
            { id: "p-1", name: "EBU R128", rules: [] },
            { id: "p-2", name: "ATSC A/85", rules: [] },
          ]}
        />
      </WorkspaceProvider>
    );

    const after = (await send(request("app.capabilities", {}, "loudness-after"))).result.revision;
    expect(after).toBe(before + 1);
  });

  it("tracks active selection and every normalized Loudness Profile field in revision identity", async () => {
    const base = {
      id: "p-1",
      name: "EBU R128",
      referenceLufs: -23,
      rules: [{ metricId: "integrated", op: ">", value: -22.5, severity: "fail" }],
    };
    settingsStore.patch({
      loudnessProfiles: { active: "off", profiles: [base] },
    });
    const view = mount({ loudnessProfiles: [base] });
    await waitUntilReady();
    let revision = (await send(request("app.capabilities", {}, "profile-revision-start"))).result
      .revision;

    const expectOneBump = async (profiles, active, id) => {
      settingsStore.patch({ loudnessProfiles: { active, profiles } });
      view.rerender(
        <WorkspaceProvider>
          <Harness loudnessProfiles={profiles} />
        </WorkspaceProvider>
      );
      await waitFor(async () => {
        const next = (await send(request("app.capabilities", {}, id))).result.revision;
        expect(next).toBe(revision + 1);
        revision = next;
      });
    };

    await expectOneBump([base], "profile:p-1", "profile-selection");
    const ruleEdited = {
      ...base,
      rules: [{ ...base.rules[0], value: -21.5, severity: "warn" }],
    };
    await expectOneBump([ruleEdited], "profile:p-1", "profile-rule");
    const renamed = { ...ruleEdited, name: "Renamed" };
    await expectOneBump([renamed], "profile:p-1", "profile-rename");
    const created = { id: "p-2", name: "Second", referenceLufs: null, rules: [] };
    await expectOneBump([renamed, created], "profile:p-1", "profile-create");
    await expectOneBump([created, renamed], "profile:p-1", "profile-reorder");
    await expectOneBump([renamed], "profile:p-1", "profile-delete");

    view.rerender(
      <WorkspaceProvider>
        <Harness loudnessProfiles={structuredClone([renamed])} />
      </WorkspaceProvider>
    );
    const noOp = (await send(request("app.capabilities", {}, "profile-noop"))).result.revision;
    expect(noOp).toBe(revision);
  });

  it("exports the normalized Everything configuration without changing revision", async () => {
    const configuration = {
      app: "PLVS",
      kind: "configuration-profile",
      version: 2,
      settings: { interfaceSize: "large" },
      workspace: {},
      presets: { list: [], activeId: null },
      themes: { themes: {}, order: [] },
      windowBounds: null,
      captureDeviceId: "default",
      keyboardShortcuts: publicSettings.keyboardShortcuts,
    };
    const exportConfiguration = vi.fn(async () => configuration);
    mount({ exportConfiguration });
    await waitUntilReady();

    const before = (await send(request("app.capabilities", {}, "config-before"))).result.revision;
    const response = await send(request("config.export", {}, "config-export"));
    const after = (await send(request("app.capabilities", {}, "config-after"))).result.revision;

    expect(response.result).toEqual({ revision: before, configuration });
    expect(after).toBe(before);
    expect(exportConfiguration).toHaveBeenCalledTimes(1);
  });

  it("validates configuration imports without writing or relaunching in dry-run", async () => {
    const configuration = { app: "PLVS", kind: "configuration-profile", version: 1 };
    const normalized = { ...configuration, settings: {}, workspace: {} };
    const normalizeConfiguration = vi.fn(() => normalized);
    const importConfiguration = vi.fn();
    const relaunchAfterConfigurationChange = vi.fn();
    mount({ normalizeConfiguration, importConfiguration, relaunchAfterConfigurationChange });
    await waitUntilReady();

    const response = await send(
      request("config.import", { configuration, expectedRevision: 0, dryRun: true }, "config-dry")
    );

    expect(response.result).toEqual({
      dryRun: true,
      revision: 0,
      changed: true,
      relaunch: false,
      configuration: normalized,
    });
    expect(normalizeConfiguration).toHaveBeenCalledWith(configuration);
    expect(importConfiguration).not.toHaveBeenCalled();
    expect(relaunchAfterConfigurationChange).not.toHaveBeenCalled();
  });

  it("relaunches only after the CLI has received a persisted configuration result", async () => {
    const configuration = { app: "PLVS", kind: "configuration-profile", version: 1 };
    const delivery = createDeferred();
    const order = [];
    const importConfiguration = vi.fn(async () => order.push("persisted"));
    const relaunchAfterConfigurationChange = vi.fn(async () => order.push("relaunched"));
    adapter.respond.mockImplementationOnce(
      standIn(async (response) => {
        adapter.responses.push(response);
        order.push("response-started");
        await delivery.promise;
        order.push("response-delivered");
      })
    );
    mount({
      importConfiguration,
      normalizeConfiguration: (value) => value,
      relaunchAfterConfigurationChange,
    });
    await waitUntilReady();

    const response = await send(
      request("config.import", { configuration, expectedRevision: 0 }, "config-import")
    );
    expect(response).toEqual({
      requestId: "config-import",
      result: { dryRun: false, revision: 0, changed: true, relaunch: true },
      awaitDelivery: true,
    });
    expect(order).toEqual(["persisted", "response-started"]);

    delivery.resolve();
    await waitFor(() => expect(relaunchAfterConfigurationChange).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["persisted", "response-started", "response-delivered", "relaunched"]);
  });

  it("refuses configuration import before mutation while a blocking editor is open", async () => {
    const importConfiguration = vi.fn();
    mount({
      importConfiguration,
      normalizeConfiguration: (value) => value,
      assertPresetOperationAllowed: (operation) => {
        throw new SceneOperationBlockedError(operation, ["theme"]);
      },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "config.import",
        {
          configuration: { app: "PLVS", kind: "configuration-profile", version: 1 },
          expectedRevision: 0,
        },
        "config-blocked"
      )
    );

    expect(response.error.data.reason).toBe("editorActive");
    expect(response.error.data.details.editors).toEqual(["theme"]);
    expect(importConfiguration).not.toHaveBeenCalled();
  });

  describe("library transfer", () => {
    const PROFILE_A = { id: "prof-a", name: "EBU R128", referenceLufs: -23, rules: [] };
    const PROFILE_B = { id: "prof-b", name: "ATSC A/85", referenceLufs: -24, rules: [] };

    function themePack(items) {
      return { app: "PLVS", kind: "theme-pack", version: 1, exportedAt: "", items };
    }

    it("lists a library", async () => {
      getAdapter("loudness").append([PROFILE_A, PROFILE_B]);
      mount();
      await waitUntilReady();

      const response = await send(request("loudnessProfile.list", {}, "loudness-list"));

      expect(response.result.profiles).toEqual([
        { id: "prof-a", name: "EBU R128" },
        { id: "prof-b", name: "ATSC A/85" },
      ]);
      expect(response.result.activeId).toBeNull();
    });

    it("reports the active Loudness Profile selection", async () => {
      settingsStore.patch({
        loudnessProfiles: { profiles: [PROFILE_A, PROFILE_B], active: "profile:prof-b" },
      });
      mount();
      await waitUntilReady();

      const response = await send(request("loudnessProfile.list", {}, "loudness-active"));

      expect(response.result.activeId).toBe("prof-b");
    });

    it("lists built-in and custom Themes with current Appearance", async () => {
      seedThemeLibrary([makeTheme("t-1", "Studio")]);
      mount();
      await waitUntilReady();

      const response = await send(request("theme.list", {}, "theme-list"));

      expect(response.result).toMatchObject({
        appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
        themes: [
          { id: "plvs-dark", name: "Dark", kind: "builtin", colorScheme: "dark" },
          { id: "plvs-light", name: "Light", kind: "builtin", colorScheme: "light" },
          { id: "t-1", name: "Studio", kind: "custom", colorScheme: "dark" },
        ],
      });
    });

    it("exports the whole library", async () => {
      seedThemeLibrary([makeTheme("t-1", "Studio")]);
      mount();
      await waitUntilReady();

      const response = await send(request("theme.export", {}, "theme-export"));

      expect(response.result.pack.kind).toBe("theme-pack");
      expect(response.result.pack.version).toBe(2);
      expect(response.result.pack.items.map((item) => item.id)).toEqual(["t-1"]);
      expect(response.result.pack.items[0].kind).toBe("plvs-theme");
      expect(response.result.pack.dependencies).toEqual([]);
    });

    it("refuses to export an empty custom Theme library", async () => {
      mount();
      await waitUntilReady();

      const response = await send(request("theme.export", {}, "theme-export-empty"));

      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "themeNotExportable",
          path: "$.params",
          details: { issues: [expect.objectContaining({ code: "emptyItems" })] },
        },
      });
    });

    it("fails an export naming an id that is not in the library", async () => {
      seedThemeLibrary([makeTheme("t-1", "Studio")]);
      mount();
      await waitUntilReady();

      const response = await send(
        request("theme.export", { ids: ["ghost", "gone"] }, "theme-export-missing")
      );

      expect(response.error).toMatchObject({
        code: -32020,
        data: {
          reason: "themeNotFound",
          path: "$.params.ids",
          details: { missingIds: ["ghost", "gone"] },
        },
      });
    });

    it("rejects built-in Theme export separately from a missing custom Theme", async () => {
      mount();
      await waitUntilReady();
      const response = await send(
        request("theme.export", { ids: ["plvs-dark"] }, "theme-export-builtin")
      );
      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "themeNotExportable",
          path: "$.params.ids",
          details: { themeIds: ["plvs-dark"] },
        },
      });
    });

    it("imports a pack and reports the plan", async () => {
      mount();
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          { pack: themePack([makeTheme("t-1", "Studio")]), dryRun: false },
          "theme-import"
        )
      );

      expect(response.result.changed).toBe(true);
      expect(response.result.plan.items[0].disposition).toBe("added");
      expect(response.result.state.themes).toEqual([{ id: "t-1", name: "Studio" }]);
      expect(readThemeLibrary()).toEqual([{ id: "t-1", name: "Studio" }]);
    });

    it("increments the revision exactly once for one import", async () => {
      // Two things can move the revision for a single import: a bump in the handler and the
      // library signature effect that fires once the write reaches React. The harness subscribes
      // to `themesStore` the way App.jsx does, so this is the case that measured +2.
      mount();
      await waitUntilReady();
      const before = (await send(request("app.capabilities", {}, "rev-before"))).result.revision;

      await send(
        request(
          "theme.import",
          { pack: themePack([makeTheme("t-1", "Studio")]), expectedRevision: before },
          "rev-import"
        )
      );

      const after = (await send(request("app.capabilities", {}, "rev-after"))).result.revision;
      expect(after).toBe(before + 1);
    });

    it("writes nothing on a dry run", async () => {
      const flush = vi.fn(async () => {});
      mount({ flush });
      await waitUntilReady();
      const revision = (await send(request("app.capabilities", {}, "dry-before"))).result.revision;

      const response = await send(
        request(
          "theme.import",
          {
            pack: themePack([makeTheme("t-1", "Studio")]),
            expectedRevision: revision,
            dryRun: true,
          },
          "theme-import-dry"
        )
      );

      expect(response.result).toMatchObject(goldenResult("mutation.libraryImportDryRun"));
      expect(response.result.revision).toBe(revision);
      expect(readThemeLibrary()).toEqual([]);
      expect(flush).not.toHaveBeenCalled();
    });

    it("treats an import of what is already there as a no-op", async () => {
      const theme = makeTheme("t-1", "Studio");
      seedThemeLibrary([theme]);
      const flush = vi.fn(async () => {});
      mount({ flush });
      await waitUntilReady();
      const revision = (await send(request("app.capabilities", {}, "noop-before"))).result.revision;

      const response = await send(
        request("theme.import", { pack: themePack([theme]), expectedRevision: revision }, "noop")
      );

      expect(response.result.changed).toBe(false);
      expect(response.result.plan.items[0].disposition).toBe("skipped");
      expect(response.result.revision).toBe(revision);
      expect(flush).not.toHaveBeenCalled();
    });

    it("imports a Preset pack through the Preset library", async () => {
      // The Preset family settles on a different watcher from the other two -- `usePresets`
      // re-reads `presetsStore` and the Preset signature effect is what bumps -- so it needs its
      // own coverage or an import there would simply hang until the settlement timed out.
      mount({ presetLibraryFromStore: true, presets: { list: [], activeId: null, dirty: false } });
      await waitUntilReady();

      const response = await send(
        request(
          "preset.import",
          {
            pack: {
              app: "PLVS",
              kind: "preset-pack",
              version: 1,
              exportedAt: "",
              items: [{ id: "p-1", name: "Mix", panelOrder: [], panelsById: {} }],
            },
          },
          "preset-import"
        )
      );

      expect(response.result.changed).toBe(true);
      expect(response.result.state.presets).toEqual([{ id: "p-1", name: "Mix" }]);
    });

    it("refuses to export an empty Preset library as Pack V2", async () => {
      mount({ presetLibraryFromStore: true, presets: { list: [], activeId: null, dirty: false } });
      await waitUntilReady();

      const response = await send(request("preset.export", {}, "preset-export-empty"));

      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "presetNotExportable",
          path: "$.params",
          details: { issues: [expect.objectContaining({ code: "emptyItems" })] },
        },
      });
    });

    it("imports a Loudness Profile pack through the Loudness library", async () => {
      // The Loudness family settles on the `loudnessProfiles` prop, which `LoudnessProfileContext`
      // feeds from `plvs:settings`. Without a test that reproduces that subscription, removing the
      // watcher's `resolveLibrarySettlement` call leaves the suite green and every import in
      // production hanging until the settlement times out.
      mount({ loudnessProfilesFromStore: true });
      await waitUntilReady();
      const before = (await send(request("app.capabilities", {}, "loudness-import-before"))).result
        .revision;

      const response = await send(
        request(
          "loudnessProfile.import",
          {
            pack: {
              app: "PLVS",
              kind: "loudness-pack",
              version: 1,
              exportedAt: "",
              items: [PROFILE_A],
            },
            expectedRevision: before,
          },
          "loudness-import"
        )
      );

      expect(response.error).toBeUndefined();
      expect(response.result.changed).toBe(true);
      expect(response.result.state.profiles).toEqual([{ id: "prof-a", name: "EBU R128" }]);
      expect(response.result.revision).toBe(before + 1);
    });

    it("returns Import Plan collision warnings through Agent Control", async () => {
      settingsStore.patch({
        loudnessProfiles: {
          profiles: [{ ...PROFILE_A, referenceLufs: -16 }],
          active: "off",
        },
      });
      mount({ loudnessProfilesFromStore: true });
      await waitUntilReady();

      const response = await send(
        request(
          "loudnessProfile.import",
          {
            pack: {
              app: "PLVS",
              kind: "loudness-pack",
              version: 1,
              items: [PROFILE_A],
            },
            dryRun: true,
          },
          "loudness-import-collision"
        )
      );

      expect(response.result.warnings).toEqual([
        expect.objectContaining({
          severity: "warning",
          code: "idCollisionCopied",
          path: "$.items[0].id",
        }),
      ]);
      expect(response.result.plan.items[0].disposition).toBe("duplicated");
    });

    it("refuses to export an empty Loudness Profile library as Pack V2", async () => {
      mount({ loudnessProfilesFromStore: true });
      await waitUntilReady();

      const response = await send(request("loudnessProfile.export", {}, "loudness-export-empty"));

      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "loudnessProfileNotExportable",
          path: "$.params",
          details: { issues: [expect.objectContaining({ code: "emptyItems" })] },
        },
      });
    });

    it("settles a Preset import whose only write is a bundled Loudness Profile", async () => {
      // A shared pack re-imported after the recipient deleted the Profile it carries: the Preset is
      // byte-identical to the local one and is skipped, so `presetsStore` is never written and the
      // Preset watcher never fires. Settling on the requested family would time out here and report
      // a successful import as `commitNotObserved`.
      const preset = {
        id: "p-1",
        name: "Mix",
        panelOrder: [],
        panelsById: {},
        loudnessProfileActive: "profile:prof-a",
      };
      presetsStore.patch({ list: [preset] });
      mount({
        presetLibraryFromStore: true,
        loudnessProfilesFromStore: true,
        presets: { list: [], activeId: null, dirty: false },
      });
      await waitUntilReady();
      const before = (await send(request("app.capabilities", {}, "bundled-before"))).result
        .revision;

      const response = await send(
        request(
          "preset.import",
          {
            pack: {
              app: "PLVS",
              kind: "preset-pack",
              version: 1,
              exportedAt: "",
              items: [preset],
              loudnessProfiles: [PROFILE_A],
            },
            expectedRevision: before,
          },
          "bundled-profile-import"
        )
      );

      expect(response.error).toBeUndefined();
      expect(response.result.changed).toBe(true);
      expect(response.result.plan.items[0].disposition).toBe("skipped");
      expect(response.result.plan.loudnessProfiles[0].disposition).toBe("added");
      expect(response.result.revision).toBe(before + 1);
      expect(getAdapter("loudness").list()).toHaveLength(1);
    });

    it("refuses an import that names a stale revision", async () => {
      const flush = vi.fn(async () => {});
      mount({ flush });
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          { pack: themePack([makeTheme("t-1", "Studio")]), expectedRevision: 7 },
          "stale"
        )
      );

      expect(response.error).toMatchObject({
        code: -32004,
        data: {
          reason: "revisionConflict",
          details: { expectedRevision: 7, currentRevision: 0 },
        },
      });
      expect(readThemeLibrary()).toEqual([]);
      // The settlement-timeout rescue below must not widen into a flush on every failure: a
      // refusal that never wrote anything has nothing to persist.
      expect(flush).not.toHaveBeenCalled();
    });

    it("persists an import whose commit is never observed", async () => {
      // The loss this guards: `commit()` writes the library synchronously, but the handler's own
      // `await flush()` sits after the settlement, so a timeout skipped it and the themes were
      // gone at the next launch while the error claimed the state was committed.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const flush = vi.fn(async () => {});
        // A static library prop, so the signature effect never fires and the settlement never
        // matches -- exactly the shape of the live failure.
        mount({ flush, customThemes: {} });
        await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

        act(() =>
          adapter.handler(
            request(
              "theme.import",
              { pack: themePack([makeTheme("t-1", "Studio")]) },
              "import-unobserved"
            )
          )
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });

        expect(flush).toHaveBeenCalledTimes(1);
        expect(readThemeLibrary()).toEqual([{ id: "t-1", name: "Studio" }]);
        const response = adapter.responses.find(
          ({ requestId }) => requestId === "import-unobserved"
        );
        expect(response?.error).toMatchObject({
          code: -32031,
          data: {
            reason: "commitNotObserved",
            details: { stateCommitted: true, persisted: true },
          },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("reports an unobserved commit that could not be persisted either", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const flush = vi.fn(async () => {
          throw new Error("disk full");
        });
        mount({ flush, customThemes: {} });
        await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

        act(() =>
          adapter.handler(
            request(
              "theme.import",
              { pack: themePack([makeTheme("t-1", "Studio")]) },
              "import-unpersisted"
            )
          )
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });

        const response = adapter.responses.find(
          ({ requestId }) => requestId === "import-unpersisted"
        );
        // Still the unobserved commit: reclassifying it as `persistenceFailed` would hide that
        // React never saw the change. Only the durability claim changes.
        expect(response?.error.code).toBe(-32031);
        expect(response?.error.data.reason).toBe("commitNotObserved");
        expect(response?.error.data.details.persisted).toBe(false);
        expect(response?.error.message).toMatch(/disk full/);
        expect(flush).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not dirty the active preset", async () => {
      // Asserted against the store, not the controlled Preset object `app.inspect` reports: the
      // claim is that the import path wrote no `dirty`, and a `presetsStore.patch` from inside it
      // would never reach that object.
      presetsStore.patch({ list: [], activeId: "preset-1", dirty: false });
      mount({ presets: { list: [], activeId: "preset-1", dirty: false } });
      await waitUntilReady();

      await send(
        request("theme.import", { pack: themePack([makeTheme("t-1", "Studio")]) }, "no-dirty")
      );

      expect(presetsStore.read().dirty).toBe(false);
      const inspection = await send(request("app.inspect", {}, "no-dirty-inspect"));
      expect(inspection.result.preset).toEqual({ activeId: "preset-1", dirty: false });
    });

    it("imports while a blocking editor is open", async () => {
      // Not a scene operation: an append-only merge that moves no selection cannot destroy a
      // draft, and the GUI's Import buttons are not disabled by editor state either. The guard
      // throws if the handler touches it, so calling `assertSceneOperationAllowed` fails this.
      mount({
        assertPresetOperationAllowed: (operation) => {
          throw new SceneOperationBlockedError(operation, ["theme"]);
        },
        agentDockContext: { activeEditors: ["theme"] },
      });
      await waitUntilReady();

      const response = await send(
        request("theme.import", { pack: themePack([makeTheme("t-1", "Studio")]) }, "editor-open")
      );

      expect(response.error).toBeUndefined();
      expect(response.result.changed).toBe(true);
    });

    it("rejects a pack of the wrong kind", async () => {
      mount();
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          { pack: { app: "PLVS", kind: "preset-pack", version: 1, items: [] } },
          "wrong-kind"
        )
      );

      expect(response.error.code).toBe(-32602);
      expect(response.error.data.reason).toBe("invalidPack");
      expect(response.error.message).toMatch(/Presets file/);
      expect(readThemeLibrary()).toEqual([]);
    });

    it("returns path-addressed issues for an invalid portable Theme", async () => {
      mount();
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          {
            pack: {
              app: "PLVS",
              kind: "theme-pack",
              version: 2,
              items: [{ id: "t-1", kind: "plvs-theme" }],
              dependencies: [],
            },
          },
          "invalid-portable-theme"
        )
      );

      expect(response.error.data).toMatchObject({
        reason: "invalidPack",
        details: {
          issues: expect.arrayContaining([
            expect.objectContaining({ path: "$.items[0].formatVersion" }),
          ]),
        },
      });
      expect(readThemeLibrary()).toEqual([]);
    });

    it("shows an imported theme in the library the editor renders", async () => {
      // The assertion has to be on rendered state: a store read would pass whether or not the
      // write went through the adapters, and it is `notifyLocal` inside them that makes the
      // theme list re-read at all.
      window.matchMedia = standIn(
        vi.fn((query) => ({
          matches: false,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }))
      );
      mount();
      await waitUntilReady();
      const themes = renderHook(() => useThemeSettings());

      await send(
        request("theme.import", { pack: themePack([makeTheme("t-1", "Studio")]) }, "renders")
      );

      expect(Object.keys(themes.result.current.customThemes)).toContain("t-1");
    });
  });
});

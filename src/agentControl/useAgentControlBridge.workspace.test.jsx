/** @vitest-environment jsdom */
import {
  goldenResult,
  adapter,
  request,
  mount,
  waitUntilReady,
  send,
  createDeferred,
} from "./agentControlBridgeTestHarness.jsx";
import { flushPersistence } from "../persistence/index.js";
import { buildSpectrumChannelOptions } from "../math/spectrumChannelOptions.js";
import { describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { SceneOperationBlockedError } from "../lib/sceneOperations.js";
import { presetWorkspaceView } from "../lib/presetWorkspaceView.js";

describe("useAgentControlBridge", () => {
  it("renames the same panel, restores its title, and retains layout and settings across remounts", async () => {
    const view = mount({ flush: flushPersistence });
    await waitUntilReady();
    const initial = view.store.state;
    const panelId = initial.panelOrder[0];
    const params = { panelId, expectedRevision: 0, title: "  Dialogue L  " };
    const renamed = await send(request("panel.rename", params, "rename"));
    expect(renamed.result).toMatchObject({ changed: true, revision: 1, customTitle: "Dialogue L" });
    const state = view.store.state;
    for (const key of [
      "tree",
      "panelOrder",
      "panelControlsById",
      "pinnedPanelsById",
      "axisViewports",
    ])
      expect(state[key]).toEqual(initial[key]);
    expect(state.panelsById[panelId]).toEqual({
      ...initial.panelsById[panelId],
      customTitle: "Dialogue L",
    });
    expect((await send(request("panel.rename", params, "stale"))).error.data.reason).toBe(
      "revisionConflict"
    );
    expect(
      (await send(request("panel.rename", { ...params, expectedRevision: 1 }, "repeat"))).result
        .changed
    ).toBe(false);
    view.unmount();
    adapter.ready.mockClear();
    const next = mount({ flush: flushPersistence });
    await waitUntilReady();
    expect(next.store.state.panelsById[panelId].customTitle).toBe("Dialogue L");
    const restored = await send(
      request("panel.resetTitle", { panelId, expectedRevision: 0 }, "reset-title")
    );
    expect(restored.result).toMatchObject({ changed: true, customTitle: null });
    expect(next.store.state.panelsById[panelId]).toEqual(initial.panelsById[panelId]);
    next.unmount();
    adapter.ready.mockClear();
    const again = mount();
    await waitUntilReady();
    expect(again.store.state.panelsById[panelId]).toEqual(initial.panelsById[panelId]);
  });
  it("lists and describes Modules before a Panel instance exists", async () => {
    mount({
      analysisContext: { channelCount: 6 },
      hasLoudnessReference: true,
    });
    await waitUntilReady();

    const listed = await send(request("module.list", {}, "module-list"));
    expect(listed.result).toMatchObject({
      revision: 0,
      modules: expect.arrayContaining([
        { moduleId: "spectrum", title: "Spectrum" },
        { moduleId: "waveform", title: "Waveform" },
      ]),
    });

    const described = await send(
      request("module.describe", { moduleId: "spectrum" }, "module-describe")
    );
    expect(described.result).toMatchObject({
      revision: 0,
      schemaBasis: "defaultControls",
      context: {
        channelTopology: { status: "detected", channelCount: 6 },
        hasLoudnessReference: true,
      },
      module: {
        moduleId: "spectrum",
        title: "Spectrum",
        layout: {
          hardMinimumWidth: 32,
          hardMinimumHeight: 36,
          unit: "logicalPx",
        },
        axisKinds: ["frequency"],
        defaultControls: expect.any(Object),
        controlsSchema: expect.any(Object),
      },
    });

    const missing = await send(
      request("module.describe", { moduleId: "missing" }, "module-missing")
    );
    expect(missing.error).toMatchObject({
      data: { reason: "moduleNotFound", path: "$.params.moduleId" },
    });
  });

  it("lists and describes saved Presets through public shapes", async () => {
    const stored = {
      id: "preset-1",
      name: "Mixing",
      ...DEFAULT_WORKSPACE_STATE,
      loudnessProfileActive: "off",
    };
    mount({
      presets: { list: [stored], activeId: "preset-1", dirty: true },
    });
    await waitUntilReady();

    const listed = await send(request("preset.list", {}, "preset-list"));
    const described = await send(
      request("preset.describe", { presetId: "preset-1" }, "preset-describe")
    );

    expect(listed.result).toEqual({
      revision: 0,
      presets: [{ id: "preset-1", name: "Mixing" }],
      activeId: "preset-1",
      dirty: true,
    });
    expect(described.result).toMatchObject({
      revision: 0,
      preset: {
        id: "preset-1",
        name: "Mixing",
        workspace: { layout: expect.any(Object), panels: expect.any(Array) },
        window: { bounds: null },
        loudnessProfile: { activeId: null },
      },
    });
  });

  it("returns stable Preset missing-target errors", async () => {
    mount();
    await waitUntilReady();

    const missing = await send(
      request("preset.describe", { presetId: "missing" }, "preset-missing")
    );

    expect(missing.error).toMatchObject({
      code: -32020,
      data: { reason: "presetNotFound", path: "$.params.presetId" },
    });
  });

  it("renames, reorders, and deletes Presets with revision and persistence settlement", async () => {
    const flush = vi.fn(async () => {});
    const first = { id: "preset-1", name: "Mixing" };
    const second = { id: "preset-2", name: "Mastering" };
    mount({
      flush,
      presets: { list: [first, second], activeId: "preset-1", dirty: true },
    });
    await waitUntilReady();

    const renamed = await send(
      request(
        "preset.rename",
        { presetId: "preset-1", name: "  Final Mix  ", expectedRevision: 0 },
        "preset-rename"
      )
    );
    const reorderDryRun = await send(
      request(
        "preset.reorder",
        { presetIds: ["preset-2", "preset-1"], dryRun: true, expectedRevision: 1 },
        "preset-reorder-dry"
      )
    );
    const deleted = await send(
      request("preset.delete", { presetId: "preset-1", expectedRevision: 1 }, "preset-delete")
    );
    const listed = await send(request("preset.list", {}, "preset-list-after-delete"));

    expect(renamed.result).toMatchObject({
      dryRun: false,
      changed: true,
      state: {
        preset: { id: "preset-1", name: "Final Mix" },
        presets: { activeId: "preset-1", dirty: true },
      },
      revision: 1,
      warnings: [],
    });
    expect(renamed.result).not.toHaveProperty("presetState");
    expect(reorderDryRun.result).toMatchObject({
      dryRun: true,
      changed: true,
      state: {
        presets: {
          activeId: "preset-1",
          dirty: true,
          presetIds: ["preset-2", "preset-1"],
        },
      },
      revision: 1,
    });
    expect(deleted.result).toMatchObject({
      deletedPreset: { id: "preset-1", name: "Final Mix" },
      changed: true,
      state: { presets: { activeId: null, dirty: false } },
      revision: 2,
    });
    expect(listed.result.presets).toEqual([{ id: "preset-2", name: "Mastering" }]);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("keeps invalid and no-op Preset library mutations side-effect free", async () => {
    const flush = vi.fn(async () => {});
    mount({
      flush,
      presets: { list: [{ id: "preset-1", name: "Mixing" }], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const noOp = await send(
      request("preset.rename", { presetId: "preset-1", name: " Mixing " }, "preset-rename-noop")
    );
    const invalid = await send(
      request("preset.reorder", { presetIds: ["missing"] }, "preset-reorder-invalid")
    );

    expect(noOp.result).toMatchObject({
      changed: false,
      revision: 0,
      state: {
        preset: { id: "preset-1", name: "Mixing" },
        presets: { activeId: null, dirty: false },
      },
    });
    expect(invalid.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidPreset",
        details: { issues: [expect.objectContaining({ code: "invalidPermutation" })] },
      },
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "rejects an already refreshed Preset update (dry run %s)",
    async (dryRun) => {
      const capturePresetSnapshot = vi.fn();
      mount({
        capturePresetSnapshot,
        presets: {
          list: [{ id: "mix", name: "Mix" }],
          activeId: "mix",
          dirty: true,
          conflictToken: "changed",
        },
      });
      await waitUntilReady();
      const reply = await send(
        request("preset.update", { presetId: "mix", expectedRevision: 0, dryRun }, "conflict")
      );
      expect(reply.error).toMatchObject({ code: -32004, data: { reason: "revisionConflict" } });
      expect(capturePresetSnapshot).not.toHaveBeenCalled();
    }
  );

  it("saves a captured scene and previews an update without allocating or persisting", async () => {
    const flush = vi.fn(async () => {});
    const snapshot = { tree: { type: "leaf", tabs: [] }, windowPinned: true };
    mount({
      flush,
      capturePresetSnapshot: vi.fn(async () => snapshot),
      presets: { list: [], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const saved = await send(
      request(
        "preset.save",
        {
          name: "  New Mix  ",
          expectedRevision: 0,
        },
        "preset-save"
      )
    );
    const updateDryRun = await send(
      request(
        "preset.update",
        {
          presetId: "preset-new",
          expectedRevision: 1,
          dryRun: true,
        },
        "preset-update-dry"
      )
    );

    expect(saved.result).toMatchObject({
      dryRun: false,
      changed: true,
      state: {
        preset: { id: "preset-new", name: "New Mix" },
        presets: { activeId: "preset-new", dirty: false },
      },
      revision: 1,
    });
    expect(updateDryRun.result).toMatchObject({
      dryRun: true,
      changed: false,
      state: {
        preset: { id: "preset-new", name: "New Mix" },
        presets: { activeId: "preset-new", dirty: false },
      },
      revision: 1,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("preserves structured blocking-editor refusals for Preset capture", async () => {
    const flush = vi.fn(async () => {});
    mount({
      flush,
      assertPresetOperationAllowed: (operation) => {
        throw new SceneOperationBlockedError(operation, ["crash-report"]);
      },
      presets: { list: [], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const response = await send(request("preset.save", { name: "Blocked" }, "preset-save-blocked"));

    expect(response.error).toMatchObject({
      code: -32040,
      data: {
        reason: "editorActive",
        details: { operation: "preset.save", editors: ["crash-report"] },
      },
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it.each([
    ["preset.save", { name: "Late Blocked" }],
    ["preset.update", { presetId: "preset-1" }],
    ["preset.apply", { presetId: "preset-1" }],
  ])("refuses %s when a blocking editor opens during scene capture", async (method, params) => {
    const flush = vi.fn(async () => {});
    const snapshot = createDeferred();
    const capturePresetSnapshot = vi.fn(() => snapshot.promise);
    let editorOpen = false;
    const view = mount({
      flush,
      capturePresetSnapshot,
      assertPresetOperationAllowed: (operation) => {
        if (editorOpen) throw new SceneOperationBlockedError(operation, ["theme"]);
      },
      applyPresetToWorkspace: true,
      presets: {
        list: [
          {
            id: "preset-1",
            name: "Mix",
            ...DEFAULT_WORKSPACE_STATE,
            windowPinned: true,
          },
        ],
        activeId: null,
        dirty: false,
      },
    });
    await waitUntilReady();
    const beforePresets = await send(request("preset.list", {}, `${method}-before`));
    const beforeWorkspace = JSON.stringify(view.store.state);
    const raw = request(method, params, `${method}-late-blocked`);

    act(() => adapter.handler(raw));
    await waitFor(() => expect(capturePresetSnapshot).toHaveBeenCalledTimes(1));
    editorOpen = true;
    await act(async () => {
      snapshot.resolve({
        ...DEFAULT_WORKSPACE_STATE,
        tree: { type: "leaf", tabs: ["captured"] },
        windowPinned: false,
      });
    });
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(true)
    );

    const response = adapter.responses.find(({ requestId }) => requestId === raw.id);
    expect(response.error).toMatchObject({
      code: -32040,
      data: {
        reason: "editorActive",
        details: { operation: method, editors: ["theme"] },
      },
    });
    const afterPresets = await send(request("preset.list", {}, `${method}-after`));
    expect(afterPresets.result).toEqual(beforePresets.result);
    expect(JSON.stringify(view.store.state)).toBe(beforeWorkspace);
    expect(flush).not.toHaveBeenCalled();
  });

  it("applies a Preset whose stored controls no longer match the migrated Workspace", async () => {
    // A Preset saved before a control existed stores a different `panelControlsById` than the one
    // applying it produces, because applying migrates. Waiting for the live Workspace to equal the
    // *stored* record therefore never settled, and since commands share one serialized queue that
    // hung every later command until the app restarted.
    const flush = vi.fn(async () => {});
    const stale = {
      id: "preset-1",
      name: "Saved Long Ago",
      ...DEFAULT_WORKSPACE_STATE,
      panelControlsById: { spectrum: { spectrumSpeedPercent: 40, removedLegacyControl: 7 } },
    };
    // The Preset really does differ from what applying it yields, or the test proves nothing.
    expect(JSON.stringify(presetWorkspaceView(stale).panelControlsById)).not.toBe(
      JSON.stringify(stale.panelControlsById)
    );

    const view = mount({
      flush,
      applyPresetToWorkspace: true,
      capturePresetSnapshot: vi.fn(async () => ({
        ...DEFAULT_WORKSPACE_STATE,
        windowPinned: false,
      })),
      presets: { list: [stale], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const response = await send(request("preset.apply", { presetId: "preset-1" }, "preset-stale"));

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      dryRun: false,
      state: { preset: { id: "preset-1" } },
    });
    expect(flush).toHaveBeenCalled();

    // The channel is still usable: a hung settlement used to block everything behind it.
    const after = await send(request("app.inspect", {}, "after-stale-apply"));
    expect(after.error).toBeUndefined();
    expect(view.store.state.panelControlsById.spectrum.spectrumSpeedPercent).toBe(40);
  });

  it.each([false, true])(
    "reports only actual scene changes after a window failure (workspace changed: %s)",
    async (workspaceChanged) => {
      const initial = { ...DEFAULT_WORKSPACE_STATE, windowPinned: false };
      const target = {
        ...initial,
        ...(workspaceChanged ? { panelOrder: [...initial.panelOrder].reverse() } : {}),
        id: "preset-1",
        name: "New Look",
        windowPinned: true,
        loudnessProfileActive: "off",
      };
      const capturePresetSnapshot = vi.fn(async () => initial);
      if (workspaceChanged) {
        capturePresetSnapshot.mockResolvedValueOnce(initial).mockResolvedValue({
          ...initial,
          panelOrder: target.panelOrder,
        });
      }
      mount({
        capturePresetSnapshot,
        presets: { list: [target], activeId: null, dirty: false },
        presetApplyFailure: Object.assign(new Error("native refused"), { stage: "window" }),
      });
      await waitUntilReady();

      const response = await send(
        request(
          "preset.apply",
          { presetId: "preset-1", expectedRevision: 0 },
          "preset-window-failed"
        )
      );

      expect(response.error.data).toMatchObject({
        reason: "applicationFailed",
        details: {
          stage: "window",
          changed: workspaceChanged ? ["workspace"] : [],
          partial: workspaceChanged,
          presetState: { activeId: null, dirty: false },
        },
      });
    }
  );

  it.each([null, "preset-1"])("refreshes a matching Preset from %s only once", async (activeId) => {
    const flush = vi.fn(async () => {});
    const snapshot = { tree: { type: "leaf", tabs: [] }, windowPinned: true };
    mount({
      flush,
      capturePresetSnapshot: vi.fn(async () => snapshot),
      presets: {
        list: [{ id: "preset-1", name: "Mix", ...snapshot }],
        activeId,
        conflictToken: activeId ? "changed" : null,
        dirty: false,
      },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "preset.apply",
        {
          presetId: "preset-1",
          expectedRevision: 0,
        },
        "preset-apply"
      )
    );

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      dryRun: false,
      changed: true,
      state: {
        preset: { id: "preset-1", name: "Mix" },
        presets: { activeId: "preset-1", dirty: false },
      },
      revision: 1,
    });
    expect(flush).toHaveBeenCalledTimes(1);
    const repeat = await send(
      request("preset.apply", { presetId: "preset-1", expectedRevision: 1 }, "repeat-apply")
    );
    expect(repeat.result).toMatchObject({ changed: false, revision: 1 });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("publishes one revision after all staggered Preset Apply commits settle", async () => {
    const flush = vi.fn(async () => {});
    const presetApplyBarrier = createDeferred();
    const target = {
      id: "preset-1",
      name: "Target",
      ...DEFAULT_WORKSPACE_STATE,
      tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
    };
    const view = mount({
      flush,
      applyPresetToWorkspace: true,
      presetApplyBarrier: presetApplyBarrier.promise,
      capturePresetSnapshot: vi.fn(async () => ({
        ...DEFAULT_WORKSPACE_STATE,
        windowPinned: false,
      })),
      presets: { list: [target], activeId: null, dirty: false },
    });
    await waitUntilReady();
    const applyRequest = request(
      "preset.apply",
      { presetId: "preset-1", expectedRevision: 0 },
      "staggered-preset-apply"
    );
    act(() => {
      adapter.handler(applyRequest);
    });
    await waitFor(() => expect(view.store.state.tree).toEqual(target.tree));

    act(() => {
      adapter.handler(
        request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "wait-preset-apply")
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      adapter.responses.find(({ requestId }) => requestId === "wait-preset-apply")
    ).toBeUndefined();

    await act(async () => {
      presetApplyBarrier.resolve();
    });
    await waitFor(() =>
      expect(
        adapter.responses.some(({ requestId }) => requestId === "staggered-preset-apply")
      ).toBe(true)
    );
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === "wait-preset-apply")).toBe(
        true
      )
    );
    const applied = adapter.responses.find(
      ({ requestId }) => requestId === "staggered-preset-apply"
    );
    const waited = adapter.responses.find(({ requestId }) => requestId === "wait-preset-apply");

    expect(applied.result.revision).toBe(1);
    expect(waited.result).toEqual({
      outcome: "changed",
      matchedImmediately: false,
      revision: 1,
    });
    expect(view.store.state.tree).toEqual(target.tree);
    expect(applied.result.state.presets).toMatchObject({
      activeId: "preset-1",
      dirty: false,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("previews Preset resource fallbacks", async () => {
    const target = {
      id: "preset-1",
      name: "Mix",
      tree: { type: "leaf", tabs: [] },
      windowPinned: true,
      loudnessProfileActive: "profile:deleted",
      dock: { enabled: true, monitor: "missing-monitor" },
    };
    mount({
      capturePresetSnapshot: vi.fn(async () => ({ tree: target.tree, windowPinned: true })),
      presets: { list: [target], activeId: null, dirty: false },
      agentDockContext: {
        monitors: [{ id: "stale", name: "Disconnected" }],
        fallbackMonitor: "stale",
        readMonitorInventory: async () => ({
          monitors: [{ id: "monitor-1", name: "Display 1" }],
          fallbackMonitor: "monitor-1",
          monitorInventoryReady: true,
        }),
      },
    });
    await waitUntilReady();

    const response = await send(
      request("preset.apply", { presetId: "preset-1", dryRun: true }, "preset-fallback-dry")
    );

    expect(response.result.warnings).toEqual([
      {
        code: "loudnessProfileUnavailable",
        path: "$.loudnessProfileActive",
        requested: "deleted",
        effective: null,
      },
      {
        code: "dockMonitorUnavailable",
        path: "$.dock.monitor",
        requested: "missing-monitor",
        effective: "monitor-1",
      },
    ]);
  });

  it("reports the channel fallback and applies the saved channels unchanged", async () => {
    const target = {
      id: "preset-1",
      name: "Surround",
      ...structuredClone(DEFAULT_WORKSPACE_STATE),
      tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
      panelControlsById: {
        ...structuredClone(DEFAULT_WORKSPACE_STATE.panelControlsById),
        spectrum: {
          ...structuredClone(DEFAULT_WORKSPACE_STATE.panelControlsById.spectrum),
          spectrumChannel: { type: "pair", x: 4, y: 5 },
        },
      },
    };
    const view = mount({
      applyPresetToWorkspace: true,
      analysisContext: { channelCount: 2, channelLabels: ["L", "R"] },
      capturePresetSnapshot: vi.fn(async () => ({
        ...structuredClone(DEFAULT_WORKSPACE_STATE),
        windowPinned: false,
      })),
      presets: { list: [target], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const response = await send(
      request("preset.apply", { presetId: "preset-1" }, "preset-channel-adaptation")
    );

    expect(response.error).toBeUndefined();
    expect(response.result.warnings).toEqual([
      expect.objectContaining({
        code: "channelSelectionAdapted",
        path: "$.panelControlsById.spectrum.spectrumChannel",
        requested: { type: "pair", x: 4, y: 5 },
        effective: { type: "pair", x: 0, y: 1 },
      }),
    ]);
    // The panel keeps the request; it analyses the fallback until a source has those channels.
    expect(view.store.state.panelControlsById.spectrum.spectrumChannel).toEqual({
      type: "pair",
      x: 4,
      y: 5,
    });
    expect(target.panelControlsById.spectrum.spectrumChannel).toEqual({
      type: "pair",
      x: 4,
      y: 5,
    });
  });

  it("does not advance the public revision for transient fullscreen state", async () => {
    const view = mount();
    await waitUntilReady();

    act(() => view.store.setFullscreen("spectrum"));
    const inspected = await send(request("app.inspect", {}, "inspect-fullscreen"));

    expect(inspected.result.revision).toBe(0);
  });

  it("reports Loudness reference availability from the active Profile", async () => {
    mount({ hasLoudnessReference: true });
    await waitUntilReady();

    const inspected = await send(request("app.inspect", {}, "inspect-reference"));
    const loudness = inspected.result.workspace.panels.find(({ id }) => id === "loudness");

    expect(loudness.controls.layers).toEqual(["momentary", "shortTerm", "reference"]);
  });

  it("reports panel analysis against the current channel topology", async () => {
    const view = mount({ analysisContext: { channelCount: 4 } });
    await waitUntilReady();
    act(() => {
      view.store.setPanelControlsForPanel("spectrum", {
        ...view.store.state.panelControlsById.spectrum,
        spectrumChannel: { type: "pair", x: 0, y: 3 },
      });
    });

    const inspected = await send(request("app.inspect", {}, "inspect-analysis"));
    const spectrum = inspected.result.workspace.panels.find(({ id }) => id === "spectrum");

    expect(spectrum.analysis).toEqual({ status: "active" });
  });

  it("reports the channel a panel analyses while its requested one waits for channels", async () => {
    const channelTopology = {
      channelCount: 2,
      spectrumChannelOptions: buildSpectrumChannelOptions(2, ["L", "R"]),
      peakLabelContext: {},
    };
    const view = mount({ analysisContext: { channelCount: 2, channelTopology } });
    await waitUntilReady();
    act(() => {
      view.store.setPanelControlsForPanel("spectrum", {
        ...view.store.state.panelControlsById.spectrum,
        spectrumChannel: { type: "pair", x: 4, y: 5 },
      });
    });

    const inspected = await send(request("app.inspect", {}, "inspect-effective-channel"));
    const spectrum = inspected.result.workspace.panels.find(({ id }) => id === "spectrum");

    expect(spectrum.controls.channel).toEqual({ type: "pair", x: 4, y: 5 });
    expect(spectrum.analysis).toEqual({
      status: "waitingForChannels",
      effectiveChannel: { type: "pair", x: 0, y: 1 },
    });
  });

  it("describes one live panel with its dynamic public control schema", async () => {
    mount({ analysisContext: { channelCount: 6 }, hasLoudnessReference: false });
    await waitUntilReady();

    const response = await send(
      request("panel.describe", { panelId: "loudness" }, "describe-panel")
    );

    expect(response.result).toMatchObject({
      revision: 0,
      panel: {
        id: "loudness",
        moduleId: "loudness",
        controls: { layers: ["momentary", "shortTerm"] },
      },
      schema: {
        type: "object",
        patchMode: "merge",
        properties: {
          layers: { options: ["momentary", "shortTerm"] },
        },
      },
    });
  });

  it("returns panelNotFound when describing an unknown panel", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("panel.describe", { panelId: "missing" }, "describe-missing")
    );

    expect(response.error).toMatchObject({
      code: -32010,
      data: { reason: "panelNotFound", path: "$.params.panelId" },
    });
  });

  it("suggests the closest Panel IDs for an unknown panel", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("panel.describe", { panelId: "levelMetr" }, "describe-typo")
    );

    expect(response.error.data.reason).toBe("panelNotFound");
    expect(response.error.data.details.suggestions).toEqual(["levelMeter"]);
    expect(response.error.data.details.availablePanelIds).toContain("levelMeter");
  });

  it("describes and inspects Axis Control without mutating Workspace state", async () => {
    const view = mount({
      analysisContext: { timeMaxWindowSec: 3600, timeMaxOffsetSec: 3540 },
    });
    await waitUntilReady();
    const initialState = view.store.state;

    const described = await send(request("axis.describe", {}, "axis-describe"));
    const inspected = await send(request("axis.inspect", {}, "axis-inspect"));

    expect(described.result).toMatchObject({
      revision: 0,
      schema: {
        time: { properties: { windowSec: { maximum: 3600 } } },
      },
      shared: { frequency: { minHz: 20, maxHz: 20000 } },
    });
    expect(inspected.result).toMatchObject({
      revision: 0,
      shared: { time: { windowSec: 60, offsetSec: 0 } },
      panels: expect.any(Array),
    });
    expect(inspected.result).not.toHaveProperty("schema");
    expect(view.store.state).toBe(initialState);
  });

  it("updates a shared axis as one durable Workspace mutation", async () => {
    const flush = vi.fn(async () => {});
    const presets = { activeId: "preset-1", dirty: false };
    const view = mount({ flush, presets });
    await waitUntilReady();

    const response = await send(
      request(
        "axis.shared.update",
        {
          kind: "frequency",
          range: { minHz: 200, maxHz: 5000 },
          expectedRevision: 0,
        },
        "axis-shared-update"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      warnings: [],
      state: {
        axis: { shared: { frequency: { minHz: 200, maxHz: 5000 } } },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    expect(response.result).not.toHaveProperty("axis");
    expect(response.result).not.toHaveProperty("preset");
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state.axisViewports.frequency).toEqual({ min: 200, max: 5000 });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("dry-runs a panel unlink and rejects a linked local range atomically", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;

    const dryRun = await send(
      request(
        "axis.panel.update",
        {
          panelId: "spectrum",
          kind: "frequency",
          patch: { linked: false, range: { minHz: 200, maxHz: 5000 } },
          dryRun: true,
        },
        "axis-panel-dry"
      )
    );
    const invalid = await send(
      request(
        "axis.panel.update",
        {
          panelId: "spectrum",
          kind: "frequency",
          patch: { range: { minHz: 200, maxHz: 5000 } },
        },
        "axis-panel-invalid"
      )
    );

    expect(dryRun.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      state: {
        axis: {
          panels: expect.arrayContaining([
            expect.objectContaining({
              id: "spectrum",
              axes: expect.objectContaining({
                frequency: expect.objectContaining({ linked: false }),
              }),
            }),
          ]),
        },
      },
    });
    expect(invalid.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidAxis",
        details: { issues: [expect.objectContaining({ code: "rangeWhileLinked" })] },
      },
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("resets panel and shared axes and returns stable target errors", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    act(() => {
      view.store.replaceWorkspace({
        ...view.store.state,
        axisViewports: {
          ...view.store.state.axisViewports,
          frequency: { min: 200, max: 5000 },
        },
        panelControlsById: {
          ...view.store.state.panelControlsById,
          spectrum: {
            ...view.store.state.panelControlsById.spectrum,
            linkFrequencyViewport: false,
            spectrumXMinFreq: 1000,
            spectrumXMaxFreq: 8000,
          },
        },
      });
    });
    flush.mockClear();

    const panelReset = await send(
      request(
        "axis.panel.reset",
        { panelId: "spectrum", kind: "frequency", expectedRevision: 1 },
        "axis-panel-reset"
      )
    );
    const sharedReset = await send(
      request("axis.shared.reset", { kind: "frequency", expectedRevision: 2 }, "axis-shared-reset")
    );
    const unavailable = await send(
      request(
        "axis.panel.reset",
        { panelId: "levelMeter", kind: "frequency", expectedRevision: 3 },
        "axis-unavailable"
      )
    );

    expect(panelReset.result.changed).toBe(true);
    expect(sharedReset.result.state.axis.shared.frequency).toEqual({ minHz: 20, maxHz: 20000 });
    expect(unavailable.error).toMatchObject({
      code: -32012,
      data: { reason: "axisUnavailable", path: "$.params.kind" },
    });
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("returns one structured error for invalid or unsupported requests", async () => {
    mount();
    await waitUntilReady();
    const response = await send(request("unknown.method", {}, "bad"));
    expect(response).toEqual({
      requestId: "bad",
      error: expect.objectContaining({
        code: -32601,
        data: expect.objectContaining({ reason: "methodNotFound" }),
      }),
    });
    expect(adapter.respond).toHaveBeenCalledTimes(1);
  });

  it("dry-runs with planned IDs without mutation or persistence", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;
    const response = await send(
      request(
        "workspace.applyLayout",
        {
          dryRun: true,
          expectedRevision: 0,
          layout: { type: "panel", key: "map", moduleId: "stereo-map" },
        },
        "dry"
      )
    );

    expect(response.result).toMatchObject({
      revision: 0,
      dryRun: true,
      changed: true,
      state: { workspace: { layout: { type: "panel", panelId: "stereo-map-2" } } },
      createdPanels: { map: "stereo-map-2" },
    });
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("updates panel controls atomically and returns the complete persisted panel", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();

    const response = await send(
      request(
        "panel.update",
        {
          panelId: "levelMeter",
          expectedRevision: 0,
          patch: { mode: "rms", playbackMax: true },
        },
        "panel-update"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      warnings: [],
      state: {
        panel: {
          id: "levelMeter",
          moduleId: "levelMeter",
          controls: { mode: "rms", playbackMax: true },
        },
        preset: { activeId: null, dirty: false },
      },
    });
    expect(response.result).not.toHaveProperty("panel");
    expect(response.result).not.toHaveProperty("preset");
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state.panelControlsById.levelMeter).toMatchObject({
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("persists a panel update in the same commit as a rename", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({
      flush,
      afterSetPanelControls: (store) => store.renamePanel("levelMeter", "Main Meter"),
    });
    await waitUntilReady();

    const response = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", expectedRevision: 0, patch: { mode: "rms" } },
        "renamed-panel-update"
      )
    );

    expect(response.result.state.panel).toMatchObject({
      title: "Main Meter",
      controls: { mode: "rms" },
    });
    expect(view.store.state.panelsById.levelMeter.customTitle).toBe("Main Meter");
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("dry-runs a panel update without changing revision, state, or persistence", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;

    const response = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", dryRun: true, patch: { mode: "rms" } },
        "panel-dry"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      state: { panel: { controls: { mode: "rms" } } },
    });
    expect(response.result).toMatchObject(goldenResult("mutation.panelDryRun"));
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("returns all panel validation issues without partial mutation", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialControls = view.store.state.panelControlsById.levelMeter;

    const response = await send(
      request(
        "panel.update",
        {
          panelId: "levelMeter",
          patch: { unknown: true, mode: "vu", playbackMax: "yes" },
        },
        "panel-invalid"
      )
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "invalidControls",
        path: "$.params.patch",
        details: {
          issues: [
            expect.objectContaining({ code: "unknownControl", path: "$.unknown" }),
            expect.objectContaining({ code: "invalidEnum", path: "$.mode" }),
            expect.objectContaining({ code: "invalidType", path: "$.playbackMax" }),
          ],
        },
      },
    });
    expect(view.store.state.panelControlsById.levelMeter).toBe(initialControls);
    expect(flush).not.toHaveBeenCalled();
  });

  it("names the intended control and the inspection wrapper in panel validation issues", async () => {
    mount();
    await waitUntilReady();

    const typo = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mdoe: "vu" } }, "panel-typo")
    );
    expect(typo.error.data.details.issues).toEqual([
      expect.objectContaining({ code: "unknownControl", path: "$.mdoe", suggestions: ["mode"] }),
    ]);

    const wrapped = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", patch: { controls: { mode: "peak" } } },
        "panel-wrapped"
      )
    );
    const [issue] = wrapped.error.data.details.issues;
    expect(issue).toMatchObject({ code: "unknownControl", path: "$.controls" });
    expect(issue.message).toContain('remove the "controls" wrapper');
  });

  it("keeps a no-op panel update clean and marks an effective update dirty", async () => {
    const flush = vi.fn(async () => {});
    const presets = { activeId: "preset-1", dirty: false };
    const view = mount({ flush, presets });
    await waitUntilReady();
    const initialState = view.store.state;

    const noOp = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mode: "peak" } }, "panel-no-op")
    );
    expect(noOp.result).toMatchObject({
      revision: 0,
      changed: false,
      state: { preset: { activeId: "preset-1", dirty: false } },
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();

    const changed = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mode: "rms" } }, "panel-dirty")
    );
    expect(changed.result.state.preset).toEqual({ activeId: "preset-1", dirty: true });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("reports a panel persistence failure with the committed revision", async () => {
    const flush = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const view = mount({ flush });
    await waitUntilReady();
    act(() => {
      adapter.handler(request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "wait-flush"));
    });

    const response = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mode: "rms" } }, "panel-flush")
    );

    expect(response.error).toMatchObject({
      code: -32030,
      data: {
        reason: "persistenceFailed",
        details: { stateCommitted: true, revision: 1 },
      },
    });
    expect(view.store.state.panelControlsById.levelMeter.levelMeterMode).toBe("rms");

    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === "wait-flush")).toBe(true)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === "wait-flush").result).toEqual({
      outcome: "changed",
      matchedImmediately: false,
      revision: 1,
    });

    const recovered = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", patch: { mode: "peak" }, expectedRevision: 1 },
        "panel-after-flush"
      )
    );
    expect(recovered.result).toMatchObject({ changed: true, revision: 2 });
  });

  it("resets panel controls and local axis state as one persisted Workspace mutation", async () => {
    const flush = vi.fn(async () => {});
    const presets = { activeId: "preset-1", dirty: false };
    const view = mount({ flush, presets });
    await waitUntilReady();
    act(() => {
      view.store.setPanelControlsForPanel("spectrum", {
        ...view.store.state.panelControlsById.spectrum,
        spectrumMaxHold: "hold",
        spectrumSpeedPercent: 80,
        linkFrequencyViewport: false,
        spectrumXMinFreq: 200,
        spectrumXMaxFreq: 5000,
      });
    });
    const revision = (await send(request("app.inspect", {}, "before-reset"))).result.revision;
    flush.mockClear();

    const response = await send(
      request("panel.reset", { panelId: "spectrum", expectedRevision: revision }, "panel-reset")
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: revision + 1,
      changed: true,
      warnings: [],
      state: {
        panel: {
          id: "spectrum",
          moduleId: "spectrum",
          controls: { maxHold: "off", speedPercent: 25 },
          axes: { frequency: { linked: true } },
        },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    expect(view.store.state.panelControlsById.spectrum).toMatchObject({
      spectrumMaxHold: "off",
      spectrumSpeedPercent: 25,
      linkFrequencyViewport: true,
      spectrumXMinFreq: 20,
      spectrumXMaxFreq: 20000,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("dry-runs and no-ops panel resets without persistence", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    // PLVS Default starts with Decay. Establish the module defaults before
    // checking that a second reset leaves the Workspace and persistence alone.
    const reset = await send(request("panel.reset", { panelId: "stereo-map" }, "reset-initial"));
    expect(view.store.state.panelControlsById["stereo-map"].stereoMapMaxHold).toBe("off");
    const expectedRevision = reset.result.revision;
    flush.mockClear();
    const initialState = view.store.state;

    const noOp = await send(
      request("panel.reset", { panelId: "stereo-map", expectedRevision }, "reset-no-op")
    );
    const dryRun = await send(
      request(
        "panel.reset",
        { panelId: "spectrogram", dryRun: true, expectedRevision },
        "reset-dry"
      )
    );

    expect(noOp.result).toMatchObject({
      revision: expectedRevision,
      changed: false,
      dryRun: false,
    });
    expect(dryRun.result).toMatchObject({
      revision: expectedRevision,
      changed: false,
      dryRun: true,
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("applies once, waits for commit and persistence, and returns the committed revision", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const response = await send(
      request(
        "workspace.applyLayout",
        {
          expectedRevision: 0,
          layout: { type: "panel", panelId: "spectrum" },
        },
        "apply"
      )
    );

    expect(response.result).toMatchObject({
      revision: 1,
      changed: true,
      state: { workspace: { layout: { type: "panel", panelId: "spectrum" } } },
    });
    expect(response.result).not.toHaveProperty("layout");
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state.tree).toEqual({
      type: "leaf",
      tabs: ["spectrum"],
      activeTab: "spectrum",
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("applies an empty Workspace and accepts its inspected layout again", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();

    const applied = await send(
      request("workspace.applyLayout", { layout: null, expectedRevision: 0 }, "empty-layout-apply")
    );
    expect(applied.result).toMatchObject({ changed: true, state: { workspace: { layout: null } } });
    expect(view.store.state).toMatchObject({
      tree: null,
      panelsById: {},
      panelOrder: [],
      panelControlsById: {},
      pinnedPanelsById: {},
    });

    const inspected = await send(request("app.inspect", {}, "empty-layout-inspect"));
    expect(inspected.result.workspace.layout).toBeNull();
    const reapplied = await send(
      request(
        "workspace.applyLayout",
        { layout: inspected.result.workspace.layout, expectedRevision: inspected.result.revision },
        "empty-layout-reapply"
      )
    );
    expect(reapplied.result).toMatchObject({
      changed: false,
      state: { workspace: { layout: null } },
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("does not commit or persist when applying the current layout", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;
    const inspected = await send(request("app.inspect", {}, "inspect-current"));

    const response = await send(
      request(
        "workspace.applyLayout",
        { expectedRevision: 0, layout: inspected.result.workspace.layout },
        "apply-current"
      )
    );

    expect(response.result).toMatchObject({
      revision: 0,
      changed: false,
      state: { workspace: { layout: inspected.result.workspace.layout } },
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });
});

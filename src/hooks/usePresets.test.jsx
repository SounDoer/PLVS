/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { WorkspaceProvider, useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { presetsStore, workspaceStore } from "../persistence/index.js";

const mocks = vi.hoisted(() => ({
  applyWindowBounds: vi.fn(),
  currentWindowBounds: vi.fn(),
  resolveWindowBounds: vi.fn(async (bounds) => bounds),
  isTauri: vi.fn(() => false),
  onWindowBoundsChanged: vi.fn(),
  unlistenWindowBounds: vi.fn(),
  windowBoundsHandler: null,
  isDecorated: vi.fn(),
  setDecorations: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isDecorated: mocks.isDecorated,
    setDecorations: mocks.setDecorations,
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

vi.mock("../ipc/commands.js", () => ({
  applyWindowBounds: mocks.applyWindowBounds,
  currentWindowBounds: mocks.currentWindowBounds,
  resolveWindowBounds: mocks.resolveWindowBounds,
}));

vi.mock("../ipc/env.js", () => ({
  isTauri: mocks.isTauri,
}));

vi.mock("../ipc/events.js", () => ({
  onWindowBoundsChanged: mocks.onWindowBoundsChanged,
  onWindowDisplaysChanged: async () => () => {},
}));

import { useState } from "react";
import { usePresets } from "./usePresets.js";
import { planPresetApplyResources } from "../agentControl/presetScene.js";
import { useViewSettings } from "./useViewSettings.js";
import { useWindowPinnedSetting } from "./useWindowPinnedSetting.js";
import { invoke } from "@tauri-apps/api/core";
import {
  BlockingEditorsProvider,
  useBlockingEditor,
  useBlockingEditors,
} from "./BlockingEditorsContext.jsx";
import { LoudnessProfileProvider, useLoudnessProfile } from "./LoudnessProfileContext.jsx";
import { settingsStore } from "../persistence/index.js";
import { LOUDNESS_PROFILE_OFF, profileSelectionId } from "../lib/loudnessProfileCatalog.js";

const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [
    { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
    { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    { metricId: "truePeak", op: ">", value: -1, severity: "fail" },
  ],
};

/// An installation that has run before. Without a stored workspace the hook treats the mount as a
/// first run and saves the "Default" preset, which the tests below do not want in their lists.
function storeExistingWorkspace() {
  workspaceStore.patch({
    tree: DEFAULT_WORKSPACE_STATE.tree,
    panelsById: DEFAULT_WORKSPACE_STATE.panelsById,
    panelOrder: DEFAULT_WORKSPACE_STATE.panelOrder,
  });
}

function wrapper({ children }) {
  return (
    <WorkspaceProvider>
      <LoudnessProfileProvider>{children}</LoudnessProfileProvider>
    </WorkspaceProvider>
  );
}

function renderPresetHook(presetOptions = {}) {
  return renderHook(
    () => ({
      presets: usePresets(presetOptions),
      workspace: useWorkspaceStore(),
    }),
    { wrapper }
  );
}

/// Presets and the profile wired together the way App does, so a round-trip has to survive the
/// real capture -> persist -> apply path.
function renderPresetsWithProfile() {
  return renderHook(
    () => {
      const profile = useLoudnessProfile();
      return {
        profile,
        presets: usePresets({
          snapshotLoudnessProfile: profile.snapshotForPreset,
          applyLoudnessProfileSnapshot: profile.applyPresetSnapshot,
        }),
      };
    },
    { wrapper }
  );
}

/** @returns {import("../workspace/types.js").LeafNode} */
function leaf(tabs, activeTab = tabs[0]) {
  return { type: "leaf", tabs: [...tabs], activeTab };
}

describe("usePresets", () => {
  beforeEach(() => {
    localStorage.clear();
    storeExistingWorkspace();
    vi.spyOn(Date, "now").mockReturnValue(123);
    mocks.applyWindowBounds.mockReset().mockResolvedValue(undefined);
    mocks.currentWindowBounds.mockReset().mockResolvedValue({
      x: 10,
      y: 20,
      width: 800,
      height: 600,
      isMaximized: false,
    });
    mocks.isTauri.mockReset().mockReturnValue(false);
    mocks.isDecorated.mockReset().mockResolvedValue(true);
    mocks.setDecorations.mockReset().mockResolvedValue(undefined);
    mocks.unlistenWindowBounds.mockReset();
    mocks.windowBoundsHandler = null;
    mocks.onWindowBoundsChanged.mockReset().mockImplementation(async (handler) => {
      mocks.windowBoundsHandler = handler;
      return mocks.unlistenWindowBounds;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("starts with an empty list", () => {
    const { result } = renderPresetHook();
    expect(result.current.presets.list).toEqual([]);
    expect(result.current.presets.activeId).toBeNull();
  });

  it("saves a cloned snapshot and live window bounds in Tauri", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderPresetHook({
      windowPinned: true,
      focusView: { autoHideControls: true, compactPanels: false },
    });
    await act(async () => {
      await result.current.presets.save("Mixing");
    });

    const saved = presetsStore.read().list[0];
    expect(saved).toMatchObject({
      id: expect.stringMatching(/^preset-[0-9a-f-]{36}$/),
      name: "Mixing",
      windowBounds: { x: 10, y: 20, width: 800, height: 600, isMaximized: false },
      windowPinned: true,
      focusView: { autoHideControls: true, compactPanels: false },
    });
    expect(saved.tree).toEqual(DEFAULT_WORKSPACE_STATE.tree);
    expect(saved.tree).not.toBe(DEFAULT_WORKSPACE_STATE.tree);
    expect(saved.panelsById).toEqual(DEFAULT_WORKSPACE_STATE.panelsById);
    expect(saved.panelsById).not.toBe(DEFAULT_WORKSPACE_STATE.panelsById);
    expect(saved.panelOrder).toEqual(DEFAULT_WORKSPACE_STATE.panelOrder);
    expect(saved.panelOrder).not.toBe(DEFAULT_WORKSPACE_STATE.panelOrder);
    expect(saved.pinnedPanelsById).toEqual({});
    expect(presetsStore.read().activeId).toBe(saved.id);
  });

  it("assigns distinct IDs when two snapshots are saved at the same time", async () => {
    const { result } = renderPresetHook();
    await act(async () => {
      await Promise.all([result.current.presets.save("One"), result.current.presets.save("Two")]);
    });
    const saved = presetsStore.read().list;
    expect(saved.map(({ name }) => name)).toEqual(["One", "Two"]);
    expect(new Set(saved.map(({ id }) => id)).size).toBe(2);
  });

  it("preserves Workspace and Dock layouts if an editor opens during the native apply", async () => {
    let editorOpen = false;
    let completeDock = () => {};
    const applyDockPreset = vi.fn(
      () =>
        new Promise((resolve) => {
          completeDock = () => resolve(false);
        })
    );
    const commitDockLayout = vi.fn();
    const onApplyError = vi.fn();
    const { result } = renderPresetHook({
      applyDockPreset,
      commitDockLayout,
      onApplyError,
      assertSceneOperationAllowed: () => {
        if (editorOpen) throw new Error("Open editor");
      },
    });
    let id;
    await act(async () => {
      id = (await result.current.presets.save("Original")).id;
    });
    const before = result.current.workspace.state;
    await act(async () => {
      const snapshot = presetsStore.read().list[0];
      const attempt = result.current.presets.applySnapshot(id, {
        presetOverride: { ...snapshot, dock: { enabled: true, edge: "bottom" } },
      });
      expect(applyDockPreset).toHaveBeenCalledOnce();
      editorOpen = true;
      completeDock();
      await expect(attempt).rejects.toMatchObject({ stage: "scene", message: "Open editor" });
    });
    expect(commitDockLayout).not.toHaveBeenCalled();
    expect(result.current.workspace.state).toBe(before);
  });

  it.each(["save", "update"])(
    "rechecks blocking editors immediately before %s writes a snapshot",
    async (action) => {
      mocks.isTauri.mockReturnValue(true);
      let editorOpen = false;
      const assertSceneOperationAllowed = () => {
        if (editorOpen) throw new Error("Open editor");
      };
      const { result } = renderPresetHook({ assertSceneOperationAllowed });
      let original;
      await act(async () => {
        original = await result.current.presets.save("Original");
      });
      const before = presetsStore.read();
      let finishSnapshot = () => {};
      mocks.currentWindowBounds.mockReturnValueOnce(
        new Promise((resolve) => {
          finishSnapshot = () => resolve({ x: 100, y: 200, width: 800, height: 600 });
        })
      );
      await act(async () => {
        const operation =
          action === "save"
            ? result.current.presets.save("Another")
            : result.current.presets.update(original.id);
        editorOpen = true;
        finishSnapshot();
        await expect(operation).rejects.toThrow("Open editor");
      });
      expect(presetsStore.read()).toEqual(before);
    }
  );

  it("refuses to overwrite a Library save received while fetching bounds", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderPresetHook();
    await act(async () => {
      await result.current.presets.save("Original");
    });
    const base = result.current.presets.list[0];
    const newer = { ...base, surfaceOpacity: 55 };
    let finish;
    mocks.currentWindowBounds.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await act(async () => {
      const update = result.current.presets.update(base.id);
      presetsStore.patch({ list: [newer] });
      finish(base.windowBounds);
      await expect(update).rejects.toMatchObject({ reason: "presetChanged" });
    });
    expect(presetsStore.read().list).toEqual([newer]);
  });

  it("preserves an independent move even if the in-flight bounds event arrives later", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderPresetHook();
    await act(async () => {
      await result.current.presets.save("Original");
    });
    const base = result.current.presets.list[0];
    const moved = { ...base.windowBounds, x: 522 };
    const saved = { ...base, windowBounds: { ...base.windowBounds, x: 317 } };
    let finish;
    mocks.applyWindowBounds.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await act(async () => {
      presetsStore.patch({ list: [saved] });
    });
    await act(async () => {
      void result.current.presets.apply(base.id);
    });
    expect(mocks.applyWindowBounds).toHaveBeenCalledWith(saved.windowBounds);
    await act(async () => {
      mocks.windowBoundsHandler(moved);
      mocks.windowBoundsHandler(saved.windowBounds);
      finish();
    });
    expect(mocks.applyWindowBounds).toHaveBeenLastCalledWith(moved);
    expect(presetsStore.read().appliedPreset.windowBounds).toEqual(base.windowBounds);
  });

  it("refuses capture or commit across a requested native window transition", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderPresetHook();
    await act(async () => {
      await result.current.presets.save("Original");
    });
    const base = result.current.presets.list[0];
    const snapshot = await result.current.presets.captureSnapshot();
    let read, finish;
    mocks.currentWindowBounds.mockReturnValueOnce(
      new Promise((resolve) => {
        read = resolve;
      })
    );
    const pending = result.current.presets.save("Pending");
    mocks.applyWindowBounds.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const next = { ...base, windowBounds: { ...base.windowBounds, x: 200 } };
    await act(async () => {
      presetsStore.patch({ list: [next] });
    });
    await act(async () => {
      void result.current.presets.apply(base.id);
    });
    expect(mocks.applyWindowBounds).toHaveBeenCalledWith(next.windowBounds);
    await expect(result.current.presets.update(base.id)).rejects.toMatchObject({
      reason: "alreadyApplying",
    });
    await expect(result.current.presets.save("Mixed")).rejects.toMatchObject({
      reason: "alreadyApplying",
    });
    await act(async () => {
      finish();
    });
    read(base.windowBounds);
    await expect(pending).rejects.toMatchObject({ reason: "alreadyApplying" });
    expect(() => result.current.presets.saveSnapshot("Stale", snapshot)).toThrow();
    expect(() => result.current.presets.updateSnapshot(base.id, snapshot)).toThrow();
    expect(presetsStore.read().list).toEqual([next]);
    await act(async () => {
      await result.current.presets.save("After");
    });
    expect(result.current.presets.list).toHaveLength(2);
  });

  it("restores native chrome and geometry after a superseded bounds write", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderPresetHook();
    await act(async () => {
      await result.current.presets.save("Original");
    });
    const base = result.current.presets.list[0];
    let finish;
    mocks.applyWindowBounds.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    mocks.isDecorated.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const next = {
      ...base,
      windowBounds: { ...base.windowBounds, x: 200 },
      focusView: { ...base.focusView, borderless: true },
    };
    await act(async () => {
      presetsStore.patch({ list: [next] });
    });
    await act(async () => {
      void result.current.presets.apply(base.id);
    });
    expect(mocks.applyWindowBounds).toHaveBeenCalledWith(next.windowBounds);
    await act(async () => {
      presetsStore.patch({ list: [] });
      finish();
    });
    expect(mocks.applyWindowBounds).toHaveBeenLastCalledWith(base.windowBounds);
    expect(mocks.setDecorations).toHaveBeenLastCalledWith(true);
    expect(result.current.presets.activeId).toBeNull();
  });

  it.each([
    { surfaceOpacity: 40 },
    { panelOrder: ["second", "first"] },
    { panelSizesById: { first: 220 } },
  ])("keeps local Dock edits during a requested Dock transition %j", async (edit) => {
    let finish;
    const commitDockLayout = vi.fn();
    const applyDockPreset = vi.fn().mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { result, rerender } = renderHook(
      (dock) => usePresets({ dock, applyDockPreset, commitDockLayout }),
      { wrapper, initialProps: { enabled: false, edge: "bottom" } }
    );
    await act(async () => {
      await result.current.save("Original");
    });
    const base = result.current.list[0];
    await act(async () => {
      presetsStore.patch({ list: [{ ...base, dock: { ...base.dock, enabled: true } }] });
    });
    await act(async () => {
      void result.current.apply(base.id);
    });
    rerender({ ...base.dock, enabled: true, ...edit });
    await act(async () => {
      finish();
    });
    expect(commitDockLayout).not.toHaveBeenCalled();
    expect(applyDockPreset.mock.calls.map(([target]) => target.enabled)).toEqual([true, false]);
  });

  it("refuses a second preset application before changing the workspace", async () => {
    let finishFirst = () => {};
    const applyDockPreset = vi
      .fn()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = () => resolve(undefined);
        })
      )
      .mockResolvedValue(undefined);
    const makePreset = (id, panel) => ({
      id,
      name: id,
      tree: leaf([panel]),
      panelsById: { [panel]: { id: panel, moduleId: panel } },
      panelOrder: [panel],
    });
    presetsStore.patch({ list: [makePreset("one", "spectrum"), makePreset("two", "levelMeter")] });
    const onApplyError = vi.fn();
    const { result } = renderPresetHook({ applyDockPreset, onApplyError });
    const previousTree = result.current.workspace.state.tree;
    let first;
    await act(async () => {
      first = result.current.presets.apply("one");
    });
    expect(() => result.current.presets.activateSnapshot("two")).toThrow("already being applied");
    await act(async () => {
      await expect(result.current.presets.apply("two")).resolves.toBe(false);
    });
    expect(onApplyError).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "alreadyApplying" })
    );
    expect(result.current.workspace.state.tree).toEqual(previousTree);
    await act(async () => {
      finishFirst();
      await first;
    });
    expect(presetsStore.read().activeId).toBe("one");
    await act(async () => {
      await expect(result.current.presets.apply("two")).resolves.toBe(true);
    });
    expect(result.current.workspace.state.tree).toEqual(leaf(["levelMeter"]));
    expect(presetsStore.read().activeId).toBe("two");
  });

  it.each([false, true])(
    "restores presentation with Dock enabled=%s without overwriting inactive Dock",
    async (enabled) => {
      const storedPresentation = {
        workspace: { hidePanelHeaders: true, hideAxesAndLabels: true },
        dock: { hideAxesAndLabels: true },
      };
      presetsStore.patch({
        list: [
          {
            id: "presentation",
            name: "Presentation",
            ...DEFAULT_WORKSPACE_STATE,
            panelPresentation: storedPresentation,
            dock: { enabled },
          },
        ],
      });
      const setPanelPresentation = vi.fn();
      const { result } = renderPresetHook({
        panelPresentation: {
          workspace: { hidePanelHeaders: false, hideAxesAndLabels: false },
          dock: { hideAxesAndLabels: false },
        },
        setPanelPresentation,
      });
      await act(async () => {
        await result.current.presets.apply("presentation");
      });
      expect(setPanelPresentation).toHaveBeenCalledWith({
        workspace: storedPresentation.workspace,
        dock: { hideAxesAndLabels: enabled },
      });
    }
  );

  it("leaves presentation alone for a preset that captured neither it nor Focus View", async () => {
    presetsStore.patch({
      list: [
        { id: "legacy", name: "Legacy", ...DEFAULT_WORKSPACE_STATE, dock: { enabled: false } },
      ],
    });
    const setPanelPresentation = vi.fn();
    const { result } = renderPresetHook({
      panelPresentation: {
        workspace: { hidePanelHeaders: true, hideAxesAndLabels: true },
        dock: { hideAxesAndLabels: false },
      },
      setPanelPresentation,
    });
    await act(async () => {
      await result.current.presets.apply("legacy");
    });
    expect(setPanelPresentation).not.toHaveBeenCalled();
  });

  it("saves pinned panel sizes in snapshots", async () => {
    const { result } = renderPresetHook();
    act(() => {
      result.current.workspace.setPanelPinned("spectrum", { width: 640, height: 260 });
    });

    await act(async () => {
      await result.current.presets.save("Pinned");
    });

    expect(presetsStore.read().list[0].pinnedPanelsById).toEqual({
      spectrum: { width: 640, height: 260 },
    });
  });

  it("saves and restores the shared frequency viewport", async () => {
    const { result } = renderPresetHook();
    act(() => {
      result.current.workspace.setAxisViewport("frequency", { min: 200, max: 5000 });
    });

    expect(result.current.workspace.state.axisViewports.frequency).toEqual({
      min: 200,
      max: 5000,
    });
    await act(async () => {
      await result.current.presets.save("Zoomed");
    });
    expect(presetsStore.read().list[0].axisViewports.frequency).toEqual({ min: 200, max: 5000 });

    act(() => {
      result.current.workspace.setAxisViewport("frequency", { min: 20, max: 20000 });
    });
    await act(async () => {
      await result.current.presets.apply(presetsStore.read().list[0].id);
    });

    expect(result.current.workspace.state.axisViewports.frequency).toEqual({
      min: 200,
      max: 5000,
    });
  });

  it("omits windowBounds outside Tauri", async () => {
    const { result } = renderPresetHook({ windowPinned: false });
    await act(async () => {
      await result.current.presets.save("Browser");
    });
    expect(presetsStore.read().list[0]).not.toHaveProperty("windowBounds");
    expect(mocks.currentWindowBounds).not.toHaveBeenCalled();
    expect(presetsStore.read().list[0].windowPinned).toBe(false);
  });

  it("applies view, window bounds, and pin state, then marks active", async () => {
    mocks.isTauri.mockReturnValue(true);
    const setWindowPinned = vi.fn();
    const setFocusView = vi.fn();
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
          pinnedPanelsById: { spectrum: { width: 640, height: 260 } },
          windowBounds: { x: 1, y: 2, width: 300, height: 200, isMaximized: false },
          windowPinned: true,
          focusView: { autoHideControls: true, compactPanels: true },
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook({
      windowPinned: false,
      setWindowPinned,
      setFocusView,
    });
    await act(async () => {
      await result.current.presets.apply("p1");
    });
    expect(result.current.workspace.state.tree).toEqual(leaf(["spectrum"]));
    expect(result.current.workspace.state.pinnedPanelsById).toEqual({
      spectrum: { width: 640, height: 260 },
    });
    expect(mocks.applyWindowBounds).toHaveBeenCalledWith({
      x: 1,
      y: 2,
      width: 300,
      height: 200,
      isMaximized: false,
    });
    expect(setWindowPinned).toHaveBeenCalledWith(true);
    expect(setFocusView).toHaveBeenCalledWith({
      autoHideControls: true,
      compactPanels: true,
      borderless: false,
    });
    expect(presetsStore.read().activeId).toBe("p1");
  });

  it("strips chrome before applying window bounds", async () => {
    // windowBounds pairs an outer position with an inner size. Land the bounds
    // while the window still wears the old chrome and the later decoration flip
    // hands the title bar area back to the client, growing the window past the
    // preset's — the drift this ordering exists to prevent.
    mocks.isTauri.mockReturnValue(true);
    const order = [];
    mocks.setDecorations.mockImplementation(async (enabled) => {
      order.push(`decorations:${enabled}`);
    });
    mocks.applyWindowBounds.mockImplementation(async () => {
      order.push("bounds");
    });
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Borderless",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
          pinnedPanelsById: {},
          windowBounds: { x: 1, y: 2, width: 300, height: 200, isMaximized: false },
          focusView: { autoHideControls: false, compactPanels: false, borderless: true },
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook({ setFocusView: vi.fn() });
    await act(async () => {
      await result.current.presets.apply("p1");
    });

    expect(order).toEqual(["decorations:false", "bounds"]);
  });

  it("does not reapply normal bounds after Dock exit restored the preset bounds", async () => {
    mocks.isTauri.mockReturnValue(true);
    const applyDockPreset = vi.fn(async () => true);
    const windowBounds = { x: 1, y: 2, width: 300, height: 200, isMaximized: false };
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
          windowBounds,
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook({ applyDockPreset });

    await act(async () => {
      await result.current.presets.apply("p1");
    });

    expect(applyDockPreset).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
      expect.objectContaining({ bounds: windowBounds })
    );
    expect(mocks.applyWindowBounds).not.toHaveBeenCalled();
    expect(presetsStore.read().activeId).toBe("p1");
  });

  it("derives the modified state from the bounds Rust persists, clean again once they match", async () => {
    mocks.isTauri.mockReturnValue(true);
    const saved = { x: 10, y: 20, width: 800, height: 600, isMaximized: false };
    const { result } = renderPresetHook();
    await act(async () => {
      await result.current.presets.save("Bounds");
    });
    expect(result.current.presets.dirty).toBe(false);

    act(() => mocks.windowBoundsHandler({ ...saved, x: 11 }));
    expect(result.current.presets.dirty).toBe(true);

    // A minimise and restore, or a move and back, ends on the same bounds.
    act(() => mocks.windowBoundsHandler(saved));
    expect(result.current.presets.dirty).toBe(false);
  });

  it("is clean right after applying a preset whose bounds Rust then reports back", async () => {
    mocks.isTauri.mockReturnValue(true);
    const windowBounds = { x: 1, y: 2, width: 300, height: 200, isMaximized: false };
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
          windowBounds,
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook();
    await act(async () => {});

    await act(async () => {
      await result.current.presets.apply("p1");
    });
    act(() => mocks.windowBoundsHandler(windowBounds));

    expect(result.current.presets).toMatchObject({ activeId: "p1", dirty: false });
    expect(presetsStore.read()).not.toHaveProperty("dirty");
  });

  it("compares the restored bounds without rewriting the preset after a display change", async () => {
    mocks.isTauri.mockReturnValue(true);
    const saved = { x: 10, y: 20, width: 800, height: 600, isMaximized: false };
    const restored = { ...saved, x: 400, y: 300 };
    const { result } = renderPresetHook();
    await act(async () => result.current.presets.save("Cross Display"));
    mocks.resolveWindowBounds.mockResolvedValueOnce(restored);
    await act(async () => mocks.windowBoundsHandler(restored));
    expect(result.current.presets.dirty).toBe(false);
    expect(presetsStore.read().list[0].windowBounds).toEqual(saved);
  });

  it("does not change Focus View when applying an older preset", async () => {
    const setFocusView = vi.fn();
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook({ setFocusView });
    await act(async () => {
      await result.current.presets.apply("p1");
    });
    expect(setFocusView).not.toHaveBeenCalled();
    expect(presetsStore.read().activeId).toBe("p1");
  });

  it("restores native decorations when the requested window bounds fail", async () => {
    mocks.isTauri.mockReturnValue(true);
    let decorated = true;
    mocks.isDecorated.mockImplementation(async () => decorated);
    mocks.setDecorations.mockImplementation(async (enabled) => {
      decorated = enabled;
    });
    mocks.applyWindowBounds.mockRejectedValue("window placement unavailable");
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
          focusView: { borderless: true },
          windowBounds: { x: 1, y: 2, width: 300, height: 200, isMaximized: false },
        },
      ],
      activeId: null,
    });
    const setFocusView = vi.fn();
    const onApplyError = vi.fn();
    const { result } = renderPresetHook({
      focusView: { autoHideControls: false, compactPanels: false, borderless: false },
      setFocusView,
      onApplyError,
    });
    await act(async () => {
      await result.current.presets.apply("p1");
    });
    expect(mocks.setDecorations.mock.calls).toEqual([[false], [true]]);
    expect(decorated).toBe(true);
    expect(setFocusView).not.toHaveBeenCalled();
    expect(presetsStore.read().activeId).toBeNull();
    expect(onApplyError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "window placement unavailable", stage: "window" })
    );
  });

  it("preserves the workspace and publishes the cleared selection after a native failure", async () => {
    const windowError = new Error("window unavailable");
    mocks.isTauri.mockReturnValue(true);
    mocks.applyWindowBounds.mockRejectedValue(windowError);
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          ...DEFAULT_WORKSPACE_STATE,
          tree: leaf(["spectrum"]),
          windowBounds: { x: 1, y: 2, width: 300, height: 200, isMaximized: false },
        },
      ],
      activeId: "p1",
    });
    const { result } = renderPresetHook();
    const previousTree = result.current.workspace.state.tree;
    let outcome;
    await act(async () => {
      outcome = result.current.presets
        .applySnapshot("p1", { awaitFailureCommit: true })
        .catch((error) => ({
          error,
          activeId: result.current.presets.activeId,
          tree: result.current.workspace.state.tree,
        }));
    });

    expect(await outcome).toEqual({
      error: windowError,
      activeId: null,
      tree: previousTree,
    });
  });

  it("updates an existing preset while preserving id and name", async () => {
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["levelMeter"]),
          panelsById: {
            levelMeter: { id: "levelMeter", moduleId: "levelMeter", customTitle: "Main Meter" },
          },
          panelOrder: ["levelMeter"],
          panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook();
    act(() => result.current.workspace.setTree(leaf(["loudness"])));
    await act(async () => {
      await result.current.presets.update("p1");
    });
    expect(presetsStore.read().list[0]).toMatchObject({
      id: "p1",
      name: "Preset",
      tree: leaf(["loudness"]),
      focusView: { autoHideControls: false, compactPanels: false },
    });
    expect(presetsStore.read().activeId).toBe("p1");
  });

  it("round-trips Stereo Map panel controls through save and apply", async () => {
    // Stereo Map's own panel module and Add Panel registration land in a later task; this exercises
    // the control-normalization/persistence layer this task owns by carrying stereoMap* keys on an
    // already-registered panel's controls object, the same flat, module-agnostic shape every panel
    // instance's controls already use.
    const { result } = renderPresetHook();
    const panelId = result.current.workspace.state.panelOrder.find(
      (id) => result.current.workspace.state.panelsById[id].moduleId === "spectrum"
    );
    const stereoMapControls = {
      stereoMapMode: "msRatioDb",
      stereoMapPair: { x: 0, y: 1 },
      stereoMapMaxHold: "hold",
      stereoMapSpeedPercent: 60,
      stereoMapOctaveSmoothing: "1/6",
      stereoMapXMinFreq: 100,
      stereoMapXMaxFreq: 8000,
      stereoMapMonoLossYMinDb: -40,
      stereoMapMsRatioYMinDb: -30,
      stereoMapMsRatioYMaxDb: 30,
    };
    act(() => {
      result.current.workspace.setPanelControlsForPanel(panelId, stereoMapControls);
    });

    await act(async () => {
      await result.current.presets.save("StereoMap");
    });
    const saved = presetsStore.read().list[0];
    expect(saved.panelControlsById[panelId]).toMatchObject(stereoMapControls);

    act(() =>
      result.current.workspace.setPanelControlsForPanel(panelId, { stereoMapMode: "position" })
    );
    await act(async () => {
      await result.current.presets.apply(saved.id);
    });
    expect(result.current.workspace.state.panelControlsById[panelId]).toMatchObject(
      stereoMapControls
    );
  });

  it("filters out presets referencing unknown module ids", () => {
    presetsStore.patch({
      list: [
        {
          id: "p-valid",
          name: "Valid",
          tree: leaf(["spectrum"]),
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
        },
        {
          id: "p-legacy",
          name: "Legacy",
          tree: leaf(["loudnessStats"]),
          panelsById: { loudnessStats: { id: "loudnessStats", moduleId: "loudnessStats" } },
          panelOrder: ["loudnessStats"],
        },
      ],
      activeId: "p-legacy",
    });
    const { result } = renderPresetHook();
    expect(result.current.presets.list).toHaveLength(1);
    expect(result.current.presets.list[0].id).toBe("p-valid");
    // activeId pointed at the dropped legacy preset: it must not dangle.
    expect(result.current.presets.activeId).toBeNull();
  });

  it("captures and restores surfaceOpacity in presets", async () => {
    const setSurfaceOpacity = vi.fn();
    const { result } = renderPresetHook({ surfaceOpacity: 75, setSurfaceOpacity });
    await act(async () => {
      await result.current.presets.save("WithOpacity");
    });
    const saved = presetsStore.read().list[0];
    expect(saved.surfaceOpacity).toBe(75);

    // Apply restores it
    await act(async () => {
      await result.current.presets.apply(saved.id);
    });
    expect(setSurfaceOpacity).toHaveBeenCalledWith(75);
  });

  it("applies the native zero-opacity policy before preset window transitions", async () => {
    const order = [];
    const applySurfaceOpacity = vi.fn(async (opacity) => {
      order.push(`opacity:${opacity}`);
      return true;
    });
    const applyDockPreset = vi.fn(async () => {
      order.push("dock");
      return false;
    });
    const { result } = renderPresetHook({
      surfaceOpacity: 70,
      applySurfaceOpacity,
      applyDockPreset,
    });
    await act(async () => {
      await result.current.presets.save("Transparent");
    });
    const saved = presetsStore.read().list[0];
    presetsStore.patch({
      list: [{ ...saved, surfaceOpacity: 0 }],
      activeId: null,
      dirty: false,
    });

    await act(async () => {
      await result.current.presets.apply(saved.id);
    });

    expect(order.slice(0, 2)).toEqual(["opacity:0", "dock"]);
  });

  it("does not call setSurfaceOpacity when applying an older preset without it", async () => {
    const setSurfaceOpacity = vi.fn();
    presetsStore.patch({
      list: [
        {
          id: "p-old",
          name: "Old",
          tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: {},
        },
      ],
      activeId: null,
    });
    const { result } = renderPresetHook({ setSurfaceOpacity });
    await act(async () => {
      await result.current.presets.apply("p-old");
    });
    expect(setSurfaceOpacity).not.toHaveBeenCalled();
  });

  it("captures and restores glassEnabled in presets", async () => {
    const setGlassEnabled = vi.fn();
    const { result } = renderPresetHook({ glassEnabled: true, setGlassEnabled });
    await act(async () => {
      await result.current.presets.save("WithGlass");
    });
    const saved = presetsStore.read().list[0];
    expect(saved.glassEnabled).toBe(true);

    await act(async () => {
      await result.current.presets.apply(saved.id);
    });
    expect(setGlassEnabled).toHaveBeenCalledWith(true);
  });

  it("does not call setGlassEnabled when applying an older preset without glassEnabled", async () => {
    const setGlassEnabled = vi.fn();
    presetsStore.patch({
      list: [
        {
          id: "p-old-glass",
          name: "OldGlass",
          tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
        },
      ],
      activeId: null,
      dirty: false,
    });
    const { result } = renderPresetHook({ setGlassEnabled });
    await act(async () => {
      await result.current.presets.apply("p-old-glass");
    });
    expect(setGlassEnabled).not.toHaveBeenCalled();
  });

  it("renames and removes presets", () => {
    presetsStore.patch({
      list: [
        {
          id: "p1",
          name: "Preset",
          tree: leaf(["levelMeter"]),
          panelsById: { levelMeter: { id: "levelMeter", moduleId: "levelMeter" } },
          panelOrder: ["levelMeter"],
        },
      ],
      activeId: "p1",
    });
    const { result } = renderPresetHook();
    act(() => result.current.presets.rename("p1", "Renamed"));
    expect(presetsStore.read().list[0].name).toBe("Renamed");
    act(() => result.current.presets.remove("p1"));
    expect(presetsStore.read()).toEqual({
      list: [],
      activeId: null,
      appliedPreset: null,
      appliedPresetSource: null,
      version: 1,
    });
  });

  describe("dock in presets", () => {
    it("captureSnapshot includes the dock field", async () => {
      const dock = {
        enabled: true,
        edge: "top",
        monitor: "\\\\.\\DISPLAY2",
        reserveSpace: true,
        height: 96,
        panelsById: {
          levelMeter: { id: "levelMeter", moduleId: "levelMeter" },
          spectrum: { id: "spectrum", moduleId: "spectrum" },
        },
        panelOrder: ["levelMeter", "spectrum"],
        panelSizesById: { levelMeter: 210, spectrum: 420 },
        controlsByPanelId: { spectrum: { channel: { type: "single", channel: 0 } } },
      };
      const { result } = renderPresetHook({ dock });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Docked");
      });
      expect(preset.dock).toEqual({
        ...dock,
        aboveFullScreen: true,
        surfaceOpacity: 100,
      });
    });

    it("captures the Dock's surface opacity with the strip", async () => {
      const dock = { enabled: true, edge: "bottom", monitor: null, height: 96, surfaceOpacity: 40 };
      const { result } = renderPresetHook({ dock });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Faded Dock");
      });
      expect(preset.dock.surfaceOpacity).toBe(40);
    });

    it("restores Dock surface opacity only from a docked preset", async () => {
      const setDockSurfaceOpacity = vi.fn();
      const docked = {
        enabled: true,
        edge: "bottom",
        monitor: null,
        height: 96,
        surfaceOpacity: 40,
      };
      const { result } = renderPresetHook({ dock: docked, setDockSurfaceOpacity });
      /** @type {any} */
      let dockedPreset;
      /** @type {any} */
      let normalPreset;
      await act(async () => {
        dockedPreset = await result.current.presets.save("Faded Dock");
      });
      await act(async () => {
        await result.current.presets.apply(dockedPreset.id);
      });
      expect(setDockSurfaceOpacity).toHaveBeenLastCalledWith(40);

      // Preset ids come from Date.now, which this suite pins.
      vi.spyOn(Date, "now").mockReturnValue(456);
      const { result: normal } = renderPresetHook({
        dock: { enabled: false, edge: "bottom", surfaceOpacity: 70 },
        setDockSurfaceOpacity,
      });
      await act(async () => {
        normalPreset = await normal.current.presets.save("Normal");
      });
      setDockSurfaceOpacity.mockClear();
      await act(async () => {
        await normal.current.presets.apply(normalPreset.id);
      });
      expect(setDockSurfaceOpacity).not.toHaveBeenCalled();
    });

    it("restores a docked preset without a Dock surface opacity as opaque", async () => {
      const setDockSurfaceOpacity = vi.fn();
      const dock = { enabled: true, edge: "bottom", monitor: null, height: 96 };
      const { result } = renderPresetHook({ dock, setDockSurfaceOpacity });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Older");
      });
      const raw = presetsStore.read();
      presetsStore.patch({
        list: raw.list.map((p) => {
          const { surfaceOpacity: _opacity, ...rest } = p.dock;
          return { ...p, dock: rest };
        }),
      });
      await act(async () => {
        await result.current.presets.apply(preset.id);
      });
      expect(setDockSurfaceOpacity).toHaveBeenLastCalledWith(100);
    });

    it("captures dock.aboveFullScreen", async () => {
      const dock = {
        enabled: true,
        edge: "top",
        monitor: null,
        reserveSpace: true,
        height: 96,
        aboveFullScreen: false,
      };
      const { result } = renderPresetHook({ dock });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Stepping aside");
      });
      expect(preset.dock.aboveFullScreen).toBe(false);
    });

    it("normalizes a stored preset without aboveFullScreen to true", async () => {
      const applyDockPreset = vi.fn(async () => {});
      const dock = { enabled: true, edge: "top", monitor: null, reserveSpace: true, height: 96 };
      const { result } = renderPresetHook({ dock, applyDockPreset });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Older");
      });
      const raw = presetsStore.read();
      presetsStore.patch({
        list: raw.list.map((p) => {
          const { aboveFullScreen: _above, ...rest } = p.dock;
          return { ...p, dock: rest };
        }),
      });
      await act(async () => {
        await result.current.presets.apply(preset.id);
      });
      expect(applyDockPreset).toHaveBeenCalledWith(
        expect.objectContaining({ aboveFullScreen: true }),
        expect.anything()
      );
    });

    it("apply calls applyDockPreset with the preset dock (or a disabled default)", async () => {
      const applyDockPreset = vi.fn(async () => {});
      const { result } = renderPresetHook({ applyDockPreset });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Normal");
      });
      await act(async () => {
        await result.current.presets.apply(preset.id);
      });
      expect(applyDockPreset).toHaveBeenCalledWith(
        {
          enabled: false,
          edge: "bottom",
          monitor: null,
          reserveSpace: false,
          aboveFullScreen: true,
          surfaceOpacity: 100,
          height: 72,
          panelsById: {},
          panelOrder: [],
          panelSizesById: {},
          controlsByPanelId: {},
        },
        expect.objectContaining({ bounds: preset.windowBounds })
      );
    });

    it("rejects an ineligible dock preset before mutating the workspace", async () => {
      const applyDockPreset = vi.fn(async () => {});
      const dockPresetUnavailableReason = vi.fn(() => "fileMode");
      const onApplyError = vi.fn();
      presetsStore.patch({
        list: [
          {
            id: "dock-file-blocked",
            name: "Docked",
            tree: leaf(["spectrum"]),
            panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
            panelOrder: ["spectrum"],
            panelControlsById: {},
            dock: { enabled: true, edge: "top" },
          },
        ],
        activeId: null,
        dirty: false,
      });
      const { result } = renderPresetHook({
        applyDockPreset,
        dockPresetUnavailableReason,
        onApplyError,
      });
      const before = result.current.workspace.state;

      let applied;
      await act(async () => {
        applied = await result.current.presets.apply("dock-file-blocked");
      });

      expect(applied).toBe(false);
      expect(dockPresetUnavailableReason).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true })
      );
      expect(applyDockPreset).not.toHaveBeenCalled();
      expect(result.current.workspace.state).toBe(before);
      // A structured refusal, not a bare Error: the notice reads its message, and Agent Control will
      // read `code` rather than parsing English.
      const [error] = onApplyError.mock.calls[0];
      expect(error.code).toBe("fileModeActive");
      expect(error.operation).toBe("preset.apply");
      expect(error.reason).toBe("fileMode");
      expect(error.message).toBe("Preset needs Dock, which is unavailable in FILE mode.");
    });

    it("applies the rest of a dock preset when no reason refuses it", async () => {
      const applyDockPreset = vi.fn(async () => false);
      const onApplyError = vi.fn();
      presetsStore.patch({
        list: [
          {
            id: "dock-ok",
            name: "Docked",
            tree: leaf(["spectrum"]),
            panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
            panelOrder: ["spectrum"],
            panelControlsById: {},
            dock: { enabled: true, edge: "top" },
          },
        ],
        activeId: null,
        dirty: false,
      });
      // A platform with no dock support reports no reason: the dock is dropped downstream and the
      // rest of the preset still lands.
      const { result } = renderPresetHook({
        applyDockPreset,
        dockPresetUnavailableReason: () => null,
        onApplyError,
      });

      await act(async () => {
        await result.current.presets.apply("dock-ok");
      });

      expect(onApplyError).not.toHaveBeenCalled();
      expect(applyDockPreset).toHaveBeenCalled();
      expect(result.current.workspace.state.tree).toEqual(leaf(["spectrum"]));
    });

    it("presets without a dock field apply as dock-disabled (backward compat)", async () => {
      const applyDockPreset = vi.fn(async () => {});
      const { result } = renderPresetHook({ applyDockPreset });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Legacy");
      });
      // Strip the dock field to simulate a preset saved before dock existed.
      const raw = presetsStore.read();
      presetsStore.patch({
        list: raw.list.map((p) => {
          const { dock: _dock, ...rest } = p;
          return rest;
        }),
      });
      await act(async () => {
        await result.current.presets.apply(preset.id);
      });
      expect(applyDockPreset).toHaveBeenCalledWith(
        {
          enabled: false,
          edge: "bottom",
          monitor: null,
          reserveSpace: false,
          aboveFullScreen: true,
          surfaceOpacity: 100,
          height: undefined,
          panelsById: undefined,
          panelOrder: undefined,
          panelSizesById: undefined,
          controlsByPanelId: undefined,
        },
        expect.objectContaining({ bounds: preset.windowBounds })
      );
    });

    it("returns false and clears activeId when applyDockPreset rejects", async () => {
      const applyDockPreset = vi.fn(async () => {
        throw new Error("dock enter failed");
      });
      const onApplyError = vi.fn();
      presetsStore.patch({
        list: [
          {
            id: "p1",
            name: "Preset",
            tree: leaf(["spectrum"]),
            panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
            panelOrder: ["spectrum"],
            panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
          },
        ],
        activeId: "p1",
        dirty: false,
      });
      const { result } = renderPresetHook({ applyDockPreset, onApplyError });
      let applied;
      await act(async () => {
        applied = await result.current.presets.apply("p1");
      });
      expect(applied).toBe(false);
      expect(presetsStore.read().activeId).toBeNull();
      expect(onApplyError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "dock enter failed" })
      );
    });

    it("captures and applies Dock controls through the dock field", async () => {
      const applyDockPreset = vi.fn(async () => {});
      const dock = {
        enabled: true,
        edge: "top",
        monitor: "\\\\.\\DISPLAY2",
        reserveSpace: true,
        panelsById: { stats: { id: "stats", moduleId: "stats" } },
        panelOrder: ["stats"],
        controlsByPanelId: {
          stats: {
            statsVisibleIds: ["psr", "plr"],
            statsOrder: ["plr", "psr"],
          },
        },
      };
      const { result } = renderPresetHook({ dock, applyDockPreset });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Stats dock");
      });
      expect(preset.dock.controlsByPanelId.stats).toEqual({
        statsVisibleIds: ["psr", "plr"],
        statsOrder: ["plr", "psr"],
      });
      await act(async () => {
        await result.current.presets.apply(preset.id);
      });
      expect(applyDockPreset).toHaveBeenCalledWith(
        expect.objectContaining({
          reserveSpace: true,
          monitor: "\\\\.\\DISPLAY2",
          controlsByPanelId: expect.objectContaining({
            stats: {
              statsVisibleIds: ["psr", "plr"],
              statsOrder: ["plr", "psr"],
            },
          }),
        }),
        expect.objectContaining({ bounds: preset.windowBounds })
      );
    });

    it("applies dock presets without legacy module fields", async () => {
      const applyDockPreset = vi.fn(async () => {});
      const dock = {
        enabled: true,
        monitor: "\\\\.\\DISPLAY2",
        panelsById: { loudness: { id: "loudness", moduleId: "loudness" } },
        panelOrder: ["loudness"],
        controlsByPanelId: { loudness: { metric: "integrated" } },
      };
      const { result } = renderPresetHook({ dock, applyDockPreset });
      /** @type {any} */
      let preset;
      await act(async () => {
        preset = await result.current.presets.save("Dock");
      });
      await act(async () => {
        await result.current.presets.apply(preset.id);
      });
      expect(applyDockPreset).toHaveBeenCalledWith(
        expect.not.objectContaining({
          modules: expect.anything(),
          controlsByModuleId: expect.anything(),
          statsIds: expect.anything(),
        }),
        expect.objectContaining({ bounds: preset.windowBounds })
      );
    });
  });
});

describe("usePresets Loudness Profile snapshot", () => {
  beforeEach(() => {
    localStorage.clear();
    storeExistingWorkspace();
    settingsStore.reset();
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [] } });
  });

  it("restores the profile that was active when the preset was saved", async () => {
    settingsStore.patch({
      loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] },
    });
    const { result } = renderPresetsWithProfile();
    act(() => result.current.profile.select(profileSelectionId(TEST_PROFILE.id)));
    await act(async () => {
      await result.current.presets.save("Test");
    });
    const savedId = presetsStore.read().list[0].id;

    act(() => result.current.profile.selectOff());
    await act(async () => {
      await result.current.presets.apply(savedId);
    });

    expect(result.current.profile.referenceLufs).toBe(-23);
  });

  /// Saves one profile through the editor path, which is the only way into the library.
  function saveProfile(result, name) {
    act(() => result.current.profile.beginCreate());
    act(() => result.current.profile.editDraft((d) => ({ ...d, name })));
    act(() => result.current.profile.saveDraft());
  }

  it("stores the active selection but never the library", async () => {
    const { result } = renderPresetsWithProfile();
    saveProfile(result, "Mine");
    await act(async () => {
      await result.current.presets.save("WithLibrary");
    });

    const saved = presetsStore.read().list[0];
    expect(saved.loudnessProfileActive).toBeTruthy();
    expect(saved).not.toHaveProperty("profiles");
  });

  it("round-trips a user profile", async () => {
    const { result } = renderPresetsWithProfile();
    saveProfile(result, "Mine");
    const { id } = result.current.profile.profiles[0];
    act(() => result.current.profile.beginEdit(id));
    act(() => result.current.profile.editDraft((d) => ({ ...d, referenceLufs: -18 })));
    act(() => result.current.profile.saveDraft());
    await act(async () => {
      await result.current.presets.save("Draft");
    });
    const savedId = presetsStore.read().list[0].id;

    act(() => result.current.profile.selectOff());
    await act(async () => {
      await result.current.presets.apply(savedId);
    });

    expect(result.current.profile.referenceLufs).toBe(-18);
  });

  it("falls back to Off when the preset names a profile that has been deleted", async () => {
    const { result } = renderPresetsWithProfile();
    saveProfile(result, "Temporary");
    await act(async () => {
      await result.current.presets.save("Doomed");
    });
    const savedId = presetsStore.read().list[0].id;

    act(() => result.current.profile.removeProfile(result.current.profile.profiles[0].id));
    await act(async () => {
      await result.current.presets.apply(savedId);
    });

    // Off, and crucially the library is left alone rather than resurrected.
    expect(result.current.profile.active).toBe(LOUDNESS_PROFILE_OFF);
    expect(result.current.profile.profiles).toEqual([]);
  });
});

/// The scene guard. Apply replaces the scene, Save and Update capture it, so all three are refused
/// while a draft-style editor is open -- open, not dirty. Refused here rather than in the popover
/// so the dock, the tray and Agent Control get the same answer.
describe("usePresets under an active blocking editor", () => {
  beforeEach(() => {
    localStorage.clear();
    storeExistingWorkspace();
    // Preset ids are minted from Date.now(), so two saves in the same millisecond would collide
    // and a delete would take both.
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 1));
    mocks.isTauri.mockReset().mockReturnValue(true);
    mocks.applyWindowBounds.mockReset().mockResolvedValue(undefined);
    mocks.currentWindowBounds.mockReset().mockResolvedValue({
      x: 10,
      y: 20,
      width: 800,
      height: 600,
      isMaximized: false,
    });
    mocks.isDecorated.mockReset().mockResolvedValue(true);
    mocks.setDecorations.mockReset().mockResolvedValue(undefined);
    mocks.onWindowBoundsChanged.mockReset().mockImplementation(async () => () => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  function guardWrapper({ children }) {
    return (
      <BlockingEditorsProvider>
        <WorkspaceProvider>
          <LoudnessProfileProvider>{children}</LoudnessProfileProvider>
        </WorkspaceProvider>
      </BlockingEditorsProvider>
    );
  }

  /// The real registry, driven the way an editor drives it. `spies` stands in for every scene
  /// mutation usePresets performs, so "refused before mutation" can be asserted as "none of these
  /// ran" rather than by reading the outcome back.
  function renderGuardedPresets() {
    const spies = {
      setWindowPinned: vi.fn(),
      setFocusView: vi.fn(),
      setSurfaceOpacity: vi.fn(),
      setGlassEnabled: vi.fn(),
      applyDockPreset: vi.fn(async () => false),
      applyLoudnessProfileSnapshot: vi.fn(),
    };
    let setEditorOpen;
    const view = renderHook(
      () => {
        const [open, setOpen] = useState(false);
        setEditorOpen = setOpen;
        useBlockingEditor("feedback", open);
        const { activeBlockingEditors, assertSceneOperationAllowed } = useBlockingEditors();
        return {
          workspace: useWorkspaceStore(),
          presets: usePresets({
            ...spies,
            assertSceneOperationAllowed,
            blockingEditors: activeBlockingEditors,
          }),
        };
      },
      { wrapper: guardWrapper }
    );
    return {
      ...view,
      spies,
      openEditor: () => act(() => setEditorOpen(true)),
      closeEditor: () => act(() => setEditorOpen(false)),
    };
  }

  async function refusal(call) {
    let thrown = null;
    await act(async () => {
      try {
        await call();
      } catch (error) {
        thrown = error;
      }
    });
    return thrown;
  }

  it("refuses apply before touching the workspace, the dock, the window or the profile", async () => {
    const view = renderGuardedPresets();
    await act(async () => {
      await view.result.current.presets.save("Saved");
    });
    const savedId = presetsStore.read().list[0].id;
    // Move the live scene away from the preset so a partial apply would be visible.
    act(() => view.result.current.workspace.setTree(leaf(["loudness"])));
    const before = presetsStore.read();

    view.openEditor();
    const thrown = await refusal(() => view.result.current.presets.apply(savedId));

    expect(thrown?.code).toBe("editorActive");
    expect(thrown?.operation).toBe("preset.apply");
    expect(thrown?.editors).toEqual(["feedback"]);
    expect(view.result.current.workspace.state.tree).toEqual(leaf(["loudness"]));
    expect(view.spies.applyDockPreset).not.toHaveBeenCalled();
    expect(view.spies.setFocusView).not.toHaveBeenCalled();
    expect(view.spies.setWindowPinned).not.toHaveBeenCalled();
    expect(view.spies.setSurfaceOpacity).not.toHaveBeenCalled();
    expect(view.spies.setGlassEnabled).not.toHaveBeenCalled();
    expect(view.spies.applyLoudnessProfileSnapshot).not.toHaveBeenCalled();
    expect(mocks.applyWindowBounds).not.toHaveBeenCalled();
    expect(mocks.setDecorations).not.toHaveBeenCalled();
    expect(presetsStore.read()).toEqual(before);
  });

  it("refuses save and update without writing to the library", async () => {
    const view = renderGuardedPresets();
    await act(async () => {
      await view.result.current.presets.save("Saved");
    });
    const savedId = presetsStore.read().list[0].id;
    const before = presetsStore.read();

    view.openEditor();
    const save = await refusal(() => view.result.current.presets.save("Second"));
    const update = await refusal(() => view.result.current.presets.update(savedId));

    expect(save?.operation).toBe("preset.save");
    expect(update?.operation).toBe("preset.update");
    // Capture is the risk here: what the editor previews is not what a snapshot would record.
    expect(presetsStore.read()).toEqual(before);
  });

  it("refuses even when the editor has no unsaved edits", async () => {
    const view = renderGuardedPresets();
    await act(async () => {
      await view.result.current.presets.save("Saved");
    });
    const savedId = presetsStore.read().list[0].id;

    // No edit was made; the editor is merely open. Dirty is invisible to the user and flips
    // mid-interaction, so the rule keys on open.
    view.openEditor();
    expect(view.result.current.presets.blocked).toBe(true);
    expect((await refusal(() => view.result.current.presets.apply(savedId)))?.code).toBe(
      "editorActive"
    );
  });

  it("requires explicit reapplication after closing the editor", async () => {
    mocks.isTauri.mockReturnValue(false);
    const view = renderGuardedPresets();
    await act(async () => {
      await view.result.current.presets.save("Saved");
    });
    view.openEditor();
    const base = presetsStore.read().list[0];
    for (const surfaceOpacity of [65, 55]) {
      await act(async () => {
        presetsStore.patch({ list: [{ ...base, surfaceOpacity }] });
      });
    }
    expect(view.spies.applyDockPreset).not.toHaveBeenCalled();
    view.closeEditor();
    await act(async () => {});
    expect(view.spies.setSurfaceOpacity).not.toHaveBeenCalled();
    await act(async () => {
      await view.result.current.presets.apply(base.id);
    });
    expect(view.spies.setSurfaceOpacity).toHaveBeenCalledExactlyOnceWith(55);
  });

  it("still allows the library actions that neither read nor replace the scene", async () => {
    const view = renderGuardedPresets();
    await act(async () => {
      await view.result.current.presets.save("First");
    });
    await act(async () => {
      await view.result.current.presets.save("Second");
    });
    const [first, second] = presetsStore.read().list.map((preset) => preset.id);

    view.openEditor();
    act(() => view.result.current.presets.rename(first, "Renamed"));
    act(() => view.result.current.presets.reorder([second, first]));
    act(() => view.result.current.presets.remove(second));

    expect(presetsStore.read().list.map((preset) => preset.name)).toEqual(["Renamed"]);
  });

  it("allows the refused operation again once the editor closes", async () => {
    const view = renderGuardedPresets();
    await act(async () => {
      await view.result.current.presets.save("Saved");
    });
    const savedId = presetsStore.read().list[0].id;
    act(() => view.result.current.workspace.setTree(leaf(["loudness"])));

    view.openEditor();
    expect((await refusal(() => view.result.current.presets.apply(savedId)))?.code).toBe(
      "editorActive"
    );
    view.closeEditor();
    expect(view.result.current.presets.blocked).toBe(false);
    await act(async () => {
      await view.result.current.presets.apply(savedId);
    });

    expect(view.spies.applyDockPreset).toHaveBeenCalled();
    expect(view.result.current.presets.activeId).toBe(savedId);
  });
});

describe("usePresets first-run PLVS Default preset", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockReset().mockResolvedValue({ starterItemsSeeded: 1 });
    mocks.isTauri.mockReset().mockReturnValue(false);
    mocks.onWindowBoundsChanged.mockReset().mockResolvedValue(() => {});
  });

  afterEach(() => {
    delete window.__PLVS_INITIAL_STATE__;
  });

  const names = () => (presetsStore.read().list ?? []).map((preset) => preset.name);

  it("seeds the preset on a first run and records that it did", async () => {
    window.__PLVS_INITIAL_STATE__ = { multiInstancePersistence: {} };
    renderPresetHook();
    await act(async () => {});

    expect(names()).toEqual(["PLVS Default"]);
    // The profile provider and the presets hook settle the same marker; one write covers both.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("persistence_save_global_preferences", {
      values: { starterItemsSeeded: true },
      expectedRevisions: { starterItemsSeeded: 0 },
    });
    expect(window.__PLVS_INITIAL_STATE__.globalPreferences.starterItemsSeeded).toBe(true);
  });

  it("does not bring the preset back in a new workspace once it was seeded", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      globalPreferences: { starterItemsSeeded: true },
      multiInstancePersistence: { globalPreferenceRevisions: { starterItemsSeeded: 1 } },
    };
    renderPresetHook();
    await act(async () => {});

    expect(names()).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("settles an existing installation without seeding it", async () => {
    storeExistingWorkspace();
    window.__PLVS_INITIAL_STATE__ = { multiInstancePersistence: {} };
    renderPresetHook();
    await act(async () => {});

    expect(names()).toEqual([]);
    expect(invoke).toHaveBeenCalledWith("persistence_save_global_preferences", {
      values: { starterItemsSeeded: true },
      expectedRevisions: { starterItemsSeeded: 0 },
    });
  });

  it("treats an existing empty Workspace as already installed", async () => {
    workspaceStore.patch({ tree: null, panelsById: {}, panelOrder: [] });
    window.__PLVS_INITIAL_STATE__ = { multiInstancePersistence: {} };
    const { result } = renderPresetHook();
    await act(async () => {});

    expect(result.current.workspace.state.tree).toBeNull();
    expect(names()).toEqual([]);
  });
});

/// Presets wired to the real view settings, pin and profile, so Apply changes what the modified
/// state reads instead of calling inert setters.
function renderWiredPresets() {
  return renderHook(
    () => {
      const view = useViewSettings();
      const pin = useWindowPinnedSetting();
      const profile = useLoudnessProfile();
      return {
        workspace: useWorkspaceStore(),
        view,
        presets: usePresets({
          ...view,
          ...pin,
          snapshotLoudnessProfile: profile.snapshotForPreset,
          applyLoudnessProfileSnapshot: profile.applyPresetSnapshot,
          normalizeLoudnessProfileActive: profile.normalizePresetSelection,
        }),
      };
    },
    { wrapper }
  );
}

describe("usePresets modified state", () => {
  beforeEach(() => {
    localStorage.clear();
    storeExistingWorkspace();
    vi.spyOn(Date, "now").mockReturnValue(123);
    mocks.isTauri.mockReset().mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("flags a saved update, keeps Modified settings and detaches on deletion", async () => {
    const { result } = renderWiredPresets();
    await act(async () => {
      await result.current.presets.save("Saved");
    });
    const base = presetsStore.read().list[0];
    const publish = async (surfaceOpacity) =>
      act(async () => {
        presetsStore.patch({ list: [{ ...base, surfaceOpacity }] });
      });
    await publish(60);
    expect(result.current.view.surfaceOpacity).toBe(base.surfaceOpacity);
    const oldToken = result.current.presets.conflictToken;
    expect(oldToken).toBeTruthy();
    await act(async () => {
      await result.current.presets.apply(base.id);
    });
    expect(result.current.view.surfaceOpacity).toBe(60);
    expect(result.current.presets.dirty).toBe(false);
    act(() => result.current.view.setSurfaceOpacity(75));
    await publish(50);
    for (const token of [null, oldToken]) {
      await expect(result.current.presets.update(base.id, token)).rejects.toMatchObject({
        reason: "presetChanged",
      });
    }
    expect(presetsStore.read().list[0].surfaceOpacity).toBe(50);
    expect(result.current.view.surfaceOpacity).toBe(75);
    expect(result.current.presets.dirty).toBe(true);
    expect(presetsStore.read().appliedPreset.surfaceOpacity).toBe(60);
    await act(async () => {
      await result.current.presets.apply(base.id);
    });
    expect(result.current.view.surfaceOpacity).toBe(50);
    await act(async () => {
      presetsStore.patch({ list: [] });
    });
    expect(result.current.view.surfaceOpacity).toBe(50);
    expect(result.current.presets.activeId).toBeNull();
    expect(presetsStore.read().appliedPreset).toBeNull();
  });

  it.each(["apply", "associate"])(
    "keeps a missing monitor fallback clean but guards a later Library edit after %s",
    async (operation) => {
      const dock = { enabled: true, edge: "top", monitor: "external", height: 96 };
      const first = renderPresetHook({ dock });
      await act(async () => {
        await first.result.current.presets.save("Desk");
      });
      const saved = first.result.current.presets.list[0];
      const { preset } = planPresetApplyResources(saved, {
        dockSupported: true,
        monitors: [{ id: "laptop" }],
      });
      expect(preset.dock.monitor).toBe("laptop");
      await act(async () => {
        const presets = first.result.current.presets;
        if (operation === "apply")
          await presets.applySnapshot(saved.id, { presetOverride: preset });
        else presets.activateSnapshot(saved.id, preset);
      });
      first.unmount();
      const { result } = renderPresetHook({ dock: { ...dock, monitor: "laptop" } });
      expect(presetsStore.read().list[0].dock.monitor).toBe("external");
      expect(result.current.presets.dirty).toBe(false);
      expect(result.current.presets.conflictToken).toBeNull();

      // A peer can save the exact scene we are seeing. It is still a Library change.
      act(() => presetsStore.patch({ list: [preset] }));
      expect(result.current.presets.conflictToken).toBeTruthy();
      await expect(result.current.presets.update(saved.id)).rejects.toMatchObject({
        reason: "presetChanged",
      });
      await act(async () => {
        result.current.presets.activateSnapshot(saved.id, preset);
      });
      await act(async () => {
        await result.current.presets.update(saved.id);
      });
      expect(result.current.presets.conflictToken).toBeNull();
    }
  );

  it("uses the previous Workspace baseline after a Library change while closed", async () => {
    const first = renderWiredPresets();
    await act(async () => {
      await first.result.current.presets.save("Saved");
    });
    first.unmount();
    const base = presetsStore.read().list[0];
    presetsStore.patch({ list: [{ ...base, surfaceOpacity: 65 }] });
    const second = renderWiredPresets();
    await act(async () => {});
    expect(second.result.current.view.surfaceOpacity).toBe(base.surfaceOpacity);
    const token = second.result.current.presets.conflictToken;
    expect(token).toBeTruthy();
    await act(async () => {
      await second.result.current.presets.update(base.id, token);
    });
    expect(presetsStore.read().list[0].surfaceOpacity).toBe(base.surfaceOpacity);
    expect(second.result.current.presets.conflictToken).toBeNull();
    expect(second.result.current.presets.dirty).toBe(false);
  });

  it("does not commit an outdated scene when a second save arrives during native apply", async () => {
    let unlock;
    const wait = new Promise((resolve) => {
      unlock = resolve;
    });
    const setSurfaceOpacity = vi.fn();
    const applyDockPreset = vi.fn(async () => {
      await wait;
    });
    const { result } = renderPresetHook({ applyDockPreset, setSurfaceOpacity });
    await act(async () => {
      await result.current.presets.save("Saved");
    });
    const base = presetsStore.read().list[0];
    for (const surfaceOpacity of [55, 65]) {
      await act(async () => {
        presetsStore.patch({ list: [{ ...base, surfaceOpacity }] });
      });
      if (surfaceOpacity === 55)
        await act(async () => {
          void result.current.presets.apply(base.id);
        });
    }
    await act(async () => {
      unlock();
    });
    expect(setSurfaceOpacity).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.presets.apply(base.id);
    });
    expect(setSurfaceOpacity).toHaveBeenCalledExactlyOnceWith(65);
  });

  it("is clean right after Save and Update", async () => {
    const { result } = renderWiredPresets();
    await act(async () => {
      await result.current.presets.save("Saved");
    });
    expect(result.current.presets.dirty).toBe(false);

    act(() => result.current.view.setSurfaceOpacity(60));
    expect(result.current.presets.dirty).toBe(true);
    await act(async () => {
      await result.current.presets.update(result.current.presets.activeId);
    });
    expect(result.current.presets.dirty).toBe(false);
  });

  it("returns to clean when a change is undone", async () => {
    const { result } = renderWiredPresets();
    await act(async () => {
      await result.current.presets.save("Saved");
    });
    const [panelId] = result.current.workspace.state.panelOrder;
    const original = result.current.workspace.state.panelControlsById[panelId];

    act(() =>
      result.current.view.setFocusView({ ...result.current.view.focusView, autoHideControls: true })
    );
    expect(result.current.presets.dirty).toBe(true);
    act(() =>
      result.current.view.setFocusView({
        ...result.current.view.focusView,
        autoHideControls: false,
      })
    );
    expect(result.current.presets.dirty).toBe(false);

    act(() => result.current.workspace.setAxisViewport("time", { windowSec: 20, offsetSec: 4 }));
    expect(result.current.presets.dirty).toBe(true);
    act(() => result.current.workspace.resetPanelControlsForPanel(panelId));
    act(() => result.current.workspace.setPanelControlsForPanel(panelId, original));
    act(() =>
      result.current.workspace.setAxisViewport(
        "time",
        presetsStore.read().list[0].axisViewports.time
      )
    );
    expect(result.current.presets.dirty).toBe(false);
  });

  it.each([
    [
      "an older preset that stored only the layout",
      {
        tree: leaf(["spectrum"]),
        panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
        panelOrder: ["spectrum"],
      },
    ],
    [
      "a preset with view settings and a dangling profile",
      {
        ...DEFAULT_WORKSPACE_STATE,
        windowPinned: true,
        focusView: { autoHideControls: true, compactPanels: true, borderless: true },
        panelPresentation: {
          workspace: { hidePanelHeaders: true, hideAxesAndLabels: true },
          dock: { hideAxesAndLabels: true },
        },
        surfaceOpacity: 70,
        glassEnabled: true,
        loudnessProfileActive: profileSelectionId("gone"),
        dock: { enabled: false, edge: "top", height: 140, panelOrder: [], panelsById: {} },
      },
    ],
  ])("is clean right after applying %s", async (_name, stored) => {
    presetsStore.patch({ list: [{ id: "p1", name: "Preset", ...stored }], activeId: null });
    const { result } = renderWiredPresets();
    act(() => result.current.view.setSurfaceOpacity(40));

    await act(async () => {
      await result.current.presets.apply("p1");
    });

    expect(result.current.presets).toMatchObject({ activeId: "p1", dirty: false });
  });
});

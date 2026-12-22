/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { MeterRuntimeProvider } from "../runtime/MeterRuntimeContext.jsx";
import { BlockingEditorsProvider, useBlockingEditor } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";
import { LoudnessProfileProvider } from "../hooks/LoudnessProfileContext.jsx";
import { SettingsProvider } from "../settings/SettingsContext.jsx";
import { SceneGuardProvider } from "../hooks/SceneGuardContext.jsx";
import { WindowChromeProvider } from "../hooks/WindowChromeContext.jsx";
import { PresetsProvider } from "../hooks/PresetsContext.jsx";
import { SourceProvider } from "../runtime/SourceContext.jsx";
import { SourceActionsProvider } from "../runtime/SourceActionsContext.jsx";
import { AppLifecycleProvider } from "../hooks/AppLifecycleContext.jsx";
import { DisplaySnapshotProvider } from "../runtime/DisplaySnapshotContext.jsx";
import { AnalysisSessionProvider } from "../runtime/AnalysisSessionContext.jsx";
import { presetsStore, settingsStore, workspaceStore } from "../persistence/index.js";
import { stubMatchMedia } from "../testing/matchMedia.js";
import { DockProvider } from "./DockContext.jsx";
import { DockAccessoriesProvider, useDockAccessories } from "./DockAccessoriesContext.jsx";
import { useDockAccessoryBridge } from "./useDockAccessoryBridge.js";

const dockFixture = vi.hoisted(() => ({ docked: false, view: null }));
vi.mock(import("./DockContext.jsx"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useDock: () => ({ ...actual.useDock(), docked: dockFixture.docked }),
  };
});
vi.mock(import("./useDockAccessoryVisibility.js"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useDockAccessoryVisibility: (options) => ({
      ...actual.useDockAccessoryVisibility(options),
      editorView: dockFixture.view,
      editorVisible: dockFixture.view !== null,
    }),
  };
});
vi.mock("./useDockAccessoryBridge.js", () => ({ useDockAccessoryBridge: vi.fn() }));

function wrapper({ children }) {
  return (
    <WorkspaceProvider>
      <MeterRuntimeProvider>
        <BlockingEditorsProvider>
          <UiNavigationProvider>
            <LoudnessProfileProvider>
              <SettingsProvider>
                <SceneGuardProvider>
                  <DockProvider>
                    <WindowChromeProvider>
                      <PresetsProvider>
                        <SourceProvider>
                          <SourceActionsProvider>
                            <AppLifecycleProvider>
                              <DisplaySnapshotProvider>
                                <AnalysisSessionProvider>
                                  <DockAccessoriesProvider>{children}</DockAccessoriesProvider>
                                </AnalysisSessionProvider>
                              </DisplaySnapshotProvider>
                            </AppLifecycleProvider>
                          </SourceActionsProvider>
                        </SourceProvider>
                      </PresetsProvider>
                    </WindowChromeProvider>
                  </DockProvider>
                </SceneGuardProvider>
              </SettingsProvider>
            </LoudnessProfileProvider>
          </UiNavigationProvider>
        </BlockingEditorsProvider>
      </MeterRuntimeProvider>
    </WorkspaceProvider>
  );
}

describe("DockAccessoriesProvider", () => {
  beforeEach(() => {
    dockFixture.docked = false;
    dockFixture.view = null;
    localStorage.clear();
    stubMatchMedia();
    settingsStore.reset();
    workspaceStore.reset();
    presetsStore.reset();
  });

  it("reports no accessory and the normal-form capture targets when not docked", () => {
    const { result } = renderHook(() => useDockAccessories(), { wrapper });

    expect(result.current.visibility.editorView).toBeNull();
    expect(result.current.hoveredDockPanelId).toBeNull();
    expect(result.current.visualRuntimeRef.current).toMatchObject({
      windowForm: "normal",
      sourceMode: "live",
      availableScreenshotTargets: ["main", "workspace", "panel"],
      availableAudioSources: ["none", "measuredSource"],
    });
    expect(result.current.visualRuntimeRef.current.accessoryGeometry.dockEditor.visible).toBe(
      false
    );
  });

  it("offers Dock toolbar navigation only in Dock", async () => {
    const { result } = renderHook(
      () => ({ accessories: useDockAccessories(), navigation: useUiNavigation() }),
      { wrapper }
    );

    await expect(result.current.accessories.openDockMenu("views")).rejects.toMatchObject({
      reason: "surfaceUnavailable",
    });
    await expect(
      result.current.navigation.showDockToolbar({ expectedRevision: null, expectedUiGeneration: 0 })
    ).rejects.toMatchObject({ reason: "surfaceUnavailable" });
    expect(result.current.navigation.inspectUi().surfaces).toEqual([]);
  });

  it("reports a blocked Dock save without writing and allows the same save after closing the editor", async () => {
    // An existing workspace avoids the independent first-run starter Preset write.
    const { tree, panelsById, panelOrder } = DEFAULT_WORKSPACE_STATE;
    workspaceStore.patch({ tree, panelsById, panelOrder });
    dockFixture.docked = true;
    const { result, rerender } = renderHook(
      (open) => {
        useBlockingEditor("theme", open);
        return useDockAccessories();
      },
      { wrapper, initialProps: true }
    );
    const save = () =>
      vi.mocked(useDockAccessoryBridge).mock.lastCall[0].onAction({
        surface: "dock-editor",
        type: "save-preset",
        payload: { name: "Mix" },
      });
    const original = structuredClone(presetsStore.read());
    const patch = vi.spyOn(presetsStore, "patch");
    try {
      await act(async () => save());
      expect(patch).not.toHaveBeenCalled();
    } finally {
      patch.mockRestore();
    }
    expect(result.current.statusItems).toContainEqual(
      expect.objectContaining({ kind: "error", text: "Editor Open" })
    );
    expect(presetsStore.read()).toEqual(original);
    rerender(false);
    await act(async () => save());
    expect(presetsStore.read().list).toContainEqual(expect.objectContaining({ name: "Mix" }));
  });

  it("resets Dock Views only with confirmation from the armed editor session", async () => {
    dockFixture.docked = true;
    dockFixture.view = "views";
    const { rerender } = renderHook(() => useDockAccessories(), { wrapper });
    const bridge = () => vi.mocked(useDockAccessoryBridge).mock.lastCall[0];
    const action = (type, payload) => bridge().onAction({ surface: "dock-editor", type, payload });
    const oldSession = bridge().editorState.session;
    await act(async () => {
      action("set-dock-surface-opacity", { value: 35 });
      action("arm-view-reset", { session: oldSession, armed: true });
    });
    expect(bridge().editorState.dockViewResetArmed).toBe(true);

    dockFixture.view = null;
    rerender();
    dockFixture.view = "views";
    rerender();
    const session = bridge().editorState.session;
    expect(session).not.toBe(oldSession);
    await act(async () => {
      action("arm-view-reset", { session: oldSession, armed: true });
      action("reset-dock-view", { session });
    });
    expect(bridge().editorState.dockSurfaceOpacity).toBe(35);
    expect(bridge().editorState.dockViewResetArmed).toBe(false);

    await act(async () => {
      action("arm-view-reset", { session, armed: true });
      action("reset-dock-view", { session: oldSession });
    });
    expect(bridge().editorState.dockSurfaceOpacity).toBe(35);
    expect(bridge().editorState.dockViewResetArmed).toBe(true);
    await act(async () => action("reset-dock-view", { session }));
    expect(bridge().editorState.dockSurfaceOpacity).toBe(100);
    expect(bridge().editorState.dockViewResetArmed).toBe(false);
  });

  it.each([
    [
      "export-loudness-profile",
      { profileId: "profile-1" },
      "loudness",
      "profile-1",
      "Loudness Profile",
    ],
    ["export-preset", { presetId: "preset-1" }, "presets", "preset-1", "Preset"],
  ])(
    "shows a Status Notice when %s fails and clears it on retry",
    async (type, payload, library, id, label) => {
      const { result } = renderHook(() => useDockAccessories(), { wrapper });
      const exportItem = vi.fn().mockResolvedValueOnce("failed").mockResolvedValueOnce("written");
      result.current.exportDockLibraryItemRef.current = exportItem;
      const exportFromDock = () =>
        vi.mocked(useDockAccessoryBridge).mock.lastCall[0].onAction({
          surface: "dock-editor",
          type,
          payload,
        });

      await act(async () => exportFromDock());
      expect(exportItem).toHaveBeenCalledWith(library, id);
      expect(result.current.statusItems).toContainEqual(
        expect.objectContaining({ kind: "error", text: `${label} export failed` })
      );

      await act(async () => exportFromDock());
      expect(result.current.statusItems).not.toContainEqual(
        expect.objectContaining({ kind: "error", text: `${label} export failed` })
      );
    }
  );

  it("refuses the hook outside the provider", () => {
    expect(() => renderHook(() => useDockAccessories())).toThrow(
      "useDockAccessories must be used inside DockAccessoriesProvider"
    );
  });
});

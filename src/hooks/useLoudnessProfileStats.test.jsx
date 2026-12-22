/** @vitest-environment jsdom */
import * as workspace from "../workspace/WorkspaceContext.jsx";
import * as dockContext from "../dock/DockContext.jsx";
import * as profile from "./LoudnessProfileContext.jsx";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { WorkspaceProvider, useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { MeterRuntimeProvider } from "../runtime/MeterRuntimeContext.jsx";
import { BlockingEditorsProvider } from "./BlockingEditorsContext.jsx";
import { UiNavigationProvider } from "../uiNavigation/UiNavigationContext.jsx";
import { LoudnessProfileProvider } from "./LoudnessProfileContext.jsx";
import { SettingsProvider } from "../settings/SettingsContext.jsx";
import { SceneGuardProvider } from "./SceneGuardContext.jsx";
import { DockProvider } from "../dock/DockContext.jsx";
import { presetsStore, settingsStore, workspaceStore } from "../persistence/index.js";
import { stubMatchMedia } from "../testing/matchMedia.js";
import { useLoudnessProfileStats } from "./useLoudnessProfileStats.js";

function wrapper({ children }) {
  return (
    <WorkspaceProvider>
      <MeterRuntimeProvider>
        <BlockingEditorsProvider>
          <UiNavigationProvider>
            <LoudnessProfileProvider>
              <SettingsProvider>
                <SceneGuardProvider>
                  <DockProvider>{children}</DockProvider>
                </SceneGuardProvider>
              </SettingsProvider>
            </LoudnessProfileProvider>
          </UiNavigationProvider>
        </BlockingEditorsProvider>
      </MeterRuntimeProvider>
    </WorkspaceProvider>
  );
}

describe("useLoudnessProfileStats", () => {
  beforeEach(() => {
    localStorage.clear();
    stubMatchMedia();
    settingsStore.reset();
    workspaceStore.reset();
    presetsStore.reset();
  });

  afterEach(() => vi.restoreAllMocks());

  it("combines Workspace and Dock visibility and adds missing rows to each panel", () => {
    const work = vi.fn(),
      dock = vi.fn();
    vi.spyOn(workspace, "useWorkspaceStore").mockReturnValue(
      /** @type {any} */ ({
        setPanelControlsForPanel: work,
        state: {
          panelOrder: ["w"],
          panelsById: { w: { moduleId: "stats" } },
          panelControlsById: { w: { statsVisibleIds: ["integrated"] } },
        },
      })
    );
    vi.spyOn(dockContext, "useDock").mockReturnValue(
      /** @type {any} */ ({
        layout: {
          setPanelControls: dock,
          panelsById: { d: { id: "d", moduleId: "stats" } },
          controlsByPanelId: { d: { statsVisibleIds: ["truePeak"] } },
        },
      })
    );
    vi.spyOn(profile, "useLoudnessProfile").mockReturnValue(
      /** @type {any} */ ({
        document: { rules: [{ metricId: "lra", op: ">", value: 8, severity: "warn" }] },
      })
    );
    const { result } = renderHook(() => useLoudnessProfileStats());
    expect(new Set(result.current.visibleIds)).toEqual(new Set(["integrated", "truePeak"]));
    result.current.onShowMissing();
    expect(work).toHaveBeenCalledWith(
      "w",
      expect.objectContaining({ statsVisibleIds: ["integrated", "lra"] })
    );
    expect(dock).toHaveBeenCalledWith(
      "d",
      expect.objectContaining({ statsVisibleIds: ["truePeak", "lra"] })
    );
  });

  it("connects to the default Stats panel through the application providers", () => {
    const { result } = renderHook(
      () => ({ stats: useLoudnessProfileStats(), workspace: useWorkspaceStore().state }),
      { wrapper }
    );
    const hasStatsPanel = Object.values(result.current.workspace.panelsById).some(
      (panel) => panel.moduleId === "stats"
    );

    expect(hasStatsPanel).toBe(true);
    expect(result.current.stats.visibleIds.length).toBeGreaterThan(0);
    expect(typeof result.current.stats.onShowMissing).toBe("function");
  });
});

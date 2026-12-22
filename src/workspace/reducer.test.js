import { describe, expect, it } from "vitest";
import { DEFAULT_PANEL_CONTROLS } from "../lib/panelControls.js";
import { workspaceReducer } from "./reducer.js";
import { DEFAULT_WORKSPACE_STATE } from "./constants.js";

describe("workspaceReducer RESET_WORKSPACE", () => {
  it("restores tree, panels, order, and panel controls to defaults", () => {
    const mutated = {
      ...DEFAULT_WORKSPACE_STATE,
      fullscreenId: "levelMeter",
      panelControlsById: { levelMeter: { ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "rms" } },
      panelOrder: ["levelMeter"],
      panelsById: {
        levelMeter: { id: "levelMeter", moduleId: "levelMeter", customTitle: "My Peak" },
      },
      tree: { type: "leaf", tabs: ["levelMeter"], activeTab: "levelMeter" },
    };

    const next = workspaceReducer(/** @type {Parameters<typeof workspaceReducer>[0]} */ (mutated), {
      type: "RESET_WORKSPACE",
    });

    expect(next.tree).toEqual(DEFAULT_WORKSPACE_STATE.tree);
    expect(next.panelsById).toEqual(DEFAULT_WORKSPACE_STATE.panelsById);
    expect(next.panelOrder).toEqual(DEFAULT_WORKSPACE_STATE.panelOrder);
    expect(next.panelControlsById).toEqual(DEFAULT_WORKSPACE_STATE.panelControlsById);
    expect(next.fullscreenId).toBeNull();
  });
});

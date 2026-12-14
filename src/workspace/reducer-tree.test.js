/**
 * Tests for the tree-based workspace reducer (replaces dock-based reducer.test.js).
 */
/** @import { AnyTreeNode } from "./types.js" */
import { describe, it, expect } from "vitest";
import { workspaceReducer } from "./reducer.js";
import { DEFAULT_WORKSPACE_STATE } from "./constants.js";
import { findLeafWithTab } from "./treeUtils.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { STATS_CANONICAL_ORDER } from "../lib/statsCatalog.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** @returns {import("./types.js").LeafNode} */
function leaf(tabs, activeTab = tabs[0]) {
  return { type: "leaf", tabs: [...tabs], activeTab };
}

/** @returns {import("./types.js").SplitNode} */
function split(direction, children, sizes) {
  return { type: "split", direction, children, sizes: sizes ?? children.map(() => null) };
}

function state(tree, extra = {}) {
  return { ...DEFAULT_WORKSPACE_STATE, tree, ...extra };
}

function expectPanelControlsIsolated(actual, source) {
  const normalizedSource = normalizePanelControls(source);
  expect(actual).toEqual(normalizedSource);
  expect(actual).not.toBe(source);
  expect(actual.vectorscopePair).not.toBe(source.vectorscopePair);
  expect(actual.spectrumChannel).not.toBe(source.spectrumChannel);
  expect(actual.statsVisibleIds).not.toBe(source.statsVisibleIds);
  expect(actual.loudnessHistoryVisibleLayerIds).not.toBe(source.loudnessHistoryVisibleLayerIds);
}

// ---------------------------------------------------------------------------
// SET_TREE
// ---------------------------------------------------------------------------

describe("SET_TREE", () => {
  it("replaces the entire tree", () => {
    const newTree = leaf(["levelMeter"]);
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_TREE",
      payload: { tree: newTree },
    });
    expect(next.tree).toBe(newTree);
  });
});

// ---------------------------------------------------------------------------
// RESIZE_CHILDREN
// ---------------------------------------------------------------------------

describe("RESIZE_CHILDREN", () => {
  it("updates sizes of adjacent children in a SplitNode at root", () => {
    const root = split("v", [leaf(["levelMeter"]), leaf(["loudness"])], [0.5, 0.5]);
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: { path: [], aboveIdx: 0, aboveSize: 0.7, belowSize: 0.3 },
    });
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[0]).toBe(0.7);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[1]).toBe(0.3);
  });

  it("keeps non-adjacent visible children stable when resizing a divider", () => {
    const root = split(
      "v",
      [leaf(["levelMeter"]), leaf(["loudness"]), leaf(["spectrum"]), leaf(["stats"])],
      [0.25, 0.25, 0.25, 0.25]
    );
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: {
        path: [],
        aboveIdx: 1,
        belowIdx: 2,
        aboveSize: 250 / 800,
        belowSize: 150 / 800,
        direction: "v",
        abovePx: 250,
        belowPx: 150,
        childSizesPx: [
          { childIdx: 0, sizePx: 200 },
          { childIdx: 1, sizePx: 250 },
          { childIdx: 2, sizePx: 150 },
          { childIdx: 3, sizePx: 200 },
        ],
      },
    });

    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[0]).toBeCloseTo(200 / 800);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[1]).toBeCloseTo(250 / 800);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[2]).toBeCloseTo(150 / 800);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[3]).toBeCloseTo(200 / 800);
  });

  it("updates sizes in a nested SplitNode", () => {
    const inner = split("h", [leaf(["levelMeter"]), leaf(["loudness"])], [0.4, 0.4]);
    const root = split("v", [inner, leaf(["spectrum"])]);
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: { path: [0], aboveIdx: 0, aboveSize: 0.6, belowSize: 0.25 },
    });
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].sizes[0]).toBe(0.6);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].sizes[1]).toBe(0.25);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1]).toBe(root.children[1]);
  });

  it("does not stretch a pinned panel's height when resizing an outer same-direction divider", () => {
    // root(v)[ top(h)[ left(v)[stats, vector], spectrum ], loudness ]
    const leftCol = split("v", [leaf(["stats"]), leaf(["vectorscope"])], [0.54, null]);
    const top = split("h", [leftCol, leaf(["spectrum"])], [0.2, null]);
    const root = split("v", [top, leaf(["loudness"])], [null, null]);
    const s = state(root, { pinnedPanelsById: { stats: { width: 250, height: 150 } } });

    // Drag the root v-divider: the whole top region grows to 600px.
    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: {
        path: [],
        aboveIdx: 0,
        belowIdx: 1,
        aboveSize: 0.66,
        belowSize: 0.34,
        direction: "v",
        abovePx: 600,
        belowPx: 300,
      },
    });

    // stats keeps its own row height; it is not rewritten to the region height.
    expect(next.pinnedPanelsById.stats.height).toBe(150);
  });

  it("updates a pinned panel's height when resizing its own enclosing divider", () => {
    const leftCol = split("v", [leaf(["stats"]), leaf(["vectorscope"])], [null, null]);
    const s = state(leftCol, { pinnedPanelsById: { stats: { width: 250, height: 150 } } });

    // Drag the stats|vector divider directly: stats' row height becomes 210px.
    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: {
        path: [],
        aboveIdx: 0,
        belowIdx: 1,
        aboveSize: 0.6,
        belowSize: 0.4,
        direction: "v",
        abovePx: 210,
        belowPx: 140,
      },
    });

    expect(next.pinnedPanelsById.stats.height).toBe(210);
  });

  it("keeps non-adjacent siblings stable when resizing a pinned panel", () => {
    const root = split(
      "v",
      [leaf(["levelMeter"]), leaf(["loudness"]), leaf(["spectrum"]), leaf(["stats"])],
      [200 / 600, 200 / 600, null, 200 / 600]
    );
    const s = state(root, { pinnedPanelsById: { spectrum: { width: 300, height: 200 } } });

    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: {
        path: [],
        aboveIdx: 2,
        belowIdx: 3,
        aboveSize: 250 / 800,
        belowSize: 150 / 800,
        direction: "v",
        abovePx: 250,
        belowPx: 150,
        childSizesPx: [
          { childIdx: 0, sizePx: 200 },
          { childIdx: 1, sizePx: 200 },
          { childIdx: 2, sizePx: 250 },
          { childIdx: 3, sizePx: 150 },
        ],
      },
    });

    expect(next.pinnedPanelsById.spectrum.height).toBe(250);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[0]).toBeCloseTo(200 / 550);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[1]).toBeCloseTo(200 / 550);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[2]).toBeNull();
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[3]).toBeCloseTo(150 / 550);
  });

  it("does not rewrite a deeply nested pin when resizing an outer same-direction divider", () => {
    // mid: v[ p3, sub: h[ vector*, p4 ] ] — vector's width is owned by sub (inner h-split).
    const sub = split("h", [leaf(["vectorscope"]), leaf(["p4"])], [null, null]);
    const mid = split("v", [leaf(["p3"]), sub], [null, null]);
    const row = split("h", [mid, leaf(["p5"])], [null, null]);
    const s = state(row, { pinnedPanelsById: { vectorscope: { width: 300, height: 200 } } });

    // Drag the row's h-divider (mid | p5): the whole mid region width changes.
    const next = workspaceReducer(s, {
      type: "RESIZE_CHILDREN",
      payload: {
        path: [],
        aboveIdx: 0,
        belowIdx: 1,
        aboveSize: 0.5,
        belowSize: 0.2,
        direction: "h",
        abovePx: 900,
        belowPx: 200,
      },
    });

    // vector keeps its own width; it is not stretched to the region width.
    expect(next.pinnedPanelsById.vectorscope.width).toBe(300);
  });
});

// ---------------------------------------------------------------------------
// SET_ACTIVE_TAB
// ---------------------------------------------------------------------------

describe("SET_ACTIVE_TAB", () => {
  it("sets activeTab on a leaf at a given path", () => {
    const root = split("h", [leaf(["levelMeter", "loudness"], "levelMeter"), leaf(["spectrum"])]);
    const next = workspaceReducer(state(root), {
      type: "SET_ACTIVE_TAB",
      payload: { path: [0], tabId: "loudness" },
    });
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].activeTab).toBe("loudness");
  });

  it("does not touch other leaves", () => {
    const right = leaf(["spectrum"]);
    const root = split("h", [leaf(["levelMeter", "loudness"], "levelMeter"), right]);
    const next = workspaceReducer(state(root), {
      type: "SET_ACTIVE_TAB",
      payload: { path: [0], tabId: "loudness" },
    });
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1]).toBe(right);
  });
});

// ---------------------------------------------------------------------------
// ADD_PANEL / REMOVE_PANEL / RENAME_PANEL
// ---------------------------------------------------------------------------

describe("panel instances", () => {
  it("adds duplicate module instances with distinct ids", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "ADD_PANEL",
      payload: { moduleId: "levelMeter" },
    });

    expect(next.panelsById["levelMeter-2"]).toEqual({ id: "levelMeter-2", moduleId: "levelMeter" });
    expect(next.panelOrder).toContain("levelMeter-2");
    expect(findLeafWithTab(next.tree, "levelMeter-2")).not.toBeNull();
  });

  it("gives a duplicate levelMeter instance plain defaults, unlike the first-run panel", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "ADD_PANEL",
      payload: { moduleId: "levelMeter" },
    });

    expect(next.panelControlsById["levelMeter-2"]).toEqual(
      normalizePanelControls(DEFAULT_PANEL_CONTROLS)
    );
    expect(next.panelControlsById["levelMeter-2"].levelMeterTpMaxMarker).toBe(false);
    expect(next.panelControlsById.levelMeter.levelMeterTpMaxMarker).toBe(true);
  });

  it("adds a panel as the root when the workspace is empty", () => {
    const s = { ...DEFAULT_WORKSPACE_STATE, tree: null, panelsById: {}, panelOrder: [] };
    const next = workspaceReducer(s, { type: "ADD_PANEL", payload: { moduleId: "spectrum" } });

    expect(next.tree).toEqual({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" });
    expect(next.panelsById.spectrum).toEqual({ id: "spectrum", moduleId: "spectrum" });
  });

  it("gives a newly added panel a modest slice instead of an even 50/50 split", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "ADD_PANEL",
      payload: { moduleId: "spectrum" },
    });

    // The whole pre-existing tree stays one flex-filling ("null") sibling — only the new
    // leaf gets a fixed, modest share — so existing panels don't collapse to half the window.
    expect(next.tree.type).toBe("split");
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes).toEqual([null, 0.3]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1]).toEqual({
      type: "leaf",
      tabs: ["spectrum-2"],
      activeTab: "spectrum-2",
    });
  });

  it("removes one duplicate without removing its sibling", () => {
    const withDuplicate = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "ADD_PANEL",
      payload: { moduleId: "levelMeter" },
    });
    const next = workspaceReducer(withDuplicate, {
      type: "REMOVE_PANEL",
      payload: { id: "levelMeter-2" },
    });

    expect(next.panelsById.levelMeter).toBeDefined();
    expect(next.panelsById["levelMeter-2"]).toBeUndefined();
    expect(next.panelOrder).not.toContain("levelMeter-2");
    expect(findLeafWithTab(next.tree, "levelMeter")).not.toBeNull();
    expect(findLeafWithTab(next.tree, "levelMeter-2")).toBeNull();
  });

  it("clears fullscreen when removing the fullscreen panel", () => {
    const s = { ...DEFAULT_WORKSPACE_STATE, fullscreenId: "levelMeter" };
    const next = workspaceReducer(s, { type: "REMOVE_PANEL", payload: { id: "levelMeter" } });
    expect(next.fullscreenId).toBeNull();
  });

  it("cleans up pinned size state when removing a panel", () => {
    const s = {
      ...DEFAULT_WORKSPACE_STATE,
      pinnedPanelsById: {
        levelMeter: { width: 120, height: 400 },
        spectrum: { width: 640, height: 220 },
      },
    };
    const next = workspaceReducer(s, { type: "REMOVE_PANEL", payload: { id: "levelMeter" } });
    expect(next.pinnedPanelsById).toEqual({
      spectrum: { width: 640, height: 220 },
    });
  });

  it("adds a stereo-map instance independent of any other panel", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "ADD_PANEL",
      payload: { moduleId: "stereo-map" },
    });

    expect(next.panelsById["stereo-map"]).toEqual({ id: "stereo-map", moduleId: "stereo-map" });
    expect(next.panelOrder).toContain("stereo-map");
    expect(findLeafWithTab(next.tree, "stereo-map")).not.toBeNull();
  });

  it("gives duplicate stereo-map instances independent controls", () => {
    const withFirst = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "ADD_PANEL",
      payload: { moduleId: "stereo-map" },
    });
    const withDuplicate = workspaceReducer(withFirst, {
      type: "ADD_PANEL",
      payload: { moduleId: "stereo-map" },
    });

    expect(withDuplicate.panelsById["stereo-map-2"]).toEqual({
      id: "stereo-map-2",
      moduleId: "stereo-map",
    });

    const next = workspaceReducer(withDuplicate, {
      type: "SET_PANEL_CONTROLS_FOR_PANEL",
      payload: {
        id: "stereo-map-2",
        panelControls: {
          ...withDuplicate.panelControlsById["stereo-map-2"],
          stereoMapPeakHold: "hold",
        },
      },
    });

    expect(next.panelControlsById["stereo-map-2"].stereoMapPeakHold).toBe("hold");
    expect(next.panelControlsById["stereo-map"].stereoMapPeakHold).toBe(
      DEFAULT_WORKSPACE_STATE.panelControlsById["stereo-map"]?.stereoMapPeakHold ?? "off"
    );
  });

  it("survives normalization for a persisted stereo-map instance restored via SET_VIEW", () => {
    const tree = leaf(["stereo-map"]);
    const panelsById = { "stereo-map": { id: "stereo-map", moduleId: "stereo-map" } };
    const panelControlsById = {
      "stereo-map": {
        ...DEFAULT_PANEL_CONTROLS,
        stereoMapMode: "correlation",
        stereoMapPair: { x: 0, y: 1 },
      },
    };
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_VIEW",
      payload: { tree, panelsById, panelOrder: ["stereo-map"], panelControlsById },
    });

    expect(next.tree).toBe(tree);
    expect(next.panelsById["stereo-map"]).toEqual({ id: "stereo-map", moduleId: "stereo-map" });
    expect(next.panelControlsById["stereo-map"].stereoMapMode).toBe("correlation");
    expect(next.panelControlsById["stereo-map"].stereoMapPair).toEqual({ x: 0, y: 1 });
  });

  it("renames and clears custom panel titles", () => {
    const renamed = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "RENAME_PANEL",
      payload: { id: "levelMeter", customTitle: "  Main Meter  " },
    });
    expect(renamed.panelsById.levelMeter.customTitle).toBe("Main Meter");

    const cleared = workspaceReducer(renamed, {
      type: "RENAME_PANEL",
      payload: { id: "levelMeter", customTitle: "   " },
    });
    expect(cleared.panelsById.levelMeter).not.toHaveProperty("customTitle");
  });
});

// ---------------------------------------------------------------------------
// SET_FOCUS
// ---------------------------------------------------------------------------

describe("SET_FOCUS", () => {
  it("activates the target tab in its leaf", () => {
    const root = {
      type: "leaf",
      tabs: ["levelMeter", "loudness"],
      activeTab: "levelMeter",
    };
    const next = workspaceReducer(state(root), { type: "SET_FOCUS", payload: { id: "loudness" } });
    expect(/** @type {AnyTreeNode} */ (next.tree).activeTab).toBe("loudness");
    expect(next).not.toHaveProperty("focusId");
  });

  it("makes focused tab active in its leaf (split tree)", () => {
    const root = split("h", [leaf(["levelMeter", "loudness"], "levelMeter"), leaf(["spectrum"])]);
    const next = workspaceReducer(state(root), { type: "SET_FOCUS", payload: { id: "loudness" } });
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].activeTab).toBe("loudness");
  });

  it("does not change tree when module is already active", () => {
    const root = leaf(["levelMeter"]);
    const next = workspaceReducer(state(root), {
      type: "SET_FOCUS",
      payload: { id: "levelMeter" },
    });
    expect(/** @type {AnyTreeNode} */ (next.tree).children?.[0] ?? next.tree).toMatchObject({
      activeTab: "levelMeter",
    });
  });
});

// ---------------------------------------------------------------------------
// SET_FULLSCREEN
// ---------------------------------------------------------------------------

describe("SET_FULLSCREEN", () => {
  it("sets fullscreenId", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_FULLSCREEN",
      payload: "levelMeter",
    });
    expect(next.fullscreenId).toBe("levelMeter");
  });

  it("clears fullscreenId with null", () => {
    const s = { ...DEFAULT_WORKSPACE_STATE, fullscreenId: "levelMeter" };
    const next = workspaceReducer(s, { type: "SET_FULLSCREEN", payload: null });
    expect(next.fullscreenId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ADD_PANEL_AT
// ---------------------------------------------------------------------------

describe("ADD_PANEL_AT", () => {
  // "stereo-map" is part of DEFAULT_WORKSPACE_STATE's default panel set now, so these tests strip
  // it from the base state's panelsById/panelOrder to keep exercising a fresh add without
  // createPanel's id-dedupe kicking in.
  function stateWithoutStereoMap(tree, extra = {}) {
    const panelsById = { ...DEFAULT_WORKSPACE_STATE.panelsById };
    delete panelsById["stereo-map"];
    const panelOrder = DEFAULT_WORKSPACE_STATE.panelOrder.filter((id) => id !== "stereo-map");
    return { ...DEFAULT_WORKSPACE_STATE, panelsById, panelOrder, tree, ...extra };
  }

  it("creates the panel and inserts it as a new tab in the target leaf", () => {
    const root = split("h", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = stateWithoutStereoMap(root);
    const next = workspaceReducer(s, {
      type: "ADD_PANEL_AT",
      payload: { moduleId: "stereo-map", drop: { targetPath: [0], zone: "tabs", tabIndex: 1 } },
    });

    expect(next.panelsById["stereo-map"]).toEqual({ id: "stereo-map", moduleId: "stereo-map" });
    expect(next.panelOrder).toContain("stereo-map");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].tabs).toEqual([
      "levelMeter",
      "stereo-map",
    ]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].activeTab).toBe("stereo-map");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].tabs).toEqual(["loudness"]);
  });

  it("splits the target leaf evenly, unlike root-level ADD_PANEL's smaller default slice", () => {
    const root = leaf(["levelMeter"]);
    const s = stateWithoutStereoMap(root);
    const next = workspaceReducer(s, {
      type: "ADD_PANEL_AT",
      payload: { moduleId: "stereo-map", drop: { targetPath: [], zone: "right" } },
    });

    expect(next.tree.type).toBe("split");
    expect(/** @type {AnyTreeNode} */ (next.tree).direction).toBe("h");
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes).toEqual([null, null]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].tabs).toEqual(["levelMeter"]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].tabs).toEqual(["stereo-map"]);
  });

  it.each(["resized", "pinned", "unpinned"])(
    "divides only the target slot after its neighbor is %s",
    (mode) => {
      const neighbor = leaf(["levelMeter"]);
      const target = leaf(["loudness"]);
      let current = stateWithoutStereoMap(split("h", [neighbor, target], [0.6, 0.4]));
      const children = [
        { childIdx: 0, sizePx: 600 },
        { childIdx: 1, sizePx: 400 },
      ];
      const togglePin = (size, mode) =>
        workspaceReducer(current, {
          type: "SET_PANEL_PINNED",
          payload: {
            id: "levelMeter",
            size,
            splitSnapshots: [{ path: [], childIdx: 0, mode, children }],
          },
        });
      if (mode !== "resized") current = togglePin({ width: 600, height: 400 }, "pin");
      if (mode === "unpinned") current = togglePin(null, "unpin");

      const next = workspaceReducer(current, {
        type: "ADD_PANEL_AT",
        payload: { moduleId: "stereo-map", drop: { targetPath: [1], zone: "right" } },
      });
      expect(next.tree).toEqual(
        split("h", [neighbor, split("h", [target, leaf(["stereo-map"])])], current.tree.sizes)
      );
      expect(next.pinnedPanelsById).toEqual(current.pinnedPanelsById);
    }
  );

  it("keeps a pinned slot intact on edge drops and accepts tabs", () => {
    const s = stateWithoutStereoMap(split("h", [leaf(["stats"]), leaf(["spectrum", "loudness"])]), {
      pinnedPanelsById: { loudness: { width: 200, height: 100 } },
    });
    for (const action of [
      { type: "ADD_PANEL_AT", payload: { moduleId: "stereo-map" } },
      { type: "MOVE_TAB", payload: { sourceId: "stats" } },
    ]) {
      const drop = (zone) =>
        workspaceReducer(s, {
          ...action,
          payload: { ...action.payload, drop: { targetPath: [1], zone } },
        });
      const blocked = drop("right");
      expect(blocked.tree).toBe(s.tree);
      expect(blocked.panelOrder).toBe(s.panelOrder);
      expect(blocked.placementNotice.ids).toEqual(["loudness"]);
      expect(drop("tabs").tree).not.toBe(s.tree);
    }
  });

  it("budgets adjacent pins and the divider before adding on the right", () => {
    const s = stateWithoutStereoMap(split("h", [leaf(["spectrum"]), leaf(["stats"])]), {
      pinnedPanelsById: {
        spectrum: { width: 600, height: 200 },
        stats: { width: 360, height: 200 },
      },
    });
    const add = (availableWidth) =>
      workspaceReducer(s, {
        type: "ADD_PANEL",
        payload: { moduleId: "waveform", availableWidth, dividerWidth: 4 },
      });
    const pending = add(995);
    expect(pending.placementNotice.ids).toEqual(["spectrum"]);
    const wider = workspaceReducer(pending, {
      type: "CONFIRM_PINNED_ADD",
      payload: {
        notice: pending.placementNotice,
        bounds: { availableWidth: 1200, dividerWidth: 4 },
      },
    });
    expect(wider.pinnedPanelsById).toBe(s.pinnedPanelsById);
    expect(wider.panelOrder.length).toBe(s.panelOrder.length + 1);
    expect(/** @type {AnyTreeNode} */ (add(996).tree).sizes[1]).toBeCloseTo(32 / 996);
  });

  it("reserves space for the unpinned neighbor of a wide pin", () => {
    const s = stateWithoutStereoMap(split("h", [leaf(["spectrum"]), leaf(["stats"])]), {
      pinnedPanelsById: { spectrum: { width: 600, height: 200 } },
    });
    const next = workspaceReducer(s, {
      type: "ADD_PANEL",
      payload: { moduleId: "waveform", availableWidth: 636, dividerWidth: 4 },
    });
    expect(next.tree).toBe(s.tree);
    expect(next.placementNotice.ids).toEqual(["spectrum"]);
  });

  it("offers one pin release when the wrapped stack would clip a wider pinned row", () => {
    const row = split("h", [leaf(["spectrum"]), leaf(["stats"])]);
    const s = stateWithoutStereoMap(split("v", [leaf(["loudness"]), row]), {
      pinnedPanelsById: {
        spectrum: { width: 600, height: 200 },
        loudness: { width: 300, height: 200 },
      },
    });
    const next = workspaceReducer(s, {
      type: "ADD_PANEL",
      payload: { moduleId: "waveform", availableWidth: 996, dividerWidth: 4 },
    });
    expect(next.placementNotice.ids).toEqual(["spectrum"]);
    expect(next.tree).toBe(s.tree);
  });

  it("accounts for the narrowest fractional slot and preserves pins when release cannot help", () => {
    const s = stateWithoutStereoMap(
      split("h", [leaf(["spectrum"]), leaf(["stats"]), leaf(["loudness"])], [null, 0.9, 0.1]),
      {
        pinnedPanelsById: { spectrum: { width: 600, height: 200 } },
      }
    );
    const add = (availableWidth) =>
      workspaceReducer(s, {
        type: "ADD_PANEL",
        payload: { moduleId: "waveform", availableWidth, dividerWidth: 4 },
      });
    expect(/** @type {AnyTreeNode} */ (add(1000).tree).sizes[1]).toBeCloseTo(72 / 1000);
    const narrow = add(100);
    expect(narrow.placementNotice.moduleId).toBeNull();
    expect(narrow.pinnedPanelsById).toBe(s.pinnedPanelsById);
  });

  it("keeps the original layout when measured unpin proportions would starve a neighbor", () => {
    const s = stateWithoutStereoMap(split("h", [leaf(["spectrum"]), leaf(["stats"])]), {
      pinnedPanelsById: { spectrum: { width: 600, height: 200 } },
    });
    const pending = workspaceReducer(s, {
      type: "ADD_PANEL",
      payload: { moduleId: "waveform", availableWidth: 632, dividerWidth: 4 },
    });
    const next = workspaceReducer(pending, {
      type: "CONFIRM_PINNED_ADD",
      payload: {
        notice: pending.placementNotice,
        snapshots: [
          {
            path: [],
            children: [
              { childIdx: 0, sizePx: 600 },
              { childIdx: 1, sizePx: 32 },
            ],
          },
        ],
      },
    });
    expect(next.pinnedPanelsById).toBe(s.pinnedPanelsById);
    expect(next.tree).toBe(s.tree);
    expect(next.placementNotice.moduleId).toBeNull();
  });

  it("uses the measured row for the initial offer and rechecks missing geometry", () => {
    const s = stateWithoutStereoMap(split("h", [leaf(["spectrum"]), leaf(["stats"])], [null, 1]), {
      pinnedPanelsById: { spectrum: { width: 950, height: 200 } },
    });
    const snapshots = [
      {
        pinId: "spectrum",
        path: [],
        children: [
          { childIdx: 0, sizePx: 950 },
          { childIdx: 1, sizePx: 40 },
        ],
      },
    ];
    const pending = workspaceReducer(s, {
      type: "ADD_PANEL",
      payload: { moduleId: "waveform", availableWidth: 990, dividerWidth: 4, snapshots },
    });
    expect(pending.placementNotice.ids).toEqual(["spectrum"]);
    const confirm = (bounds) =>
      workspaceReducer(pending, {
        type: "CONFIRM_PINNED_ADD",
        payload: { notice: pending.placementNotice, snapshots, bounds },
      });
    const invalid = confirm({ availableWidth: undefined, dividerWidth: 4 });
    expect(invalid.pinnedPanelsById).toBe(pending.pinnedPanelsById);
    expect(invalid.placementNotice.moduleId).toBeNull();
    expect(confirm({ availableWidth: 990, dividerWidth: 4 }).panelOrder.length).toBe(
      s.panelOrder.length + 1
    );
  });

  it("offers to release a full-width pin and adds exactly once on confirmation", () => {
    const s = stateWithoutStereoMap(leaf(["spectrum"]), {
      pinnedPanelsById: { spectrum: { width: 600, height: 300 } },
    });
    const add = (width) =>
      workspaceReducer(s, {
        type: "ADD_PANEL",
        payload: { moduleId: "stereo-map", availableWidth: width },
      });
    expect(add(632).placementNotice).toBeFalsy();
    const blocked = add(631);
    expect(blocked.tree).toBe(s.tree);
    expect(blocked.pinnedPanelsById).toBe(s.pinnedPanelsById);
    const confirm = { type: "CONFIRM_PINNED_ADD", payload: { notice: blocked.placementNotice } };
    const dismissed = workspaceReducer(blocked, { type: "DISMISS_PLACEMENT_NOTICE" });
    expect(workspaceReducer(dismissed, confirm)).toBe(dismissed);
    const next = workspaceReducer(blocked, confirm);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes).toEqual([null, 0.3]);
    expect(next.pinnedPanelsById).toEqual({});
    expect(workspaceReducer(next, confirm)).toBe(next);
  });

  it("places the new panel above a nested target leaf without disturbing its siblings", () => {
    const root = split("h", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = stateWithoutStereoMap(root);
    const next = workspaceReducer(s, {
      type: "ADD_PANEL_AT",
      payload: { moduleId: "stereo-map", drop: { targetPath: [1], zone: "above" } },
    });

    expect(/** @type {AnyTreeNode} */ (next.tree).direction).toBe("h");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].tabs).toEqual(["levelMeter"]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].direction).toBe("v");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].sizes).toEqual([null, null]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].children[0].tabs).toEqual([
      "stereo-map",
    ]);
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].children[1].tabs).toEqual([
      "loudness",
    ]);
  });
});

// ---------------------------------------------------------------------------
// MOVE_TAB
// ---------------------------------------------------------------------------

describe("MOVE_TAB: zone=tabs", () => {
  it("merges source tab into target leaf", () => {
    const root = split("h", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "MOVE_TAB",
      payload: { sourceId: "levelMeter", drop: { targetPath: [1], zone: "tabs", tabIndex: 0 } },
    });
    // left leaf emptied → pruned → root unwraps to right leaf
    expect(next.tree.type).toBe("leaf");
    expect(/** @type {AnyTreeNode} */ (next.tree).tabs).toContain("levelMeter");
    expect(/** @type {AnyTreeNode} */ (next.tree).tabs).toContain("loudness");
    expect(/** @type {AnyTreeNode} */ (next.tree).activeTab).toBe("levelMeter"); // moved tab becomes active
  });
});

describe("MOVE_TAB: zone=below", () => {
  it("places source tab in a new leaf below target", () => {
    const root = split("h", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "MOVE_TAB",
      payload: { sourceId: "levelMeter", drop: { targetPath: [1], zone: "below" } },
    });
    // levelMeter removed from [0] → left leaf empty → root = loudness leaf
    // Then levelMeter inserted below loudness → V[loudness, levelMeter]
    expect(/** @type {AnyTreeNode} */ (next.tree).direction).toBe("v");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].tabs).toContain("loudness");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].tabs).toContain("levelMeter");
  });

  it("adjusts path when source removal changes tree structure", () => {
    // V[leaf(levelMeter), leaf(loudness)] — drag levelMeter to below loudness (targetPath=[1])
    // After removing levelMeter: root = leaf(loudness) (unwrapped)
    // targetPath [1] is stale; should resolve to insert below root
    const root = split("v", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "MOVE_TAB",
      payload: { sourceId: "levelMeter", drop: { targetPath: [1], zone: "below" } },
    });
    expect(/** @type {AnyTreeNode} */ (next.tree).direction).toBe("v");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].tabs).toContain("loudness");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].tabs).toContain("levelMeter");
  });
});

describe("MOVE_TAB: zone=right", () => {
  it("places source tab in a new leaf to the right of target", () => {
    const root = split("v", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = state(root);
    const next = workspaceReducer(s, {
      type: "MOVE_TAB",
      payload: { sourceId: "loudness", drop: { targetPath: [0], zone: "right" } },
    });
    // loudness removed from [1] → root = leaf(levelMeter); then loudness inserted right of levelMeter
    expect(/** @type {AnyTreeNode} */ (next.tree).direction).toBe("h");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[0].tabs).toContain("levelMeter");
    expect(/** @type {AnyTreeNode} */ (next.tree).children[1].tabs).toContain("loudness");
  });
});

// ---------------------------------------------------------------------------
// MOVE_TAB: drag single-tab leaf back onto itself (stale path crash)
// ---------------------------------------------------------------------------

describe("MOVE_TAB: drag to same single-tab leaf edge (regression)", () => {
  // Bug: dragging the only tab in a leaf back onto that leaf's edge zone
  // causes anchorTab=null → stale fallbackPath → insertLeaf throws on LeafNode

  it("zone=above on same single-tab leaf does not throw and preserves both tabs", () => {
    const root = split("h", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = state(root);
    // sourceId 'levelMeter' is in leaf at [0]; targetPath=[0] is same leaf
    expect(() =>
      workspaceReducer(s, {
        type: "MOVE_TAB",
        payload: { sourceId: "levelMeter", drop: { targetPath: [0], zone: "above" } },
      })
    ).not.toThrow();
    const next = workspaceReducer(s, {
      type: "MOVE_TAB",
      payload: { sourceId: "levelMeter", drop: { targetPath: [0], zone: "above" } },
    });
    expect(next.tree).toBeDefined();
    // Both modules must still be in the tree
    expect(findLeafWithTab(next.tree, "levelMeter")).not.toBeNull();
    expect(findLeafWithTab(next.tree, "loudness")).not.toBeNull();
  });

  it("zone=right on same single-tab leaf does not throw", () => {
    const root = split("v", [leaf(["levelMeter"]), leaf(["loudness"])]);
    const s = state(root);
    expect(() =>
      workspaceReducer(s, {
        type: "MOVE_TAB",
        payload: { sourceId: "levelMeter", drop: { targetPath: [0], zone: "right" } },
      })
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// SET_VIEW
// ---------------------------------------------------------------------------

describe("SET_VIEW", () => {
  it("atomically replaces tree, panelsById, panelOrder, and panelControlsById", () => {
    const tree = leaf(["spectrum"]);
    const panelsById = { spectrum: { id: "spectrum", moduleId: "spectrum" } };
    const panelOrder = ["spectrum"];
    const panelControlsById = {
      spectrum: {
        ...DEFAULT_PANEL_CONTROLS,
        vectorscopePair: { x: 2, y: 3 },
        spectrumChannel: { type: "single", ch: 2 },
      },
    };
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_VIEW",
      payload: { tree, panelsById, panelOrder, panelControlsById },
    });
    expect(next.tree).toBe(tree);
    expect(next.panelsById).toBe(panelsById);
    expect(next.panelOrder).toBe(panelOrder);
    expectPanelControlsIsolated(next.panelControlsById.spectrum, panelControlsById.spectrum);
  });

  it("restores pinned panel sizes from a view", () => {
    const tree = leaf(["spectrum"]);
    const panelsById = { spectrum: { id: "spectrum", moduleId: "spectrum" } };
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_VIEW",
      payload: {
        tree,
        panelsById,
        panelOrder: ["spectrum"],
        panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
        pinnedPanelsById: { spectrum: { width: 640, height: 260 } },
      },
    });

    expect(next.pinnedPanelsById).toEqual({ spectrum: { width: 640, height: 260 } });
  });

  it("normalizes missing pinned panel sizes from older views", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_VIEW",
      payload: {
        tree: DEFAULT_WORKSPACE_STATE.tree,
        panelsById: DEFAULT_WORKSPACE_STATE.panelsById,
        panelOrder: DEFAULT_WORKSPACE_STATE.panelOrder,
        panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
      },
    });

    expect(next.pinnedPanelsById).toEqual({});
  });

  it("clears fullscreenId", () => {
    const s = { ...DEFAULT_WORKSPACE_STATE, fullscreenId: "levelMeter" };
    const next = workspaceReducer(s, {
      type: "SET_VIEW",
      payload: {
        tree: DEFAULT_WORKSPACE_STATE.tree,
        panelsById: DEFAULT_WORKSPACE_STATE.panelsById,
        panelOrder: DEFAULT_WORKSPACE_STATE.panelOrder,
        panelControlsById: DEFAULT_WORKSPACE_STATE.panelControlsById,
      },
    });
    expect(next.fullscreenId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// SET_PANEL_PINNED
// ---------------------------------------------------------------------------

describe("SET_PANEL_PINNED", () => {
  it("stores a panel's pinned pixel size", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_PANEL_PINNED",
      payload: { id: "spectrum", size: { width: 640, height: 260 } },
    });

    expect(next.pinnedPanelsById).toEqual({ spectrum: { width: 640, height: 260 } });
  });

  it("preserves sub-pixel pinned sizes from DOM measurements", () => {
    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_PANEL_PINNED",
      payload: { id: "spectrum", size: { width: 640.5, height: 260.25 } },
    });

    expect(next.pinnedPanelsById).toEqual({ spectrum: { width: 640.5, height: 260.25 } });
  });

  it("removes a panel's pinned pixel size", () => {
    const stateWithPin = {
      ...DEFAULT_WORKSPACE_STATE,
      pinnedPanelsById: { spectrum: { width: 640, height: 260 } },
    };
    const next = workspaceReducer(stateWithPin, {
      type: "SET_PANEL_PINNED",
      payload: { id: "spectrum", size: null },
    });

    expect(next.pinnedPanelsById).toEqual({});
  });

  it("refreshes split ratios from current layout snapshots when unpinning", () => {
    const tree = split("h", [leaf(["spectrum"]), leaf(["stats"])], [0.5, null]);
    const stateWithPin = state(tree, {
      pinnedPanelsById: { spectrum: { width: 360, height: 260 } },
    });

    const next = workspaceReducer(stateWithPin, {
      type: "SET_PANEL_PINNED",
      payload: {
        id: "spectrum",
        size: null,
        splitSnapshots: [
          {
            path: [],
            childIdx: 0,
            mode: "unpin",
            children: [
              { childIdx: 0, sizePx: 360 },
              { childIdx: 1, sizePx: 540 },
            ],
          },
        ],
      },
    });

    expect(next.pinnedPanelsById).toEqual({});
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[0]).toBe(0.4);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[1]).toBe(0.6);
  });

  it("normalizes sibling ratios against remaining space when pinning", () => {
    const tree = split(
      "h",
      [leaf(["levelMeter"]), leaf(["spectrum"]), leaf(["stats"])],
      [0.14, null, 0.18]
    );
    const next = workspaceReducer(state(tree), {
      type: "SET_PANEL_PINNED",
      payload: {
        id: "spectrum",
        size: { width: 680, height: 260 },
        splitSnapshots: [
          {
            path: [],
            childIdx: 1,
            mode: "pin",
            children: [
              { childIdx: 0, sizePx: 140 },
              { childIdx: 1, sizePx: 680 },
              { childIdx: 2, sizePx: 180 },
            ],
          },
        ],
      },
    });

    expect(next.pinnedPanelsById.spectrum).toEqual({ width: 680, height: 260 });
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[0]).toBeCloseTo(140 / 320);
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[1]).toBeNull();
    expect(/** @type {AnyTreeNode} */ (next.tree).sizes[2]).toBeCloseTo(180 / 320);
  });
});

// ---------------------------------------------------------------------------
// SET_PANEL_CONTROLS
// ---------------------------------------------------------------------------

describe("SET_PANEL_CONTROLS_FOR_PANEL", () => {
  it("updates one panel's controls", () => {
    const nextControls = {
      vectorscopePair: { x: 0, y: 1 },
      spectrumChannel: { type: "pair", x: 0, y: 1 },
      spectrumView: "combined",
      spectrumMaxDecay: false,
      statsVisibleIds: [],
      statsOrder: STATS_CANONICAL_ORDER,
      loudnessHistoryVisibleLayerIds: [],
    };

    const next = workspaceReducer(DEFAULT_WORKSPACE_STATE, {
      type: "SET_PANEL_CONTROLS_FOR_PANEL",
      payload: { id: "levelMeter", panelControls: nextControls },
    });

    expectPanelControlsIsolated(next.panelControlsById.levelMeter, nextControls);
    expect(next.panelControlsById.loudness).toEqual(
      DEFAULT_WORKSPACE_STATE.panelControlsById.loudness
    );
  });

  it("resets only the requested panel instance", () => {
    const state = {
      ...DEFAULT_WORKSPACE_STATE,
      panelControlsById: {
        ...DEFAULT_WORKSPACE_STATE.panelControlsById,
        levelMeter: {
          ...DEFAULT_WORKSPACE_STATE.panelControlsById.levelMeter,
          levelMeterMode: "rms",
        },
        loudness: {
          ...DEFAULT_WORKSPACE_STATE.panelControlsById.loudness,
          loudnessReferenceLufs: -14,
        },
      },
    };

    const next = workspaceReducer(state, {
      type: "RESET_PANEL_CONTROLS_FOR_PANEL",
      payload: { id: "levelMeter" },
    });

    // RESET_PANEL_CONTROLS_FOR_PANEL resets to the row defaults (DEFAULT_PANEL_CONTROLS), not the
    // first-run tuned values levelMeter starts with in DEFAULT_WORKSPACE_STATE.
    expect(next.panelControlsById.levelMeter).toEqual(
      normalizePanelControls(DEFAULT_PANEL_CONTROLS)
    );
    expect(
      /** @type {Record<string, unknown>} */ (next.panelControlsById.loudness).loudnessReferenceLufs
    ).toBe(-14);
  });
});

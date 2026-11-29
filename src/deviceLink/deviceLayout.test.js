import { describe, expect, it } from "vitest";
import { buildDeviceLayout, deviceFrameWidths, resolveSplitPixels } from "./deviceLayout.js";

const title = (moduleId) => ({ levelMeter: "Level Meter", stats: "Stats" })[moduleId] ?? moduleId;
const leaf = (...tabs) => ({ type: "leaf", tabs, activeTab: tabs[0] });
const split = (direction, children, sizes = children.map(() => null)) => ({
  type: "split",
  direction,
  children,
  sizes,
});
const panels = (entries) =>
  Object.fromEntries(entries.map(([id, moduleId, extra]) => [id, { id, moduleId, ...extra }]));

/** @returns {any} a layout or an error; each test knows which it expects. */
function layoutOf(state, limits) {
  return buildDeviceLayout({
    state,
    width: 1000,
    height: 600,
    dividerPx: 0,
    limits,
    moduleTitle: title,
  });
}

describe("resolveSplitPixels", () => {
  it("shares a split like the desktop: fractions, automatic shares and pinned pixels", () => {
    expect(
      resolveSplitPixels({ sizes: [0.25, 0.75], pinnedPx: [], containerPx: 1000, dividerPx: 0 })
    ).toEqual([250, 750]);
    expect(
      resolveSplitPixels({ sizes: [null, null], pinnedPx: [], containerPx: 1000, dividerPx: 0 })
    ).toEqual([500, 500]);
    // A pinned child keeps its pixels; the others share what is left.
    expect(
      resolveSplitPixels({
        sizes: [null, null, null],
        pinnedPx: [200, null, null],
        containerPx: 1000,
        dividerPx: 0,
      })
    ).toEqual([200, 400, 400]);
  });
});

describe("buildDeviceLayout", () => {
  it("translates splits, sizes and active tabs", () => {
    const state = {
      tree: split(
        "h",
        [leaf("a"), split("v", [leaf("b", "c"), leaf("d")], [0.3, 0.7])],
        [0.4, 0.6]
      ),
      panelsById: panels([
        ["a", "levelMeter"],
        ["b", "stats"],
        ["c", "spectrum"],
        ["d", "loudness", { customTitle: "Program" }],
      ]),
    };
    state.tree.children[1].children[0].activeTab = "c";
    const result = layoutOf(state);
    expect(result.layout).toEqual({
      split: "row",
      ratios: [0.4, 0.6],
      children: [
        { panel: 1 },
        { split: "column", ratios: [0.3, 0.7], children: [{ panel: 2 }, { panel: 3 }] },
      ],
    });
    expect(result.panels).toEqual([
      { id: 1, panelId: "a", moduleId: "levelMeter", title: "Level Meter" },
      { id: 2, panelId: "c", moduleId: "spectrum", title: "spectrum" },
      { id: 3, panelId: "d", moduleId: "loudness", title: "Program" },
    ]);
  });

  it("skips empty leaves and collapses a split left with one child", () => {
    const state = {
      tree: split("h", [leaf("gone"), split("v", [leaf("a"), leaf("missing")])]),
      panelsById: panels([["a", "stats"]]),
    };
    expect(layoutOf(state)).toEqual({
      layout: { panel: 1 },
      panels: [{ id: 1, panelId: "a", moduleId: "stats", title: "Stats" }],
    });
  });

  it("shows only the panel the desktop has in fullscreen", () => {
    const state = {
      tree: split("h", [leaf("a"), leaf("b")]),
      panelsById: panels([
        ["a", "levelMeter"],
        ["b", "stats"],
      ]),
      fullscreenId: "b",
    };
    expect(layoutOf(state).layout).toEqual({ panel: 1 });
    expect(layoutOf(state).panels[0].panelId).toBe("b");
  });

  it("explains a layout beyond the limits the display reports", () => {
    const ids = ["a", "b", "c"];
    const state = {
      tree: split(
        "h",
        ids.map((id) => leaf(id))
      ),
      panelsById: panels(ids.map((id) => [id, "stats"])),
    };
    expect(layoutOf(state, { maxPanels: 2 })).toEqual({
      error: "This layout has 3 panels; this display shows up to 2",
    });
    expect(layoutOf(state, { maxChildren: 2 })).toEqual({
      error: "This layout is too complex for this display",
    });
    expect(layoutOf(state, { maxPanels: 32, maxChildren: 8 }).panels).toHaveLength(3);
  });
});

describe("deviceFrameWidths", () => {
  it("shares a row's width by ratio after the gaps, as the display lays it out", () => {
    const widths = deviceFrameWidths({
      split: "row",
      ratios: [0.25, 0.75],
      children: [
        { panel: 1 },
        { split: "column", ratios: [0.5, 0.5], children: [{ panel: 2 }, { panel: 3 }] },
      ],
    });
    // The body is 784 px wide; one 4 px gap leaves 780.
    expect(widths.get(1)).toBe(195);
    expect(widths.get(2)).toBe(585);
    expect(widths.get(3)).toBe(585);
    expect(deviceFrameWidths({ panel: 1 }).get(1)).toBe(784);
  });
});

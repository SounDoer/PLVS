import { describe, expect, it } from "vitest";
import {
  buildDeviceLayout,
  deviceFrameSizes,
  deviceLayoutSignature,
  resolveSplitPixels,
} from "./layout.js";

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
    expect(layoutOf({ tree: leaf("removed"), panelsById: {} })).toEqual({
      error: "No Panels in This Layout",
    });
    const ids = ["a", "b", "c"];
    const state = {
      tree: split(
        "h",
        ids.map((id) => leaf(id))
      ),
      panelsById: panels(ids.map((id) => [id, "stats"])),
    };
    expect(layoutOf(state, { maxPanels: 2 })).toEqual({
      error: "Too Many Panels\nThis display supports up to 2 panels.",
    });
    expect(layoutOf(state, { maxChildren: 2 })).toEqual({
      error: "Layout Too Complex\nChoose a simpler Preset in PLVS.",
    });
    expect(layoutOf(state, { maxPanels: 32, maxChildren: 8 }).panels).toHaveLength(3);
  });

  it("explains a module's panels beyond those the display draws, in their place", () => {
    const ids = ["a", "b", "c"];
    const state = {
      tree: split(
        "h",
        ids.map((id) => leaf(id))
      ),
      panelsById: panels([
        ["a", "waveform"],
        ["b", "stats"],
        ["c", "waveform"],
      ]),
    };
    const result = buildDeviceLayout({
      state,
      width: 1000,
      height: 600,
      dividerPx: 10,
      modulePanels: { waveform: 1 },
      moduleTitle: (id) => (id === "waveform" ? "Waveform" : "Stats"),
    });
    if ("error" in result) throw new Error(result.error);
    expect(result.panels.map((panel) => panel.message)).toEqual([
      undefined,
      undefined,
      "This display supports up to 1 Waveform panel.",
    ]);
  });
});

describe("deviceLayoutSignature", () => {
  const atWidth = (state, width) =>
    deviceLayoutSignature(
      buildDeviceLayout({ state, width, height: 600, dividerPx: 0, moduleTitle: title })
    );
  const state = (pinnedPanelsById) => ({
    tree: split("h", [leaf("a"), leaf("b")], [0.5, 0.5]),
    panelsById: panels([
      ["a", "levelMeter"],
      ["b", "stats"],
    ]),
    pinnedPanelsById,
  });

  it("changes with the window's width when a pinned panel holds its pixels", () => {
    const pinned = state({ a: { width: 200 } });
    // 200 px is a fifth of 1000 px but a quarter of 800 px.
    expect(atWidth(pinned, 1000)).not.toBe(atWidth(pinned, 800));
    expect(atWidth(pinned, 1000)).toBe(atWidth(pinned, 1000));
  });

  it("stays the same across widths when every split is a fraction", () => {
    expect(atWidth(state({}), 1000)).toBe(atWidth(state({}), 800));
  });
});

describe("deviceFrameSizes", () => {
  it("shares a row's width by ratio after the gaps, as the display lays it out", () => {
    const sizes = deviceFrameSizes({
      split: "row",
      ratios: [0.25, 0.75],
      children: [
        { panel: 1 },
        { split: "column", ratios: [0.5, 0.5], children: [{ panel: 2 }, { panel: 3 }] },
      ],
    });
    // The body is 784 px wide; one 4 px gap leaves 780.
    expect(sizes.get(1).width).toBe(195);
    expect(sizes.get(2).width).toBe(585);
    expect(sizes.get(3).width).toBe(585);
    expect(deviceFrameSizes({ panel: 1 }).get(1)).toEqual({ width: 784, height: 416 });
  });

  it("uses the body and gap the display reports", () => {
    const sizes = deviceFrameSizes(
      { split: "row", ratios: [0.5, 0.5], children: [{ panel: 1 }, { panel: 2 }] },
      { body: { width: 310, height: 200 }, gap: 10 }
    );
    expect(sizes.get(2)).toEqual({ width: 150, height: 200 });
  });

  it("assigns leftover split pixels to the last child as the firmware does", () => {
    const sizes = deviceFrameSizes(
      { split: "row", ratios: [1, 1, 1], children: [{ panel: 1 }, { panel: 2 }, { panel: 3 }] },
      { body: { width: 105, height: 100 }, gap: 4 }
    );
    expect([...sizes.values()].map(({ width }) => width)).toEqual([32, 32, 33]);
  });
});

import splits from "../../../fixtures/display-splits.json";
describe("display split parity", () => {
  it.each(splits)("allocates $span pixels by $ratios", ({ span, ratios, lengths }) => {
    const children = ratios.map((_, panel) => ({ panel }));
    const sizes = deviceFrameSizes(
      { split: "row", ratios, children },
      { body: { width: span + 4 * (children.length - 1), height: 200 }, gap: 4 }
    );
    expect([...sizes.values()].map(({ width }) => width)).toEqual(lengths);
  });
  it("keeps the nested column visible when a pin consumes the desktop width", () => {
    const { layout } = layoutOf({
      tree: split("h", [leaf("a"), split("v", [leaf("b"), leaf("c")])]),
      panelsById: panels([
        ["a", "stats"],
        ["b", "spectrum"],
        ["c", "stats"],
      ]),
      pinnedPanelsById: { a: { width: 1001 } },
    });
    expect(layout.ratios).toEqual([1, 0]);
    expect([...deviceFrameSizes(layout).values()]).toEqual([
      { width: 390, height: 416 },
      { width: 390, height: 206 },
      { width: 390, height: 206 },
    ]);
  });
});

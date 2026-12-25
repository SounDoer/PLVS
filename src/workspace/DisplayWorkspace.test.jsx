/** @vitest-environment jsdom */
import { fireEvent, render, within } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { DisplayWorkspace } from "./DisplayWorkspace.jsx";
import { displayLayout } from "./displayLayout.js";
import { resolveInterfacePreferences, UI_PREFERENCES } from "../preferences/data.js";
import { applyLayoutToDocument, applyThemeToDocument } from "../preferences/applyDocumentTheme.js";
import { buildStatsMetrics } from "../lib/statsCatalog.js";
import { SHOW_PANEL_TITLE_ICON } from "../lib/shellLayout.js";

// Fail even on transitive imports. No desktop provider or boot globals are installed.
vi.mock("../persistence/index.js", () => {
  throw Error("display imported persistence");
});
vi.mock("../ipc/env.js", () => {
  throw Error("display imported platform");
});
vi.mock("./WorkspaceContext.jsx", () => {
  throw Error("display imported editor");
});
vi.mock("@tauri-apps/api/core", () => {
  throw Error("display imported Tauri");
});

const leaf = (...tabs) => ({ type: "leaf", tabs, activeTab: tabs[0] });
const host = {
  tree: {
    type: "split",
    direction: "h",
    sizes: [null, null],
    children: [leaf("a", "b"), leaf("c")],
  },
  panelOrder: ["a", "b", "c", "private"],
  panelsById: Object.fromEntries(
    ["a", "b", "c", "private"].map((id) => [id, { id, moduleId: "stats", customTitle: id }])
  ),
  pinnedPanelsById: { a: { width: 100 } },
};
const measure = { width: 404, height: 200, dividerPx: 4 };
const audio = { integrated: -18 };
const data = {
  frameData: { displayAudio: audio },
  historyData: { selectedOffset: -1, histSourceList: [] },
  metricsData: { statsMetrics: buildStatsMetrics(audio) },
  panelChromeData: {},
};
it("isolates viewer choices, keeps pin proportions and drops removed tabs", () => {
  const original = structuredClone(host);
  const state = displayLayout(host, measure);
  expect(state.tree.sizes).toEqual([0.25, 0.75]);
  expect(JSON.stringify(state)).not.toContain("private");
  const viewer = () => render(<DisplayWorkspace {...data} state={state} />);
  const a = viewer(),
    b = viewer();
  const tab = (view, name) => within(view.container).getByRole("tab", { name });
  expect(Boolean(tab(a, "a").querySelector('[data-panel-icon="stats"]'))).toBe(
    SHOW_PANEL_TITLE_ICON
  );
  fireEvent.click(tab(a, "b"));
  expect(tab(a, "b").getAttribute("aria-selected")).toBe("true");
  expect(tab(b, "a").getAttribute("aria-selected")).toBe("true");
  fireEvent.click(within(a.container).getAllByLabelText("enlarge panel")[0]);
  expect(a.container.querySelector("[inert]")).toBeTruthy();
  expect(b.container.querySelector("[inert]")).toBeNull();
  expect(host).toEqual(original);
  const next = displayLayout({ ...host, tree: leaf("a") }, measure);
  a.rerender(<DisplayWorkspace {...data} state={next} />);
  expect(a.container.querySelector("[data-ui-panel]").getAttribute("data-ui-panel")).toBe("a");
  expect(a.container.querySelector("[inert]")).toBeNull();
  expect(a.container.querySelector('[aria-label="restore layout"]')).toBeNull();
});

it("uses the host size and theme without loading viewer preferences", () => {
  const prefs = resolveInterfacePreferences(UI_PREFERENCES, "large");
  applyLayoutToDocument(prefs);
  const theme = applyThemeToDocument("plvs-dark");
  expect(document.documentElement.style.getPropertyValue("--ui-font-m")).toBe(
    prefs.scale.fontM + "px"
  );
  expect(document.documentElement.dataset.theme).toBe(theme.id);
});

it("resolves each cross-axis pin within its parent, including a tab hidden on the host", () => {
  const state = displayLayout(
    {
      ...host,
      tree: {
        ...host.tree,
        children: [
          leaf("a"),
          {
            type: "split",
            direction: "v",
            sizes: [null, null],
            children: [leaf("c", "b"), leaf("private")],
          },
        ],
      },
      pinnedPanelsById: {
        a: { width: 100, height: 150 },
        b: { width: 120, height: 80 },
        private: { width: 300 },
      },
    },
    measure
  );
  const viewer = render(<DisplayWorkspace {...data} state={state} />);
  const style = (id) =>
    viewer.container.querySelector('[data-ui-panel="' + id + '"]').getAttribute("style");
  expect(style("a")).toContain("height: 75%");
  expect(style("c")).toContain("width: 40%");
  fireEvent.click(within(viewer.container).getByRole("tab", { name: "b" }));
  expect(style("b")).toContain("width: 40%");
});

it("keeps the host's unused space when every panel of a split is pinned", () => {
  const pinned = { a: { width: 200 }, c: { width: 200 } };
  const flex = (width) => {
    const state = displayLayout(
      { ...host, pinnedPanelsById: pinned },
      { width, height: 200, dividerPx: 4 }
    );
    const { container } = render(<DisplayWorkspace {...data} state={state} />);
    return ["a", "c"].map((id) =>
      container.querySelector(`[data-ui-panel="${id}"]`).getAttribute("style")
    );
  };
  for (const style of flex(804)) expect(style).toContain("calc(25% ");
  for (const style of flex(404)) expect(style).toContain("calc(50% ");
});

it("keeps drawing a Spectrum panel while it is enlarged", () => {
  const state = displayLayout(
    { tree: leaf("s"), panelOrder: ["s"], panelsById: { s: { id: "s", moduleId: "spectrum" } } },
    measure
  );
  const { container } = render(<DisplayWorkspace {...data} state={state} />);
  const before = container.querySelectorAll("svg").length;
  expect(before).toBeGreaterThan(1);
  fireEvent.click(within(container).getByLabelText("enlarge panel"));
  expect(within(container).getByLabelText("restore layout")).toBeTruthy();
  expect(container.querySelectorAll("svg")).toHaveLength(before);
});

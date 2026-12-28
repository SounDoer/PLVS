/** @vitest-environment jsdom */
import { act, fireEvent, render, within } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { ShellHeader, ShellFooter } from "../components/ShellBars.jsx";
import { DisplayFileSummary } from "../components/FileSummaryRow.jsx";
import { DisplayWorkspace } from "./DisplayWorkspace.jsx";
import { displayLayout } from "./displayLayout.js";
import { resolveInterfacePreferences, UI_PREFERENCES } from "../preferences/data.js";
import { applyLayoutToDocument, applyThemeToDocument } from "../preferences/applyDocumentTheme.js";
import { buildStatsMetrics } from "../lib/statsCatalog.js";
import { tabForTip } from "../testing/dwell.js";
import { DELAY_MS } from "../lib/motion.js";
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
it("uses stored proportions before the first normal workspace measurement in Dock", () => {
  expect(displayLayout(host, null).tree.sizes).toEqual([null, null]);
  expect(
    displayLayout({ ...host, tree: { ...host.tree, sizes: [0.6, 0.4] } }, null).tree.sizes
  ).toEqual([0.6, 0.4]);
});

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
  expect(within(a.container).queryByRole("tab", { name: "c" })).toBeNull();
  expect(within(a.container).getByText("c")).toBeTruthy();
  expect(
    within(a.container)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"))
  ).toEqual(["enlarge panel", "enlarge panel"]);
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
  const enlarge = within(container).getByLabelText("enlarge panel");
  tabForTip(enlarge);
  const page = within(document.body);
  expect(page.getByRole("tooltip").textContent).toBe("Enlarge Panel");
  fireEvent.click(enlarge);
  expect(document.activeElement).toBe(within(container).getByLabelText("restore layout"));
  expect(page.queryByRole("tooltip")).toBeNull();
  expect(container.querySelectorAll("svg")).toHaveLength(before);
  fireEvent.click(enlarge);
  expect(document.activeElement).toBe(within(container).getByLabelText("enlarge panel"));
  expect(page.queryByRole("tooltip")).toBeNull();
});

it("keeps touch and layout changes from leaving a tip over the panel action", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { container } = render(
      <DisplayWorkspace {...data} state={displayLayout(host, measure)} />
    );
    const button = within(container).getAllByLabelText("enlarge panel")[0];
    const page = within(document.body);
    const dwell = () => act(() => vi.advanceTimersByTime(DELAY_MS));
    for (const label of ["restore layout", "enlarge panel"]) {
      fireEvent.pointerEnter(button, { pointerType: "touch" });
      fireEvent.pointerDown(button, { pointerType: "touch" });
      fireEvent.pointerMove(button, { pointerType: "touch" });
      dwell();
      expect(page.queryByRole("tooltip")).toBeNull();
      fireEvent.pointerUp(button, { pointerType: "touch" });
      fireEvent.pointerLeave(button, { pointerType: "touch" });
      // WebKit sends compatibility mouse events after the touch pointer leaves.
      fireEvent.mouseEnter(button);
      fireEvent.click(button);
      expect(button.getAttribute("aria-label")).toBe(label);
      dwell();
      expect(page.queryByRole("tooltip")).toBeNull();
    }
    // Restoring can put another button under a stationary mouse.
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    fireEvent.mouseEnter(button);
    dwell();
    expect(page.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerMove(button, { pointerType: "mouse" });
    dwell();
    expect(page.getByRole("tooltip").textContent).toBe("Enlarge Panel");
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    expect(page.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerMove(button, { pointerType: "mouse" });
    dwell();
    fireEvent.click(button);
    expect(page.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerMove(button, { pointerType: "mouse" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(button.getAttribute("aria-label")).toBe("enlarge panel");
    dwell();
    expect(page.queryByRole("tooltip")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("switches tabs by keyboard locally and restores even after the plot loses focus", () => {
  const state = displayLayout(host, measure);
  const { container } = render(<DisplayWorkspace {...data} state={state} />);
  const view = within(container);
  const first = view.getByRole("tab", { name: "a" });
  const second = view.getByRole("tab", { name: "b" });
  expect(second.tabIndex).toBe(-1);
  fireEvent.keyDown(first, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(second);
  expect(second.tabIndex).toBe(0);
  expect(second.getAttribute("aria-selected")).toBe("true");
  fireEvent.click(view.getAllByLabelText("enlarge panel")[0]);
  fireEvent.keyDown(second, { key: "ArrowRight" });
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-selected")).toBe("true");
  first.blur();
  fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
  expect(view.getByLabelText("restore layout")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(view.queryByLabelText("restore layout")).toBeNull();
  expect(view.getAllByLabelText("enlarge panel")).toHaveLength(2);
});

it("reveals hidden headers locally without replacing the instrument and clears an empty layout", () => {
  const state = displayLayout(host, measure);
  const viewer = (hidden, layout = state) => (
    <DisplayWorkspace {...data} state={layout} panelChromeData={{ hidePanelHeaders: hidden }} />
  );
  const { container, rerender } = render(viewer(false));
  const panel = /** @type {HTMLElement} */ (container.querySelector("[data-leaf]"));
  const body = panel.querySelector("[data-leaf-body]");
  rerender(viewer(true));
  const overlay = panel.querySelector("[data-panel-header-overlay]");
  const visible = () => overlay.getAttribute("data-revealed");
  expect(visible()).toBe("false");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const point = (type, y, pointerType) =>
      fireEvent(
        body,
        Object.assign(new MouseEvent(type, { clientY: y, bubbles: true }), { pointerType })
      );
    point("pointermove", 22, "mouse");
    expect(visible()).toBe("false");
    point("pointermove", 4, "mouse");
    expect(visible()).toBe("true");
    point("pointermove", 64, "mouse");
    act(() => vi.advanceTimersByTime(DELAY_MS));
    expect(visible()).toBe("false");
    point("pointerdown", 4, "touch");
    expect(visible()).toBe("true");
    fireEvent.click(within(panel).getByRole("tab", { name: "b" }));
    fireEvent.click(within(panel).getByLabelText("enlarge panel"));
    expect(within(panel).getByLabelText("restore layout")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(visible()).toBe("false");
    rerender(viewer(false));
    expect(panel.querySelector("[data-panel-header-overlay]")).toBeNull();
    expect(panel.querySelector("[data-leaf-body]")).toBe(body);
    expect(within(panel).getByRole("tab", { name: "b", selected: true })).toBeTruthy();
    rerender(viewer(false, displayLayout({ ...host, tree: null }, measure)));
    expect(within(container).getByText("No panels")).toBeTruthy();
    expect(within(container).queryByLabelText("restore layout")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("applies the workspace History palette only to a Live Snapshot", () => {
  const state = displayLayout(host, measure);
  const view = (sourceMode, selectedOffset) => (
    <DisplayWorkspace
      {...data}
      state={state}
      historyData={{ ...data.historyData, sourceMode, selectedOffset }}
    />
  );
  const { container, rerender } = render(view("live", -1));
  const panel = container.querySelector("[data-leaf-body]");
  expect(panel.closest("[data-history]")).toBeNull();
  rerender(view("live", 0));
  expect(panel.closest("[data-history]")).toBeTruthy();
  rerender(view("file", 2));
  expect(panel.closest("[data-history]")).toBeNull();
  rerender(view("live", 2));
  expect(panel.closest("[data-history]")).toBeTruthy();
  rerender(view("live", -1));
  expect(panel.closest("[data-history]")).toBeNull();
});

it("keeps File Summary above history notices and reveals both bars at the shell edges", () => {
  const state = displayLayout(host, measure);
  const summary = (
    <DisplayFileSummary
      summary={{
        fileName: "Final.wav",
        metadata: "Stereo · 48 kHz",
        warnings: ["Layout Unknown"],
        metrics: [{ id: "integrated", label: "Integrated", value: "-19.0", unit: "LUFS" }],
      }}
    />
  );
  const view = (sourceMode, reveal = false) => (
    <DisplayWorkspace
      {...data}
      state={state}
      historyData={{ ...data.historyData, sourceMode, fileHistoryStatus: "released" }}
      autoHideControls
      header={reveal && <header>File</header>}
      footer={reveal && <footer>USB</footer>}
      summary={summary}
    />
  );
  const { container, rerender } = render(view("file"));
  const ui = within(container);
  const bar = ui.getByRole("region", { name: "File Summary" });
  expect(bar.textContent).toContain("Final.wav");
  expect(bar.textContent).toContain("-19.0 LUFS");
  expect(within(bar).getByRole("img", { name: "Layout Unknown" })).toBeTruthy();
  expect(ui.queryByRole("button")).toBeNull();
  expect(ui.getByRole("status").textContent).toContain("released");
  rerender(view("file", true));
  const header = ui.getByRole("banner");
  const footer = ui.getByRole("contentinfo");
  expect(header.parentElement === footer.parentElement).toBe(true);
  expect(header.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  rerender(view("file"));
  expect(ui.getByRole("region", { name: "File Summary" }) === bar).toBe(true);
  expect(ui.queryByRole("banner")).toBeNull();
  expect(ui.queryByRole("contentinfo")).toBeNull();
  rerender(view("live"));
  expect(ui.queryByLabelText("File Summary")).toBeNull();
});

it("shows the shared bars only when supplied and keeps status-only displays free of desktop actions", () => {
  const state = displayLayout(host, measure);
  const transport = {
    sourceMode: "live",
    state: { chromeState: "live", sourceLabel: "Live", statusLabel: "00:01:02" },
  };
  const footer = { sourceLabel: "Studio", loudnessProfileName: "Music", activePresetName: "Wide" };
  const viewer = <DisplayWorkspace {...data} state={state} />;
  const { container, rerender } = render(viewer);
  const ui = within(container);
  expect(ui.queryByRole("banner")).toBeNull();
  expect(ui.queryByRole("contentinfo")).toBeNull();
  rerender(
    <DisplayWorkspace
      {...data}
      state={state}
      header={<ShellHeader transport={{ ...transport, onPrimaryAction: vi.fn() }} />}
      footer={<ShellFooter compactLabels connection={<span>USB</span>} footer={footer} />}
    />
  );
  const header = within(ui.getByRole("banner"));
  expect(header.getByText("00:01:02")).toBeTruthy();
  expect(header.getByText("Live")).toBeTruthy();
  expect(header.queryByRole("button")).toBeNull();
  const info = within(ui.getByRole("contentinfo"));
  expect(
    info.getByText("USB").compareDocumentPosition(info.getByText("Source")) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  for (const text of Object.values(footer)) expect(info.getByText(text)).toBeTruthy();
  fireEvent.click(ui.getAllByLabelText("enlarge panel")[0]);
  expect(ui.getByLabelText("restore layout")).toBeTruthy();
  rerender(viewer);
  expect(ui.queryByRole("banner")).toBeNull();
  expect(ui.queryByRole("contentinfo")).toBeNull();
});

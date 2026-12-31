/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useWebDisplayHost } from "./useWebDisplayHost.js";
import { decodePacket } from "../webDisplay/wire.js";

const { layouts, sends, sharing } = vi.hoisted(() => ({
  layouts: [],
  sends: [],
  sharing: { notify: null },
}));
vi.mock("../ipc/webDisplayProbe.js", () => ({
  observeWebDisplay: (notify) => {
    sharing.notify = notify;
    notify({ running: true, session: "first" });
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (_, { packet, session }) => {
    sends.push([session, !!packet]);
    const config = packet && decodePacket(packet).config;
    if (config?.state.tree?.sizes) layouts.push(config.state.tree.sizes);
    return [1];
  },
}));
vi.mock("../theme/customThemesRepo.js", () => ({ listCustomThemes: () => ({}) }));
vi.mock("../theme/themeRuntime.js", () => ({
  themeRuntime: { getSnapshot: () => null, subscribe: () => () => {} },
}));

it("keeps a pinned panel from consuming its sibling on Dock entry and measures the restored workspace", async () => {
  const workspace = {
    tree: {
      type: "split",
      direction: "v",
      sizes: [null, null],
      children: ["a", "b"].map((id) => ({ type: "leaf", tabs: [id], activeTab: id })),
    },
    panelOrder: ["a", "b"],
    panelsById: { a: { id: "a", moduleId: "stats" }, b: { id: "b", moduleId: "stats" } },
    pinnedPanelsById: { a: { height: 200 } },
  };
  const data = {
    frameData: {},
    panelChromeData: {},
    historyData: { sourceMode: "live", selectedOffset: -1, histSourceList: [] },
    metricsData: {},
  };
  const observed = new Map();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(el) {
        observed.set(el, this.callback);
      }
      disconnect() {
        observed.clear();
      }
    }
  );
  vi.stubGlobal("innerHeight", 150);
  function mount(height) {
    const node = document.createElement("main");
    node.dataset.visualCaptureSurface = "workspace";
    Object.defineProperties(node, {
      clientWidth: { value: 800 },
      clientHeight: { value: height, configurable: true },
    });
    document.body.append(node);
    return node;
  }
  let root = mount(604);
  const { rerender, unmount } = renderHook(
    (suspended) => useWebDisplayHost(data, workspace, "default", suspended),
    { initialProps: false }
  );
  try {
    await waitFor(() => expect(layouts.at(-1)).toEqual([1 / 3, 2 / 3]));
    rerender(true);
    root.remove();
    data.panelChromeData = { docked: true };
    rerender(true);
    await waitFor(() => expect(layouts.length).toBeGreaterThan(1));
    expect(layouts.at(-1)).toEqual([1 / 3, 2 / 3]);
    root = mount(804);
    data.panelChromeData = { docked: false };
    rerender(false);
    await waitFor(() => expect(layouts.at(-1)).toEqual([0.25, 0.75]));
    Object.defineProperty(root, "clientHeight", { value: 404 });
    observed.get(root)();
    await waitFor(() => expect(layouts.at(-1)).toEqual([0.5, 0.5]));
  } finally {
    unmount();
    root.remove();
    vi.unstubAllGlobals();
  }
});

it("binds discovery and frames to the latest sharing session across rapid rotations", async () => {
  sends.length = 0;
  const workspace = {
    tree: { type: "leaf", tabs: ["a"], activeTab: "a" },
    panelOrder: ["a"],
    panelsById: { a: { id: "a", moduleId: "stats" } },
  };
  const data = {
    frameData: {},
    panelChromeData: {},
    historyData: { sourceMode: "live", selectedOffset: -1, histSourceList: [] },
    metricsData: {},
  };
  const { unmount } = renderHook(() => useWebDisplayHost(data, workspace, "default", true));
  try {
    await waitFor(() => expect(sends.length).toBeGreaterThanOrEqual(2));
    expect(sends.slice(0, 2)).toEqual([
      ["first", false],
      ["first", true],
    ]);
    // Two replacement notices can arrive before the dynamic import resolves.
    sends.length = 0;
    sharing.notify({ running: true, session: "obsolete" });
    sharing.notify({ running: true, session: "current" });
    await waitFor(() =>
      expect(sends.slice(0, 2)).toEqual([
        ["current", false],
        ["current", true],
      ])
    );
  } finally {
    unmount();
  }
});

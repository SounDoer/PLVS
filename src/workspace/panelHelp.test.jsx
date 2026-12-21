/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SplitLayout } from "./SplitLayout.jsx";
import { WorkspacePreviewProvider, useWorkspaceStore } from "./WorkspaceContext.jsx";
import { DragProvider } from "./DragContext.jsx";
import { HistoryDataProvider, PanelChromeProvider } from "./AudioDataContext.jsx";
import { DEFAULT_WORKSPACE_STATE } from "./constants.js";
import { normalizePanelControls } from "../lib/panelControls.js";

// Exercise both real header mounts without rendering audio plots or unrelated settings editors.
vi.mock("../components/panels/VectorscopePanel", async () => {
  const { usePanelPresentation } = await import("./AudioDataContext.jsx");
  return {
    VectorscopePanel: function TestScope() {
      const { showAxes } = usePanelPresentation();
      return <span>{showAxes ? "Scope with axes" : "Scope only"}</span>;
    },
  };
});
vi.mock("../components/PanelSettingsMenu.jsx", () => ({ PanelSettingsMenu: () => null }));

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation((media) => ({
    matches: false,
    media,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

describe.each([false, true])("panel help in fullscreen=%s", (fullscreen) => {
  it("updates and removes help with the panel's own snapshot state, including an open pin", () => {
    const state = {
      ...DEFAULT_WORKSPACE_STATE,
      tree: {
        type: /** @type {const} */ ("leaf"),
        tabs: ["vectorscope"],
        activeTab: "vectorscope",
      },
      fullscreenId: fullscreen ? "vectorscope" : null,
      panelControlsById: {
        ...DEFAULT_WORKSPACE_STATE.panelControlsById,
        vectorscope: normalizePanelControls({
          vectorscopeMode: "polarLevel",
          vectorscopePolarLevelMaxHold: "hold",
        }),
      },
    };
    const renderLayout = (selectedOffset) => (
      <HistoryDataProvider value={{ selectedOffset, running: false, hasHistoryData: false }}>
        <PanelChromeProvider value={{ hideAxesAndLabels: false }}>
          <WorkspacePreviewProvider state={state}>
            <DragProvider onDrop={vi.fn()}>
              <SplitLayout />
            </DragProvider>
          </WorkspacePreviewProvider>
        </PanelChromeProvider>
      </HistoryDataProvider>
    );
    const { rerender } = render(renderLayout(-1));
    const trigger = screen.getByRole("button", { name: "Shortcuts and gestures" });
    const actions = screen.getAllByRole("button").map((button) => button.dataset.uiPart);
    const fullscreenIndex = actions.indexOf("fullscreen");
    expect(fullscreenIndex).toBeGreaterThanOrEqual(0);
    expect(actions.slice(fullscreenIndex, fullscreenIndex + (fullscreen ? 2 : 3))).toEqual(
      fullscreen ? ["fullscreen", "help"] : ["fullscreen", "help", "close"]
    );
    fireEvent.click(trigger);
    expect(screen.getByText("Clear Max Hold")).toBeTruthy();
    fireEvent.pointerDown(trigger.closest(".compact-actions"), { button: 0 });
    expect(screen.queryByRole("dialog", { name: "Panel gestures" })).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByText("Clear Max Hold")).toBeTruthy();
    rerender(renderLayout(0));
    expect(screen.queryByRole("button", { name: "Shortcuts and gestures" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Panel gestures" })).toBeNull();
    rerender(renderLayout(-1));
    expect(
      screen.getByRole("button", { name: "Shortcuts and gestures" }).getAttribute("aria-pressed")
    ).toBe("false");
    expect(screen.queryByRole("dialog", { name: "Panel gestures" })).toBeNull();
  });
});

it("Escape closes help without exiting fullscreen", () => {
  /** @type {any} */
  let workspace;
  function Actions() {
    workspace = useWorkspaceStore();
    return null;
  }
  render(
    <HistoryDataProvider value={{ selectedOffset: -1 }}>
      <PanelChromeProvider value={{}}>
        <WorkspacePreviewProvider
          state={{
            ...DEFAULT_WORKSPACE_STATE,
            tree: { type: "leaf", tabs: ["vectorscope"], activeTab: "vectorscope" },
            panelControlsById: {
              ...DEFAULT_WORKSPACE_STATE.panelControlsById,
              vectorscope: normalizePanelControls({ vectorscopeMode: "lissajous" }),
            },
          }}
        >
          <Actions />
          <DragProvider onDrop={vi.fn()}>
            <SplitLayout />
          </DragProvider>
        </WorkspacePreviewProvider>
      </PanelChromeProvider>
    </HistoryDataProvider>
  );
  act(() => workspace.setFullscreen("vectorscope"));
  fireEvent.click(screen.getByRole("button", { name: "Shortcuts and gestures" }));
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Panel gestures" }), { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Panel gestures" })).toBeNull();
  expect(workspace.state.fullscreenId).toBe("vectorscope");
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => {
    document.body.dispatchEvent(escape);
  });
  expect(escape.defaultPrevented).toBe(true);
  expect(workspace.state.fullscreenId).toBeNull();
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
});

it("gives the plot the last available row and restores labels without changing the user preference", () => {
  let resize;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        this.notify = callback;
      }
      observe(node) {
        if (node.parentElement?.hasAttribute("data-leaf-body")) {
          resize = (height) => act(() => this.notify([{ contentRect: { height } }]));
        }
      }
      disconnect() {}
    }
  );
  try {
    const state = {
      ...DEFAULT_WORKSPACE_STATE,
      tree: {
        type: /** @type {const} */ ("leaf"),
        tabs: ["vectorscope"],
        activeTab: "vectorscope",
      },
    };
    const layout = (hideAxesAndLabels) => (
      <HistoryDataProvider value={{ selectedOffset: -1 }}>
        <PanelChromeProvider value={{ hideAxesAndLabels }}>
          <WorkspacePreviewProvider state={state}>
            <DragProvider onDrop={vi.fn()}>
              <SplitLayout />
            </DragProvider>
          </WorkspacePreviewProvider>
        </PanelChromeProvider>
      </HistoryDataProvider>
    );
    const { rerender } = render(layout(false));
    expect(screen.getByText("Scope with axes")).toBeTruthy();
    resize(0);
    expect(screen.getByText("Scope only")).toBeTruthy();
    resize(1);
    expect(screen.getByText("Scope with axes")).toBeTruthy();
    rerender(layout(true));
    resize(100);
    expect(screen.getByText("Scope only")).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

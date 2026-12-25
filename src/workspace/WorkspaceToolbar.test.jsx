/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import { ModulesPopoverContent } from "./WorkspaceToolbar.jsx";
import {
  useWorkspaceStore,
  WorkspacePreviewProvider,
  WorkspaceProvider,
} from "./WorkspaceContext.jsx";
import { DragProvider } from "./DragContext.jsx";
import { MetricsDataProvider } from "./AudioDataContext.jsx";
import { LeafView } from "./LeafView.jsx";
import { SplitLayout } from "./SplitLayout.jsx";
import { DEFAULT_WORKSPACE_STATE } from "./constants.js";
import { LoudnessProfileProvider } from "../hooks/LoudnessProfileContext.jsx";
import { workspaceStore } from "../persistence/index.js";

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }) => children,
  motion: {
    div: ({ children, ...props }) => <div {...props}>{children}</div>,
  },
  Reorder: {
    Group: ({ children, role, "aria-label": ariaLabel, className }) => (
      <div role={role} aria-label={ariaLabel} className={className}>
        {children}
      </div>
    ),
    Item: ({ children, className }) => <div className={className}>{children}</div>,
  },
  useDragControls: () => ({ start: () => {} }),
  useReducedMotion: () => false,
}));

describe("ModulesPopoverContent", () => {
  beforeEach(() => {
    workspaceStore.reset();
  });

  it("shows the panel icon beside existing panel names", () => {
    render(
      <WorkspaceProvider>
        <ModulesPopoverContent />
      </WorkspaceProvider>
    );

    const row = screen.getByText("Level Meter").closest(".group");
    expect(row?.querySelector("svg")).toBeTruthy();
  });

  it("asks for confirmation before resetting the layout from the header", () => {
    render(
      <WorkspaceProvider>
        <ModulesPopoverContent />
      </WorkspaceProvider>
    );

    const resetAtDefaults = screen.getByRole("button", { name: "Reset layout" });
    expect(/** @type {HTMLButtonElement} */ (resetAtDefaults).disabled).toBe(true);
    expect(resetAtDefaults.closest("header")?.textContent).toBe("Panels");
    fireEvent.click(screen.getByLabelText("Delete Level Meter"));
    fireEvent.click(screen.getByLabelText("Confirm delete Level Meter"));
    fireEvent.click(screen.getByRole("button", { name: "Reset layout" }));
    const dialog = screen.getByRole("alertdialog", { name: "Reset Panel Layout?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Level Meter")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reset layout" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset Layout" })
    );
    expect(screen.getByText("Level Meter")).toBeTruthy();
  });

  it("arms delete on the panel trash before removing", () => {
    render(
      <WorkspaceProvider>
        <ModulesPopoverContent />
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByLabelText("Delete Level Meter"));
    expect(screen.getByLabelText("Confirm delete Level Meter")).toBeTruthy();
    expect(screen.getByText("Level Meter")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Confirm delete Level Meter"));
    expect(screen.queryByText("Level Meter")).toBeNull();
  });

  it("swaps to a full Add Panel view instead of nesting a popover", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <ModulesPopoverContent />
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));

    expect(screen.getByText("Add Panel")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByLabelText("Delete Level Meter")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add Panel" })).toBeNull();
  });

  it("stays on the Add Panel view after a selection, then returns to the list via Back", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <ModulesPopoverContent />
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));
    fireEvent.click(screen.getByRole("button", { name: "Stereo Map" }));

    // A second add can follow immediately, without reopening the picker.
    expect(screen.getByText("Add Panel")).toBeTruthy();
    expect(screen.queryByLabelText("Delete Level Meter")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByLabelText("Delete Level Meter")).toBeTruthy();
    // Stereo Map is already in the first-run workspace, so adding another gives the second
    // unnamed instance its disambiguating "2" suffix.
    expect(screen.getByLabelText("Delete Stereo Map 2")).toBeTruthy();
  });

  it("starts a create-drag from a module row's grip icon without triggering Add", () => {
    const onDrop = vi.fn();
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={onDrop}>
          <ModulesPopoverContent />
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));
    const grip = screen.getByRole("button", { name: "Drag Waveform to place" });

    fireEvent.mouseDown(grip, { clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 108, clientY: 100 });

    // The invalid-target hint resolves the module's title from MODULE_REGISTRY, proving the grip
    // started a `{ kind: 'create', moduleId }` drag rather than reusing the tab-move path.
    expect(screen.getByText("Waveform · No Drop Target")).toBeTruthy();
    expect(onDrop).not.toHaveBeenCalled();

    fireEvent.mouseUp(window, { clientX: 108, clientY: 100 });
  });

  it("cancels a create-drag when the window loses focus", () => {
    const onDrop = vi.fn();
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={onDrop}>
          <ModulesPopoverContent />
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));
    const grip = screen.getByRole("button", { name: "Drag Waveform to place" });
    fireEvent.mouseDown(grip, { clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 108, clientY: 100 });
    expect(screen.getByText("Waveform · No Drop Target")).toBeTruthy();

    fireEvent(window, new Event("blur"));
    expect(screen.queryByText("Waveform · No Drop Target")).toBeNull();

    fireEvent.mouseMove(window, { clientX: 120, clientY: 100 });
    fireEvent.mouseUp(window, { clientX: 120, clientY: 100 });
    expect(screen.queryByText("Waveform · No Drop Target")).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });
});

describe("adding a panel during fullscreen", () => {
  const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");

  afterEach(() => {
    if (originalHitTest) Object.defineProperty(document, "elementsFromPoint", originalHitTest);
    else delete document.elementsFromPoint;
  });

  function ToolbarAndLayout() {
    const { addPanelAt } = useWorkspaceStore();
    return (
      <DragProvider onDrop={(payload, drop) => addPanelAt(payload.moduleId, drop)}>
        <ModulesPopoverContent />
        <MetricsDataProvider value={{ statsMetrics: [] }}>
          <LoudnessProfileProvider>
            <SplitLayout />
          </LoudnessProfileProvider>
        </MetricsDataProvider>
      </DragProvider>
    );
  }

  function openAddPanel() {
    const { container } = render(
      <WorkspacePreviewProvider
        state={{
          ...DEFAULT_WORKSPACE_STATE,
          tree: { type: "leaf", tabs: ["stats"], activeTab: "stats" },
          panelOrder: ["stats"],
          fullscreenId: "stats",
        }}
      >
        <ToolbarAndLayout />
      </WorkspacePreviewProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeTruthy();
    return container;
  }

  it("keeps the picker open and reveals the panel added by selection", () => {
    const container = openAddPanel();
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));

    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull();
    expect(container.querySelectorAll("[data-leaf]")).toHaveLength(2);
  });

  it.each(["drop", "cancel"])(
    "reveals drop targets on the first drag movement before %s",
    (end) => {
      const container = openAddPanel();
      const leaf = container.querySelector("[data-leaf]");
      const body = leaf.querySelector("[data-leaf-body]");
      vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 30, 200, 100));
      const hitTest = vi.fn(() => (getComputedStyle(leaf).visibility === "hidden" ? [] : [leaf]));
      Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: hitTest });

      const grip = screen.getByRole("button", { name: "Drag Stats to place" });
      fireEvent.mouseDown(grip, { clientX: 100, clientY: 90 });
      fireEvent.mouseMove(window, { clientX: 102, clientY: 90 });
      expect(hitTest).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeTruthy();

      fireEvent.mouseMove(window, { clientX: 190, clientY: 90 });
      expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull();
      expect(screen.getByText("Place Right")).toBeTruthy();
      expect(container.querySelectorAll("[data-leaf]")).toHaveLength(1);

      if (end === "cancel") fireEvent.keyDown(grip, { key: "Escape" });
      fireEvent.mouseUp(window, { clientX: 190, clientY: 90 });
      expect(screen.queryByText("Place Right")).toBeNull();
      expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull();
      expect(container.querySelectorAll("[data-leaf]")).toHaveLength(end === "drop" ? 2 : 1);
    }
  );
});

describe("panel placement preview", () => {
  beforeEach(() => {
    workspaceStore.reset();
  });

  function renderStatsLeaf(onDrop = vi.fn()) {
    const view = render(
      <WorkspaceProvider>
        <DragProvider onDrop={onDrop}>
          <MetricsDataProvider value={{ statsMetrics: [] }}>
            <LoudnessProfileProvider>
              <LeafView node={{ type: "leaf", tabs: ["stats"], activeTab: "stats" }} path={[]} />
            </LoudnessProfileProvider>
          </MetricsDataProvider>
        </DragProvider>
      </WorkspaceProvider>
    );
    const leaf = view.container.querySelector("[data-leaf]");
    const body = view.container.querySelector("[data-leaf-body]");
    const tabs = view.container.querySelector("[data-leaf-tabs]");
    leaf.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        right: 200,
        top: 0,
        bottom: 130,
        width: 200,
        height: 130,
      });
    body.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        right: 200,
        top: 30,
        bottom: 130,
        width: 200,
        height: 100,
      });
    tabs.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        right: 200,
        top: 0,
        bottom: 30,
        width: 200,
        height: 30,
      });
    return { ...view, leaf, body, tabs, onDrop };
  }

  it("switches editable tabs with the keyboard and closes one without dragging the other", () => {
    const state = {
      ...DEFAULT_WORKSPACE_STATE,
      panelsById: {
        a: { id: "a", moduleId: "stats", customTitle: "Main" },
        b: { id: "b", moduleId: "stats", customTitle: "Alternate" },
      },
      panelOrder: ["a", "b"],
      tree: { type: "leaf", tabs: ["a", "b"], activeTab: "a" },
    };
    const drop = vi.fn();
    render(
      <WorkspacePreviewProvider state={state}>
        <DragProvider onDrop={drop}>
          <MetricsDataProvider value={{ statsMetrics: [] }}>
            <LoudnessProfileProvider>
              <SplitLayout />
            </LoudnessProfileProvider>
          </MetricsDataProvider>
        </DragProvider>
      </WorkspacePreviewProvider>
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: "Main" }), { key: "End" });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Alternate", selected: true })
    );
    const close = screen.getByLabelText("Close Alternate");
    fireEvent.mouseDown(close);
    fireEvent.mouseMove(window, { clientX: 30, clientY: 30 });
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    fireEvent.mouseUp(window);
    fireEvent.click(close);
    expect(screen.getByText("Main")).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByText("Alternate")).toBeNull();
    expect(drop).not.toHaveBeenCalled();
  });

  it("shows a translucent directional footprint on the first active drag movement", () => {
    const view = renderStatsLeaf();
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: vi.fn(() => [view.body, view.leaf]),
    });

    fireEvent.mouseDown(view.container.querySelector("[data-panel-title-group]"), {
      clientX: 100,
      clientY: 15,
    });
    fireEvent.mouseMove(window, { clientX: 190, clientY: 80 });

    const preview = view.container.querySelector("[data-drop-preview]");
    const hint = preview?.querySelector("[data-drop-hint]");
    expect(/** @type {HTMLElement} */ (preview)?.dataset.dropZone).toBe("right");

    expect(/** @type {HTMLElement} */ (preview)?.style.backgroundColor).toContain("transparent");

    expect(hint?.textContent).toBe("StatsPlace Right");

    expect(screen.getByText("Place Right")).toBeTruthy();
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
  });

  it("replaces the edge footprint with a pin hint and still accepts tab placement", () => {
    const view = renderStatsLeaf();
    fireEvent.click(screen.getByRole("button", { name: "Pin panel size" }));
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [view.body, view.leaf],
    });
    fireEvent.mouseDown(view.container.querySelector("[data-panel-title-group]"), {
      clientX: 100,
      clientY: 15,
    });
    fireEvent.mouseMove(window, { clientX: 190, clientY: 80 });
    expect(screen.getByText("Panel Size Is Pinned")).toBeTruthy();
    expect(view.container.querySelector("[data-drop-preview]")).toBeNull();
    fireEvent.mouseMove(window, { clientX: 120, clientY: 15 });
    expect(screen.queryByText("Panel Size Is Pinned")).toBeNull();
    fireEvent.mouseUp(window);
    expect(view.onDrop).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ zone: "tabs" })
    );
  });

  it("switches to explicit invalid feedback and refuses the drop outside a panel", () => {
    const view = renderStatsLeaf();
    const elementsFromPoint = vi.fn(() => [view.body, view.leaf]);
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: elementsFromPoint,
    });

    fireEvent.mouseDown(view.container.querySelector("[data-panel-title-group]"), {
      clientX: 100,
      clientY: 15,
    });
    fireEvent.mouseMove(window, { clientX: 190, clientY: 80 });
    elementsFromPoint.mockReturnValue([]);
    fireEvent.mouseMove(window, { clientX: 240, clientY: 160 });

    expect(view.container.querySelector("[data-drop-preview]")).toBeNull();
    expect(screen.getByText("Stats · No Drop Target")).toBeTruthy();
    expect(
      /** @type {HTMLElement} */ (document.querySelector("[data-drag-ghost]"))?.dataset.dropValid
    ).toBe("false");

    fireEvent.mouseUp(window, { clientX: 240, clientY: 160 });
    expect(view.onDrop).not.toHaveBeenCalled();
  });

  it("labels title-bar placement as a tab insertion and commits its index", () => {
    const view = renderStatsLeaf();
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: vi.fn(() => [view.tabs, view.leaf]),
    });

    fireEvent.mouseDown(view.container.querySelector("[data-panel-title-group]"), {
      clientX: 100,
      clientY: 15,
    });
    fireEvent.mouseMove(window, { clientX: 190, clientY: 15 });

    const tabHint = view.tabs.querySelector("[data-drop-hint]");

    expect(tabHint?.textContent).toBe("StatsAdd as Tab");

    expect(view.tabs.querySelector("[data-tab-insert-marker]")).toBeNull();
    fireEvent.mouseUp(window, { clientX: 190, clientY: 15 });
    expect(view.onDrop).toHaveBeenCalledWith(
      { kind: "move", id: "stats" },
      { targetPath: [], zone: "tabs", tabIndex: 1 }
    );
  });
});

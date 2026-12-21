/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FloatingPanelHostProvider } from "../../hooks/FloatingPanelHostContext.jsx";
import { useFloatingPanelDrag } from "../../hooks/useFloatingPanelDrag.js";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.jsx";
import { holdNavigationSurfaces, resetNavigationHold } from "../../uiNavigation/navigationHold.js";

function TestPopover(props) {
  return (
    <Popover {...props}>
      <PopoverTrigger>Open popover</PopoverTrigger>
      <PopoverContent>Popover content</PopoverContent>
    </Popover>
  );
}

describe("Popover", () => {
  afterEach(() => resetNavigationHold());

  it("dismisses a popover when a native editor drag takes over the mouse press", () => {
    function EditorHeader() {
      const drag = useFloatingPanelDrag({ current: null }, vi.fn());
      return (
        <div {...drag}>
          <span>Editor title</span>
          <button>Rename</button>
        </div>
      );
    }
    const startDragging = vi.fn();
    render(
      <FloatingPanelHostProvider startDragging={startDragging}>
        <EditorHeader />
        <TestPopover defaultOpen />
      </FloatingPanelHostProvider>
    );
    fireEvent.mouseDown(screen.getByText("Rename"), { button: 0 });
    expect(screen.getByText("Popover content")).toBeTruthy();
    expect(startDragging).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByText("Editor title"), { button: 0 });
    expect(screen.queryByText("Popover content")).toBeNull();
    expect(startDragging).toHaveBeenCalledOnce();
  });

  it("stays open across window blur when Agent Control opened it, until the user uses the window", () => {
    const onOpenChange = vi.fn();
    holdNavigationSurfaces();
    render(<TestPopover open onOpenChange={onOpenChange} />);

    fireEvent(window, new Event("blur"));
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.pointerDown(document.body);
    fireEvent(window, new Event("blur"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("returns focus to the named trigger after Escape inside the popover", async () => {
    render(
      <Popover>
        <PopoverTrigger>Sources</PopoverTrigger>
        <PopoverContent>
          <button>Choose input</button>
        </PopoverContent>
      </Popover>
    );
    const trigger = screen.getByRole("button", { name: "Sources" });
    trigger.focus();
    fireEvent.click(trigger);
    const action = screen.getByRole("button", { name: "Choose input" });
    action.focus();
    fireEvent.keyDown(action, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Choose input" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("closes when the application window loses focus", async () => {
    render(<TestPopover />);

    fireEvent.click(screen.getByRole("button", { name: "Open popover" }));
    expect(screen.getByText("Popover content")).toBeTruthy();

    fireEvent(window, new Event("blur"));

    await waitFor(() => expect(screen.queryByText("Popover content")).toBeNull());
  });

  it("notifies controlled consumers when the application window loses focus", () => {
    const onOpenChange = vi.fn();
    render(<TestPopover open onOpenChange={onOpenChange} />);

    fireEvent(window, new Event("blur"));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

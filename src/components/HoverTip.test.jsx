/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { installKeyboardNavigationTracking } from "../lib/keyboardNavigation.js";
import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HoverTip } from "./HoverTip.jsx";
import { IconAction } from "./ui/icon-action.jsx";

describe("HoverTip", () => {
  it.each(["wrapper", "icon"])(
    "ignores touch, drag and synthetic mouse entry on the %s but still accepts mouse hover",
    (kind) => {
      vi.useFakeTimers();
      try {
        const click = vi.fn();
        render(
          kind === "wrapper" ? (
            <HoverTip tip="Help">
              <button onClick={click}>Info</button>
            </HoverTip>
          ) : (
            <IconAction tip="Help" aria-label="info" onClick={click} />
          )
        );
        const button = screen.getByRole("button");
        const dwell = () => act(() => vi.advanceTimersByTime(300));
        fireEvent.pointerMove(button, { pointerType: "touch" });
        fireEvent.mouseEnter(button);
        fireEvent.focus(button);
        fireEvent.click(button);
        expect(click).toHaveBeenCalledOnce();
        dwell();
        expect(screen.queryByRole("tooltip")).toBeNull();
        fireEvent.pointerMove(button, { pointerType: "mouse", buttons: 1 });
        dwell();
        expect(screen.queryByRole("tooltip")).toBeNull();
        hoverForTip(button);
        expect(screen.getByRole("tooltip").textContent).toBe("Help");
        fireEvent.pointerDown(document.body, { pointerType: "touch" });
        expect(screen.queryByRole("tooltip")).toBeNull();
        fireEvent.pointerMove(button, { pointerType: "mouse" });
        fireEvent.pointerDown(button, { pointerType: "touch" });
        dwell();
        expect(screen.queryByRole("tooltip")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("keeps dwell through mouse movement and content updates but drops a replaced action", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<IconAction aria-label="copy" tip="Copy" />);
      const button = screen.getByRole("button");
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      act(() => vi.advanceTimersByTime(200));
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      rerender(<IconAction aria-label="copy" tip="Copied" />);
      act(() => vi.advanceTimersByTime(100));
      expect(screen.getByRole("tooltip").textContent).toBe("Copied");
      rerender(<IconAction aria-label="close" tip="Close" />);
      expect(screen.queryByRole("tooltip")).toBeNull();
      hoverForTip(button);
      expect(screen.getByRole("tooltip").textContent).toBe("Close");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["hover", "Tab"])(
    "waits for uninterrupted %s and clears pending or visible tips",
    (method) => {
      vi.useFakeTimers();
      const dispose = installKeyboardNavigationTracking();
      try {
        const { unmount } = render(
          <HoverTip tip="History Length">
            <button>Info</button>
          </HoverTip>
        );
        const anchor = screen.getByRole("button");
        const advance = (ms) => act(() => vi.advanceTimersByTime(ms));
        const enter = () => {
          if (method === "hover") fireEvent.pointerMove(anchor, { pointerType: "mouse" });
          else {
            fireEvent.keyDown(document, { key: "Tab" });
            fireEvent.focus(anchor);
          }
        };
        const leave = () =>
          method === "hover" ? fireEvent.pointerLeave(anchor) : fireEvent.blur(anchor);
        enter();
        advance(299);
        expect(screen.queryByRole("tooltip")).toBeNull();
        leave();
        advance(1);
        expect(screen.queryByRole("tooltip")).toBeNull();
        enter();
        advance(299);
        expect(screen.queryByRole("tooltip")).toBeNull();
        advance(1);
        expect(screen.getByRole("tooltip").textContent).toBe("History Length");
        leave();
        fireEvent.focus(anchor);
        advance(300);
        expect(screen.queryByRole("tooltip")).toBeNull();
        enter();
        fireEvent.blur(window);
        advance(300);
        expect(screen.queryByRole("tooltip")).toBeNull();
        enter();
        unmount();
        advance(300);
        expect(screen.queryByRole("tooltip")).toBeNull();
      } finally {
        dispose();
        vi.useRealTimers();
      }
    }
  );
  it("waits for a new hover after a menu suppresses its tip and restores trigger focus", () => {
    const tip = (text) => (
      <HoverTip tip={text} showOnFocus={false}>
        <button type="button">Files</button>
      </HoverTip>
    );
    const { rerender } = render(tip("Open files"));
    const trigger = screen.getByRole("button", { name: "Files" });
    hoverForTip(trigger);
    expect(screen.getByRole("tooltip")).toBeTruthy();

    rerender(tip(""));
    expect(screen.queryByRole("tooltip")).toBeNull();
    rerender(tip("Open files"));
    fireEvent.focus(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerLeave(trigger);
    hoverForTip(trigger);
    expect(screen.getByRole("tooltip")).toBeTruthy();
  });

  it("drops a mouse-only tip on window blur without requiring an anchor leave event", () => {
    render(
      <HoverTip tip="Explain me">
        <button type="button">Child</button>
      </HoverTip>
    );
    const child = screen.getByRole("button", { name: "Child" });
    hoverForTip(child);
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.blur(window);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(window);
    expect(screen.queryByRole("tooltip")).toBeNull();
    hoverForTip(child);
    expect(screen.getByRole("tooltip")).toBeTruthy();
  });

  it("renders children and reveals the tip on hover", () => {
    render(
      <HoverTip tip="Explain me">
        <button type="button">Child</button>
      </HoverTip>
    );

    const child = screen.getByRole("button", { name: "Child" });
    expect(child).toBeTruthy();
    expect(screen.queryByText("Explain me")).toBeNull();

    hoverForTip(child);
    expect(screen.getByText("Explain me")).toBeTruthy();
  });

  it("portals the visible tip outside scrollable ancestors", () => {
    render(
      <HoverTip tip="Explain me">
        <button type="button">Child</button>
      </HoverTip>
    );

    hoverForTip(screen.getByRole("button", { name: "Child" }));

    const tip = screen.getByRole("tooltip");
    expect(tip.parentElement).toBe(document.body);
  });

  it("keeps the visible tip inside the viewport", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 120 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 80 });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 80 });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 20 });
    render(
      <HoverTip tip="Explain me">
        <button type="button">Child</button>
      </HoverTip>
    );
    const child = screen.getByRole("button", { name: "Child" });
    child.parentElement.getBoundingClientRect = () => ({
      left: 0,
      right: 10,
      top: 10,
      bottom: 30,
      width: 10,
      height: 20,
      x: 0,
      y: 10,
      toJSON: () => {},
    });

    hoverForTip(child);

    expect(screen.getByRole("tooltip").style.left).toBe("8px");
  });

  it("renders children only when no tip is given", () => {
    render(
      <HoverTip tip={undefined}>
        <span>Just me</span>
      </HoverTip>
    );
    expect(screen.getByText("Just me")).toBeTruthy();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useViewsChromeReveal } from "./useViewsChromeReveal.js";

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(),
  startDragging: vi.fn(),
  toggleMaximize: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: mocks.startDragging,
    toggleMaximize: mocks.toggleMaximize,
  }),
}));

vi.mock("../ipc/env.js", () => ({
  isTauri: mocks.isTauri,
}));

describe("useViewsChromeReveal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.isTauri.mockReturnValue(false);
    mocks.startDragging.mockReset().mockResolvedValue(undefined);
    mocks.toggleMaximize.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderBars = () =>
    renderHook(() => useViewsChromeReveal({ autoHideControls: true, frameless: true }));
  it("reveals either edge independently, cancels leave on return and delays window exit", () => {
    const { result } = renderBars();
    const advance = (ms) => act(() => vi.advanceTimersByTime(ms));
    act(() => result.current.showFooter());
    expect(result.current.footerVisible).toBe(true);
    expect(result.current.controlsVisible).toBe(false);
    act(() => result.current.hideFooterLater());
    advance(299);
    expect(result.current.footerVisible).toBe(true);
    act(() => result.current.showFooter());
    advance(1);
    expect(result.current.footerVisible).toBe(true);
    act(() => result.current.leaveWindow());
    advance(300);
    expect(result.current.footerVisible).toBe(false);
    act(() => result.current.showControls());
    expect(result.current.footerVisible).toBe(false);
    act(() => result.current.leaveWindow());
    advance(299);
    expect(result.current.controlsVisible).toBe(true);
    advance(1);
    expect(result.current.controlsVisible).toBe(false);
  });
  it("keeps the toolbar open across overlapping source and toolbar menus", () => {
    const { result } = renderBars();
    act(() => result.current.holdSourceSelector(true));
    act(() => result.current.hideControlsLater());
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.controlsVisible).toBe(true);
    act(() => result.current.holdControls(true));
    act(() => result.current.holdSourceSelector(false));
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.controlsVisible).toBe(true);
    act(() => result.current.holdControls(false));
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.controlsVisible).toBe(false);
  });

  it("starts an Esc preview when both edge reveals briefly overlap", () => {
    const { result } = renderBars();
    act(() => result.current.showControls());
    act(() => result.current.hideControlsLater());
    act(() => result.current.showFooter());
    act(() => result.current.toggleControls());
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.controlsVisible).toBe(true);
    expect(result.current.footerVisible).toBe(true);
    act(() => result.current.toggleControls());
    expect(result.current.controlsVisible).toBe(false);
    expect(result.current.footerVisible).toBe(false);
  });

  it("dismisses an Esc preview even after one bar has already hidden", () => {
    const { result } = renderBars();
    act(() => result.current.toggleControls());
    act(() => result.current.showFooter());
    act(() => result.current.hideFooterLater());
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.footerVisible).toBe(false);
    expect(result.current.controlsVisible).toBe(true);
    act(() => result.current.toggleControls());
    expect(result.current.footerVisible).toBe(false);
    expect(result.current.controlsVisible).toBe(false);
    act(() => result.current.showFooter());
    act(() => result.current.toggleControls());
    expect(result.current.controlsVisible).toBe(true);
  });

  it("expires the next Esc preview after hiding a hovered bar without a leave event", () => {
    const { result } = renderBars();
    act(() => result.current.toggleControls());
    act(() => result.current.showFooter());
    act(() => result.current.toggleControls());
    expect(result.current.footerVisible).toBe(false);
    act(() => result.current.toggleControls());
    expect(result.current.footerVisible).toBe(true);
    act(() => vi.advanceTimersByTime(3000));
    expect(result.current.footerVisible).toBe(false);
    expect(result.current.controlsVisible).toBe(false);
  });

  it("uses Esc for both bars and lets a menu outlive the preview", () => {
    const { result } = renderBars();
    act(() => result.current.toggleControls());
    expect(result.current.footerVisible).toBe(true);
    act(() => result.current.toggleControls());
    expect(result.current.footerVisible).toBe(false);
    expect(result.current.controlsVisible).toBe(false);
    act(() => result.current.toggleControls());
    act(() => result.current.holdControls(true));
    act(() => vi.advanceTimersByTime(3000));
    expect(result.current.footerVisible).toBe(false);
    expect(result.current.controlsVisible).toBe(true);
    act(() => result.current.holdControls(false));
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.controlsVisible).toBe(false);
  });
  it("reveals controls and auto-hides them after Escape-style toggle", () => {
    const { result } = renderHook(() =>
      useViewsChromeReveal({ autoHideControls: true, frameless: false })
    );

    expect(result.current.controlsVisible).toBe(false);

    act(() => {
      result.current.toggleControls();
    });

    expect(result.current.controlsVisible).toBe(true);

    act(() => {
      vi.advanceTimersByTime(3000);
    });

    expect(result.current.controlsVisible).toBe(false);
  });

  it("resets visible and held state when auto-hide is disabled", () => {
    const { result, rerender } = renderHook(
      ({ autoHideControls }) => useViewsChromeReveal({ autoHideControls, frameless: false }),
      { initialProps: { autoHideControls: true } }
    );

    act(() => {
      result.current.holdControls(true);
    });

    expect(result.current.controlsVisible).toBe(true);

    rerender({ autoHideControls: false });

    expect(result.current.controlsVisible).toBe(false);

    act(() => {
      result.current.hideControlsLater();
      vi.advanceTimersByTime(300);
    });

    expect(result.current.controlsVisible).toBe(false);
  });

  it("keeps controls held for an open popover when a pointerup inside it releases the drag hold", () => {
    // Portaled popover content is still a React child of the header, so its pointerup bubbles
    // to the header's drag-release handler. That must not drop the popover's hold.
    const { result } = renderHook(() =>
      useViewsChromeReveal({ autoHideControls: true, frameless: true })
    );

    act(() => {
      result.current.holdControls(true);
      result.current.releaseControlsHold();
    });
    act(() => {
      result.current.hideControlsNow();
      result.current.hideControlsLater();
      vi.advanceTimersByTime(300);
    });

    expect(result.current.controlsVisible).toBe(true);

    act(() => {
      result.current.holdControls(false);
      result.current.hideControlsLater();
      vi.advanceTimersByTime(300);
    });

    expect(result.current.controlsVisible).toBe(false);
  });

  it("starts dragging a frameless window on the first primary pointer press", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderHook(() =>
      useViewsChromeReveal({ autoHideControls: false, frameless: true })
    );
    const header = document.createElement("header");

    await act(() =>
      result.current.handleWindowDrag({
        button: 0,
        detail: 1,
        target: header,
        currentTarget: header,
      })
    );

    expect(mocks.startDragging).toHaveBeenCalledOnce();
    expect(mocks.toggleMaximize).not.toHaveBeenCalled();
  });

  it("tears down drag listeners even when the OS drag swallows pointerup", async () => {
    mocks.isTauri.mockReturnValue(true);
    const added = [];
    const addSpy = vi.spyOn(window, "addEventListener");
    addSpy.mockImplementation(function (type, listener, options) {
      if (options && /** @type {Record<string, unknown>} */ (options).signal)
        added.push({ type, signal: /** @type {Record<string, unknown>} */ (options).signal });
      return EventTarget.prototype.addEventListener.call(this, type, listener, options);
    });

    const { result } = renderHook(() =>
      useViewsChromeReveal({ autoHideControls: false, frameless: true })
    );
    const header = document.createElement("header");

    for (let drag = 0; drag < 3; drag += 1) {
      await act(() =>
        result.current.handleWindowDrag({
          button: 0,
          detail: 1,
          target: header,
          currentTarget: header,
          clientX: drag * 50,
          clientY: 0,
          timeStamp: drag * 5000,
        })
      );
      // The native drag never delivers pointerup; only the timeout fallback runs.
      await act(async () => {
        vi.advanceTimersByTime(10000);
      });
    }

    addSpy.mockRestore();
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((entry) => entry.signal.aborted)).toBe(true);
  });

  it("toggles maximize for two nearby presses when pointer detail does not count clicks", async () => {
    mocks.isTauri.mockReturnValue(true);
    const { result } = renderHook(() =>
      useViewsChromeReveal({ autoHideControls: false, frameless: true })
    );
    const header = document.createElement("header");

    await act(() =>
      result.current.handleWindowDrag({
        button: 0,
        detail: 0,
        timeStamp: 100,
        clientX: 300,
        clientY: 20,
        target: header,
        currentTarget: header,
      })
    );
    await act(() =>
      result.current.handleWindowDrag({
        button: 0,
        detail: 0,
        timeStamp: 250,
        clientX: 302,
        clientY: 21,
        target: header,
        currentTarget: header,
      })
    );

    expect(mocks.toggleMaximize).toHaveBeenCalledOnce();
    expect(mocks.startDragging).toHaveBeenCalledOnce();
  });
});

/** @vitest-environment jsdom */
import { useLayoutEffect } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyCanvasBackingSize,
  canvasBackingSize,
  useCanvasSizeObserver,
  useCanvasBackingStoreSize,
} from "./useCanvasBackingStore.js";

const dprWatch = vi.hoisted(() => ({ onChange: null, dispose: null }));
vi.mock("../lib/devicePixelRatioWatch.js", () => ({
  watchDevicePixelRatio: (onChange) => {
    dprWatch.onChange = onChange;
    dprWatch.dispose = vi.fn();
    return dprWatch.dispose;
  },
}));

describe("canvasBackingSize", () => {
  it("uses the device-pixel content box when the browser reports one", () => {
    expect(
      canvasBackingSize(
        { cssWidth: 100.4, cssHeight: 50.2, deviceWidth: 125, deviceHeight: 63 },
        1.25
      )
    ).toEqual({ dpr: 1.25, width: 125, height: 63 });
  });

  it("falls back to the rounded fractional CSS box times DPR", () => {
    expect(canvasBackingSize({ cssWidth: 100.4, cssHeight: 50.2 }, 1.25)).toEqual({
      dpr: 1.25,
      width: 126,
      height: 63,
    });
  });

  it("scales a capped axis by the cap and keeps device pixels on the other", () => {
    expect(
      canvasBackingSize(
        { cssWidth: 100.4, cssHeight: 50.2, deviceWidth: 201, deviceHeight: 100 },
        2,
        { maxDprX: 1 }
      )
    ).toEqual({ dpr: 2, width: 100, height: 100 });
  });

  it("ignores a cap that does not bind", () => {
    expect(
      canvasBackingSize(
        { cssWidth: 100.4, cssHeight: 50.2, deviceWidth: 125, deviceHeight: 63 },
        1.25,
        { maxDprX: 2, maxDprY: 2 }
      )
    ).toEqual({ dpr: 1.25, width: 125, height: 63 });
  });
});

function makeCanvas(clientWidth = 400, clientHeight = 300) {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "clientWidth", { value: clientWidth, configurable: true });
  Object.defineProperty(canvas, "clientHeight", { value: clientHeight, configurable: true });
  return canvas;
}

function entry(cssWidth, cssHeight, device) {
  return {
    contentRect: { width: cssWidth, height: cssHeight },
    ...(device
      ? { devicePixelContentBoxSize: [{ inlineSize: device[0], blockSize: device[1] }] }
      : {}),
  };
}

describe("canvas size observation and painting", () => {
  let notify;
  let observe;
  let disconnect;
  let rafCallbacks;

  function flushRaf() {
    const callbacks = rafCallbacks;
    rafCallbacks = [];
    act(() => callbacks.forEach((cb) => cb()));
  }

  beforeEach(() => {
    rafCallbacks = [];
    observe = vi.fn();
    disconnect = vi.fn();
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn(function (callback) {
        notify = (...entries) => callback(entries);
        return { observe, disconnect };
      })
    );
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb) => rafCallbacks.push(cb))
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each(["clientWidth", "clientHeight"])(
    "can request a repaint when only %s changes at 2x",
    (axis) => {
      vi.stubGlobal("devicePixelRatio", 2);
      const canvas = makeCanvas(10, 10);
      const onResize = vi.fn();
      renderHook(() =>
        useCanvasSizeObserver({ current: canvas }, { onResize, trackClientSize: true })
      );
      const size = axis === "clientWidth" ? [10.45, 10] : [10, 10.45];
      notify(entry(...size));
      flushRaf();
      const previous = onResize.mock.lastCall[0];
      expect(onResize).toHaveBeenCalledTimes(2);

      Object.defineProperty(canvas, axis, { value: 11 });
      notify(entry(...size.map((v) => (v === 10 ? v : 10.55))));
      flushRaf();
      expect(onResize).toHaveBeenCalledTimes(3);
      expect(onResize).toHaveBeenLastCalledWith(previous);
      notify(entry(...size.map((v) => (v === 10 ? v : 10.6))));
      flushRaf();
      expect(onResize).toHaveBeenCalledTimes(3);
    }
  );

  it("observes CSS-only changes independently of the device box and cleans up both observers", () => {
    vi.stubGlobal("ResizeObserverEntry", { prototype: { devicePixelContentBoxSize: [] } });
    const canvas = makeCanvas();
    const onResize = vi.fn();
    const { unmount } = renderHook(() =>
      useCanvasSizeObserver({ current: canvas }, { onResize, trackClientSize: true })
    );
    expect(observe).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenLastCalledWith(canvas);
    Object.defineProperty(canvas, "clientHeight", { value: 301 });
    notify(entry(400, 300.5));
    flushRaf();
    expect(onResize).toHaveBeenCalledTimes(2);
    expect(onResize).toHaveBeenLastCalledWith({ dpr: 1, width: 400, height: 300 });
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it("observes the canvas's device-pixel content box", () => {
    const canvas = makeCanvas();
    renderHook(() => useCanvasSizeObserver({ current: canvas }));
    expect(observe).toHaveBeenCalledWith(canvas, { box: "device-pixel-content-box" });
  });

  it("observes the plain content box where device-pixel boxes are unsupported", () => {
    observe.mockImplementationOnce(() => {
      throw new TypeError("unsupported box");
    });
    const canvas = makeCanvas();
    renderHook(() => useCanvasSizeObserver({ current: canvas }));
    expect(observe).toHaveBeenLastCalledWith(canvas);
  });

  it("sizes the backing store synchronously on mount", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const canvas = makeCanvas(400, 300);
    const ref = { current: canvas };
    const { result } = renderHook(() => useCanvasBackingStoreSize(ref));
    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
    expect(result.current).toEqual({ dpr: 2, width: 800, height: 600 });
  });

  it("keeps the bitmap until the layout paint commits a fractional size correction", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const canvas = makeCanvas(139, 72);
    const ref = { current: canvas };
    const paints = [];
    const { rerender } = renderHook(
      (enabled) => {
        const size = useCanvasBackingStoreSize(ref, enabled);
        useLayoutEffect(() => {
          if (enabled && size.width) paints.push([canvas.width, canvas.height]);
        }, [enabled, size]);
      },
      { initialProps: true }
    );
    notify(entry(139.375, 71.625));
    act(() => {
      rafCallbacks.shift()();
      // The observer has run, but React has not committed the new size yet.
      expect([canvas.width, canvas.height]).toEqual([278, 144]);
    });
    expect(paints.at(-1)).toEqual([279, 143]);
    rerender(false);
    rerender(true);
    expect([canvas.width, canvas.height]).toEqual([279, 143]);
    notify(entry(140, 72));
    flushRaf();
    expect(paints.at(-1)).toEqual([280, 144]);
  });

  it("can measure a new box without clearing the current bitmap before paint", () => {
    vi.stubGlobal("devicePixelRatio", 1.25);
    const canvas = makeCanvas(400, 300);
    const onResize = vi.fn();
    renderHook(() => useCanvasSizeObserver({ current: canvas }, { onResize }));
    applyCanvasBackingSize(canvas, onResize.mock.lastCall[0]);
    notify(entry(400.4, 300.2, [501, 375]));
    flushRaf();

    expect(onResize).toHaveBeenLastCalledWith({ dpr: 1.25, width: 501, height: 375 });
    expect(canvas.width).toBe(500);
    applyCanvasBackingSize(canvas, onResize.mock.lastCall[0]);
    expect(canvas.width).toBe(501);
  });

  it("adopts the device-pixel size from the observer on the next frame", () => {
    vi.stubGlobal("devicePixelRatio", 1.25);
    const canvas = makeCanvas(400, 300);
    const ref = { current: canvas };
    renderHook(() => useCanvasBackingStoreSize(ref));

    notify(entry(400.4, 300.2, [501, 375]));
    expect(canvas.width).toBe(500);
    flushRaf();

    expect(canvas.width).toBe(501);
    expect(canvas.height).toBe(375);
  });

  it("falls back to the fractional CSS box from the observer", () => {
    vi.stubGlobal("devicePixelRatio", 1.25);
    const canvas = makeCanvas(400, 300);
    const ref = { current: canvas };
    renderHook(() => useCanvasBackingStoreSize(ref));
    notify(entry(400.4, 300.2));
    flushRaf();
    expect(canvas.width).toBe(501);
    expect(canvas.height).toBe(375);
  });

  it("coalesces several notifications into one animation frame", () => {
    const canvas = makeCanvas(400, 300);
    const ref = { current: canvas };
    renderHook(() => useCanvasBackingStoreSize(ref));
    notify(entry(410, 300, [410, 300]));
    notify(entry(420, 300, [420, 300]));
    dprWatch.onChange();
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
    flushRaf();
    expect(canvas.width).toBe(420);
  });

  it("caps one axis while the other keeps device pixels", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const canvas = makeCanvas(400, 300);
    const onResize = vi.fn();
    renderHook(() =>
      useCanvasSizeObserver({ current: canvas }, { onResize, maxDevicePixelRatioX: 1 })
    );
    expect(onResize).toHaveBeenLastCalledWith({ dpr: 2, width: 400, height: 600 });
    notify(entry(400.4, 300.2, [801, 600]));
    flushRaf();
    expect(onResize).toHaveBeenLastCalledWith({ dpr: 2, width: 400, height: 600 });
  });

  it("measures the new capped time axis immediately when a waveform rotates", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const ref = { current: makeCanvas(400, 300) };
    const onResize = vi.fn();
    const { rerender } = renderHook(
      (vertical) =>
        useCanvasSizeObserver(ref, {
          onResize,
          maxDevicePixelRatioX: vertical ? undefined : 1,
          maxDevicePixelRatioY: vertical ? 1 : undefined,
        }),
      { initialProps: false }
    );
    notify(entry(400, 300));
    flushRaf();
    expect(onResize).toHaveBeenLastCalledWith({ dpr: 2, width: 400, height: 600 });
    rerender(true);
    expect(onResize).toHaveBeenLastCalledWith({ dpr: 2, width: 800, height: 300 });
  });

  it("lets a per-axis cap win over the shared cap", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const canvas = makeCanvas(400, 300);
    const onResize = vi.fn();
    renderHook(() =>
      useCanvasSizeObserver(
        { current: canvas },
        { onResize, maxDevicePixelRatio: 1, maxDevicePixelRatioY: 2 }
      )
    );
    expect(onResize).toHaveBeenLastCalledWith({ dpr: 2, width: 400, height: 600 });
  });

  it("re-measures from the last CSS box when DPR changes and the box does not", () => {
    const canvas = makeCanvas(400, 300);
    const ref = { current: canvas };
    const { result } = renderHook(() => useCanvasBackingStoreSize(ref));
    notify(entry(400.4, 300, [400, 300]));
    flushRaf();

    // Dragged onto a 150% monitor. The stale device-pixel size must not survive the change.
    vi.stubGlobal("devicePixelRatio", 1.5);
    dprWatch.onChange();
    flushRaf();

    expect(canvas.width).toBe(601);
    expect(canvas.height).toBe(450);
    expect(result.current).toEqual({ dpr: 1.5, width: 601, height: 450 });
  });

  it("reports only changes", () => {
    const canvas = makeCanvas(400, 300);
    const onResize = vi.fn();
    renderHook(() => useCanvasSizeObserver({ current: canvas }, { onResize }));
    notify(entry(400, 300, [400, 300]));
    flushRaf();
    expect(onResize).toHaveBeenCalledOnce();
  });

  it("does nothing while disabled", () => {
    const canvas = makeCanvas(400, 300);
    renderHook(() => useCanvasSizeObserver({ current: canvas }, { enabled: false }));
    expect(observe).not.toHaveBeenCalled();
    expect(canvas.width).toBe(300);
  });

  it("disconnects and stops watching DPR on unmount", () => {
    const canvas = makeCanvas();
    const { unmount } = renderHook(() => useCanvasSizeObserver({ current: canvas }));
    notify(entry(410, 300, [410, 300]));
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(dprWatch.dispose).toHaveBeenCalledOnce();
    expect(cancelAnimationFrame).toHaveBeenCalledOnce();
  });

  it("does not read layout on ordinary re-renders", () => {
    const canvas = document.createElement("canvas");
    const widthRead = vi.fn(() => 200);
    Object.defineProperty(canvas, "clientWidth", { configurable: true, get: widthRead });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 100 });
    const canvasRef = { current: canvas };
    const { rerender } = renderHook(() => useCanvasSizeObserver(canvasRef));
    rerender();
    rerender();
    expect(widthRead).toHaveBeenCalledOnce();
  });
});

describe("useCanvasBackingStoreSize", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the backing size as state", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    vi.stubGlobal("ResizeObserver", undefined);
    const canvasRef = { current: makeCanvas(200, 120) };
    const { result } = renderHook(() => useCanvasBackingStoreSize(canvasRef));
    expect(result.current).toEqual({ dpr: 2, width: 400, height: 240 });
  });
});

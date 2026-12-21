/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { useMemo, useRef } from "react";
import { standIn } from "../testing/standIn.js";

import { pointCountFor, ridgeCountFor, useSpectrogram3dCanvas } from "./useSpectrogram3dCanvas.js";

import { createSurfaceRenderer } from "./spectrogram3dGlRenderer.js";

vi.mock("./spectrogram3dGlRenderer.js", () => ({ createSurfaceRenderer: vi.fn() }));

const THEME_COLORS = {};

function Harness({
  sourceVersion = 0,
  enabled = true,
  canvasSize = null,
  mode = "lines",
  tiltDbPerOctave = 0,
  frozenSnaps = null,
}) {
  const canvasRef = useRef(null);
  const glCanvasRef = useRef(null);
  const projectionRef = useRef(null);
  const snaps = useMemo(
    () => ({ length: 0, version: sourceVersion, rowAt: () => undefined }),
    [sourceVersion]
  );
  const snapRef = useMemo(() => ({ current: snaps }), [snaps]);
  const colormapLut = useMemo(() => new Uint8Array(256 * 3), []);

  const unavailable = useSpectrogram3dCanvas({
    canvasRef,
    snapRef,
    projectionRef,
    oldestMs: 0,
    newestMs: 40,
    sampleMs: 40,
    selectedOffset: -1,
    selectionXFrac: 1,
    frozenSnaps,
    tiltDbPerOctave,
    colormapLut,
    minHz: 20,
    maxHz: 20000,
    dbFloor: -84,
    azimuthDeg: 0,
    elevationDeg: 30,
    heightGain: 1,
    colorize: true,
    floor: false,
    mode,
    themeColors: THEME_COLORS,
    sourceVersion,
    canvasSize,
    enabled,
    glCanvasRef,
  });

  return (
    <>
      {mode === "surface" && <canvas ref={glCanvasRef} />}
      <canvas data-unavailable={unavailable} ref={canvasRef} width={2} height={1} />
    </>
  );
}

describe("useSpectrogram3dCanvas scheduling", () => {
  let callbacks;

  beforeEach(() => {
    callbacks = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses one-shot invalidation instead of a self-rescheduling loop", () => {
    const { rerender } = render(<Harness sourceVersion={1} />);

    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    callbacks[0]();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);

    rerender(<Harness sourceVersion={1} />);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);

    rerender(<Harness sourceVersion={2} />);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
  });

  it("repaints a new history with the same version and time window", () => {
    const first = { length: 1, version: 1, rowAt: () => ({ dbList: [-10] }) };
    const second = { ...first, rowAt: () => ({ dbList: [-40] }) };
    const { rerender } = render(<Harness frozenSnaps={first} />);
    callbacks[0]();
    rerender(<Harness frozenSnaps={second} />);
    callbacks[1]();
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(2);
  });
  it("repaints when only Tilt changes on a static file", () => {
    const { rerender } = render(<Harness />);
    callbacks[0]();
    rerender(<Harness tiltDbPerOctave={3} />);
    expect(callbacks).toHaveLength(2);
    callbacks[1]();
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(2);
  });

  it("sizes and redraws the overlay on switching back from a static heatmap", () => {
    const ctx = { clearRect: vi.fn(), setTransform: vi.fn() };
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(standIn(ctx));
    const size = { width: 40, height: 30 };
    const { container, rerender } = render(<Harness canvasSize={size} />);
    const canvas = container.querySelector("canvas");
    expect(canvas.width).toBe(2);
    callbacks.shift()();
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 40, 30);
    rerender(<Harness canvasSize={size} enabled={false} />);
    rerender(<Harness canvasSize={size} />);
    callbacks.shift()();
    expect(ctx.clearRect).toHaveBeenCalledTimes(2);
  });

  function mockCanvas() {
    const pixel = { data: new Uint8ClampedArray(4) };
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(
      standIn({
        clearRect: vi.fn(),
        setTransform: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        fillRect: vi.fn(),
        createImageData: () => pixel,
        getImageData: () => pixel,
      })
    );
  }
  it("reports a dead context through the panel and drops the status in Lines", () => {
    mockCanvas();
    vi.mocked(createSurfaceRenderer).mockReturnValueOnce(
      standIn({ state: "dead", dispose: vi.fn() })
    );
    const { container, rerender } = render(<Harness mode="surface" />);
    act(() => {
      callbacks.shift()();
    });
    expect(container.querySelector("[data-unavailable=true]")).toBeTruthy();
    rerender(<Harness mode="lines" />);
    expect(container.querySelector("[data-unavailable=true]")).toBeNull();
  });

  it("repaints a replacement Surface when the intervening Lines frame is cancelled", () => {
    mockCanvas();
    const renderer = () => ({
      state: /** @type {const} */ ("ok"),
      resize: vi.fn(),
      draw: vi.fn(),
      dispose: vi.fn(),
    });
    const first = renderer();
    const second = renderer();
    vi.mocked(createSurfaceRenderer).mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { rerender, unmount } = render(<Harness mode="surface" />);
    callbacks.shift()();
    expect(first.draw).toHaveBeenCalledOnce();
    rerender(<Harness mode="lines" />);
    rerender(<Harness mode="surface" />);
    callbacks.at(-1)();
    expect(second.draw).toHaveBeenCalledOnce();
    expect(first.dispose).toHaveBeenCalledOnce();
    unmount();
    expect(second.dispose).toHaveBeenCalledOnce();
  });

  it("does not schedule while inactive and schedules once when activated", () => {
    const { rerender } = render(<Harness sourceVersion={1} enabled={false} />);
    expect(requestAnimationFrame).not.toHaveBeenCalled();

    rerender(<Harness sourceVersion={2} enabled={false} canvasSize={{ width: 4, height: 3 }} />);
    expect(requestAnimationFrame).not.toHaveBeenCalled();

    rerender(<Harness sourceVersion={2} enabled canvasSize={{ width: 4, height: 3 }} />);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
  });
});

describe("3D grid density", () => {
  // The divisors were tuned against device width on a 125% display. Restated per CSS px, the counts
  // must be unchanged there and must not change with DPR anywhere.
  const legacyDeviceCount = (deviceWidth, divisor, min, max) =>
    Math.round(Math.min(max, Math.max(min, deviceWidth / divisor)));

  it("keeps the tuned ridge and point counts on the 125% display they were tuned on", () => {
    for (const cssWidth of [200, 480, 800, 1106.4, 1536, 2400]) {
      const deviceWidth = cssWidth * 1.25;
      expect(ridgeCountFor(cssWidth)).toBe(legacyDeviceCount(deviceWidth, 14, 24, 140));
      expect(pointCountFor(cssWidth)).toBe(legacyDeviceCount(deviceWidth, 6, 60, 320));
    }
  });

  it("takes CSS width, so the same panel gets the same density at every DPR", () => {
    // 800 CSS px is 800, 1000 or 1600 device px at 100%, 125% and 200%; the count is one number.
    expect(ridgeCountFor(800)).toBe(71);
    expect(pointCountFor(800)).toBe(167);
  });
});

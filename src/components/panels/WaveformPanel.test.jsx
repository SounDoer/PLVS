/** @vitest-environment jsdom */
import { hoverForTip, pointerForTip } from "@/testing/dwell.js";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import { drawWaveformCanvas, WaveformPanel } from "./WaveformPanel.jsx";
import { DEFAULT_WAVEFORM_CANVAS_COLORS } from "../../theme/themeCanvasSelectors.js";

import { standIn } from "../../testing/standIn.js";
const { sliceSpectralWaveformMetricsMock } = vi.hoisted(() => ({
  sliceSpectralWaveformMetricsMock: vi.fn(),
}));

vi.mock("../../math/spectralWaveformMath.js", async (importOriginal) => {
  const actual = /** @type {typeof import("../../math/spectralWaveformMath.js")} */ (
    await importOriginal()
  );
  return {
    ...actual,
    sliceSpectralWaveformMetrics: (
      /** @type {Parameters<typeof actual.sliceSpectralWaveformMetrics>} */ ...args
    ) => {
      sliceSpectralWaveformMetricsMock(...args);
      return actual.sliceSpectralWaveformMetrics(...args);
    },
  };
});

const { sliceWaveformSubHistoryMock, sliceWaveformSubHistoryFromIndexMock } = vi.hoisted(() => ({
  sliceWaveformSubHistoryMock: vi.fn(
    /** @type {(...args: Parameters<typeof import("../../math/waveformMath.js").sliceWaveformSubHistory>) => ReturnType<typeof import("../../math/waveformMath.js").sliceWaveformSubHistory>} */ (
      () => ({
        mins: [[], []],
        maxes: [[], []],
        bucketCount: 1,
        fracPhase: 0,
        firstBucket: -1,
        lastBucket: -1,
        kStart: 0,
      })
    )
  ),
  sliceWaveformSubHistoryFromIndexMock: vi.fn(
    (
      /** @type {Parameters<typeof import("../../math/waveformMath.js").sliceWaveformSubHistoryFromIndex>} */ ..._args
    ) => ({
      mins: [[], []],
      maxes: [[], []],
      bucketCount: 1,
      fracPhase: 0,
      firstBucket: -1,
      lastBucket: -1,
    })
  ),
}));

vi.mock("../../math/waveformMath.js", async (importOriginal) => {
  const actual = /** @type {typeof import("../../math/waveformMath.js")} */ (
    await importOriginal()
  );
  return {
    ...actual,
    sliceWaveformViewport(rows, index, visible, offset, channels, width) {
      return index
        ? sliceWaveformSubHistoryFromIndexMock(rows, index, visible, offset, channels, width)
        : sliceWaveformSubHistoryMock(rows, visible, offset, channels, width);
    },
  };
});

const baseAudioData = {
  histSourceList: [],
  waveformHistoryIndex: null,
  visibleSamples: 0,
  effectiveOffsetSamples: 0,
  channelCount: 0,
  // Idle context as App provides it: channelCount 0 resolves to stereo (single source of truth).
  peakLabelContext: { channelLayout: "auto", resolvedLayout: "stereo" },
  historyTimeTicks: ["0s", "0s", "0s", "0s", "0s"],
  historyChartInteractive: false,
  selectedOffset: -1,
  selLineX: 0,
  showSelLine: false,
  onHistoryPointerDown: vi.fn(),
  onHistoryPointerMove: vi.fn(),
  onHistoryPointerUp: vi.fn(),
  onHistoryWheel: vi.fn(),
  setSelectedOffset: vi.fn(),
  running: false,
  holdHistoryHud: vi.fn(),
  showHistoryHud: vi.fn(),
};

function renderPanel(value = {}, props = {}) {
  return render(waveformPanelTree(value, props));
}

function waveformPanelTree(value = {}, props = {}) {
  const { panelVisible = true, panelControls, onPanelControlsChange, ...shared } = value;
  const frameData = {
    channelCount:
      /** @type {Record<string, unknown>} */ (shared).channelCount ?? baseAudioData.channelCount,
    peakLabelContext:
      /** @type {Record<string, unknown>} */ (shared).peakLabelContext ??
      baseAudioData.peakLabelContext,
  };
  return (
    <FrameDataProvider value={frameData}>
      <HistoryDataProvider value={{ ...baseAudioData, ...shared }}>
        <PanelInstanceProvider value={{ panelVisible, panelControls, onPanelControlsChange }}>
          <WaveformPanel {...props} />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
}

beforeEach(() => {
  sliceWaveformSubHistoryMock.mockClear();
  sliceWaveformSubHistoryFromIndexMock.mockClear();
  sliceSpectralWaveformMetricsMock.mockClear();

  class ResizeObserverStub {
    observe() {}
    disconnect() {}
    unobserve() {}
  }

  window.ResizeObserver = ResizeObserverStub;
  globalThis.ResizeObserver = ResizeObserverStub;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("drawWaveformCanvas", () => {
  it("uses resolved theme colors directly instead of reading CSS color tokens", () => {
    const strokes = [];
    const fills = [];
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(() => fills.push(context.fillStyle)),
      stroke: vi.fn(() => strokes.push(context.strokeStyle)),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));
    document.documentElement.style.setProperty("--ui-waveform-trace-snap", "#badbad");

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.5, -0.5],
        maxes: [0.5, 0.5],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        selected: true,
        themeColors: standIn({
          trace: "#111111",
          snapshot: "#123456",
          frequencyLow: "#ff0000",
          frequencyMid: "#00ff00",
          frequencyHigh: "#0000ff",
          frequencyNeutral: "#888888",
          centroid: "#ffffff",
        }),
      })
    );

    expect(strokes).toEqual(["#123456"]);
    expect(fills).toEqual(["#123456"]);
    document.documentElement.style.removeProperty("--ui-waveform-trace-snap");
  });

  it("breaks the trace at a Live gap instead of drawing silence through it", () => {
    const points = [];
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn((x) => points.push(["move", x])),
      lineTo: vi.fn((x) => points.push(["line", x])),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 6;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        orientation: "left-to-right",
        mins: [-0.5, -0.5, 0, 0, -0.5, -0.5],
        maxes: [0.5, 0.5, 0, 0, 0.5, 0.5],
        bucketCount: 6,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 5,
        gaps: [false, false, true, true, false, false],
      })
    );

    // This orientation draws bucket j at x = 6 - j, so the gap buckets 2 and 3 sit at x = 4 and 3.
    expect(context.closePath).toHaveBeenCalledTimes(2);
    expect(points.filter(([kind]) => kind === "move").map(([, x]) => x)).toEqual([6, 2]);
    expect(points.some(([, x]) => x === 3 || x === 4)).toBe(false);
  });

  it("keeps Frequency Color off a one-column Live gap", () => {
    const fills = [];
    let polygon = [];
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(() => (polygon = [])),
      moveTo: vi.fn((x) => polygon.push(x)),
      lineTo: vi.fn((x) => polygon.push(x)),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(() => fills.push([...polygon])),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 3;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        orientation: "left-to-right",
        mins: [-0.5, 0, -0.5],
        maxes: [0.5, 0, 0.5],
        bucketCount: 3,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 2,
        gaps: [false, true, false],
        frequencyColor: true,
      })
    );

    // Bucket j is drawn at x = 3 - j, so the gap column is centred at x = 2.
    expect(fills).toHaveLength(2);
    for (const xs of fills) {
      // No coloured body may span the centre of the gap column.
      expect(Math.min(...xs) < 2 && Math.max(...xs) > 2).toBe(false);
    }
  });

  it("strokes the envelope at the token width", () => {
    document.documentElement.style.setProperty("--ui-chart-envelope-width", "2.5");
    const lineWidths = [];
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(() => lineWidths.push(context.lineWidth)),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.75, -0.75],
        maxes: [0.25, 0.25],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        selected: false,
      })
    );

    expect(lineWidths).toEqual([2.5]);
    document.documentElement.style.removeProperty("--ui-chart-envelope-width");
  });

  it("keeps every stroke round in CSS px when only the height uses full DPR", () => {
    // Width capped at 1:1, height at DPR 2. A pen in backing pixels would be 1 CSS px wide but only
    // half a CSS px tall, so flat stretches of the trace would render thinner.
    document.documentElement.style.setProperty("--ui-chart-trace-width", "1.5");
    const strokes = [];
    let transform = [1, 0, 0, 1, 0, 0];
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      setTransform: vi.fn((...args) => {
        transform = args;
      }),
      stroke: vi.fn(() => strokes.push({ lineWidth: context.lineWidth, transform })),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 80;
    Object.defineProperty(canvas, "clientWidth", { value: 100 });
    Object.defineProperty(canvas, "clientHeight", { value: 40 });
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.75, -0.75],
        maxes: [0.25, 0.25],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        selected: false,
        centroid: true,
        spectralCentroidHz: [1000, 1000],
      })
    );

    const anisotropic = [1, 0, 0, 2, 0, 0];
    expect(strokes).toEqual([
      { lineWidth: 1, transform: anisotropic },
      { lineWidth: 1.5, transform: anisotropic },
    ]);
    expect(transform).toEqual([1, 0, 0, 1, 0, 0]);
    document.documentElement.style.removeProperty("--ui-chart-trace-width");
  });

  it("draws no retired centre reference when there is no waveform data", () => {
    const moves = [];
    let transform = [1, 0, 0, 1, 0, 0];
    const strokes = [];
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn((x, y) => moves.push([x, y])),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      setTransform: vi.fn((...args) => {
        transform = args;
      }),
      stroke: vi.fn(() => strokes.push({ lineWidth: context.lineWidth, sy: transform[3] })),
    };
    const canvas = document.createElement("canvas");
    // Height 81 at CSS 40: a 2.025 vertical scale, so the hairline is 2 device pixels and the
    // raw centre (40.5) sits between rows.
    canvas.width = 100;
    canvas.height = 81;
    Object.defineProperty(canvas, "clientWidth", { value: 100 });
    Object.defineProperty(canvas, "clientHeight", { value: 40 });
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [],
        maxes: [],
        bucketCount: 0,
        fracPhase: 0,
        firstBucket: -1,
        lastBucket: -1,
        selected: false,
      })
    );

    expect(moves).toEqual([]);
    expect(strokes).toEqual([]);
  });

  it("uses the fixed classic fill opacity", () => {
    const fillAlphas = [];
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(() => fillAlphas.push(context.globalAlpha)),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.75, -0.75],
        maxes: [0.25, 0.25],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        selected: false,
        themeColors: DEFAULT_WAVEFORM_CANVAS_COLORS,
      })
    );

    expect(fillAlphas).toEqual([0.16]);
    expect(context.globalAlpha).toBe(1);
  });

  it("fills the complete Frequency Color body at full opacity", () => {
    const fillAlphas = [];
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(() => fillAlphas.push(context.globalAlpha)),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.75, -0.75],
        maxes: [0.25, 0.25],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        selected: false,
        frequencyColor: true,
        lowMidSplitHz: 200,
        midHighSplitHz: 2000,
        dominantFrequencyHz: [100, 1000],
        tonality: [0.2, 0.2],
      })
    );

    expect(fillAlphas).toEqual([1, 1]);
  });

  it("sets the CSS pen scale once per coloured lane, including its centroid", () => {
    const fills = vi.fn();
    const strokes = vi.fn();
    const context = {
      set fillStyle(value) {
        fills(value);
      },
      set strokeStyle(value) {
        strokes(value);
      },
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 81;
    Object.defineProperties(canvas, { clientWidth: { value: 100 }, clientHeight: { value: 40 } });
    canvas.getContext = standIn(vi.fn(() => context));
    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.5, -0.5, -0.5],
        maxes: [0.5, 0.5, 0.5],
        bucketCount: 3,
        firstBucket: 0,
        lastBucket: 2,
        fracPhase: 0.25,
        frequencyColor: true,
        centroid: true,
        spectralCentroidHz: [100, 200, 300],
        dominantFrequencyHz: [100, 100, 300],
        tonality: [0.8, 0.8, 0.5],
        lowMidSplitHz: 200,
        midHighSplitHz: 2000,
      })
    );
    // Reuse the first colour for the second column without merging the geometry.
    expect(fills).toHaveBeenCalledTimes(2);
    expect(fills.mock.calls[0]).not.toEqual(fills.mock.calls[1]);
    expect(strokes.mock.calls.slice(0, 2)).toEqual(fills.mock.calls);
    expect(strokes).toHaveBeenCalledTimes(3);
    expect(context.fill).toHaveBeenCalledTimes(3);
    expect(context.stroke).toHaveBeenCalledTimes(4);
    expect(context.setTransform.mock.calls).toEqual([
      [1, 0, 0, 81 / 40, 0, 0],
      [1, 0, 0, 1, 0, 0],
    ]);
    expect(context.moveTo.mock.calls[0]).toEqual([-0.75, 10]);
  });

  it("overlaps adjacent Frequency Color bodies to avoid sub-pixel seams", () => {
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [-0.5, -0.5],
        maxes: [0.5, 0.5],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        frequencyColor: true,
        lowMidSplitHz: 200,
        midHighSplitHz: 2000,
        dominantFrequencyHz: [100, 1000],
        tonality: [0.8, 0.8],
      })
    );

    expect(context.moveTo).toHaveBeenCalledWith(-0.5, 10);
    expect(context.lineTo).toHaveBeenCalledWith(1.5, 10);
  });

  it("fills a one-sided positive Frequency Color bucket back to the zero line", () => {
    const context = {
      globalAlpha: 1,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 40;
    canvas.getContext = standIn(vi.fn(() => context));

    drawWaveformCanvas(
      canvas,
      /** @type {Parameters<typeof drawWaveformCanvas>[1]} */ ({
        mins: [0.25, 0.25],
        maxes: [0.5, 0.5],
        bucketCount: 2,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 1,
        selected: false,
        frequencyColor: true,
        lowMidSplitHz: 200,
        midHighSplitHz: 2000,
        dominantFrequencyHz: [100, 100],
        tonality: [0.8, 0.8],
      })
    );

    expect(context.lineTo).toHaveBeenCalledWith(1, 20);
  });
});

describe("WaveformPanel", () => {
  it.each([
    ["right-to-left", "ns-resize", 0, -12],
    ["bottom-to-top", "ew-resize", 12, 0],
  ])(
    "shares rail feedback and zooms away from zero in %s",
    (waveformOrientation, cursor, dx, dy) => {
      const change = vi.fn();
      const { container } = renderPanel({
        onPanelControlsChange: change,
        panelControls: { waveformOrientation, waveformAmplitudeRangeDbfs: -6 },
      });
      const rails = container.querySelectorAll("[data-waveform-label-rail]");
      const first = /** @type {HTMLElement} */ (rails[0]);
      first.setPointerCapture = vi.fn();
      expect(first.style.cursor).toBe(cursor);
      pointerForTip(first);
      expect(rails[1].getAttribute("data-hovered")).toBe("true");
      fireEvent.pointerDown(first, { button: 0, pointerId: 1, clientX: 50, clientY: 50 });
      expect(rails[1].getAttribute("data-active")).toBe("true");
      fireEvent.pointerMove(first, {
        pointerId: 1,
        clientX: 50 + Number(dx),
        clientY: 50 + Number(dy),
      });
      expect(change).toHaveBeenCalledWith(
        expect.objectContaining({ waveformAmplitudeRangeDbfs: -8 })
      );
      fireEvent.pointerCancel(first, { pointerId: 1 });
      expect(rails[1].getAttribute("data-active")).toBe("false");
      fireEvent.pointerLeave(first);
      expect(rails[1].getAttribute("data-hovered")).toBe("false");
    }
  );
  it("zooms on an idle lane without activating the timeline or browser zoom", () => {
    const change = vi.fn();
    const onHistoryWheel = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: false,
      onHistoryWheel,
      onPanelControlsChange: change,
      panelControls: { waveformAmplitudeRangeDbfs: -6 },
    });
    const lane = container.querySelector("[data-waveform-lane] canvas");
    fireEvent.wheel(lane, { deltaY: -100 });
    expect(change).not.toHaveBeenCalled();
    expect(fireEvent.wheel(lane, { ctrlKey: true, deltaY: -100, cancelable: true })).toBe(false);
    expect(change).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ waveformAmplitudeRangeDbfs: -7 })
    );
    expect(onHistoryWheel).not.toHaveBeenCalled();
  });
  it("separates amplitude zoom and reset from timeline gestures", () => {
    const change = vi.fn();
    const onHistoryWheel = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onHistoryWheel,
      onPanelControlsChange: change,
      panelControls: { waveformAmplitudeRangeDbfs: -6 },
    });
    const plot = container.querySelector("[data-waveform-interaction-overlay]");
    const rail = container.querySelector("[data-waveform-label-rail]");
    fireEvent.wheel(plot, { deltaY: -100 });
    expect(change).not.toHaveBeenCalled();
    fireEvent.wheel(plot, { ctrlKey: true, deltaY: -100 });
    expect(rail.getAttribute("data-active")).toBe("true");
    expect(change).toHaveBeenLastCalledWith(
      expect.objectContaining({ waveformAmplitudeRangeDbfs: -7 })
    );
    fireEvent.wheel(rail, { deltaY: 100 });
    expect(change).toHaveBeenLastCalledWith(
      expect.objectContaining({ waveformAmplitudeRangeDbfs: -5 })
    );
    fireEvent.doubleClick(rail);
    expect(change).toHaveBeenLastCalledWith(
      expect.objectContaining({ waveformAmplitudeRangeDbfs: 0 })
    );
    expect(onHistoryWheel).toHaveBeenCalledTimes(1);
  });

  it("uses stereo labels for idle placeholder lanes", () => {
    renderPanel();

    expect(screen.getByText("L")).toBeTruthy();
    expect(screen.getByText("R")).toBeTruthy();
    expect(screen.queryByText("Ch 1")).toBeNull();
    expect(screen.queryByText("Ch 2")).toBeNull();
  });

  it.each(["right-to-left", "bottom-to-top"])(
    "fits channel names in %s without removing waveform lanes",
    (waveformOrientation) => {
      let span = 72;
      let resizeLanes;
      const vertical = waveformOrientation === "bottom-to-top";
      const rect = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
        if (this.hasAttribute("data-waveform-lanes")) {
          return new DOMRect(0, 0, vertical ? span : 300, vertical ? 300 : span);
        }
        if (this.hasAttribute("data-channel-label-full")) return new DOMRect(0, 0, 26, 12);
        if (this.hasAttribute("data-channel-label-minimum")) {
          const isLfe =
            this.previousElementSibling?.getAttribute("data-channel-label-full") === "LFE";
          return new DOMRect(0, 0, isLfe ? 17 : 10, 12);
        }
        if (this.hasAttribute("data-channel-label-overhang")) return new DOMRect(0, 0, 10, 0);
        if (this.hasAttribute("data-waveform-label-rail")) return new DOMRect(0, 0, 16, 20);
        return rect.call(this);
      });
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback) {
            this.callback = callback;
          }
          observe(node) {
            if (node.hasAttribute("data-waveform-lanes")) resizeLanes = this.callback;
          }
          disconnect() {}
          unobserve() {}
        }
      );
      const { container } = renderPanel({
        channelCount: 12,
        peakLabelContext: { resolvedLayout: "7.1.4" },
        panelControls: { waveformOrientation, waveformAmplitudeRangeDbfs: -6 },
      });
      const visible = () =>
        container.querySelectorAll("[data-waveform-channel-label]:not([aria-hidden])");
      expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(12);
      expect(visible()).toHaveLength(0);
      expect(
        container.querySelector("[data-waveform-interaction-overlay]").getAttribute("style")
      ).toContain(vertical ? "bottom: 0px" : "left: 0px");

      span = 144;
      act(() => resizeLanes());
      expect(visible()).toHaveLength(vertical ? 12 : 6);
      const targets = container.querySelectorAll(
        '[data-tour-target="history"][data-tour-panel="waveform"]'
      );
      expect(targets).toHaveLength(1);
      expect(targets[0]).toBe(container.querySelector("[data-waveform-interaction-overlay]"));
      expect(targets[0].querySelector("[data-waveform-label-rail]")).toBeNull();
      if (vertical) {
        const clipped = [...visible()].find((label) => label.textContent === "LFE");
        expect(clipped).toBeDefined();
        const cellRect = new DOMRect(0, 0, 12, 12);
        const textRect = vi.fn(() => new DOMRect(0, 0, 12.25, 12));
        Object.defineProperty(clipped, "getBoundingClientRect", { value: () => cellRect });
        Object.defineProperty(clipped.firstElementChild, "getBoundingClientRect", {
          value: textRect,
        });
        hoverForTip(clipped);
        expect(screen.getByRole("tooltip").textContent).toBe(clipped.textContent);
        fireEvent.pointerLeave(clipped);
        expect(screen.queryByRole("tooltip")).toBeNull();
        textRect.mockReturnValue(new DOMRect(0, 0, 12.01, 12));
        hoverForTip(clipped);
        expect(screen.queryByRole("tooltip")).toBeNull();
      }

      expect(container.querySelector("[data-waveform-boundary]")).toBeNull();
      span = 1200;
      act(() => resizeLanes());
      expect(visible()).toHaveLength(12);
      const boundaries = () => container.querySelectorAll("[data-waveform-boundary]");
      const rails = container.querySelectorAll("[data-waveform-label-rail]");
      expect(boundaries()).toHaveLength(1);
      expect(rails[0].contains(boundaries()[0])).toBe(true);
      expect([...visible()].map((label) => label.textContent)).toContain("LFE");
      expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(12);

      vi.useFakeTimers();
      try {
        const advance = (ms) => act(() => vi.advanceTimersByTime(ms));
        const rail = /** @type {HTMLElement} */ (rails[1]);
        fireEvent.wheel(rail, { deltaY: -1 });
        advance(700);
        expect(boundaries()).toHaveLength(12);
        fireEvent.wheel(rail, { deltaY: -1 });
        advance(999);
        expect(boundaries()).toHaveLength(12);
        advance(1);
        expect(boundaries()).toHaveLength(1);

        rail.setPointerCapture = vi.fn();
        fireEvent.pointerDown(rail, { button: 0, pointerId: 1 });
        fireEvent.pointerMove(rail, { pointerId: 1, clientX: 12, clientY: -12 });
        advance(1500);
        expect(boundaries()).toHaveLength(12);
        fireEvent.pointerUp(rail, { pointerId: 1 });
        advance(999);
        expect(boundaries()).toHaveLength(12);
        advance(1);
        expect(boundaries()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("uses the shared chart axis gap between channel labels and waveform charts", () => {
    const { container } = renderPanel();

    const interactionOverlay = container.querySelector("[data-waveform-interaction-overlay]");

    expect(/** @type {HTMLElement} */ (interactionOverlay)?.style.left).toBe(
      "calc(var(--ui-chart-y-axis-rail-w) + var(--ui-space-1))"
    );
  });

  it("aligns the latest-edge hint with the waveform chart area", () => {
    const { container } = renderPanel({ effectiveOffsetSamples: 12 });

    const hint = container.querySelector("[data-timeline-latest-edge-hint]");
    expect(hint).toBeTruthy();

    expect(screen.queryByText(/Latest/i)).toBeNull();
  });

  it("updates the chart cursor when ctrl is pressed while hovering", () => {
    const { container } = renderPanel({ historyChartInteractive: true });
    const chart = container.querySelector("[data-waveform-interaction-overlay]");

    fireEvent.pointerMove(chart, { ctrlKey: false });
    expect(/** @type {HTMLElement} */ (chart)?.style.cursor).toBe("crosshair");

    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });

    expect(/** @type {HTMLElement} */ (chart)?.style.cursor).toBe("grab");
  });

  it("leaves gesture help outside the panel", () => {
    renderPanel({});

    expect(screen.queryByRole("button", { name: "Shortcuts and gestures" })).toBeNull();
  });

  it("does not recompute waveform buckets for unrelated rerenders", () => {
    const contextValue = { historyTimeTicks: ["14s", "11s", "7s", "4s", "0s"] };
    const { rerender } = render(waveformPanelTree(contextValue));
    expect(sliceWaveformSubHistoryMock).toHaveBeenCalledTimes(1);

    rerender(
      waveformPanelTree({
        ...contextValue,
        historyTimeTicks: ["15s", "11s", "7s", "4s", "0s"],
      })
    );

    expect(sliceWaveformSubHistoryMock).toHaveBeenCalledTimes(1);
  });

  it("uses the source-matched waveform index and preserves plain-history fallback", () => {
    const history = [{ timestampMs: 1000, waveformMin: [-0.2], waveformMax: [0.3] }];
    const index = { retainedEndSequence: 1 };
    const { rerender } = renderPanel({
      histSourceList: history,
      waveformHistoryIndex: index,
      visibleSamples: 1,
      channelCount: 2,
    });

    expect(sliceWaveformSubHistoryFromIndexMock).toHaveBeenCalledWith(history, index, 1, 0, 2, 0);
    expect(sliceWaveformSubHistoryMock).not.toHaveBeenCalled();

    rerender(
      waveformPanelTree({
        histSourceList: history,
        waveformHistoryIndex: null,
        visibleSamples: 1,
        channelCount: 2,
      })
    );
    expect(sliceWaveformSubHistoryMock).toHaveBeenCalledWith(history, 1, 0, 2, 0);
  });

  it("sizes buckets to the lane canvas's own backing width", () => {
    // One bucket per backing column. A width measured elsewhere (lanes minus the label rail) can
    // be a column off from what the canvas actually has.
    vi.stubGlobal("devicePixelRatio", 1);
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(333);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(40);
    vi.spyOn(HTMLDivElement.prototype, "clientWidth", "get").mockReturnValue(1000);

    renderPanel({ histSourceList: [], visibleSamples: 1, channelCount: 2 });

    expect(sliceWaveformSubHistoryMock).toHaveBeenLastCalledWith([], 1, 0, 2, 333);
  });

  it("reuses complete live columns only within one history and channel layout", () => {
    vi.stubGlobal("devicePixelRatio", 1);
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const history = () => ({
      length: 1,
      firstMs: 0,
      latestMs: 1002,
      queryRange: vi.fn(() => ({ mins: [-0.5, -0.25], maxes: [0.25, 0.5] })),
    });
    const blocks = history();
    const view = (waveformBlocks, channelCount = 2) =>
      waveformPanelTree({ waveformBlocks, channelCount, visibleSamples: 10 });
    const { rerender } = render(view(blocks));
    blocks.queryRange.mockClear();
    blocks.latestMs += 3;
    rerender(view(blocks));
    expect(blocks.queryRange).toHaveBeenCalledTimes(2);

    const replacement = history();
    replacement.latestMs = blocks.latestMs;
    rerender(view(replacement));
    expect(replacement.queryRange).toHaveBeenCalledTimes(101);
    replacement.queryRange.mockClear();
    rerender(view(replacement, 1));
    expect(replacement.queryRange).toHaveBeenCalledTimes(101);
  });

  it("does not touch the spectral ring while both overlays are off", () => {
    // Both default to off, and nothing reads the result in that state: the arrays only reach
    // `drawWaveformCanvas`, which looks at them under Frequency Color and Centroid.
    renderPanel({ channelCount: 2 });

    expect(sliceSpectralWaveformMetricsMock).not.toHaveBeenCalled();
  });

  it.each([["waveformFrequencyColor"], ["waveformCentroid"]])(
    "derives the spectral metrics as soon as %s is on",
    (control) => {
      renderPanel({ channelCount: 2, panelControls: { [control]: true } });

      expect(sliceSpectralWaveformMetricsMock).toHaveBeenCalled();
    }
  );

  it("turning an overlay off stops the work again, even when the window moves", () => {
    const { rerender } = render(
      waveformPanelTree({ channelCount: 2, panelControls: { waveformCentroid: true } })
    );
    expect(sliceSpectralWaveformMetricsMock).toHaveBeenCalled();

    sliceSpectralWaveformMetricsMock.mockClear();
    rerender(waveformPanelTree({ channelCount: 2, panelControls: { waveformCentroid: false } }));
    // A rerender on its own leaves the memo's other inputs untouched, so it would stay quiet
    // whether or not the gate exists. Move the window too: that is what would recompute.
    rerender(
      waveformPanelTree({
        channelCount: 2,
        visibleSamples: 120,
        panelControls: { waveformCentroid: false },
      })
    );

    expect(sliceSpectralWaveformMetricsMock).not.toHaveBeenCalled();
  });

  it("paints a frozen trace with its new projection before presenting a rotated lane", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const width = vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(100);
    const height = vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(context));
    const waveformBlocks = {
      length: 1,
      firstMs: 0,
      latestMs: 1002,
      queryRange: () => ({ mins: [-0.5], maxes: [0.25] }),
    };
    const view = (waveformOrientation) =>
      waveformPanelTree({
        waveformBlocks,
        channelCount: 1,
        visibleSamples: 10,
        selectedOffset: 1,
        showSelLine: true,
        selLineX: 150,
        panelControls: { waveformOrientation, waveformFrequencyColor: true },
      });
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(view("right-to-left"));
      const guide = () => container.querySelector("line[data-time-selection]");
      expect(guide().getAttribute("x1")).toBe("150");
      act(() => vi.advanceTimersToNextFrame());
      expect(context.clearRect).toHaveBeenLastCalledWith(0, 0, 100, 80);
      context.stroke.mockClear();
      context.clearRect.mockClear();
      width.mockReturnValue(30);
      height.mockReturnValue(75);
      rerender(view("top-to-bottom"));
      expect(guide().getAttribute("y1")).toBe("0.75");
      expect(guide().getAttribute("x2")).toBe("600");
      // No frame has fired since the rotation. A blank canvas here is already visible.
      expect(context.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, 60, 75);
      expect(context.stroke).toHaveBeenCalledTimes(76);
      act(() => vi.advanceTimersToNextFrame());
      expect(context.clearRect).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still draws after StrictMode tears the lane effects down and mounts them again", () => {
    // Queue frames instead of running them inline: the defect is a cancelled frame whose id stays
    // in the lane's ref, so the remounted effect's draw request is swallowed by the pending guard.
    const frames = new Map();
    let nextFrameId = 1;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb) => {
        frames.set(nextFrameId, cb);
        return nextFrameId++;
      })
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id) => frames.delete(id))
    );
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(context));
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(40);

    render(<StrictMode>{waveformPanelTree({ channelCount: 2 })}</StrictMode>);
    expect(frames.size).toBe(1);
    for (const [id, cb] of [...frames]) {
      frames.delete(id);
      cb();
    }

    // One clear per lane: every lane painted its first frame.
    expect(context.clearRect).toHaveBeenCalledTimes(2);
  });

  it("does not slice waveform history while the panel instance is hidden", () => {
    renderPanel({ panelVisible: false });

    expect(sliceWaveformSubHistoryMock).not.toHaveBeenCalled();
  });

  it("refreshes the live hover value when waveform buckets change without pointer movement", () => {
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb) => {
        cb();
        return 1;
      })
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 400,
      height: 120,
      top: 0,
      right: 400,
      bottom: 120,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      standIn({
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        setTransform: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
      })
    );
    sliceWaveformSubHistoryMock.mockImplementation((histSourceList) => {
      const maxL = histSourceList?.[0]?.timestampMs === 1100 ? 1 : 0.5;
      return {
        mins: [[0], [0]],
        maxes: [[maxL], [0.25]],
        bucketCount: 1,
        fracPhase: 0,
        firstBucket: 0,
        lastBucket: 0,
        kStart: 0,
      };
    });

    const { container, rerender } = renderPanel({
      histSourceList: [{ timestampMs: 1000 }],
      visibleSamples: 1,
      channelCount: 2,
      historyChartInteractive: true,
    });
    const chart = container.querySelector("[data-waveform-interaction-overlay]");

    fireEvent(
      chart,
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 0,
        clientY: 60,
      })
    );
    expect(screen.getByText("-6.0 dBFS")).toBeTruthy();
    const hud = screen.getByText("-6.0 dBFS").closest("[data-chart-hover-hud]");
    expect(hud.parentElement.hasAttribute("data-chart-hud-boundary")).toBe(true);

    rerender(
      waveformPanelTree({
        histSourceList: [{ timestampMs: 1100 }],
        visibleSamples: 1,
        channelCount: 2,
        historyChartInteractive: true,
      })
    );

    expect(screen.getByText("0.0 dBFS")).toBeTruthy();
  });
});

const createRenderer = vi.hoisted(() => vi.fn());
vi.mock("./waveformWebGL.js", () => ({ createWaveformWebGL: createRenderer }));

describe("shared Waveform surface", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("VITE_WAVEFORM_WEBGL", undefined);
    vi.stubGlobal("WebGL2RenderingContext", class {});
    vi.stubGlobal("devicePixelRatio", 1);
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(123);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(47);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(HTMLDivElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.hasAttribute("data-waveform-lane")) {
        const rows = [...this.parentElement.querySelectorAll("[data-waveform-lane]")];
        const h = 47 / rows.length;
        return new DOMRect(0, rows.indexOf(this) * h, 123, h);
      }
      return new DOMRect(0, 0, 123, 47);
    });
    createRenderer.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("skips WebGL when the build forces Canvas", () => {
    vi.stubEnv("VITE_WAVEFORM_WEBGL", "0");
    const { container } = renderPanel({ channelCount: 2 });
    expect(createRenderer).not.toHaveBeenCalled();
    expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(2);
  });

  it("keeps the waveform visible if WebGL initialization throws", () => {
    createRenderer.mockImplementation(() => {
      throw new DOMException("Context blocked", "SecurityError");
    });
    const { container } = renderPanel({ channelCount: 2 });
    expect(createRenderer).toHaveBeenCalledOnce();
    expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(2);
  });

  it("defaults to WebGL, snaps shared edges, restores frozen data and cancels queued work on unmount", () => {
    const draw = vi.fn(() => true),
      dispose = vi.fn();
    createRenderer.mockImplementation(() => ({ draw, dispose }));
    const { container, unmount, rerender } = renderPanel({ channelCount: 3 });
    act(() => vi.advanceTimersToNextFrame());
    const canvas = container.querySelector("canvas");
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(draw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ timePixels: 123 })]),
      new Float32Array([16, 47 / 3, 0, 15, 47 / 3, 16, 16, 47 / 3, 31]),
      expect.objectContaining({ timeCss: 123 })
    );
    const loss = new Event("webglcontextlost", { cancelable: true });
    fireEvent(canvas, loss);
    expect(loss.defaultPrevented).toBe(true);
    expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(3);
    rerender(waveformPanelTree({ channelCount: 2 }));
    draw.mockClear();
    fireEvent(canvas, new Event("webglcontextrestored"));
    act(() => vi.advanceTimersToNextFrame());
    expect(createRenderer).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(draw).toHaveBeenCalledWith(
      expect.any(Array),
      new Float32Array([24, 23.5, 0, 23, 23.5, 24]),
      expect.any(Object)
    );
    rerender(waveformPanelTree({ channelCount: 3 }));
    unmount();
    draw.mockClear();
    act(() => vi.advanceTimersToNextFrame());
    expect(draw).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("disposes a rejected renderer and continues with the matching Canvas projection", () => {
    const dispose = vi.fn();
    const draw = vi.fn(() => false);
    createRenderer.mockReturnValue({ draw, dispose, glLost: () => false });
    const { container } = renderPanel({ channelCount: 2 });
    act(() => vi.advanceTimersToNextFrame());
    expect(draw).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(2);
    expect(sliceWaveformSubHistoryMock).toHaveBeenLastCalledWith([], 0, 0, 2, 123);
  });

  it("falls back to lane canvases when WebGL cannot start", () => {
    createRenderer.mockReturnValue(null);
    const { container } = renderPanel({ channelCount: 2 });
    expect(container.querySelectorAll("[data-waveform-lane] canvas")).toHaveLength(2);
    expect(container.querySelectorAll("canvas")).toHaveLength(2);
  });
});

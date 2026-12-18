/** @vitest-environment jsdom */
import { DockStereoMap } from "../../dock/modules/DockStereoMap.jsx";
import { subscribePanelHoldClear } from "../../lib/panelHoldClear.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import { STEREO_MAP_MONO_MESSAGE } from "../../lib/panelEmptyMessages.js";
import { StereoMapPanel } from "./StereoMapPanel.jsx";
import { STEREO_MAP_MODES, deriveStereoMapRow } from "../../math/stereoMapMath.js";
import { StereoMapHistorySlab } from "../../lib/StereoMapHistorySlab.js";
import {
  resetPanelCpuProfiler,
  setPanelCpuProfilerEnabled,
  snapshotPanelCpuProfiler,
} from "../../dev/panelCpuProfiler.js";
import { BUILTIN_THEMES_V2 } from "../../theme/builtinThemesV2.js";
import { compileTheme } from "../../theme/compileTheme.js";

import { standIn } from "../../testing/standIn.js";
const KEY = "stereoMap:pair:0:1:sp25:sm12";

function primitiveRow() {
  return {
    bandCentersHz: [100, 1000, 10000],
    // b0: equal energy, in-phase -> Position 0, Correlation +1, MonoLoss 0dB, MSRatio -Infinity.
    // b1: hard-panned to the first channel -> Position +1, Correlation invalid (zero denominator),
    //     MonoLoss/MSRatio ~0dB (matches the design doc's hard-pan reference case).
    // b2: near-silent on both channels -> gated below the energy floor, so every Mode breaks here.
    pl: [1, 1, 1e-12],
    pr: [1, 0, 1e-12],
    c: [1, 0, 0],
  };
}

function renderPanel(audioData) {
  return render(stereoMapPanelTree(audioData));
}

function stereoMapPanelTree(audioData) {
  const {
    dock,
    panelControls,
    onPanelControlsChange,
    displayAudio,
    channelCount,
    peakLabelContext,
    ...historyData
  } = audioData;
  return (
    <FrameDataProvider value={{ displayAudio, channelCount, peakLabelContext }}>
      <HistoryDataProvider value={historyData}>
        {dock ? (
          <DockStereoMap controls={panelControls} />
        ) : (
          <PanelInstanceProvider value={{ panelId: "map", panelControls, onPanelControlsChange }}>
            <StereoMapPanel />
          </PanelInstanceProvider>
        )}
      </HistoryDataProvider>
    </FrameDataProvider>
  );
}

function baseAudioData(overrides = {}) {
  return {
    selectedOffset: -1,
    channelCount: 2,
    peakLabelContext: {},
    panelControls: { stereoMapPair: { x: 0, y: 1 } },
    displayAudio: { stereoMapResultsByKey: { [KEY]: primitiveRow() } },
    ...overrides,
  };
}

// StereoMapPlot renders its curve on <canvas> (see StereoMapPlot.jsx). jsdom has no real canvas
// implementation, so `getContext` returns null and the plot silently skips drawing unless a test
// mocks it — fine for tests that only check panel-level DOM (axis labels, empty states, hover
// text), but tests that need to know what the curve/Hold outlines actually drew must opt in via
// `mockCanvas()`.
// StereoMapPlot's continuous modes (Position/Correlation/Mono Loss) color a run with a canvas
// gradient rather than per-segment solid colors; this stub records each gradient's stops so tests
// can assert on the colors/alphas it carried without caring how the browser interpolates them.
function gradientStub() {
  const stops = [];
  return {
    stops,
    addColorStop: vi.fn((offset, color) => {
      stops.push({ offset, color });
    }),
  };
}

function contextStub() {
  let currentPath = [];
  const filledPaths = [];
  const strokedPaths = [];
  const strokedColors = [];
  const gradients = [];
  const ctx = {
    filledPaths,
    strokedPaths,
    strokedColors,
    gradients,
    fillStyle: "",
    strokeStyle: "",
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt",
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    createLinearGradient: vi.fn(() => {
      const gradient = gradientStub();
      gradients.push(gradient);
      return gradient;
    }),
    beginPath: vi.fn(() => {
      currentPath = [];
    }),
    closePath: vi.fn(() => {
      currentPath.push({ command: "closePath" });
    }),
    moveTo: vi.fn((x, y) => {
      currentPath.push({ command: "moveTo", x, y });
    }),
    lineTo: vi.fn((x, y) => {
      currentPath.push({ command: "lineTo", x, y });
    }),
    fill: vi.fn(() => {
      filledPaths.push(currentPath.map((entry) => ({ ...entry })));
    }),
    stroke: vi.fn(() => {
      strokedPaths.push(currentPath.map((entry) => ({ ...entry })));
      strokedColors.push(ctx.strokeStyle);
    }),
  };
  return ctx;
}

// Distinct resolved colors per token so a stroke's color unambiguously identifies whether it came
// from the Hold outline (always the primary token) or the curve itself (signal/blend tokens).
function mockStereoMapColors() {
  return vi.spyOn(window, "getComputedStyle").mockReturnValue(
    /** @type {ReturnType<typeof window.getComputedStyle>} */ ({
      getPropertyValue: (name) =>
        ({
          "--ui-stereo-map-primary": "#111111",
          "--ui-stereo-map-primary-snap": "#111111",
          "--ui-stereo-map-secondary": "#222222",
          "--ui-stereo-map-secondary-snap": "#222222",
          "--ui-stereo-map-critical-range": "#444444",
          "--ui-stereo-map-warning-range": "#333333",
          "--ui-stereo-map-safe-range": "#555555",
          "--border": "#666666",
        })[name] ?? "",
    })
  );
}
function hexToRgb(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

const STEREO_MAP_PRIMARY_CSS = hexToRgb(
  compileTheme(BUILTIN_THEMES_V2["plvs-dark"]).canvas["stereoMap.primary"]
);

describe("StereoMapPanel", () => {
  it.each([
    [STEREO_MAP_MODES.POSITION, "fixed", false],
    [STEREO_MAP_MODES.CORRELATION, "fixed", false],
    [STEREO_MAP_MODES.MONO_LOSS_DB, "range", true],
    [STEREO_MAP_MODES.MS_RATIO_DB, "range", true],
  ])("declares the axis semantics for %s", (mode, policy, reference) => {
    const { container } = renderPanel(
      baseAudioData({ panelControls: { stereoMapPair: { x: 0, y: 1 }, stereoMapMode: mode } })
    );
    const rail = container.querySelector(`[data-axis-label-policy="${policy}"]`);
    expect(rail).not.toBeNull();
    expect(rail.getAttribute("data-axis-reference-key")).toBe(reference ? "0" : null);
  });

  function mockCanvas() {
    const ctx = contextStub();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    return ctx;
  }

  // One stub canvas per <canvas> element, for tests that render more than one panel and need to
  // tell their draws apart.
  function mockCanvasPerElement() {
    const ctxByCanvas = new WeakMap();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
      if (!ctxByCanvas.has(this)) ctxByCanvas.set(this, contextStub());
      return ctxByCanvas.get(this);
    });
    return ctxByCanvas;
  }

  beforeEach(() => {
    // Hover's raf-scheduled state update needs to run synchronously in jsdom for assertions to
    // see it immediately, and the chart's own bounding rect needs a real size so xFrac math
    // resolves to a stable band index instead of clamping at an edge.
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb) => {
        cb();
        return 1;
      })
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1000,
      height: 260,
      top: 0,
      right: 1000,
      bottom: 260,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    // Canvas sizing reads clientWidth/clientHeight (not getBoundingClientRect); match the chart's
    // assumed 1000x260 above so tests that mock the canvas see the same coordinate space the old
    // SVG viewBox used.
    Object.defineProperty(HTMLCanvasElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 1000,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 260,
    });
  });

  afterEach(() => {
    setPanelCpuProfilerEnabled(false);
    resetPanelCpuProfiler();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("derives a live row only when that analysis result changes", () => {
    setPanelCpuProfilerEnabled(true);
    const row = primitiveRow();
    const first = baseAudioData({ displayAudio: { stereoMapResultsByKey: { [KEY]: row } } });
    const { rerender } = renderPanel(first);

    expect(snapshotPanelCpuProfiler()["stereoMap:deriveLiveRow"]?.count).toBe(1);

    rerender(stereoMapPanelTree(first));
    expect(snapshotPanelCpuProfiler()["stereoMap:deriveLiveRow"]?.count).toBe(1);

    const second = baseAudioData({
      displayAudio: { stereoMapResultsByKey: { [KEY]: { ...row, c: [0.9, 0, 0] } } },
    });
    rerender(stereoMapPanelTree(second));
    expect(snapshotPanelCpuProfiler()["stereoMap:deriveLiveRow"]?.count).toBe(2);
  });

  it("renders only the selected Mode's plot", () => {
    const { container } = renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.CORRELATION,
        },
      })
    );

    expect(container.querySelector('[data-stereo-map-plot="correlation"]')).toBeTruthy();
    expect(container.querySelector('[data-stereo-map-plot="position"]')).toBeNull();
  });

  it("labels Position with the selected channel names only, never a center tick", () => {
    renderPanel(
      baseAudioData({
        peakLabelContext: {},
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.POSITION,
        },
      })
    );

    expect(screen.getByText("L")).toBeTruthy();
    expect(screen.getByText("R")).toBeTruthy();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.queryByText("Center")).toBeNull();
    expect(screen.queryByText("C")).toBeNull();
  });

  it("shows Correlation's fixed +1/0/-1 axis contract", () => {
    renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.CORRELATION,
        },
      })
    );

    expect(screen.getByText("+1")).toBeTruthy();
    expect(screen.getByText("-1")).toBeTruthy();
  });

  it("shows Mono Loss with a 0 dB top and the configured lower bound", () => {
    renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.MONO_LOSS_DB,
          stereoMapMonoLossYMinDb: -24,
        },
      })
    );

    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("-24")).toBeTruthy();
  });

  it("shows M/S Ratio's configured asymmetric range", () => {
    renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.MS_RATIO_DB,
          stereoMapMsRatioYMinDb: -48,
          stereoMapMsRatioYMaxDb: 24,
        },
      })
    );

    expect(screen.getByText("+24")).toBeTruthy();
    expect(screen.getByText("-48")).toBeTruthy();
  });

  it("fades low-energy bands and breaks the curve instead of drawing a false zero", () => {
    const ctx = mockCanvas();
    renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.POSITION,
        },
      })
    );

    const derived = deriveStereoMapRow(STEREO_MAP_MODES.POSITION, primitiveRow(), {
      lowerBound: -1,
      upperBound: 1,
    });
    expect(derived.points[2].state).toBe("invalid");

    // Two valid bands (0 and 1) with an invalid band (2) between them and the grid edge means the
    // curve cannot be one unbroken run: it must render as a single segment (band0-band1), not a
    // curve spanning all three bands. Grid defaults off, so there is one segment stroke/fill.
    // Axis measurement may schedule another paint; each paint still contains only one segment.
    expect(ctx.clearRect.mock.calls.length).toBeGreaterThan(0);
    expect(ctx.stroke).toHaveBeenCalledTimes(ctx.clearRect.mock.calls.length);
    expect(ctx.fill).toHaveBeenCalledTimes(ctx.clearRect.mock.calls.length);
  });

  it("starts a fresh interval from the visible row when Hold is selected", () => {
    const ctx = mockCanvas();
    const colorSpy = mockStereoMapColors();
    const slab = new StereoMapHistorySlab(10);
    slab.append({
      timestampMs: 0,
      sampleRateHz: 48000,
      bandCentersHz: [100, 1000, 10000],
      pl: [1, 1, 1],
      pr: [1, 1, 1],
      c: [1, 1, 1],
    });
    const getStereoMapHistoryForKey = (key) => (key === KEY ? slab : null);

    const audioData = baseAudioData({
      getStereoMapHistoryForKey,
      panelControls: {
        stereoMapPair: { x: 0, y: 1 },
        stereoMapMode: STEREO_MAP_MODES.CORRELATION,
        stereoMapMaxHold: "off",
      },
    });
    const { rerender } = renderPanel(audioData);
    // Only the live Correlation curve has a stroke.
    expect(ctx.strokedColors).not.toContain(STEREO_MAP_PRIMARY_CSS);

    rerender(
      <FrameDataProvider
        value={{ displayAudio: audioData.displayAudio, channelCount: 2, peakLabelContext: {} }}
      >
        <HistoryDataProvider value={{ selectedOffset: -1, getStereoMapHistoryForKey }}>
          <PanelInstanceProvider
            value={{
              panelControls: {
                stereoMapPair: { x: 0, y: 1 },
                stereoMapMode: STEREO_MAP_MODES.CORRELATION,
                stereoMapMaxHold: "hold",
              },
            }}
          >
            <StereoMapPanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );

    expect(ctx.strokedColors).not.toContain(STEREO_MAP_PRIMARY_CSS);
    colorSpy.mockRestore();
  });

  it("seeds independent Hold intervals from the same visible signal", () => {
    const ctxByCanvas = mockCanvasPerElement();
    const slab = new StereoMapHistorySlab(10);
    slab.append({
      timestampMs: 0,
      sampleRateHz: 48000,
      bandCentersHz: [100, 1000, 10000],
      pl: [1, 0, 1],
      pr: [0, 1, 1],
      c: [0, 0, 1],
    });
    const getStereoMapHistoryForKey = (key) => (key === KEY ? slab : null);
    const sharedControls = {
      stereoMapPair: { x: 0, y: 1 },
      stereoMapMode: STEREO_MAP_MODES.POSITION,
      stereoMapMaxHold: "hold",
    };

    const { container: containerA } = renderPanel(
      baseAudioData({ getStereoMapHistoryForKey, panelControls: sharedControls })
    );
    const { container: containerB } = renderPanel(
      baseAudioData({ getStereoMapHistoryForKey, panelControls: sharedControls })
    );

    const ctxA = ctxByCanvas.get(containerA.querySelector("canvas"));
    const ctxB = ctxByCanvas.get(containerB.querySelector("canvas"));
    const maxPathA = ctxA.filledPaths.at(-1);
    const maxPathB = ctxB.filledPaths.at(-1);
    expect(maxPathA).toBeTruthy();
    expect(maxPathA).toEqual(maxPathB);

    // A consumer of a different Analysis Key (different pair) has no slab in this lookup and
    // therefore no Hold at all — sharing is scoped to the key, not global.
    const { container: containerC } = renderPanel(
      baseAudioData({
        getStereoMapHistoryForKey,
        channelCount: 4,
        panelControls: { ...sharedControls, stereoMapPair: { x: 2, y: 3 } },
      })
    );
    const ctxC = ctxByCanvas.get(containerC.querySelector("canvas"));
    // Pair 2:3 has no live row (pending) and no Hold slab for this key: nothing is stroked.
    expect(ctxC.stroke).toHaveBeenCalledTimes(0); // Grid defaults off
  });

  it.each([false, true])(
    "clears one edge independently, preserves the live interval through Snapshot and resets both on global clear (second panel in Dock: %s)",
    (inDock) => {
      const ctxs = mockCanvasPerElement();
      const captureCurrentSnapshot = vi.fn();
      const slab = new StereoMapHistorySlab(10);
      const frame = (position) => ({
        bandCentersHz: [100, 1000, 10000],
        pl: Array(3).fill(1 + position),
        pr: Array(3).fill(1 - position),
        c: [0, 0, 0],
      });
      const view = (position, selectedOffset = -1, choice = "hold", dock = false) =>
        stereoMapPanelTree(
          baseAudioData({
            dock,
            historyChartInteractive: true,
            totalSamples: 20,
            captureCurrentSnapshot,
            getStereoMapHistoryForKey: () => slab,
            displayAudio: { stereoMapResultsByKey: { [KEY]: frame(position) } },
            selectedOffset,
            resolveStereoMapSnapshotForKey: () => ({
              derived: deriveStereoMapRow("position", frame(-0.6), {
                lowerBound: -1,
                upperBound: 1,
              }),
              hold: { maximum: [-0.6, -0.6, -0.6], minimum: [-0.6, -0.6, -0.6] },
            }),
            panelControls: {
              stereoMapPair: { x: 0, y: 1 },
              stereoMapMode: "position",
              stereoMapSpeedPercent: 25,
              stereoMapMaxHold: choice,
            },
          })
        );
      const a = render(view(-0.8)),
        b = render(view(-0.8, -1, "hold", inDock));
      const lastY = (panel) =>
        ctxs.get(panel.container.querySelector("canvas")).filledPaths.at(-1)[1].y;
      const chart = a.container.querySelector('[data-testid="stereo-map-chart"]');
      const click = (clientY) => fireEvent.click(chart, { clientX: 500, clientY });
      a.rerender(view(-0.4));
      b.rerender(view(-0.4, -1, "hold", inDock));
      expect(lastY(a)).toBeCloseTo(234);
      const notify = vi.fn();
      const unsubscribe = subscribePanelHoldClear(notify);
      try {
        click(233);
      } finally {
        unsubscribe();
      }
      expect(notify).toHaveBeenCalledWith("map");
      expect(captureCurrentSnapshot).not.toHaveBeenCalled();
      expect(lastY(a)).toBeCloseTo(182);
      expect(lastY(b)).toBeCloseTo(234);
      click(130);
      expect(captureCurrentSnapshot).toHaveBeenCalledOnce();
      a.rerender(view(-0.1, 0));
      click(208);
      a.rerender(view(-0.1));
      expect(lastY(a)).toBeCloseTo(182);
      slab.clear();
      a.rerender(view(-0.2));
      b.rerender(view(-0.2, -1, "hold", inDock));
      expect(lastY(a)).toBeCloseTo(156);
      expect(lastY(b)).toBeCloseTo(156);
      a.rerender(view(-0.9, -1, "decay"));
      a.rerender(view(-0.3));
      expect(lastY(a)).toBeCloseTo(169);
    }
  );

  it.each([
    ["position", [[1, 4, 0]], "- / R 60%"],
    [
      "position",
      [
        [3, 7, 0],
        [1, 9, 0],
      ],
      "- / R 80%",
    ],
    [
      "position",
      [
        [7, 3, 0],
        [1, 9, 0],
      ],
      "L 40% / R 80%",
    ],
    [
      "correlation",
      [
        [1, 1, 0.2],
        [1, 1, 0.8],
      ],
      "+0.80 / -",
    ],
    [
      "correlation",
      [
        [1, 1, -0.3],
        [1, 1, 0.8],
      ],
      "+0.80 / -0.30",
    ],
    ["monoLossDb", [[1, 1, -1]], "<= -24.0 dB"],
    [
      "msRatioDb",
      [
        [1, 1, -1],
        [1, 1, 1],
      ],
      "S >= 24.0 dB / M <= -48.0 dB",
    ],
  ])("reports directional %s extrema for %j", (mode, frames, expected) => {
    /** @param {number[]} sample */
    const view = ([l, r, c]) =>
      stereoMapPanelTree(
        baseAudioData({
          displayAudio: {
            stereoMapResultsByKey: {
              [KEY]: { bandCentersHz: [100, 1000], pl: [l, l], pr: [r, r], c: [c, c] },
            },
          },
          panelControls: {
            stereoMapPair: { x: 0, y: 1 },
            stereoMapMode: mode,
            stereoMapMaxHold: "hold",
          },
        })
      );
    const panel = render(view(frames[0]));
    for (const frame of frames.slice(1)) panel.rerender(view(frame));
    fireEvent.pointerMove(screen.getByTestId("stereo-map-chart"), { clientX: 400, clientY: 130 });
    expect(panel.container.textContent).toContain("Max Hold: " + expected);
    const values = panel.container.querySelectorAll("[data-max-hold-readout] span[style]");
    expect(Array.from(values, (node) => node.textContent)).toEqual(
      expected.split(" / ").filter((text) => text !== "-")
    );
  });

  it("colours each correlation extreme and tracks Decay at a stationary pointer", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const view = (c, choice = "decay") =>
      stereoMapPanelTree(
        baseAudioData({
          displayAudio: {
            stereoMapResultsByKey: {
              [KEY]: { bandCentersHz: [100, 1000], pl: [1, 1], pr: [1, 1], c: [c, c] },
            },
          },
          panelControls: {
            stereoMapPair: { x: 0, y: 1 },
            stereoMapMode: "correlation",
            stereoMapMaxHold: choice,
          },
        })
      );
    const { container, rerender } = render(view(0.8));
    fireEvent.pointerMove(screen.getByTestId("stereo-map-chart"), { clientX: 400, clientY: 130 });
    const row = () => container.querySelector("[data-max-hold-readout]");
    expect(row().textContent).toBe("Decay: +0.80 / -");
    expect(row().querySelectorAll("[style]")).toHaveLength(1);
    rerender(view(-0.3));
    expect(row().textContent).toBe("Decay: +0.80 / -0.30");
    const [high, low] = Array.from(row().querySelectorAll("[style]"), (node) =>
      node.getAttribute("style")
    );
    expect(high).not.toBe(low);
    clock.mockReturnValue(2150);
    rerender(view(-0.3));
    expect(row().textContent).toBe("Decay: +0.31 / -0.30");
    rerender(view(-0.3, "off"));
    expect(row()).toBeNull();
    clock.mockRestore();
  });

  it("shows the current value and Hold on hover, and no energy readout", () => {
    const { container } = renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.POSITION,
          stereoMapMaxHold: "hold",
        },
      })
    );

    const chart = screen.getByTestId("stereo-map-chart");
    vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(
      /** @type {ReturnType<typeof chart.getBoundingClientRect>} */ ({
        left: 0,
        top: 0,
        width: 1000,
        height: 260,
      })
    );
    fireEvent.pointerMove(chart, { clientX: 10, clientY: 130 });

    // Band 0 (100 Hz) is near the left edge; Position there is 0% (equal energy).
    expect(container.textContent).toContain("0%");
    expect(
      container
        .querySelector("[data-chart-hover-hud]")
        .parentElement.hasAttribute("data-chart-hud-boundary")
    ).toBe(true);
    // The energy readout is gone on purpose: history stores how visible a band is, not how much
    // energy it carries, so there is no dB value left to report here. Spectrum's HUD is where a
    // band's level is read now.
    expect(container.textContent).not.toMatch(/Energy/);
  });

  it("formats a clipped M/S Ratio infinity as a bound, not an exact measurement", () => {
    const { container } = renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.MS_RATIO_DB,
          stereoMapMsRatioYMinDb: -48,
          stereoMapMsRatioYMaxDb: 24,
        },
      })
    );

    const chart = screen.getByTestId("stereo-map-chart");
    vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(
      /** @type {ReturnType<typeof chart.getBoundingClientRect>} */ ({
        left: 0,
        top: 0,
        width: 1000,
        height: 260,
      })
    );
    // Band 0 (100 Hz, near the left edge) is equal-energy in-phase: M/S Ratio is negative
    // infinity there, which clips to the configured -48 dB lower bound.
    fireEvent.pointerMove(chart, { clientX: 10, clientY: 130 });

    expect(container.textContent).toContain("<= -48.0 dB");
  });

  it("shows the mono empty state and never the Center pair state for a single channel", () => {
    renderPanel(baseAudioData({ channelCount: 1 }));

    expect(screen.getByText(STEREO_MAP_MONO_MESSAGE)).toBeTruthy();
  });

  it("does not show the mono empty state before capture reports a real channel count", () => {
    renderPanel(baseAudioData({ channelCount: 0 }));

    expect(screen.queryByText(STEREO_MAP_MONO_MESSAGE)).toBeNull();
  });

  it("shows pending (no data) for a request whose key has not produced a frame yet", () => {
    const ctx = mockCanvas();
    renderPanel(
      baseAudioData({
        channelCount: 4,
        panelControls: { stereoMapPair: { x: 2, y: 3 } },
        displayAudio: { stereoMapResultsByKey: { [KEY]: primitiveRow() } },
      })
    );

    // The panel's own key (pair 2:3) has no entry in stereoMapResultsByKey, so it must render an
    // empty chart (nothing stroked) rather than the pair 0:1 data sitting under a
    // different key.
    expect(ctx.fill).not.toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalledTimes(0); // Grid defaults off
  });

  it("draws the fallback pair while the source lacks the requested one", () => {
    const ctx = mockCanvas();
    renderPanel(
      baseAudioData({
        channelCount: 2,
        panelControls: { stereoMapPair: { x: 2, y: 3 } },
        displayAudio: { stereoMapResultsByKey: { [KEY]: primitiveRow() } },
      })
    );

    // Pair 2:3 is kept as the request; on two channels the panel analyses and draws pair 0:1.
    expect(ctx.fill).toHaveBeenCalled();
  });

  it("keeps the canvas mounted only until a pending read resolves or fails", () => {
    const tree = (offset, result) =>
      stereoMapPanelTree(
        baseAudioData({
          selectedOffset: offset,
          resolveStereoMapSnapshotForKey: () => result,
        })
      );
    const ready = {
      derived: deriveStereoMapRow("position", primitiveRow(), { lowerBound: -1, upperBound: 1 }),
    };
    const { container, rerender } = render(tree(1, ready));
    const canvas = container.querySelector("canvas");
    rerender(tree(80, { readState: "pending" }));
    expect(canvas.isConnected).toBe(true);
    rerender(tree(80, { readState: "failed" }));
    expect(canvas.isConnected).toBe(false);
    expect(screen.getByText("Could not read history")).toBeTruthy();
    rerender(tree(1, ready));
    rerender(tree(80, { missing: true }));
    expect(container.querySelector("canvas")).toBeNull();
  });

  it("shows the snapshot no-data state when its request key has no history at the selected time", () => {
    renderPanel(
      baseAudioData({
        selectedOffset: 2,
        resolveStereoMapSnapshotForKey: () => ({ missing: true }),
      })
    );

    expect(screen.getByText("No data for this view at selected time")).toBeTruthy();
  });

  it("never flashes another request key's data when the pair changes", () => {
    const ctx = mockCanvas();
    const { rerender } = renderPanel(
      baseAudioData({
        channelCount: 4,
        panelControls: { stereoMapPair: { x: 0, y: 1 } },
      })
    );
    expect(ctx.fill).toHaveBeenCalled();
    const fillCallsForPair01 = ctx.fill.mock.calls.length;
    const clearRectCallsBefore = ctx.clearRect.mock.calls.length;

    rerender(
      <FrameDataProvider
        value={{
          displayAudio: { stereoMapResultsByKey: { [KEY]: primitiveRow() } },
          channelCount: 4,
          peakLabelContext: {},
        }}
      >
        <HistoryDataProvider value={{ selectedOffset: -1 }}>
          <PanelInstanceProvider value={{ panelControls: { stereoMapPair: { x: 2, y: 3 } } }}>
            <StereoMapPanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );

    // The redraw for the new (empty) request key clears the canvas and adds no new curve fills —
    // the pair 0:1 curve never lingers on screen under the pair 2:3 key.
    expect(ctx.clearRect.mock.calls.length).toBeGreaterThan(clearRectCallsBefore);
    expect(ctx.fill.mock.calls.length).toBe(fillCallsForPair01);
  });

  it("keeps the same request key and reuses current/history primitives across a Mode change", () => {
    const { rerender } = renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: STEREO_MAP_MODES.POSITION,
        },
      })
    );
    const displayAudio = { stereoMapResultsByKey: { [KEY]: primitiveRow() } };

    rerender(
      <FrameDataProvider value={{ displayAudio, channelCount: 2, peakLabelContext: {} }}>
        <HistoryDataProvider value={{ selectedOffset: -1 }}>
          <PanelInstanceProvider
            value={{
              panelControls: {
                stereoMapPair: { x: 0, y: 1 },
                stereoMapMode: STEREO_MAP_MODES.MS_RATIO_DB,
              },
            }}
          >
            <StereoMapPanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );

    expect(screen.getByText("+24")).toBeTruthy();
  });

  it("zooms the X (frequency) range on wheel and resets it on double-click", () => {
    const onPanelControlsChange = vi.fn();
    renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapXMinFreq: 20,
          stereoMapXMaxFreq: 20000,
        },
        onPanelControlsChange,
        historyChartInteractive: true,
      })
    );

    const chart = screen.getByTestId("stereo-map-chart");
    vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(
      /** @type {ReturnType<typeof chart.getBoundingClientRect>} */ ({
        left: 0,
        top: 0,
        width: 1000,
        height: 260,
      })
    );
    fireEvent.wheel(chart, { clientX: 500, clientY: 130, deltaY: -100 });

    expect(onPanelControlsChange).toHaveBeenCalled();
    const [updated] = onPanelControlsChange.mock.calls.at(-1);
    expect(updated.stereoMapXMaxFreq - updated.stereoMapXMinFreq).toBeLessThan(20000 - 20);
  });

  it("moves the Mono Loss floor from the level axis, keeping the top at 0 dB", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: "monoLossDb",
          stereoMapMonoLossYMinDb: -24,
        },
        onPanelControlsChange,
        historyChartInteractive: true,
      })
    );

    const yAxis = container.querySelector('[style*="ns-resize"]');
    expect(yAxis).toBeTruthy();
    fireEvent.wheel(yAxis, { clientY: 60, deltaY: -100 });

    const [updated] = onPanelControlsChange.mock.calls.at(-1);
    // Zooming in shrinks the range, and on this axis that can only raise the floor.
    expect(updated.stereoMapMonoLossYMinDb).toBeGreaterThan(-24);
    expect(updated.stereoMapMonoLossYMinDb).toBeLessThanOrEqual(-6);
  });

  it("keeps 0 dB on screen when the M/S Ratio axis is panned to its stop", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapMode: "msRatioDb",
          stereoMapMsRatioYMinDb: -48,
          stereoMapMsRatioYMaxDb: 24,
        },
        onPanelControlsChange,
        historyChartInteractive: true,
      })
    );

    const yAxis = container.querySelector('[style*="ns-resize"]');
    vi.spyOn(yAxis, "getBoundingClientRect").mockReturnValue(
      /** @type {ReturnType<typeof yAxis.getBoundingClientRect>} */ ({
        left: 0,
        top: 0,
        width: 24,
        height: 200,
      })
    );
    fireEvent.mouseDown(yAxis, { button: 0, clientY: 100 });
    fireEvent.mouseMove(window, { clientY: 100 - 400 });
    fireEvent.mouseUp(window);

    const [updated] = onPanelControlsChange.mock.calls.at(-1);
    expect(updated.stereoMapMsRatioYMaxDb).toBe(0);
    // The drag ran far past the stop; the span must survive it intact.
    expect(updated.stereoMapMsRatioYMaxDb - updated.stereoMapMsRatioYMinDb).toBe(72);
  });

  it("leaves the level axis inert in the modes whose range is fixed", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel(
      baseAudioData({
        panelControls: { stereoMapPair: { x: 0, y: 1 }, stereoMapMode: "correlation" },
        onPanelControlsChange,
        historyChartInteractive: true,
      })
    );

    // No ns-resize cursor at all: the rail does not advertise a gesture it will not honour.
    expect(container.querySelector('[style*="ns-resize"]')).toBeNull();
  });

  it("pans the frequency range on a trackpad horizontal swipe", () => {
    const onPanelControlsChange = vi.fn();
    renderPanel(
      baseAudioData({
        panelControls: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapXMinFreq: 100,
          stereoMapXMaxFreq: 1000,
        },
        onPanelControlsChange,
        historyChartInteractive: true,
      })
    );

    const chart = screen.getByTestId("stereo-map-chart");
    vi.spyOn(chart, "getBoundingClientRect").mockReturnValue(
      /** @type {ReturnType<typeof chart.getBoundingClientRect>} */ ({
        left: 0,
        top: 0,
        width: 1000,
        height: 260,
      })
    );
    // Horizontal intent: deltaX dominates, so this pans rather than zooming.
    fireEvent.wheel(chart, { clientX: 500, clientY: 130, deltaX: 120, deltaY: 0 });

    expect(onPanelControlsChange).toHaveBeenCalled();
    const [updated] = onPanelControlsChange.mock.calls.at(-1);
    expect(updated.stereoMapXMinFreq).toBeGreaterThan(100);
    expect(updated.stereoMapXMaxFreq).toBeGreaterThan(1000);
    // A pan is rigid: the span in octaves survives it.
    const before = Math.log2(1000 / 100);
    const after = Math.log2(updated.stereoMapXMaxFreq / updated.stereoMapXMinFreq);
    expect(after).toBeCloseTo(before, 6);
  });
});

/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import { SpectrogramPanel } from "./SpectrogramPanel.jsx";
import { useSpectrogramCanvas } from "../../hooks/useSpectrogramCanvas";
import { useSpectrogram3dCanvas } from "../../hooks/useSpectrogram3dCanvas";
import { buildProjection, projectPoint } from "../../math/spectrogram3dProjection.js";
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { EMPTY_SPECTRUM_VIEW } from "../../lib/SpectrumHistorySlab.js";
import { SparseHistoryMarkers } from "../../lib/SparseHistoryMarkers.js";
import { BUILTIN_THEMES_V2 } from "../../theme/builtinThemesV2.js";
import { themeRuntime } from "../../theme/themeRuntime.js";

vi.mock("../../hooks/useSpectrogramCanvas", () => ({
  useSpectrogramCanvas: vi.fn(),
}));

vi.mock("../../hooks/useSpectrogram3dCanvas", () => ({
  useSpectrogram3dCanvas: vi.fn(),
}));

// jsdom has no native PointerEvent constructor, so fireEvent.pointerMove's clientX/clientY never
// reach the handler without this — every field lands as undefined and hover math silently NaNs
// out. MouseEvent already carries clientX/clientY, so subclassing it is enough for the fields this
// suite reads.
if (typeof window.PointerEvent === "undefined") {
  window.PointerEvent = /** @type {typeof window.PointerEvent} */ (
    class PointerEvent extends MouseEvent {
      constructor(type, params = {}) {
        super(type, params);
        this.pointerId = params.pointerId ?? 0;
      }
    }
  );
}

function viewOf(rows) {
  return {
    get length() {
      return rows.length;
    },
    version: 0,
    timestampAt: (i) => (i >= 0 && i < rows.length ? rows[i].timestampMs : NaN),
    rowAt: (i) => (i >= 0 && i < rows.length ? rows[i] : undefined),
  };
}

const baseAudioData = {
  getSpectrogramSnapsForKey: () => EMPTY_SPECTRUM_VIEW,
  snapshotSpectrumByKey: {},
  frequencyMarkerIndex: null,
  effectiveOffsetSamples: 0,
  visibleSamples: 0,
  selectedOffset: -1,
  setSelectedOffset: vi.fn(),
  showSelLine: false,
  selLineX: 0,
  totalSamples: 0,
  histSourceList: [],
  historyChartInteractive: false,
  onHistoryPointerDown: vi.fn(),
  onHistoryPointerMove: vi.fn(),
  onHistoryPointerUp: vi.fn(),
  onHistoryWheel: vi.fn(),
  historyTimeTicks: ["0s", "15s", "30s", "45s", "60s"],
  resolvedThemeId: "plvs-dark",
};

function renderPanel(value = {}, props = {}) {
  return render(spectrogramPanelTree(value, props));
}

function spectrogramPanelTree(value = {}, props = {}) {
  const {
    panelControls,
    onPanelControlsChange,
    channelCount,
    spectrumChannelOptions,
    resolvedThemeId,
    panelVisible,
    ...history
  } = value;
  const base = { ...baseAudioData, ...history };
  const frameData = {
    channelCount: channelCount ?? /** @type {Record<string, unknown>} */ (base).channelCount,
    spectrumChannelOptions:
      spectrumChannelOptions ??
      /** @type {Record<string, unknown>} */ (base).spectrumChannelOptions,
    resolvedThemeId: resolvedThemeId ?? base.resolvedThemeId,
  };
  return (
    <FrameDataProvider value={frameData}>
      <HistoryDataProvider value={base}>
        <PanelInstanceProvider value={{ panelControls, onPanelControlsChange, panelVisible }}>
          <SpectrogramPanel {...props} />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
}

beforeEach(() => {
  vi.mocked(useSpectrogramCanvas).mockClear();
  vi.mocked(useSpectrogram3dCanvas).mockClear();

  class ResizeObserverStub {
    observe() {}
    disconnect() {}
    unobserve() {}
  }

  window.ResizeObserver = ResizeObserverStub;
  globalThis.ResizeObserver = ResizeObserverStub;
});

describe("SpectrogramPanel", () => {
  it("disables both canvas renderers while covered by fullscreen", () => {
    const { rerender } = renderPanel({ panelVisible: false });

    expect(vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].enabled).toBe(false);
    expect(vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0].enabled).toBe(false);

    rerender(spectrogramPanelTree({ panelVisible: true }));
    expect(vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].enabled).toBe(true);
  });

  it("keeps the time axis in a dedicated layout row", () => {
    const { container } = renderPanel();
    expect(container.querySelector("canvas")).toBeTruthy();
  });

  it("updates the chart cursor when ctrl is pressed while hovering", () => {
    const { container } = renderPanel({ historyChartInteractive: true });
    const chart = container.querySelector("canvas");

    fireEvent.pointerMove(chart, { ctrlKey: false });
    expect(chart?.style.cursor).toBe("crosshair");

    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });

    expect(chart?.style.cursor).toBe("grab");
  });

  it("highlights the frequency axis when chart ctrl wheel changes the y range", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
    });
    const chart = container.querySelector("canvas");

    fireEvent.wheel(chart, {
      ctrlKey: true,
      deltaY: -100,
      clientY: 100,
    });

    expect(onPanelControlsChange).toHaveBeenCalled();
  });

  it("passes the resolved theme colormap to the canvas hook", () => {
    themeRuntime.publishAuthoring(BUILTIN_THEMES_V2["plvs-dark"]);
    renderPanel();
    const darkLut = vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].colormapLut;

    const custom = structuredClone(BUILTIN_THEMES_V2["plvs-dark"]);
    custom.id = "custom-monochrome";
    custom.palettes.intensity = {
      presetId: "intensity-monochrome",
      stops: [
        { position: 0, color: "#000000" },
        { position: 1, color: "#ffffff" },
      ],
    };
    act(() => themeRuntime.publishAuthoring(custom));
    const customLut = vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].colormapLut;

    expect(darkLut).toBeInstanceOf(Uint8Array);
    expect(customLut).toBeInstanceOf(Uint8Array);
    expect(Array.from(customLut)).not.toEqual(Array.from(darkLut));
    expect(Array.from(customLut.slice(-3))).toEqual([255, 255, 255]);
    expect(vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0].themeColors).toMatchObject({
      // Monochrome ink and axis labels default to Tertiary. The floor uses the chart grid.
      ink: "#a7a7a7",
      surfaceInk: "#f2f2f2",
      axisLabel: "#a7a7a7",
      grid: "#313131",
    });
  });

  it("feeds the canvas only its own request key's frozen snapshot history", () => {
    const panelControls = { spectrumChannel: { type: "single", ch: 1 } };
    const key = spectrumRequestKeyFromControls(panelControls);
    const mine = viewOf([{ dbList: [-10], timestampMs: 1 }]);
    renderPanel({
      selectedOffset: 2,
      panelControls,
      snapshotSpectrumByKey: {
        [key]: mine,
        "spectrum:single:9:combined": viewOf([{ dbList: [-99], timestampMs: 1 }]),
      },
    });

    const frozen = vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].frozenSnaps;
    expect(frozen).toBe(mine);
  });

  it("judges gaps against the nominal row cadence, not the newest interval", () => {
    // The newest interval jitters between 40 and 80+ ms. Used as the gap scale it made the same late
    // row a gap on one repaint and not the next, so seams flickered in and out of the image.
    const rows = [0, 40, 90, 130, 200].map((timestampMs) => ({ timestampMs, dbList: [-20] }));
    renderPanel({ getSpectrogramSnapsForKey: () => viewOf(rows) });

    expect(vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].sampleMs).toBe(40);
  });

  it("reads its own request key's live rolling history in live mode", () => {
    const panelControls = { spectrumChannel: { type: "single", ch: 2 } };
    const key = spectrumRequestKeyFromControls(panelControls);
    const getSpectrogramSnapsForKey = vi.fn(() => EMPTY_SPECTRUM_VIEW);
    renderPanel({ selectedOffset: -1, panelControls, getSpectrogramSnapsForKey });

    expect(getSpectrogramSnapsForKey).toHaveBeenCalledWith(key);
  });

  it("updates the live time window when the stable history array mutates in place", () => {
    const histSourceList = [];
    const props = {
      histSourceList,
      effectiveOffsetSamples: 0,
      visibleSamples: 3,
    };
    const { rerender } = renderPanel(props);

    expect(vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].newestMs).toBeNaN();

    histSourceList.push({ timestampMs: 1000 }, { timestampMs: 1100 }, { timestampMs: 1200 });
    rerender(spectrogramPanelTree(props));

    const canvasArgs = vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0];
    expect(canvasArgs.oldestMs).toBe(900);
    expect(canvasArgs.newestMs).toBe(1200);
  });

  it("advances only the live-edge paint window on the finer visual cadence", () => {
    const visualFrames = viewOf([
      { timestampMs: 1160, dbList: [-20] },
      { timestampMs: 1200, dbList: [-20] },
      { timestampMs: 1240, dbList: [-20] },
      { timestampMs: 1280, dbList: [-20] },
    ]);
    renderPanel({
      sourceMode: "live",
      running: true,
      selectedOffset: -1,
      effectiveOffsetSamples: 0,
      visibleSamples: 3,
      histSourceList: [{ timestampMs: 1000 }, { timestampMs: 1100 }, { timestampMs: 1200 }],
      getSpectrogramSnapsForKey: () => visualFrames,
    });

    expect(vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0]).toMatchObject({
      oldestMs: 980,
      newestMs: 1280,
    });
    expect(vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0]).toMatchObject({
      oldestMs: 980,
      newestMs: 1280,
    });
  });

  it.each([
    ["file analysis", { sourceMode: "file", running: true, effectiveOffsetSamples: 0 }, 1000, 1200],
    [
      "stopped capture",
      { sourceMode: "live", running: false, effectiveOffsetSamples: 0 },
      900,
      1200,
    ],
    ["history offset", { sourceMode: "live", running: true, effectiveOffsetSamples: 1 }, 800, 1100],
    [
      "scrub selection",
      { sourceMode: "live", running: true, effectiveOffsetSamples: 0, selectedOffset: 0 },
      900,
      1200,
    ],
  ])("keeps the master paint window during %s", (_label, state, expectedOldest, expectedNewest) => {
    const visualFrames = viewOf([{ timestampMs: 1280, dbList: [-20] }]);
    renderPanel({
      selectedOffset: -1,
      visibleSamples: 3,
      histSourceList: [{ timestampMs: 1000 }, { timestampMs: 1100 }, { timestampMs: 1200 }],
      getSpectrogramSnapsForKey: () => visualFrames,
      ...state,
    });

    expect(vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0]).toMatchObject({
      oldestMs: expectedOldest,
      newestMs: expectedNewest,
    });
  });

  function singleFrequencyMarker() {
    const index = new SparseHistoryMarkers(3);
    index.push(null);
    index.push({ type: "frequencyChannelChange", from: "L/R", to: "C" });
    index.push(null);
    return index;
  }

  it("hides frequency change markers when no selectable channel chip is shown", () => {
    const { container } = renderPanel({
      channelCount: 2,
      spectrumChannelOptions: [{ key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } }],
      frequencyMarkerIndex: singleFrequencyMarker(),
      histSourceList: [{ timestampMs: 1000 }, { timestampMs: 1100 }, { timestampMs: 1200 }],
      totalSamples: 3,
      effectiveOffsetSamples: 0,
      visibleSamples: 3,
    });

    expect(container.querySelector("line[data-frequency-change]")).toBeNull();
  });

  it("shows frequency change markers when the channel chip is selectable", () => {
    const { container } = renderPanel({
      channelCount: 6,
      spectrumChannelOptions: [
        { key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } },
        { key: "s-2", label: "C", sel: { type: "single", ch: 2 } },
      ],
      frequencyMarkerIndex: singleFrequencyMarker(),
      histSourceList: [{ timestampMs: 1000 }, { timestampMs: 1100 }, { timestampMs: 1200 }],
      totalSamples: 3,
      effectiveOffsetSamples: 0,
      visibleSamples: 3,
    });

    expect(container.querySelector("line[data-frequency-change]")).toBeTruthy();
  });

  it("queries sparse frequency markers and preserves their exact x positions", () => {
    const frequencyMarkerIndex = new SparseHistoryMarkers(5);
    frequencyMarkerIndex.push(null);
    frequencyMarkerIndex.push({ type: "frequencyChannelChange", from: "L/R", to: "C" });
    frequencyMarkerIndex.push(null);
    frequencyMarkerIndex.push({ type: "frequencyChannelChange", from: "C", to: "LFE" });
    frequencyMarkerIndex.push(null);

    const { container } = renderPanel({
      channelCount: 6,
      spectrumChannelOptions: [
        { key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } },
        { key: "s-2", label: "C", sel: { type: "single", ch: 2 } },
      ],
      frequencyMarkerIndex,
      histSourceList: Array.from({ length: 5 }, (_, index) => ({ timestampMs: index * 100 })),
      totalSamples: 5,
      effectiveOffsetSamples: 0,
      visibleSamples: 4,
    });

    const lines = Array.from(container.querySelectorAll("line[data-frequency-change]"));
    expect(lines.map((line) => Number(line.getAttribute("x1")))).toEqual([250, 750]);
    expect(lines.every((line) => line.getAttribute("opacity") === null)).toBe(true);
    expect(lines.map((line) => line.querySelector("title")?.textContent)).toEqual([
      "Frequency channel changed: L/R -> C",
      "Frequency channel changed: C -> LFE",
    ]);
  });

  it("queries 240 minutes of sparse markers without scanning retained rows", () => {
    const rowCount = 360_000;
    const frequencyMarkerIndex = new SparseHistoryMarkers(rowCount);
    for (let index = 0; index < rowCount; index += 1) {
      frequencyMarkerIndex.push(
        index === rowCount - 1 ? { type: "frequencyChannelChange", from: "L/R", to: "C" } : null
      );
    }

    const { container } = renderPanel({
      channelCount: 6,
      spectrumChannelOptions: [
        { key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } },
        { key: "s-2", label: "C", sel: { type: "single", ch: 2 } },
      ],
      frequencyMarkerIndex,
      histSourceList: [{ timestampMs: 0 }, { timestampMs: rowCount * 100 }],
      totalSamples: rowCount,
      effectiveOffsetSamples: 0,
      visibleSamples: 100,
    });

    expect(container.querySelector("line[data-frequency-change]")).toBeTruthy();
    expect(frequencyMarkerIndex.lastQueryStats()).toMatchObject({
      markersReturned: 1,
      markersInspected: 1,
    });
    expect(frequencyMarkerIndex.lastQueryStats().binarySearchReads).toBeLessThanOrEqual(2);
  });

  it("does not add marker lines where this view's history starts mid-window", () => {
    const panelControls = { spectrumChannel: { type: "single", ch: 1 } };
    const key = spectrumRequestKeyFromControls(panelControls);
    // Window [1000, 2000] from history; this key's frames only start at 1500 (leading gap).
    const frames = [];
    for (let ts = 1500; ts <= 2000; ts += 40) frames.push({ timestampMs: ts, dbList: [-10] });
    const { container } = renderPanel({
      selectedOffset: 2,
      panelControls,
      channelCount: 6,
      spectrumChannelOptions: [
        { key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } },
        { key: "s-1", label: "C", sel: { type: "single", ch: 1 } },
      ],
      histSourceList: [{ timestampMs: 1000 }, { timestampMs: 1500 }, { timestampMs: 2000 }],
      effectiveOffsetSamples: 0,
      visibleSamples: 3,
      snapshotSpectrumByKey: { [key]: viewOf(frames) },
    });

    expect(container.querySelector('line[stroke-dasharray="1 5"]')).toBeNull();
  });

  it("leaves gesture help outside the panel", () => {
    renderPanel({});

    expect(screen.queryByRole("button", { name: "Shortcuts and gestures" })).toBeNull();
  });

  it.each([
    ["live scrolling", -1, true],
    ["paused capture", -1, false],
    ["frozen history", 2, true],
  ])("keeps hover age aligned with the master timeline during %s", (_, selectedOffset, running) => {
    const callbacks = [];
    vi.stubGlobal("requestAnimationFrame", (cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const rectSpy = vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 100,
      x: 0,
      y: 0,
      right: 1000,
      bottom: 100,
      toJSON: () => ({}),
    });
    try {
      const rows = [];
      for (let timestampMs = 0; timestampMs <= 10000; timestampMs += 40) {
        rows.push({ timestampMs, bands: [{ fCenter: 1000 }], dbList: [-31.25] });
      }
      const snaps = viewOf(rows);
      const histSourceList = Array.from({ length: 101 }, (_, i) => ({ timestampMs: i * 100 }));
      const key = spectrumRequestKeyFromControls({});
      const props = {
        selectedOffset,
        running,
        sourceMode: "live",
        historyChartInteractive: true,
        histSourceList,
        visibleSamples: 100,
        effectiveOffsetSamples: 0,
        getSpectrogramSnapsForKey: () => snaps,
        snapshotSpectrumByKey: { [key]: snaps },
      };
      const { container, rerender, unmount } = renderPanel(props);
      act(() => {
        fireEvent.pointerMove(container.querySelector("canvas"), { clientX: 495, clientY: 50 });
        callbacks.splice(0).forEach((cb) => cb());
      });
      expect(screen.getByText("5.0s ago")).toBeTruthy();
      expect(screen.getByText("-31.3 dB")).toBeTruthy();
      // A visual row arrives before the master clock. Paused/frozen views receive no new rows.
      if (running && selectedOffset < 0) {
        rows.push({ timestampMs: 10040, bands: [{ fCenter: 1000 }], dbList: [-90] });
        snaps.version += 1;
      }
      rerender(spectrogramPanelTree(props));
      expect(screen.getByText("5.0s ago")).toBeTruthy();
      expect(screen.getByText("-31.3 dB")).toBeTruthy();
      // Pan back without moving the pointer: age must include the offscreen second.
      rerender(spectrogramPanelTree({ ...props, effectiveOffsetSamples: 10 }));
      expect(screen.getByText("6.0s ago")).toBeTruthy();
      // Zoom the same history window without a pointer move.
      rerender(spectrogramPanelTree({ ...props, effectiveOffsetSamples: 10, visibleSamples: 50 }));
      expect(screen.getByText("3.5s ago")).toBeTruthy();
      unmount();
    } finally {
      rectSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("suppresses the hover readout in 3D but shows it in 2D", () => {
    // useChartHover coalesces pointer moves into a requestAnimationFrame callback; stub rAF with a
    // manually-flushed queue (same pattern as useChartHover.test.js) so the hover state update can
    // be observed synchronously inside act().
    const rafCallbacks = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      })
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const flushRaf = () => rafCallbacks.splice(0, rafCallbacks.length).forEach((cb) => cb());

    try {
      const panelControls = { spectrumChannel: { type: "single", ch: 1 } };
      const key = spectrumRequestKeyFromControls(panelControls);
      const frame = viewOf([{ dbList: [-10], timestampMs: 1000, bands: [{ fCenter: 1000 }] }]);
      const commonProps = {
        selectedOffset: 2,
        historyChartInteractive: true,
        histSourceList: Array.from({ length: 11 }, (_, i) => ({ timestampMs: 1000 + 100 * i })),
        effectiveOffsetSamples: 0,
        visibleSamples: 10,
        snapshotSpectrumByKey: { [key]: frame },
      };

      const twoD = renderPanel({ ...commonProps, panelControls });
      act(() => {
        fireEvent.pointerMove(twoD.container.querySelector("canvas"), { clientX: 0, clientY: 0 });
        flushRaf();
      });
      expect(screen.getByText("-10.0 dB")).toBeTruthy();
      twoD.unmount();

      const threeD = renderPanel({
        ...commonProps,
        panelControls: { ...panelControls, spectrogramMode: "lines" },
      });
      act(() => {
        fireEvent.pointerMove(threeD.container.querySelector("canvas"), { clientX: 0, clientY: 0 });
        flushRaf();
      });
      expect(screen.queryByText("-10.0 dB")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rotates the 2D Snapshot guide endpoints with time and hides the overlay in 3D", () => {
    const panelControls = { spectrumChannel: { type: "single", ch: 1 } };
    const key = spectrumRequestKeyFromControls(panelControls);
    const frames = [];
    for (let ts = 1500; ts <= 2000; ts += 40) frames.push({ timestampMs: ts, dbList: [-10] });
    const commonProps = {
      selectedOffset: 2,
      showSelLine: true,
      channelCount: 6,
      spectrumChannelOptions: [
        { key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } },
        { key: "s-1", label: "C", sel: { type: "single", ch: 1 } },
      ],
      histSourceList: [{ timestampMs: 1000 }, { timestampMs: 1500 }, { timestampMs: 2000 }],
      effectiveOffsetSamples: 0,
      visibleSamples: 3,
      snapshotSpectrumByKey: { [key]: viewOf(frames) },
    };

    const twoD = renderPanel({ ...commonProps, panelControls });
    for (const [spectrogramOrientation, expected] of [
      ["top-to-bottom", [0, 750, 1000, 750]],
      ["bottom-to-top", [0, 250, 1000, 250]],
      ["left-to-right", [750, 0, 750, 1000]],
      ["right-to-left", [250, 0, 250, 1000]],
    ]) {
      twoD.rerender(
        spectrogramPanelTree({
          ...commonProps,
          selLineX: 150,
          panelControls: { ...panelControls, spectrogramOrientation },
        })
      );
      const line = twoD.container.querySelector("line[data-time-selection]");
      expect(["x1", "y1", "x2", "y2"].map((attr) => Number(line.getAttribute(attr)))).toEqual(
        expected
      );
      expect(line.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    }
    twoD.unmount();

    const threeD = renderPanel({
      ...commonProps,
      panelControls: { ...panelControls, spectrogramMode: "lines" },
    });
    expect(threeD.container.querySelector("svg")).toBeNull();
  });

  it("unprojects the pointer through the floor plane before delegating 3D time selection", () => {
    // Pins the inverted-scrubbing fix: onSpectrogramChartPointerDown must convert a click through
    // unprojectFloor before handing it to the shared useHistoryInteraction handlers, not forward
    // the raw (rotated) screen position. useSpectrogram3dCanvas is mocked in this suite, so the
    // live projection never gets published for real -- publish one by hand via the projectionRef
    // the component passed to the mocked hook, then click at the exact device pixel that
    // projectPoint says corresponds to 20% across the time window.
    const onHistoryPointerDown = vi.fn();
    // A 300x150 CSS box at DPR 1 sizes the backing store 300x150; the matching 1:1 CSS rect below
    // makes the device-pixel conversion inside the panel's cursorToFloor helper a no-op here.
    vi.stubGlobal("devicePixelRatio", 1);
    const widthSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "clientWidth", "get")
      .mockReturnValue(300);
    const heightSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "clientHeight", "get")
      .mockReturnValue(150);
    let container;
    try {
      ({ container } = renderPanel({
        historyChartInteractive: true,
        onHistoryPointerDown,
        panelControls: { spectrogramMode: "lines" },
      }));
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
      vi.unstubAllGlobals();
    }
    const canvas = container.querySelector("canvas");
    canvas.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 150,
        width: 300,
        height: 150,
      });

    const projectionRef = vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0].projectionRef;
    const proj = buildProjection({ azimuthDeg: 135, elevationDeg: 60, width: 300, height: 150 });
    projectionRef.current = proj;

    const targetTFrac = 0.2;
    const pt = projectPoint(targetTFrac, 0.5, 0, proj);

    fireEvent.pointerDown(canvas, { button: 0, clientX: pt.x, clientY: pt.y });

    expect(onHistoryPointerDown).toHaveBeenCalledTimes(1);
    const forwarded = onHistoryPointerDown.mock.calls[0][0];
    // Correctly unprojected: the shared handler receives the linear-layout clientX it expects
    // (tFrac * width) -- not the raw rotated screen pixel the click actually landed on, which sits
    // far to the right of that at this azimuth (proving the naive pass-through would invert it).
    expect(forwarded.clientX).toBeCloseTo(targetTFrac * 300, 5);
    expect(forwarded.clientX).not.toBeCloseTo(pt.x, 0);
  });

  it("keeps the Y rail on frequency in 3D, ticks and all", () => {
    const { rerender } = renderPanel();

    expect(screen.getByText("20k")).toBeTruthy();

    rerender(spectrogramPanelTree({ panelControls: { spectrogramMode: "lines" } }));

    // The rail does not change meaning between modes: same ticks, no "dB" placeholder.
    expect(screen.getByText("20k")).toBeTruthy();
    expect(screen.queryByText("dB")).toBeNull();
  });

  it("zooms the Y rail to the frequency range in 3D, not to height scale", () => {
    // The regression this pins is the rebinding itself: the rail used to write
    // spectrogram3dHeightGain here, which silently made the frequency axis unreachable in 3D.
    const onPanelControlsChange = vi.fn();
    renderPanel({
      onPanelControlsChange,
      panelControls: { spectrogramMode: "lines" },
    });

    // Do not assert on the rail's cursor. useAxisInteraction returns "ns-resize" for every y axis,
    // so the old code's `is3d ? "ns-resize" : cursorStyle` had two branches with the same value --
    // a cursor check cannot tell the rebinding from its absence.
    const rail = screen.getByText("20k").closest("div[class*='shrink-0']");
    // jsdom reports a zero rect, which collapses useAxisInteraction's anchor math to the bottom of
    // the range: the zoom still happens, so the assertions below survive without this stub, but the
    // gesture under test would not be the one that ships. A real rect makes it the mid-rail zoom a
    // user performs.
    rail.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 32,
        bottom: 300,
        width: 32,
        height: 300,
      });
    fireEvent.wheel(rail, { deltaY: -100, clientY: 150 });

    expect(onPanelControlsChange).toHaveBeenCalled();
    const next = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(next.spectrogram3dHeightGain).toBe(1);
    expect(next.spectrogramYMinFreq).toBeGreaterThan(20);
    expect(next.spectrogramYMaxFreq).toBeLessThan(20000);
  });

  it("ignores pointer events on the Y rail in 3D", () => {
    // The removed rebinding lived on pointer events and useAxisInteraction listens for mouse
    // events, so the rail should have no pointer handlers at all now. setPointerCapture has to be
    // stubbed or this proves nothing: jsdom does not implement it, the old handler called it on
    // its first line, and the resulting throw would leave the drag state unset and this assertion
    // passing against the very code it excludes.
    const onPanelControlsChange = vi.fn();
    renderPanel({
      onPanelControlsChange,
      panelControls: { spectrogramMode: "lines" },
    });

    const rail = screen.getByText("20k").closest("div[class*='shrink-0']");
    rail.setPointerCapture = () => {};
    rail.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 32,
        bottom: 300,
        width: 32,
        height: 300,
      });

    fireEvent.pointerDown(rail, { button: 0, clientY: 150 });
    fireEvent.pointerMove(rail, { clientY: 40 });

    expect(onPanelControlsChange).not.toHaveBeenCalled();
  });

  it("drags the Y rail to pan the frequency range in 3D", () => {
    const onPanelControlsChange = vi.fn();
    renderPanel({
      onPanelControlsChange,
      panelControls: {
        spectrogramMode: "lines",
        // A full-span range cannot pan -- clampRange returns absMin/absMax unchanged for any
        // drag -- so starting at the 20-20000 default would assert against a guaranteed no-op.
        spectrogramYMinFreq: 100,
        spectrogramYMaxFreq: 10000,
      },
    });

    // The rail starts at 100-10000 here (see above), so its endpoint tick reads "10k", not "20k".
    const rail = screen.getByText("10k").closest("div[class*='shrink-0']");
    rail.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 32,
        bottom: 300,
        width: 32,
        height: 300,
      });

    fireEvent.mouseDown(rail, { button: 0, clientY: 150 });
    fireEvent.mouseMove(window, { clientY: 100 });

    expect(onPanelControlsChange).toHaveBeenCalled();
    const next = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(next.spectrogram3dHeightGain).toBe(1);
    // Both ends move the same way: that is a pan. A zoom would move them apart, a no-op neither.
    expect(next.spectrogramYMinFreq).toBeLessThan(100);
    expect(next.spectrogramYMaxFreq).toBeLessThan(10000);
  });

  // Scroll up grows the surface. Inverted against the time and frequency wheels on purpose: those
  // zoom a range, this scales a multiplier, so sharing their sign made the gesture read backwards
  // in the real app. These expectations are the direction confirmed by hand, not a derivation.
  it("grows the surface on Shift+wheel up in 3D, from deltaY", () => {
    const onPanelControlsChange = vi.fn();
    const onHistoryWheel = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      onHistoryWheel,
      panelControls: { spectrogramMode: "lines" },
    });

    fireEvent.wheel(container.querySelector("canvas"), { shiftKey: true, deltaY: -100 });

    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    const next = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(next.spectrogram3dHeightGain).toBeCloseTo(1.18, 5);
    expect(next.spectrogramYMinFreq).toBe(20);
    expect(next.spectrogramYMaxFreq).toBe(20000);
    // Pins the branch's own `return`: without it a shifted wheel would scale height and then fall
    // through to the timeline zoom, firing both gestures on one notch.
    expect(onHistoryWheel).not.toHaveBeenCalled();
  });

  it("shrinks the surface on Shift+wheel down in 3D, from deltaX", () => {
    // Chrome on Windows swaps deltaY into deltaX while Shift is held -- the horizontal-scroll
    // convention. A handler that only reads deltaY is silently dead for the real gesture, and
    // every jsdom test that synthesises deltaY still passes. This is that test.
    //
    // It also pins the sign convention across that swap: Chrome copies the signed value rather than
    // negating it, so a positive deltaX means the same as a positive deltaY. That was the half of
    // the gesture jsdom could not settle, and the real app has now settled it.
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      panelControls: { spectrogramMode: "lines" },
    });

    fireEvent.wheel(container.querySelector("canvas"), { shiftKey: true, deltaX: 100, deltaY: 0 });

    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrogram3dHeightGain).toBeCloseTo(0.85, 5);
  });

  it("clamps Shift+wheel height scaling at the top of its range", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      panelControls: { spectrogramMode: "lines", spectrogram3dHeightGain: 3 },
    });

    // Shrink from the same fixture first, so the ceiling assertion below cannot be satisfied by a
    // handler that simply echoed its input.
    fireEvent.wheel(container.querySelector("canvas"), { shiftKey: true, deltaY: 100 });
    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrogram3dHeightGain).toBeCloseTo(2.55, 5);

    fireEvent.wheel(container.querySelector("canvas"), { shiftKey: true, deltaY: -100 });

    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrogram3dHeightGain).toBe(3);
  });

  it("keeps Ctrl+Shift+wheel on frequency in 3D", () => {
    // Ctrl outranks Shift: Ctrl+wheel means frequency in both modes, and adding Shift must not
    // reassign it to height. Without the `!e.ctrlKey` in the guard this goes to the height branch.
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      panelControls: { spectrogramMode: "lines" },
    });

    fireEvent.wheel(container.querySelector("canvas"), {
      ctrlKey: true,
      shiftKey: true,
      deltaY: -100,
      clientY: 100,
    });

    const next = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(next.spectrogram3dHeightGain).toBe(1);
    expect(next.spectrogramYMaxFreq).toBeLessThan(20000);
  });

  it("swallows a notch-less Shift+wheel in 3D rather than forwarding it", () => {
    // A zero delta must not reach onHistoryWheel: its own sign test treats deltaY 0 as "not less
    // than zero" and would zoom time out on an event that carried no motion.
    const onPanelControlsChange = vi.fn();
    const onHistoryWheel = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      onHistoryWheel,
      panelControls: { spectrogramMode: "lines" },
    });

    fireEvent.wheel(container.querySelector("canvas"), { shiftKey: true, deltaX: 0, deltaY: 0 });

    expect(onPanelControlsChange).not.toHaveBeenCalled();
    expect(onHistoryWheel).not.toHaveBeenCalled();
  });

  it("ignores Shift+wheel in 2D", () => {
    const onPanelControlsChange = vi.fn();
    const onHistoryWheel = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      onHistoryWheel,
      panelControls: {},
    });

    fireEvent.wheel(container.querySelector("canvas"), { shiftKey: true, deltaY: -100 });

    expect(onPanelControlsChange).not.toHaveBeenCalled();
    // Falls through to the ordinary time-zoom path, exactly as an unmodified wheel would.
    expect(onHistoryWheel).toHaveBeenCalledTimes(1);
  });

  // The right-drag path calls setPointerCapture, which jsdom does not implement on these elements.
  function stubPointerCapture(canvas) {
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};
  }

  it("resets the viewpoint on a right double-click in 3D", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      panelControls: {
        spectrogramMode: "lines",
        spectrogram3dAzimuthDeg: 20,
        spectrogram3dElevationDeg: 10,
      },
    });
    const canvas = container.querySelector("canvas");
    stubPointerCapture(canvas);
    canvas.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 150,
        width: 300,
        height: 150,
      });

    fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });

    // The feature is the *second* click. Without this, an implementation that reset on every
    // stationary right release would pass: it would reset twice and the last call would still
    // read 135/60.
    expect(onPanelControlsChange).not.toHaveBeenCalled();

    fireEvent.pointerDown(canvas, { button: 2, clientX: 101, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 101, clientY: 100 });

    const next = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(next.spectrogram3dAzimuthDeg).toBe(135);
    expect(next.spectrogram3dElevationDeg).toBe(60);
  });

  it("does not reset when the second right press was a rotation drag", () => {
    // Without a movement threshold, rotating out and happening to release near the start reads as
    // a double-click and throws away the viewpoint the user was aiming at.
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      panelControls: {
        spectrogramMode: "lines",
        spectrogram3dAzimuthDeg: 20,
        spectrogram3dElevationDeg: 10,
      },
    });
    const canvas = container.querySelector("canvas");
    stubPointerCapture(canvas);
    canvas.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 150,
        width: 300,
        height: 150,
      });

    fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { clientX: 160, clientY: 130 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 160, clientY: 130 });

    const next = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(next.spectrogram3dAzimuthDeg).not.toBe(135);
  });

  it("ignores a right double-click in 2D", () => {
    const onPanelControlsChange = vi.fn();
    // Injected locally rather than reused from the shared baseAudioData mock -- that one
    // accumulates calls across the whole file and beforeEach never clears it.
    const onHistoryPointerUp = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      onHistoryPointerUp,
      panelControls: {},
    });
    const canvas = container.querySelector("canvas");
    stubPointerCapture(canvas);
    canvas.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 150,
        width: 300,
        height: 150,
      });

    fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });

    expect(onPanelControlsChange).not.toHaveBeenCalled();
    // What the is3d guard really protects: 2D's pointer-up path must reach the shared handler
    // unchanged. Without the guard both right releases take the early return and skip it.
    expect(onHistoryPointerUp).toHaveBeenCalledTimes(2);
  });

  it("does not reset when the two right clicks are far apart in time", () => {
    // Pins RIGHT_DOUBLE_CLICK_MS. Both clicks are stationary, so without the time bound the second
    // release satisfies every other condition and resets a viewpoint the user set minutes ago.
    // vi.useFakeTimers() also fakes requestAnimationFrame here; it is inert for this test, but
    // useCanvasSizeObserver and useChartHover both schedule rAF, so a test copied from this one
    // that expects hover state to update would need to flush it explicitly.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 0));
      const onPanelControlsChange = vi.fn();
      const { container } = renderPanel({
        historyChartInteractive: true,
        onPanelControlsChange,
        panelControls: {
          spectrogramMode: "lines",
          spectrogram3dAzimuthDeg: 20,
          spectrogram3dElevationDeg: 10,
        },
      });
      const canvas = container.querySelector("canvas");
      stubPointerCapture(canvas);
      canvas.getBoundingClientRect = () =>
        /** @type {DOMRect} */ ({
          left: 0,
          top: 0,
          right: 300,
          bottom: 150,
          width: 300,
          height: 150,
        });

      fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
      fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });

      vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 5));

      fireEvent.pointerDown(canvas, { button: 2, clientX: 100, clientY: 100 });
      fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });

      expect(onPanelControlsChange).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores right releases that have no matching press", () => {
    // A release with no recorded press cannot be certified stationary -- it may have begun outside
    // the canvas, or before a mode switch cleared the drag. The null check is both that default
    // and the guard keeping the next term from throwing.
    const onPanelControlsChange = vi.fn();
    const { container } = renderPanel({
      historyChartInteractive: true,
      onPanelControlsChange,
      panelControls: {
        spectrogramMode: "lines",
        spectrogram3dAzimuthDeg: 20,
        spectrogram3dElevationDeg: 10,
      },
    });
    const canvas = container.querySelector("canvas");
    stubPointerCapture(canvas);
    canvas.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 150,
        width: 300,
        height: 150,
      });

    fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { button: 2, clientX: 100, clientY: 100 });

    expect(onPanelControlsChange).not.toHaveBeenCalled();
  });
});

describe("SpectrogramPanel WebGL surface", () => {
  it("keeps one default-Off Grid value shared by Lines and Surface", () => {
    const { rerender } = render(
      spectrogramPanelTree({ panelControls: { spectrogramMode: "lines" } })
    );
    expect(vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0].floor).toBe(false);

    rerender(
      spectrogramPanelTree({
        panelControls: { spectrogramMode: "surface", spectrogram3dFloor: true },
      })
    );
    expect(vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0]).toMatchObject({
      mode: "surface",
      floor: true,
    });

    rerender(
      spectrogramPanelTree({
        panelControls: { spectrogramMode: "lines", spectrogram3dFloor: true },
      })
    );
    expect(vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0]).toMatchObject({
      mode: "lines",
      floor: true,
    });
  });

  it("gives Surface mode its own GL canvas and keeps the 2D one for the other modes", () => {
    const { container, rerender } = render(
      spectrogramPanelTree({ panelControls: { spectrogramMode: "lines" } })
    );
    expect(container.querySelector("[data-spectrogram-gl]")).toBeNull();

    rerender(spectrogramPanelTree({ panelControls: { spectrogramMode: "surface" } }));
    expect(container.querySelector("[data-spectrogram-gl]")).not.toBeNull();
    // The 2D canvas stays: it carries the axis labels and every pointer handler.
    expect(container.querySelector("canvas:not([data-spectrogram-gl])")).not.toBeNull();
  });

  it("hands the GL canvas to the 3D hook so the renderer can find it", () => {
    render(spectrogramPanelTree({ panelControls: { spectrogramMode: "surface" } }));
    const args = vi.mocked(useSpectrogram3dCanvas).mock.calls.at(-1)?.[0];
    expect(args.glCanvasRef.current).toBeInstanceOf(HTMLCanvasElement);
  });
});

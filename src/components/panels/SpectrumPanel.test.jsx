/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import { createLiveSpectrumHolds } from "../../lib/liveSpectrumHolds.js";
import { SpectrumStateProvider } from "./SpectrumState.jsx";
import { SpectrumPanel } from "./SpectrumPanel.jsx";
import { UiSurfaceRegistryProvider } from "../../uiNavigation/UiNavigationContext.jsx";
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { buildSpectrumContour, buildSpectrumSvgFromBandsAndDb } from "../../math/spectrumMath.js";
import { DEFAULT_PANEL_CONTROLS } from "../../lib/panelControls.js";
import {
  resetPanelCpuProfiler,
  setPanelCpuProfilerEnabled,
  snapshotPanelCpuProfiler,
} from "../../dev/panelCpuProfiler.js";

function renderPanel(audioData) {
  return render(spectrumPanelTree(audioData));
}

function spectrumPanelTree(audioData) {
  const {
    panelControls,
    onPanelControlsChange,
    displayAudio,
    measurementResetEpoch,
    ...historyData
  } = audioData;
  // The engine sends untilted rows and the panel puts the slope on at render, so the default
  // tilt would move every coordinate in here. Tests that are about the tilt set it themselves.
  const flatControls = { spectrumTiltDbPerOctave: 0, ...panelControls };
  return (
    <FrameDataProvider value={{ displayAudio, measurementResetEpoch }}>
      <HistoryDataProvider value={historyData}>
        <PanelInstanceProvider value={{ panelControls: flatControls, onPanelControlsChange }}>
          <SpectrumPanel />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
}

// Default panel controls resolve to this live request key (pair 0/1, combined view).
const LIVE_KEY = "spectrum:pair:0:1:combined:sp25:smoff";

// The frame carries dB rows only; every path on screen is built from them by the panel.
const BANDS = [20, 20000];

/** The curve the panel draws for `db`, in the same viewBox coordinates it uses. */
function contour(db, range) {
  return buildSpectrumSvgFromBandsAndDb(BANDS, db, range);
}

/** A contour closed into the filled area the panel draws under it. */
function area(path) {
  return `${path} L 1000.00 260 L 0.00 260 Z`;
}

function liveResult(over = {}) {
  return {
    bandCentersHz: [],
    smoothDb: [],
    peakDb: [],
    smoothDbB: [],
    peakDbB: [],
    ...over,
  };
}

/** Live audioData with a per-key spectrum result under the default panel's request key. */
function liveAudioData(result, rest = {}) {
  return {
    selectedOffset: -1,
    displayAudio: { spectrumResultsByKey: { [LIVE_KEY]: result } },
    ...rest,
  };
}

/** Runs hover frames synchronously over a 400 x 240 chart. */
function stubHoverLayout() {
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
    height: 240,
    top: 0,
    right: 400,
    bottom: 240,
    left: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

function primaryPath(container) {
  return container.querySelector('path[stroke="var(--ui-spectrum-primary)"]')?.getAttribute("d");
}

function firstPathY(path) {
  return Number(path?.match(/^M\s+[-\d.]+\s+([-\d.]+)/)?.[1]);
}

afterEach(() => {
  setPanelCpuProfilerEnabled(false);
  resetPanelCpuProfiler();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SpectrumPanel", () => {
  it("renders X and Y Grid lines only when enabled", () => {
    const { container } = renderPanel(
      liveAudioData(liveResult(), { panelControls: { spectrumGrid: true } })
    );
    const grid = container.querySelector("[data-spectrum-grid]");

    expect(grid).toBeTruthy();
    const lines = [...(grid?.querySelectorAll("line") ?? [])];
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.some((line) => line.getAttribute("x1") === line.getAttribute("x2"))).toBe(true);
    const levelGuides = lines.filter((line) => line.getAttribute("y1") === line.getAttribute("y2"));
    // The plot's edges draw no guide, as in every other panel.
    const levels = levelGuides.map((line) => Number(line.getAttribute("y1")));
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.every((y) => y > 0 && y < 260)).toBe(true);
    expect(lines.every((line) => line.getAttribute("stroke") === "var(--ui-spectrum-grid)")).toBe(
      true
    );
  });

  it("does not render a Grid group by default", () => {
    const { container } = renderPanel(liveAudioData(liveResult()));
    expect(container.querySelector("[data-spectrum-grid]")).toBeNull();
  });

  it("uses a single fixed opacity across concurrent instances", () => {
    const result = liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -50] });
    const { container } = render(
      <FrameDataProvider value={{ displayAudio: { spectrumResultsByKey: { [LIVE_KEY]: result } } }}>
        <HistoryDataProvider value={{ selectedOffset: -1 }}>
          <PanelInstanceProvider value={{ panelControls: { spectrumTiltDbPerOctave: 0 } }}>
            <SpectrumPanel />
            <SpectrumPanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );

    expect(container.querySelector("linearGradient")).toBeNull();
    const fills = container.querySelectorAll('[data-spectrum-max-fill="primary"]');
    expect(fills).toHaveLength(2);
    for (const fill of fills) {
      expect(fill.getAttribute("fill")).toBe("var(--ui-spectrum-primary)");
      expect(fill.getAttribute("fill-opacity")).toBe("0.16");
    }
  });

  it("reuses display data and paths across unrelated meter-frame renders", () => {
    setPanelCpuProfilerEnabled(true);
    const first = liveResult({
      bandCentersHz: [100, 1000, 10000],
      smoothDb: [-30, -20, -40],
      peakDb: [-25, -15, -35],
    });
    const { rerender } = renderPanel(liveAudioData(first));

    expect(snapshotPanelCpuProfiler()["spectrum:buildDisplayData"]?.count).toBe(1);
    expect(snapshotPanelCpuProfiler()["spectrum:buildPaths"]?.count).toBe(1);

    rerender(spectrumPanelTree(liveAudioData(first)));
    expect(snapshotPanelCpuProfiler()["spectrum:buildDisplayData"]?.count).toBe(1);
    expect(snapshotPanelCpuProfiler()["spectrum:buildPaths"]?.count).toBe(1);

    const second = liveResult({
      bandCentersHz: [100, 1000, 10000],
      smoothDb: [-29, -19, -39],
      peakDb: [-24, -14, -34],
    });
    rerender(spectrumPanelTree(liveAudioData(second)));
    expect(snapshotPanelCpuProfiler()["spectrum:buildDisplayData"]?.count).toBe(2);
    expect(snapshotPanelCpuProfiler()["spectrum:buildPaths"]?.count).toBe(2);
  });

  it("fills up to the peak contour when max hold is on", () => {
    const peakDb = [-20, -30];
    const { container } = renderPanel(
      liveAudioData(liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -50], peakDb }), {
        panelControls: { spectrumMaxDecay: true },
      })
    );

    const fill = container.querySelector('[data-spectrum-max-fill="primary"]');
    expect(fill?.getAttribute("d")).toBe(area(contour([-40, -50])));
    // max hold is now a filled area, not a dashed stroke
    expect(container.querySelector("path[stroke-dasharray]")).toBeNull();
  });

  it("uses the active panel's max-hold setting, not the first panel's", () => {
    const smoothDb = [-40, -50];
    // Global (first panel) has max hold on, but this panel's own control has it off.
    const { container } = renderPanel(
      liveAudioData(liveResult({ bandCentersHz: BANDS, smoothDb, peakDb: [-20, -30] }), {
        spectrumMaxDecay: true,
        panelControls: { spectrumMaxDecay: false },
      })
    );

    const fill = container.querySelector('[data-spectrum-max-fill="primary"]');
    expect(fill?.getAttribute("d")).toBe(area(contour(smoothDb)));
  });

  it("fills up to the live contour when max hold is off", () => {
    const smoothDb = [-40, -50];
    const { container } = renderPanel(
      liveAudioData(liveResult({ bandCentersHz: BANDS, smoothDb, peakDb: [-20, -30] }), {
        panelControls: { spectrumMaxDecay: false },
      })
    );

    const fill = container.querySelector('[data-spectrum-max-fill="primary"]');
    expect(fill?.getAttribute("d")).toBe(area(contour(smoothDb)));
  });

  it("fills the secondary peak when max hold is on", () => {
    const peakDbB = [-25, -35];
    const { container } = renderPanel(
      liveAudioData(
        liveResult({
          bandCentersHz: BANDS,
          smoothDb: [-40, -50],
          smoothDbB: [-45, -55],
          peakDb: [-20, -30],
          peakDbB,
        }),
        { panelControls: { spectrumMaxDecay: true }, spectrumViewLegend: null }
      )
    );

    const fillB = container.querySelector('[data-spectrum-max-fill="secondary"]');
    expect(fillB?.getAttribute("d")).toBe(area(contour([-45, -55])));
  });

  it.each(["off", "decay", "hold"])(
    "fills both series once and paints primary over secondary in %s",
    (spectrumMaxHold) => {
      const { container } = renderPanel(
        liveAudioData(
          liveResult({
            bandCentersHz: BANDS,
            smoothDb: [-40, -50],
            smoothDbB: [-40, -50],
            peakDb: [-20, -30],
            peakDbB: [-20, -30],
          }),
          { panelControls: { spectrumMaxHold }, spectrumViewLegend: null }
        )
      );

      const order = [
        ...container.querySelectorAll("[data-spectrum-live],[data-spectrum-max-fill]"),
      ].map((el) =>
        el.hasAttribute("data-spectrum-live")
          ? `live-${el.getAttribute("data-spectrum-live")}`
          : `fill-${el.getAttribute("data-spectrum-max-fill")}`
      );
      expect(order).toEqual(["fill-secondary", "fill-primary", "live-secondary", "live-primary"]);
    }
  );

  it("renders the secondary curve path with the live-b token when the result has a B path", () => {
    const { container } = renderPanel(
      liveAudioData(
        liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -50], smoothDbB: [-45, -55] }),
        { spectrumViewLegend: null }
      )
    );

    const secondary = container.querySelector('path[stroke="var(--ui-spectrum-secondary)"]');
    expect(secondary).toBeTruthy();
  });

  it("keeps curve stroke widths independent from SVG scaling", () => {
    const { container } = renderPanel(
      liveAudioData(
        liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -50], smoothDbB: [-45, -55] }),
        { spectrumViewLegend: null }
      )
    );

    const primary = container.querySelector('path[stroke="var(--ui-spectrum-primary)"]');
    const secondary = container.querySelector('path[stroke="var(--ui-spectrum-secondary)"]');
    expect(primary?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    expect(secondary?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
  });

  it("rebuilds the live curve with the default -12..-96 dB Y range", () => {
    const { container } = renderPanel(
      liveAudioData(
        liveResult({
          bandCentersHz: [20, 20000],
          smoothDb: [0, -96],
        })
      )
    );

    const primary = container.querySelector('path[stroke="var(--ui-spectrum-primary)"]');
    expect(primary?.getAttribute("d")).toBe("M 125.00 0.00 L 1000.00 260.00");
  });

  it("uses the panel Y-axis controls when rebuilding the live curve", () => {
    const { container } = renderPanel(
      liveAudioData(
        liveResult({
          bandCentersHz: [20, 20000],
          smoothDb: [-24, -84],
        }),
        { panelControls: { spectrumYMaxDb: -24, spectrumYRangeDb: 60 } }
      )
    );

    const primary = container.querySelector('path[stroke="var(--ui-spectrum-primary)"]');
    expect(primary?.getAttribute("d")).toBe("M 0.00 0.00 L 1000.00 260.00");
  });

  it("rebuilds max-hold fill with the selected Y range when peak dB data is present", () => {
    const { container } = renderPanel(
      liveAudioData(
        liveResult({
          bandCentersHz: [20, 20000],
          smoothDb: [-24, -84],
          peakDb: [-40, -70],
        }),
        { panelControls: { spectrumMaxDecay: true, spectrumYMaxDb: -24, spectrumYRangeDb: 60 } }
      )
    );

    const fill = container.querySelector('[data-spectrum-max-fill="primary"]');
    expect(fill?.getAttribute("d")).toBe("M 0.00 0.00 L 1000.00 260.00 L 1000.00 260 L 0.00 260 Z");
  });

  it("does not render the curve legend inside the chart area", () => {
    renderPanel({
      displaySpectrumPath: "M 0 120 L 1000 80",
      displaySpectrumPathB: "M 0 130 L 1000 90",
      displaySpectrumPeakPath: "",
      selectedOffset: -1,
      displaySpectrumData: { bands: [], dbList: [], dbListB: [] },
      spectrumViewLegend: [
        { token: "primary", label: "M" },
        { token: "secondary", label: "S" },
      ],
    });

    expect(screen.queryByText("M")).toBeNull();
    expect(screen.queryByText("S")).toBeNull();
  });

  it("keeps the committed curve across jumps and only signals a continuous slow read", () => {
    vi.useFakeTimers();
    try {
      const tree = (selectedOffset, dbList) =>
        spectrumPanelTree({
          selectedOffset,
          resolveSpectrumSnapshotForKey: () =>
            dbList
              ? { data: { bands: BANDS.map((fCenter) => ({ fCenter })), dbList, dbListB: [] } }
              : { readState: "pending" },
        });
      const { container, rerender } = render(tree(1, [-30, -60]));
      const curve = () => container.querySelector('path[stroke="var(--ui-spectrum-primary-snap)"]');
      const first = curve();
      const path = first.getAttribute("d");
      rerender(tree(80));
      act(() => vi.advanceTimersByTime(100));
      rerender(tree(180));
      act(() => vi.advanceTimersByTime(49));
      expect(screen.queryByText("Loading history…")).toBeNull();
      expect(curve()).toBe(first);
      expect(first.getAttribute("d")).toBe(path);
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText("Loading history…")).toBeTruthy();
      rerender(tree(180, [-70, -20]));
      expect(screen.queryByText("Loading history…")).toBeNull();
      expect(curve().getAttribute("d")).not.toBe(path);
      rerender(tree(3));
      rerender(tree(3, [-32, -45]));
      act(() => vi.advanceTimersByTime(200));
      expect(screen.queryByText("Loading history…")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes a resting readout when the requested Snapshot arrives", () => {
    stubHoverLayout();
    const tree = (selectedOffset, dbList) =>
      spectrumPanelTree({
        selectedOffset,
        resolveSpectrumSnapshotForKey: () =>
          dbList
            ? { data: { bands: BANDS.map((fCenter) => ({ fCenter })), dbList, dbListB: [] } }
            : { readState: "pending" },
      });
    const { container, rerender } = render(tree(1, [-30, -30]));
    fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), { clientX: 0, clientY: 120 });
    expect(container.textContent).toContain("-30.0 dB");
    rerender(tree(80));
    rerender(tree(80, [-70, -70]));
    expect(container.textContent).toContain("-70.0 dB");
    expect(container.textContent).not.toContain("-30.0 dB");
  });

  it.each([
    ["pending", "Loading history…"],
    ["failed", "Could not read history"],
  ])("distinguishes a %s history read from a gap", (readState, label) => {
    renderPanel({
      selectedOffset: 2,
      resolveSpectrumSnapshotForKey: () => ({ missing: false, readState, data: null }),
    });
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText("No data for this view at selected time")).toBeNull();
  });

  it("shows the no-data empty state when its request has no history at the selected time", () => {
    renderPanel({
      selectedOffset: 2,
      resolveSpectrumSnapshotForKey: () => ({ missing: true, path: "", pathB: "", data: null }),
    });

    expect(screen.getByText("No data for this view at selected time")).toBeTruthy();
  });

  it("renders its own request key's snapshot curve in snapshot mode", () => {
    // Snapshot rows come back untilted like live ones, and the panel builds the path from them.
    const dbList = [-30, -60];
    const { container } = renderPanel({
      selectedOffset: 2,
      resolveSpectrumSnapshotForKey: () => ({
        missing: false,
        data: {
          bands: BANDS.map((fCenter) => ({ fCenter })),
          dbList,
          dbListB: [],
        },
      }),
    });

    const snapStroke = container.querySelector('path[stroke="var(--ui-spectrum-primary-snap)"]');
    expect(snapStroke?.getAttribute("d")).toBe(contour(dbList));
  });

  it("tilts the live curve around 1 kHz without changing the request key", () => {
    // The engine sends untilted rows, so this slope is the panel's own work. 1 kHz is the pivot:
    // it does not move, and 20 Hz drops away below it.
    const smoothDb = [-40, -40, -40];
    const bandCentersHz = [20, 1000, 20000];
    const withTilt = (tilt) =>
      renderPanel(
        liveAudioData(liveResult({ bandCentersHz, smoothDb }), {
          panelControls: { spectrumTiltDbPerOctave: tilt },
        })
      );

    const flat = withTilt(0);
    const tilted = withTilt(3);
    const ys = (view) => (primaryPath(view.container).match(/[\d.]+(?= L|$)/g) ?? []).map(Number);

    const [flatLow, flatMid, flatHigh] = ys(flat);
    const [tiltedLow, tiltedMid, tiltedHigh] = ys(tilted);
    expect(tiltedMid).toBeCloseTo(flatMid, 5);
    expect(tiltedLow).toBeGreaterThan(flatLow);
    expect(tiltedHigh).toBeLessThan(flatHigh);
  });

  it("hands Agent Control the curve it draws, tilted, with its Max curve and frame", () => {
    const targets = new Map();
    const registry = {
      registerUiTarget: (key, ref) => {
        targets.set(key, ref);
        return () => targets.delete(key);
      },
    };
    const result = liveResult({
      bandCentersHz: [20, 1000, 20000],
      smoothDb: [-40, -40, -40],
      peakDb: [-30, -30, -30],
    });
    const tree = (selectedOffset, snapshot = null) => (
      <UiSurfaceRegistryProvider registry={registry}>
        <FrameDataProvider
          value={{
            displayAudio: {
              spectrumResultsByKey: { [LIVE_KEY]: result },
              frameSequence: 12,
              frameElapsedMs: 400,
              frameReceivedAtMs: 1000,
            },
          }}
        >
          <HistoryDataProvider
            value={{
              selectedOffset,
              sourceMode: "live",
              resolveSpectrumSnapshotForKey: () => snapshot,
            }}
          >
            <PanelInstanceProvider
              value={{
                panelId: "panel-1",
                panelControls: { spectrumTiltDbPerOctave: 3, spectrumMaxHold: "decay" },
              }}
            >
              <SpectrumPanel />
            </PanelInstanceProvider>
          </HistoryDataProvider>
        </FrameDataProvider>
      </UiSurfaceRegistryProvider>
    );
    const view = render(tree(-1));

    const readout = targets.get("panelReadout:panel-1").current.read();
    expect(readout).toMatchObject({
      displaySource: "live",
      frame: { sequence: 12, elapsedMs: 400, receivedAtMs: 1000 },
      centers: [20, 1000, 20000],
      display: { tiltDbPerOctave: 3, maxHold: "decay", view: "combined", slowTrace: false },
    });
    // 1 kHz is the tilt pivot; 20 Hz is about 5.6 octaves below it.
    expect(readout.curveDb[1]).toBeCloseTo(-40, 5);
    expect(readout.curveDb[0]).toBeLessThan(-55);
    expect(readout.maxDb[1]).toBeCloseTo(-40, 5);

    const read = () => targets.get("panelReadout:panel-1").current.read();
    const snapshot = {
      data: { bands: [{ fCenter: 1000 }], dbList: [-40], dbListB: [-50] },
      maxHold: { dbList: [-30], dbListB: [-35] },
    };
    view.rerender(tree(3, snapshot));
    expect(read()).toMatchObject({ displaySource: "snapshot", offsetSec: 3, centers: [1000] });
    view.rerender(tree(80, { readState: "pending" }));
    expect(read()).toMatchObject({
      offsetSec: 80,
      centers: null,
      curveDb: null,
      curveDbB: null,
      maxDb: null,
      maxDbB: null,
    });
    view.rerender(tree(80, snapshot));
    expect(read().curveDb[0]).toBe(-40);
  });

  it("keeps one request key across tilt values", () => {
    // Two panels differing only in tilt share an engine consumer and a history slab.
    expect(spectrumRequestKeyFromControls({ spectrumTiltDbPerOctave: 0 })).toBe(
      spectrumRequestKeyFromControls({ spectrumTiltDbPerOctave: 6 })
    );
  });

  it.each([
    ["lr", "L -40.0 dB", "R -45.0 dB"],
    ["ms", "M -40.0 dB", "S -45.0 dB"],
  ])("labels each %s hover reading with its channel", (spectrumView, primary, secondary) => {
    stubHoverLayout();
    const key = spectrumRequestKeyFromControls({ spectrumView });
    renderPanel({
      selectedOffset: -1,
      panelControls: { spectrumView },
      displayAudio: {
        spectrumResultsByKey: {
          [key]: liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -40], smoothDbB: [-45, -45] }),
        },
      },
    });

    fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), { clientX: 0, clientY: 120 });

    expect(screen.getByText(primary).style.color).toBe("var(--ui-spectrum-primary)");
    expect(screen.getByText(secondary).style.color).toBe("var(--ui-spectrum-secondary)");
  });

  it.each(["lr", "ms"])(
    "tracks the visible %s decay without moving the pointer",
    (spectrumView) => {
      stubHoverLayout();
      const key = spectrumRequestKeyFromControls({ spectrumView });
      const view = (peak, frameElapsedMs, choice = "decay") =>
        spectrumPanelTree({
          selectedOffset: -1,
          panelControls: { spectrumView, spectrumMaxHold: choice },
          displayAudio: {
            frameElapsedMs,
            spectrumResultsByKey: {
              [key]: liveResult({
                bandCentersHz: BANDS,
                smoothDb: [peak, -60],
                smoothDbB: [-28.1, -70],
                peakDb: [peak, -50],
                peakDbB: [-28.1, -50],
              }),
            },
          },
        });
      const { container, rerender } = render(view(-24.6, 0));
      fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), { clientX: 0, clientY: 120 });
      const [a, b] = spectrumView === "ms" ? ["M", "S"] : ["L", "R"];
      const row = () => container.querySelector("[data-max-hold-readout]");
      expect(row().textContent).toBe("Decay: " + a + " -24.6 / " + b + " -28.1 dB");
      expect(screen.getByText(a + " -24.6").style.color).toBe("var(--ui-spectrum-primary)");
      expect(screen.getByText(b + " -28.1").style.color).toBe("var(--ui-spectrum-secondary)");
      expect(row().lastChild.textContent).toBe(" dB");
      rerender(view(-45, 1890));
      expect(row().textContent).toContain(a + " -34.6");
      rerender(view(-200, 22000));
      expect(row().textContent).toBe("Decay: - / " + b + " -28.1 dB");
      rerender(view(-32, 22040, "off"));
      expect(row()).toBeNull();
    }
  );

  it("reads a selected snapshot's held band and hides Decay", () => {
    stubHoverLayout();
    const view = (selectedOffset, choice) =>
      spectrumPanelTree({
        selectedOffset,
        panelControls: { spectrumMaxHold: choice },
        resolveSpectrumSnapshotForKey: () => ({
          missing: false,
          data: { bands: BANDS.map((fCenter) => ({ fCenter })), dbList: [-48, -50], dbListB: [] },
          maxHold: { dbList: [(choice === "decay" ? -30 : -20) - selectedOffset, -30] },
        }),
      });
    const { container, rerender } = render(view(1, "hold"));
    fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), { clientX: 0, clientY: 120 });
    expect(container.textContent).toContain("Max Hold: -21.0 dB");
    expect(screen.getByText("-21.0 dB").style.color).toBe("var(--ui-spectrum-primary-snap)");
    rerender(view(3, "hold"));
    expect(container.textContent).toContain("Max Hold: -23.0 dB");
    rerender(view(3, "decay"));
    expect(container.textContent).not.toContain("Decay:");
    expect(container.textContent).not.toContain("Max Hold:");
  });

  it.each([{ levels: [] }, { levels: [NaN, NaN] }, { levels: [-110, -110] }])(
    "uses the secondary guide when the first curve is absent or hidden (%#)",
    ({ levels }) => {
      stubHoverLayout();
      const key = spectrumRequestKeyFromControls({ spectrumView: "lr" });
      const { container } = renderPanel({
        selectedOffset: -1,
        panelControls: { spectrumView: "lr", spectrumMaxHold: "off" },
        displayAudio: {
          spectrumResultsByKey: {
            [key]: liveResult({ bandCentersHz: BANDS, smoothDb: levels, smoothDbB: [-54, -54] }),
          },
        },
      });
      fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), { clientX: 0, clientY: 120 });
      expect(screen.getByText("R -54.0 dB")).toBeTruthy();
      expect(screen.getByText(levels[0] === -110 ? "L -110.0 dB" : "L -")).toBeTruthy();
      expect(
        container.querySelector('[data-chart-crosshair="horizontal"]').getAttribute("style")
      ).toContain("50%");
    }
  );

  it("leaves a single-curve hover reading unlabelled", () => {
    stubHoverLayout();
    renderPanel(liveAudioData(liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -40] })));

    fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), { clientX: 0, clientY: 120 });

    expect(screen.getByText("-40.0 dB").style.color).toBe("var(--ui-spectrum-primary)");
  });

  it("refreshes the live hover value when spectrum data changes without pointer movement", () => {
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
      height: 240,
      top: 0,
      right: 400,
      bottom: 240,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const { rerender } = render(
      spectrumPanelTree(
        liveAudioData(liveResult({ bandCentersHz: [20, 20000], smoothDb: [-96, -96] }), {
          historyChartInteractive: true,
        })
      )
    );

    fireEvent.pointerMove(screen.getByTestId("spectrum-chart"), {
      clientX: 0,
      clientY: 120,
    });
    expect(screen.getByText("-96.0 dB")).toBeTruthy();

    rerender(
      spectrumPanelTree(
        liveAudioData(liveResult({ bandCentersHz: [20, 20000], smoothDb: [0, 0] }), {
          historyChartInteractive: true,
        })
      )
    );

    expect(screen.getByText("0.0 dB")).toBeTruthy();
    const hud = screen.getByText("0.0 dB").closest("[data-chart-hover-hud]");
    expect(hud.parentElement.hasAttribute("data-chart-hud-boundary")).toBe(true);
  });

  it("keeps the chart mounted and briefly explains a blocked Snapshot while Off", async () => {
    const captureCurrentSnapshot = vi.fn();
    renderPanel(
      liveAudioData(liveResult(), {
        historyOff: true,
        historyChartInteractive: true,
        totalSamples: 3,
        captureCurrentSnapshot,
      })
    );
    const chart = screen.getByTestId("spectrum-chart");
    expect(screen.queryByText("History Is Off")).toBeNull();
    fireEvent.click(chart);
    expect(screen.getByText("History Is Off").getAttribute("role")).toBe("status");
    expect(captureCurrentSnapshot).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("History Is Off")).toBeNull(), { timeout: 3500 });
    expect(screen.getByTestId("spectrum-chart")).toBe(chart);
  });

  it("captures the current snapshot when left-clicking the chart with history data", () => {
    const captureCurrentSnapshot = vi.fn();
    renderPanel(
      liveAudioData(liveResult({ path: "M 0 120 L 1000 80" }), {
        historyChartInteractive: true,
        totalSamples: 3,
        captureCurrentSnapshot,
      })
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent.click(chart);

    expect(captureCurrentSnapshot).toHaveBeenCalledTimes(1);
  });

  it("temporarily enables display hold smoothing after a left-button hold", () => {
    vi.useFakeTimers();
    const captureCurrentSnapshot = vi.fn();
    const setSpectrumHoldSmoothing = vi.fn();
    renderPanel(
      liveAudioData(liveResult({ path: "M 0 120 L 1000 80" }), {
        historyChartInteractive: true,
        totalSamples: 3,
        captureCurrentSnapshot,
        setSpectrumHoldSmoothing,
      })
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent(
      chart,
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 80,
        ctrlKey: false,
      })
    );
    act(() => vi.advanceTimersByTime(299));
    expect(setSpectrumHoldSmoothing).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(setSpectrumHoldSmoothing).not.toHaveBeenCalled();

    fireEvent(
      chart,
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 120,
        clientY: 80,
        ctrlKey: false,
      })
    );
    fireEvent(chart, new MouseEvent("pointerup", { bubbles: true }));
    expect(setSpectrumHoldSmoothing).not.toHaveBeenCalled();

    fireEvent.click(chart);
    expect(captureCurrentSnapshot).not.toHaveBeenCalled();
  });

  it("keeps using the panel request key while display hold smoothing is active", () => {
    vi.useFakeTimers();
    const smoothDb = [-40, -50];
    const { container } = renderPanel(
      liveAudioData(liveResult({ bandCentersHz: BANDS, smoothDb }), {
        historyChartInteractive: true,
        totalSamples: 3,
      })
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent(
      chart,
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 80,
        ctrlKey: false,
      })
    );

    act(() => vi.advanceTimersByTime(300));

    expect(primaryPath(container)).toBe(contour(smoothDb));
  });

  it("smooths live curve changes locally while display hold smoothing is active", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      spectrumPanelTree(
        liveAudioData(liveResult({ bandCentersHz: [20, 20000], smoothDb: [-96, -96] }), {
          historyChartInteractive: true,
          totalSamples: 3,
        })
      )
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent(
      chart,
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 80,
        ctrlKey: false,
      })
    );
    act(() => vi.advanceTimersByTime(300));
    rerender(
      spectrumPanelTree(
        liveAudioData(liveResult({ bandCentersHz: [20, 20000], smoothDb: [0, 0] }), {
          historyChartInteractive: true,
          totalSamples: 3,
        })
      )
    );

    const y = firstPathY(primaryPath(container));
    expect(y).toBeGreaterThan(10);
    expect(y).toBeLessThan(256);
  });

  it("returns to the immediate live curve after display hold smoothing is released", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      spectrumPanelTree(
        liveAudioData(liveResult({ bandCentersHz: [20, 20000], smoothDb: [-96, -96] }), {
          historyChartInteractive: true,
          totalSamples: 3,
        })
      )
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent(
      chart,
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 80,
        ctrlKey: false,
      })
    );
    act(() => vi.advanceTimersByTime(300));
    fireEvent(chart, new MouseEvent("pointerup", { bubbles: true }));
    rerender(
      spectrumPanelTree(
        liveAudioData(liveResult({ bandCentersHz: [20, 20000], smoothDb: [0, 0] }), {
          historyChartInteractive: true,
          totalSamples: 3,
        })
      )
    );

    expect(primaryPath(container)).toBeUndefined();
  });

  it("cancels pending hold smoothing when the pointer moves before the hold delay", () => {
    vi.useFakeTimers();
    const captureCurrentSnapshot = vi.fn();
    const setSpectrumHoldSmoothing = vi.fn();
    renderPanel(
      liveAudioData(liveResult({ path: "M 0 120 L 1000 80" }), {
        historyChartInteractive: true,
        totalSamples: 3,
        captureCurrentSnapshot,
        setSpectrumHoldSmoothing,
      })
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent(
      chart,
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 80,
        ctrlKey: false,
      })
    );
    fireEvent(
      chart,
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 140,
        clientY: 80,
        ctrlKey: false,
      })
    );
    act(() => vi.advanceTimersByTime(300));
    fireEvent(chart, new MouseEvent("pointerup", { bubbles: true }));
    fireEvent.click(chart);

    expect(setSpectrumHoldSmoothing).not.toHaveBeenCalled();
    expect(captureCurrentSnapshot).toHaveBeenCalledTimes(1);
  });

  it("zooms the frequency range when wheeling over the chart", () => {
    const onPanelControlsChange = vi.fn();
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 400,
      height: 240,
      top: 0,
      right: 400,
      bottom: 240,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    renderPanel(
      liveAudioData(liveResult({ path: "M 0 120 L 1000 80" }), {
        historyChartInteractive: true,
        onPanelControlsChange,
      })
    );

    fireEvent.wheel(screen.getByTestId("spectrum-chart"), {
      deltaY: -100,
      clientX: 200,
      clientY: 120,
    });

    expect(onPanelControlsChange).toHaveBeenCalled();
    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrumXMinFreq).toBeGreaterThan(20);
    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrumXMaxFreq).toBeLessThan(20000);
    rectSpy.mockRestore();
  });

  it("zooms the dB range on ctrl wheel over the chart", () => {
    const onPanelControlsChange = vi.fn();
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 400,
      height: 240,
      top: 0,
      right: 400,
      bottom: 240,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    renderPanel(
      liveAudioData(liveResult({ path: "M 0 120 L 1000 80" }), {
        historyChartInteractive: true,
        onPanelControlsChange,
      })
    );

    fireEvent.wheel(screen.getByTestId("spectrum-chart"), {
      ctrlKey: true,
      deltaY: -100,
      clientX: 200,
      clientY: 120,
    });

    expect(onPanelControlsChange).toHaveBeenCalled();
    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrumYMinDb).toBeGreaterThan(-96);
    expect(onPanelControlsChange.mock.calls.at(-1)[0].spectrumYMaxDb).toBeLessThanOrEqual(0);
    rectSpy.mockRestore();
  });

  it("updates the chart cursor when ctrl is pressed while hovering", () => {
    renderPanel(
      liveAudioData(liveResult({ path: "M 0 120 L 1000 80" }), {
        historyChartInteractive: true,
      })
    );

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent.pointerMove(chart, { ctrlKey: false });
    expect(chart.style.cursor).toBe("crosshair");

    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });

    expect(chart.style.cursor).toBe("grab");
  });

  it("returns to live when double-clicking the chart in snapshot mode", () => {
    const setSelectedOffset = vi.fn();
    renderPanel({
      selectedOffset: 2,
      historyChartInteractive: true,
      totalSamples: 3,
      setSelectedOffset,
      resolveSpectrumSnapshotForKey: () => ({
        missing: false,
        path: "M 0 100 L 1000 60",
        pathB: "",
        data: { bands: [], dbList: [-10], dbListB: [] },
      }),
    });

    const chart = screen.getByTestId("spectrum-chart");
    fireEvent.doubleClick(chart);

    expect(setSelectedOffset).toHaveBeenCalledWith(-1);
  });

  it("uses the full chart width without an internal horizontal pad", () => {
    const { container } = renderPanel(
      liveAudioData(
        liveResult({
          path: "M 0 120 L 1000 80",
          bandCentersHz: [100, 1000],
          smoothDb: [-30, -20],
        })
      )
    );

    expect(container.innerHTML).not.toContain("--ui-chart-pad");
  });
});

describe("SpectrumPanel Max", () => {
  const LR_KEY = spectrumRequestKeyFromControls({ spectrumView: "lr" });
  const BANDS = [100, 1000];
  const RANGE = {
    minHz: DEFAULT_PANEL_CONTROLS.spectrumXMinFreq,
    maxHz: DEFAULT_PANEL_CONTROLS.spectrumXMaxFreq,
    yMaxDb: DEFAULT_PANEL_CONTROLS.spectrumYMaxDb,
    yMinDb: DEFAULT_PANEL_CONTROLS.spectrumYMinDb,
  };

  /** The fill is an area path: its upper edge is the contour, and the closing lines follow. */
  function fillEdge(container, plane = "primary") {
    return container.querySelector(`[data-spectrum-max-fill="${plane}"]`)?.getAttribute("d");
  }

  function contourFor(dbList) {
    return buildSpectrumContour(BANDS, dbList, RANGE)?.fillEdge;
  }

  function workspaceFrame(
    db,
    { fullscreen = "", id = "meter", mounted = true, liveSpectrumHolds = null } = {}
  ) {
    const panelControls = {
      spectrumMaxHold: "hold",
      spectrumView: "lr",
      spectrumTiltDbPerOctave: 0,
    };
    const displayAudio = {
      spectrumResultsByKey: {
        [LR_KEY]: liveResult({
          bandCentersHz: BANDS,
          smoothDb: [db, -65],
          smoothDbB: [-60, db - 5],
        }),
      },
    };
    const instance = { panelId: id, panelControls };
    return (
      <SpectrumStateProvider>
        <FrameDataProvider value={{ displayAudio, liveSpectrumHolds }}>
          <HistoryDataProvider value={{ selectedOffset: -1 }}>
            {mounted && (
              <PanelInstanceProvider
                value={{
                  ...instance,
                  panelVisible: !fullscreen,
                  panelInFullscreen: fullscreen === id,
                }}
              >
                <SpectrumPanel />
              </PanelInstanceProvider>
            )}
            {fullscreen === id && (
              <PanelInstanceProvider value={{ ...instance, panelVisible: true }}>
                <SpectrumPanel />
              </PanelInstanceProvider>
            )}
          </HistoryDataProvider>
        </FrameDataProvider>
      </SpectrumStateProvider>
    );
  }

  it("keeps hidden tabs measuring and clears only the fullscreen panel", () => {
    const liveSpectrumHolds = createLiveSpectrumHolds();
    liveSpectrumHolds.reconcile(["a", "b"].map((panelId) => ({ panelId, key: LR_KEY })));
    const tab = (id, fullscreen = "") => workspaceFrame(-55, { id, fullscreen, liveSpectrumHolds });
    const { container, rerender } = render(tab("a"));
    liveSpectrumHolds.ingest({ [LR_KEY]: { smoothDb: [-10, -65], smoothDbB: [-60, -15] } });
    rerender(tab("b", "b"));
    expect(fillEdge(container)).toContain(contourFor([-10, -65]));
    fireEvent.click(container.querySelector('[data-spectrum-max-hold-hit="primary"]'));
    liveSpectrumHolds.ingest({ [LR_KEY]: { smoothDb: [-45, -65], smoothDbB: [-60, -50] } });
    rerender(tab("a"));
    expect(fillEdge(container)).toContain(contourFor([-10, -65]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-60, -15]));
    rerender(tab("b"));
    expect(fillEdge(container)).toContain(contourFor([-45, -65]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-60, -50]));
  });

  it("keeps a tracked label when a prominent hidden peak is followed by a flat frame", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.tagName === "SPAN") return new DOMRect(0, 0, 8, 18);
      if (this.getAttribute("aria-hidden") === "true") return new DOMRect(0, 0, 16, 18);
      return new DOMRect(0, 0, 400, 240);
    });
    const frame = (level, visible) => (
      <FrameDataProvider
        value={liveAudioData(
          liveResult({
            bandCentersHz: [100, 200, 400, 800, 1600],
            smoothDb: [-60, -60, level, -60, -60],
          })
        )}
      >
        <HistoryDataProvider value={{ selectedOffset: -1 }}>
          <PanelInstanceProvider
            value={{
              panelVisible: visible,
              panelControls: { spectrumPeakMarkers: true, spectrumTiltDbPerOctave: 0 },
            }}
          >
            <SpectrumPanel />
          </PanelInstanceProvider>
        </HistoryDataProvider>
      </FrameDataProvider>
    );
    const { container, rerender } = render(frame(-20, false));
    expect(container.querySelector("[data-spectrum-peak-marker]")).toBeNull();
    rerender(frame(-60, true));
    expect(container.querySelector("[data-spectrum-peak-marker]")?.textContent).toContain("400");
  });

  it("keeps both held curves while hidden without building SVG paths", () => {
    const { container, rerender } = render(workspaceFrame(-50));
    resetPanelCpuProfiler();
    setPanelCpuProfilerEnabled(true);
    rerender(workspaceFrame(-10, { fullscreen: "other" }));
    rerender(workspaceFrame(-55, { fullscreen: "other" }));
    expect(snapshotPanelCpuProfiler()["spectrum:buildDisplayData"]?.count).toBe(2);
    expect(snapshotPanelCpuProfiler()["spectrum:buildPaths"]).toBeUndefined();
    expect(container.querySelector("svg")).toBeNull();
    rerender(workspaceFrame(-55));
    expect(fillEdge(container)).toContain(contourFor([-10, -65]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-60, -15]));
  });

  it("keeps the shared Dock hold and never seeds it from a pending frame", () => {
    const liveSpectrumHolds = createLiveSpectrumHolds();
    const options = { id: "dock:spectrum", liveSpectrumHolds };
    const { container, rerender } = render(workspaceFrame(-12, options));
    rerender(workspaceFrame(-50, options));
    expect(fillEdge(container)).toContain(contourFor([-50, -65]));
    liveSpectrumHolds.reconcile([{ panelId: options.id, key: LR_KEY }]);
    liveSpectrumHolds.ingest({ [LR_KEY]: { smoothDb: [-12, -65], smoothDbB: [-60, -15] } });
    rerender(workspaceFrame(-51, options));
    expect(fillEdge(container)).toContain(contourFor([-12, -65]));
  });

  it("carries a hold into fullscreen and a reset back into the split slot", () => {
    const { container, rerender } = render(workspaceFrame(-12));
    rerender(workspaceFrame(-50, { fullscreen: "meter" }));
    expect(container.querySelectorAll("[data-testid=spectrum-chart]")).toHaveLength(1);
    expect(fillEdge(container)).toContain(contourFor([-12, -65]));
    fireEvent.click(container.querySelector('[data-spectrum-max-hold-hit="primary"]'));
    rerender(workspaceFrame(-57));
    expect(fillEdge(container)).toContain(contourFor([-50, -65]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-60, -55]));
  });

  it("releases state at the last view and isolates replacement panel ids", () => {
    const { container, rerender } = render(workspaceFrame(-12, { fullscreen: "meter" }));
    rerender(workspaceFrame(-42));
    expect(fillEdge(container)).toContain(contourFor([-12, -65]));
    rerender(workspaceFrame(-52, { id: "other" }));
    expect(fillEdge(container)).toContain(contourFor([-52, -65]));
    rerender(workspaceFrame(-42, { mounted: false }));
    rerender(workspaceFrame(-55, { id: "other" }));
    expect(fillEdge(container)).toContain(contourFor([-55, -65]));
  });

  function twoFrames(mode, view = "combined", rest = {}) {
    const key = view === "lr" ? LR_KEY : LIVE_KEY;
    const controls = { spectrumMaxHold: mode, spectrumView: view };
    const frame = (smoothDb, smoothDbB) => ({
      selectedOffset: -1,
      panelControls: controls,
      ...rest,
      displayAudio: {
        spectrumResultsByKey: {
          [key]: liveResult({
            bandCentersHz: BANDS,
            smoothDb,
            smoothDbB: smoothDbB ?? [],
            peakDb: [-10, -10],
            peakDbB: smoothDbB ? [-12, -12] : [],
          }),
        },
      },
    });
    const rendered = renderPanel(frame([-30, -50], view === "lr" ? [-35, -55] : undefined));
    rendered.rerender(spectrumPanelTree(frame([-40, -20], view === "lr" ? [-45, -25] : undefined)));
    return rendered;
  }

  it("fills to the cumulative hold in Hold mode", () => {
    const { container } = twoFrames("hold");

    // The maximum of the two frames, which is neither frame on its own.
    expect(fillEdge(container)).toContain(contourFor([-30, -20]));
  });

  it("isolates Snapshot history and reapplies Tilt to both Live maxima until reset", () => {
    const { container, rerender } = twoFrames("hold", "lr");
    const panelControls = { spectrumMaxHold: "hold", spectrumView: "lr" };
    rerender(
      spectrumPanelTree({
        selectedOffset: 0,
        panelControls,
        resolveSpectrumSnapshotForKey: () => ({
          data: { bands: BANDS.map((fCenter) => ({ fCenter })), dbList: [-60, -60] },
          maxHold: { dbList: [-10, -10] },
        }),
      })
    );
    expect(fillEdge(container)).toContain(contourFor([-10, -10]));
    expect(fillEdge(container, "secondary")).toBeUndefined();
    const live = {
      selectedOffset: -1,
      panelControls: { ...panelControls, spectrumTiltDbPerOctave: 3 },
      displayAudio: {
        spectrumResultsByKey: {
          [LR_KEY]: liveResult({
            bandCentersHz: BANDS,
            smoothDb: [-60, -60],
            smoothDbB: [-61, -61],
          }),
        },
      },
    };
    rerender(spectrumPanelTree(live));
    const offset = 3 * Math.log2(0.1);
    expect(fillEdge(container)).toContain(contourFor([-30 + offset, -20]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-35 + offset, -25]));
    rerender(spectrumPanelTree({ ...live, panelControls }));
    expect(fillEdge(container)).toContain(contourFor([-30, -20]));
    rerender(spectrumPanelTree({ ...live, panelControls, measurementResetEpoch: 1 }));
    expect(fillEdge(container)).toContain(contourFor([-60, -60]));
  });

  it.each([0, 0.001])("omits a collapsed Max Hold area %s dB above the floor", (offsetDb) => {
    const frame = (smoothDb) =>
      liveAudioData(liveResult({ bandCentersHz: BANDS, smoothDb }), {
        panelControls: { spectrumMaxHold: "hold" },
      });
    const { container, rerender } = renderPanel(frame([RANGE.yMinDb - 1, RANGE.yMinDb - 2]));
    expect(fillEdge(container)).toBeUndefined();

    const floorLevels = [RANGE.yMinDb + offsetDb, RANGE.yMinDb - 1];
    rerender(spectrumPanelTree(frame(floorLevels)));
    expect(fillEdge(container)).toBeUndefined();
    expect(container.querySelector("[data-spectrum-max-hold-hit]")).toBeNull();
  });

  it("omits the collapsed Max Hold stroke and clear target after frequency zoom", () => {
    const frame = (smoothDb) =>
      liveAudioData(liveResult({ bandCentersHz: [100, 500, 1000, 10000], smoothDb }), {
        panelControls: {
          spectrumMaxHold: "hold",
          spectrumXMinFreq: 1000,
          spectrumXMaxFreq: 10000,
        },
      });
    const { container, rerender } = renderPanel(frame([-40, -97, -96, -97]));
    rerender(spectrumPanelTree(frame([-97, -97, -97, -97])));

    const hold = container.querySelector('[data-spectrum-max-fill="primary"]');
    const clear = container.querySelector('[data-spectrum-max-hold-hit="primary"]');
    expect(hold).toBeNull();
    expect(clear).toBeNull();
  });

  it("does not draw a floor-level Max Hold stroke for a peak entirely outside the frequency range", () => {
    const frame = (smoothDb) =>
      liveAudioData(liveResult({ bandCentersHz: [100, 500, 1000, 10000], smoothDb }), {
        panelControls: {
          spectrumMaxHold: "hold",
          spectrumXMinFreq: 1000,
          spectrumXMaxFreq: 10000,
        },
      });
    const { container, rerender } = renderPanel(frame([-97, -30, -97, -97]));
    rerender(spectrumPanelTree(frame([-97, -97, -97, -97])));

    expect(fillEdge(container)).toBeUndefined();
    expect(container.querySelector('[data-spectrum-max-hold-hit="primary"]')).toBeNull();
  });

  it("keeps the Max Hold clear target on the visible contour after frequency zoom", () => {
    const captureCurrentSnapshot = vi.fn();
    const bandCentersHz = [100, 500, 1000, 2500, 4000, 10000, 15000, 20000];
    const frame = (smoothDb) =>
      liveAudioData(liveResult({ bandCentersHz, smoothDb }), {
        captureCurrentSnapshot,
        historyChartInteractive: true,
        totalSamples: 10,
        panelControls: {
          spectrumMaxHold: "hold",
          spectrumXMinFreq: 1000,
          spectrumXMaxFreq: 10000,
        },
      });
    const { container, rerender } = renderPanel(frame([-96, -40, -96, -30, -96, -96, -55, -96]));
    rerender(spectrumPanelTree(frame(bandCentersHz.map(() => -97))));

    expect(fillEdge(container)).toBe(
      "M 0.00 260.00 L 397.94 55.71 L 602.06 260.00 L 602.06 260 L 0.00 260 Z"
    );
    const clear = container.querySelector('[data-spectrum-max-hold-hit="primary"]');
    expect(clear?.getAttribute("d")).toBe("M 0.00 260.00 L 397.94 55.71 L 602.06 260.00");

    fireEvent.click(screen.getByTestId("spectrum-chart"));
    expect(captureCurrentSnapshot).toHaveBeenCalledOnce();
    expect(fillEdge(container)).toBeDefined();

    fireEvent.click(clear);
    expect(captureCurrentSnapshot).toHaveBeenCalledOnce();
    expect(fillEdge(container)).toBeUndefined();
  });

  it("does not carry Max Hold into a replacement file result", () => {
    const { container, rerender } = twoFrames("hold", "combined", { fileDisplayIntake: {} });
    expect(fillEdge(container)).toContain(contourFor([-30, -20]));
    rerender(
      spectrumPanelTree({
        selectedOffset: -1,
        fileDisplayIntake: {},
        panelControls: { spectrumMaxHold: "hold", spectrumView: "combined" },
        displayAudio: {
          spectrumResultsByKey: {
            [LIVE_KEY]: liveResult({ bandCentersHz: BANDS, smoothDb: [-40, -35] }),
          },
        },
      })
    );
    expect(fillEdge(container)).toContain(contourFor([-40, -35]));
  });

  it("retains the first curve's higher band during the Decay pause", () => {
    const { container } = twoFrames("decay");

    expect(fillEdge(container)).toContain(contourFor([-30, -20]));
  });

  it("fills under the live curve with Max off", () => {
    const { container } = twoFrames("off");

    expect(fillEdge(container)).toContain(contourFor([-40, -20]));
  });

  it("holds both curves in L/R", () => {
    const { container } = twoFrames("hold", "lr");

    expect(fillEdge(container, "primary")).toContain(contourFor([-30, -20]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-35, -25]));
  });

  it("clears the hold when the fill edge is clicked, without capturing a snapshot", () => {
    const captureCurrentSnapshot = vi.fn();
    const { container, rerender } = twoFrames("hold", "lr", {
      captureCurrentSnapshot,
      totalSamples: 10,
    });

    fireEvent.click(container.querySelector('[data-spectrum-max-hold-hit="primary"]'));
    rerender(
      spectrumPanelTree({
        selectedOffset: -1,
        captureCurrentSnapshot,
        totalSamples: 10,
        panelControls: { spectrumMaxHold: "hold", spectrumView: "lr" },
        displayAudio: {
          spectrumResultsByKey: {
            [LR_KEY]: liveResult({
              bandCentersHz: BANDS,
              smoothDb: [-40, -20],
              smoothDbB: [-45, -25],
              peakDb: [-10, -10],
              peakDbB: [-12, -12],
            }),
          },
        },
      })
    );

    expect(captureCurrentSnapshot).not.toHaveBeenCalled();
    // Both planes cleared: the fills now follow the newest frame alone.
    expect(fillEdge(container, "primary")).toContain(contourFor([-40, -20]));
    expect(fillEdge(container, "secondary")).toContain(contourFor([-45, -25]));
  });

  it("offers the clear target only in Live Hold mode", () => {
    expect(
      twoFrames("hold", "combined", { sourceMode: "file" }).container.querySelector(
        "[data-spectrum-max-hold-hit]"
      )
    ).toBeNull();
    expect(twoFrames("hold").container.querySelector("[data-spectrum-max-hold-hit]")).toBeTruthy();
    expect(twoFrames("decay").container.querySelector("[data-spectrum-max-hold-hit]")).toBeNull();
    expect(twoFrames("off").container.querySelector("[data-spectrum-max-hold-hit]")).toBeNull();
  });
});

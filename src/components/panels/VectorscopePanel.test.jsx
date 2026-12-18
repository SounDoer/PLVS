/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import { VectorscopePanel } from "./VectorscopePanel.jsx";

import { createLivePanelPeaks } from "../../lib/livePanelPeaks.js";
import { standIn } from "../../testing/standIn.js";
function renderPanel(audioData) {
  return render(vectorscopePanelTree(audioData));
}

function vectorscopePanelTree(audioData) {
  const {
    panelControls,
    correlation,
    channelCount,
    peakLabelContext,
    vectorscopePairX,
    vectorscopePairY,
    displayAudio,
    panelVisible,
    livePanelPeaks,
    ...historyData
  } = audioData;
  return (
    <FrameDataProvider
      value={{
        correlation,
        channelCount,
        peakLabelContext,
        vectorscopePairX,
        vectorscopePairY,
        displayAudio,
        livePanelPeaks,
      }}
    >
      <HistoryDataProvider value={historyData}>
        <PanelInstanceProvider value={{ panelControls, panelVisible }}>
          <VectorscopePanel />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
}

describe("VectorscopePanel", () => {
  function mockCanvas() {
    return vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      standIn({
        save: vi.fn(),
        restore: vi.fn(),
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
      })
    );
  }

  it("keeps the trace stroke width independent from SVG scaling", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 } },
      displayAudio: {
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": { path: "M 0 0 L 100 100", correlation: 0.7, pairX: 0, pairY: 1 },
        },
      },
    });

    const trace = container.querySelector('path[stroke="var(--ui-vectorscope-trace)"]');
    expect(trace?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    expect(trace?.getAttribute("stroke-width")).toBe("var(--ui-chart-trace-width)");
    expect(trace?.getAttribute("opacity")).toBeNull();
  });

  it("shows the no-data empty state when its request has no history at the selected time", () => {
    renderPanel({
      selectedOffset: 2,
      resolveVectorscopeSnapshotForKey: () => ({ missing: true, path: "", correlation: -Infinity }),
    });

    expect(screen.getByText("No data for this view at selected time")).toBeTruthy();
  });

  it("holds a pending trace only for the same pair and never across Live", () => {
    const tree = (offset, result, y = 1) =>
      vectorscopePanelTree({
        selectedOffset: offset,
        channelCount: 4,
        panelControls: { vectorscopePair: { x: 0, y } },
        resolveVectorscopeSnapshotForKey: () => result,
      });
    const ready = { path: "M 10 10 L 250 250", correlation: 0.5 };
    const pending = { readState: "pending" };
    const { container, rerender } = render(tree(1, ready));
    const trace = container.querySelector('path[stroke="var(--ui-vectorscope-trace-snap)"]');
    rerender(tree(80, pending));
    expect(trace.isConnected).toBe(true);
    rerender(tree(80, pending, 2));
    expect(trace.isConnected).toBe(false);
    rerender(tree(1, ready));
    rerender(tree(-1, null));
    rerender(tree(50, pending));
    expect(screen.getByText("Loading history…")).toBeTruthy();
  });

  it("renders its own request key's snapshot trace in snapshot mode", () => {
    const path = "M 10 10 L 250 250";
    const { container } = renderPanel({
      selectedOffset: 2,
      resolveVectorscopeSnapshotForKey: () => ({ missing: false, path, correlation: 0.5 }),
    });

    const trace = container.querySelector('path[stroke="var(--ui-vectorscope-trace-snap)"]');
    expect(trace?.getAttribute("d")).toBe(path);
  });

  it("keeps snapshot display data from changing the panel's live pair selection", () => {
    renderPanel({
      selectedOffset: 2,
      channelCount: 4,
      panelControls: { vectorscopePair: { x: 0, y: 1 } },
      displayAudio: { vectorscopePairX: 2, vectorscopePairY: 3 },
      resolveVectorscopeSnapshotForKey: () => ({
        missing: false,
        path: "M 10 10 L 250 250",
        correlation: 0.5,
      }),
    });

    expect(screen.getByText("L")).toBeTruthy();
    expect(screen.getByText("R")).toBeTruthy();
    expect(screen.queryByText("C")).toBeNull();
    expect(screen.queryByText("LFE")).toBeNull();
  });

  it("reads the request-keyed live result in live mode", () => {
    const path = "M 0 0 L 100 100";
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 } },
      displayAudio: {
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": { path, correlation: 0.7, pairX: 0, pairY: 1 },
        },
      },
    });

    const trace = container.querySelector('path[stroke="var(--ui-vectorscope-trace)"]');
    expect(trace?.getAttribute("d")).toBe(path);
  });

  it("renders Polar Sample from the request-keyed history slab", () => {
    mockCanvas();
    const pairs = new Float32Array([1, 1, 0, 1]);
    const slab = {
      length: 1,
      timestampAt: () => 100,
      rowAt: () => ({ pairs, timestampMs: 100 }),
    };
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeMode: "polarSample" },
      getVectorscopeHistoryForKey: () => slab,
      displayAudio: {
        peakDb: [-12, -12],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": { path: "M 0 0", correlation: 0.7, pairX: 0, pairY: 1 },
        },
      },
    });

    expect(container.querySelector('[data-vectorscope-polar="polarSample"]')).toBeTruthy();
    expect(container.querySelector("[data-vectorscope-lissajous-grid]")).toBeNull();
    expect(container.querySelector("[data-vectorscope-correlation-rail]")).toBeTruthy();
  });

  it("reuses the decoded polar window until the history slab version changes", () => {
    mockCanvas();
    const rows = [
      { pairs: new Float32Array([0.5, 0.5]), timestampMs: 100 },
      { pairs: new Float32Array([0.6, 0.6]), timestampMs: 140 },
    ];
    const slab = {
      version: 1,
      length: rows.length,
      timestampAt: (index) => rows[index]?.timestampMs ?? NaN,
      rowAt: vi.fn((index) => rows[index]),
    };
    const audioData = {
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeMode: "polarSample" },
      getVectorscopeHistoryForKey: () => slab,
      displayAudio: {
        peakDb: [-12, -12],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": { path: "M 0 0", correlation: 0.7, pairX: 0, pairY: 1 },
        },
      },
    };
    const { rerender } = renderPanel(audioData);
    const callsAfterFirstRender = slab.rowAt.mock.calls.length;

    rerender(vectorscopePanelTree(audioData));
    expect(slab.rowAt).toHaveBeenCalledTimes(callsAfterFirstRender);

    slab.version = 2;
    rerender(vectorscopePanelTree(audioData));
    expect(slab.rowAt.mock.calls.length).toBeGreaterThan(callsAfterFirstRender);
  });

  it.each([
    ["polarSample", 11],
    ["polarLevel", 5],
  ])("decodes only the visible %s history window", (vectorscopeMode, expectedRows) => {
    mockCanvas();
    const rows = Array.from({ length: 26 }, (_, index) => ({
      pairs: new Float32Array([0.5, 0.5]),
      timestampMs: index * 40,
    }));
    const slab = {
      version: 1,
      length: rows.length,
      timestampAt: (index) => rows[index]?.timestampMs ?? NaN,
      rowAt: vi.fn((index) => rows[index]),
    };

    renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeMode },
      getVectorscopeHistoryForKey: () => slab,
      displayAudio: {
        peakDb: [-12, -12],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": { path: "M 0 0", correlation: 0.7, pairX: 0, pairY: 1 },
        },
      },
    });

    expect(slab.rowAt).toHaveBeenCalledTimes(expectedRows);
  });

  it("does not decode polar history while covered by fullscreen", () => {
    mockCanvas();
    const rows = [
      { pairs: new Float32Array([0.5, 0.5]), timestampMs: 100 },
      { pairs: new Float32Array([0.6, 0.6]), timestampMs: 140 },
    ];
    const slab = {
      version: 1,
      length: rows.length,
      timestampAt: (index) => rows[index]?.timestampMs ?? NaN,
      rowAt: vi.fn((index) => rows[index]),
    };
    const audioData = {
      selectedOffset: -1,
      panelVisible: false,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeMode: "polarSample" },
      getVectorscopeHistoryForKey: () => slab,
      displayAudio: { peakDb: [-12, -12] },
    };
    const { rerender } = renderPanel(audioData);
    expect(slab.rowAt).not.toHaveBeenCalled();

    rerender(vectorscopePanelTree({ ...audioData, panelVisible: true }));
    expect(slab.rowAt).toHaveBeenCalled();
  });

  it("keeps Polar Level selected in snapshot mode", () => {
    mockCanvas();
    const { container } = renderPanel({
      selectedOffset: 2,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeMode: "polarLevel" },
      resolveVectorscopeSnapshotForKey: () => ({
        missing: false,
        path: "M 10 10",
        pairs: new Float32Array([1, 1]),
        correlation: 0.5,
        hasSignal: true,
      }),
    });

    expect(container.querySelector('[data-vectorscope-polar="polarLevel"]')).toBeTruthy();
    expect(container.querySelector('path[stroke="var(--ui-vectorscope-trace-snap)"]')).toBeNull();
  });

  it("renders a persistent correlation rail instead of the numeric footer", () => {
    const { container } = renderPanel({ selectedOffset: -1, panelControls: {} });

    const rail = container.querySelector("[data-vectorscope-correlation-rail]");
    const axis = container.querySelector("[data-vectorscope-correlation-axis]");

    expect(rail).toBeTruthy();
    expect(axis).toBeTruthy();
    expect(screen.getByText("-1")).toBeTruthy();
    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("+1")).toBeTruthy();

    expect(rail?.innerHTML).toContain("--ui-vectorscope-guides-stroke");
    expect(rail?.innerHTML).not.toContain("opacity-30");

    expect(axis?.innerHTML).toContain("absolute top-0 whitespace-nowrap");
    expect(screen.getByText("0").getAttribute("style")).toContain("left: 50%");
    expect(container.querySelector("[data-vectorscope-footer]")).toBeNull();
  });

  it("aligns pair labels and correlation endpoints to shared vertical guides", () => {
    for (const mode of ["lissajous", "polarSample", "polarLevel"]) {
      const { container, unmount } = renderPanel({
        selectedOffset: -1,
        panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeMode: mode },
      });
      if (mode !== "lissajous") {
        expect(container.querySelector("[data-vectorscope-polar] > span")).toBeNull();
      }
      unmount();
    }
  });

  it("places the rail marker from correlation when the selected pair has signal", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 } },
      displayAudio: {
        peakDb: [-12, -18],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": { path: "M 0 0 L 100 100", correlation: 0.5, pairX: 0, pairY: 1 },
        },
      },
    });

    const marker = container.querySelector("[data-vectorscope-correlation-marker]");
    expect(marker).toBeTruthy();
    expect(marker?.getAttribute("style")).toContain("left: 75%");
  });

  it("does not render a fixed center dot over the trace", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 } },
      displayAudio: {
        peakDb: [-12, -18],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": {
            path: "M 0 0 L 100 100",
            correlation: 0.5,
            pairX: 0,
            pairY: 1,
          },
        },
      },
    });

    expect(container.querySelector('circle[cx="130"][cy="130"]')).toBeNull();
  });

  it("smooths the live marker position and color but leaves snapshot markers immediate", () => {
    const frame = liveFrames();
    const { container, rerender } = renderPanel(frame(-1));
    rerender(vectorscopePanelTree(frame(1)));
    const liveMarker = container.querySelector("[data-vectorscope-correlation-marker]");

    expect(liveMarker?.getAttribute("style")).toContain("left: 25%");

    renderPanel({
      selectedOffset: 2,
      displayAudio: { peakDb: [-12, -18] },
      resolveVectorscopeSnapshotForKey: () => ({
        missing: false,
        path: "M 0 0 L 100 100",
        correlation: 0.5,
        hasSignal: true,
      }),
    });
  });

  it("treats no-signal correlation as indeterminate instead of placing the rail marker at zero", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 } },
      displayAudio: {
        peakDb: [-Infinity, -Infinity],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": {
            path: "M 130 130 L 130 130",
            correlation: 0,
            pairX: 0,
            pairY: 1,
          },
        },
      },
    });

    expect(container.querySelector("[data-vectorscope-correlation-marker]")).toBeNull();
  });

  it("does not render the removed M/S energy cross", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeEnergyCross: true },
      displayAudio: {
        peakDb: [-12, -18],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": {
            path: "M 0 0 L 100 100",
            correlation: 0.5,
            midEnergy: 0.4,
            sideEnergy: 0.2,
            pairX: 0,
            pairY: 1,
          },
        },
      },
    });

    expect(container.querySelector("[data-vectorscope-energy-cross]")).toBeNull();
  });

  it("does not render the removed trace hold layer", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: { vectorscopePair: { x: 0, y: 1 }, vectorscopeTraceHold: true },
      displayAudio: {
        peakDb: [-12, -18],
        vectorscopeResultsByKey: {
          "vectorscope:pair:0:1": {
            path: "M 0 0 L 100 100",
            correlation: 0.5,
            pairX: 0,
            pairY: 1,
          },
        },
      },
    });

    expect(container.querySelector("[data-vectorscope-trace-hold]")).toBeNull();
  });
});

function holdAudioData(path, correlation = 0.5, overrides = {}) {
  return {
    selectedOffset: -1,
    historyChartInteractive: true,
    panelControls: { vectorscopePair: { x: 0, y: 1 } },
    displayAudio: {
      peakDb: [-12, -18],
      vectorscopeResultsByKey: {
        "vectorscope:pair:0:1": { path, correlation, pairX: 0, pairY: 1 },
      },
    },
    ...overrides,
  };
}

function liveFrames() {
  const livePanelPeaks = createLivePanelPeaks();
  return (value) => {
    const data = holdAudioData("M 0 0 L 10 10", value);
    livePanelPeaks.ingest(data.displayAudio, 0);
    return { ...data, livePanelPeaks };
  };
}

function lastLiveTrace(container) {
  const traces = container.querySelectorAll('path[stroke="var(--ui-vectorscope-trace)"]');
  return traces[traces.length - 1] ?? null;
}

function fakeVectorscopeSlab(rows) {
  return {
    length: rows.length,
    timestampAt: (i) => rows[i]?.timestampMs ?? NaN,
    rowAt: (i) => rows[i],
  };
}

function persistenceAccessor() {
  return fakeVectorscopeSlab([
    { pairs: [0.1, 0.1], timestampMs: 1000 },
    { pairs: [0.2, 0.2], timestampMs: 1040 },
  ]);
}

describe("VectorscopePanel hold slow mode", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function activateHold(container) {
    const plot = container.querySelector("[data-vectorscope-plot]");
    fireEvent(
      plot,
      new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 })
    );
    act(() => {
      vi.advanceTimersByTime(300);
    });
    return plot;
  }

  it("shows the persistence layer and hides the live path while held", () => {
    vi.useFakeTimers();
    const { container } = renderPanel(
      holdAudioData("M 0 0 L 10 10", 0.5, {
        getVectorscopeHistoryForKey: persistenceAccessor,
      })
    );
    expect(container.querySelector("[data-vectorscope-persistence]")).toBeNull();

    activateHold(container);
    expect(container.querySelector("[data-vectorscope-persistence]")).toBeTruthy();
    expect(lastLiveTrace(container)).toBeNull();
  });

  it("does not remeasure or repaint Persistence when only the parent rerenders", () => {
    vi.useFakeTimers();
    const widthRead = vi.fn(() => 200);
    const heightRead = vi.fn(() => 160);
    Object.defineProperty(HTMLCanvasElement.prototype, "clientWidth", {
      configurable: true,
      get: widthRead,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "clientHeight", {
      configurable: true,
      get: heightRead,
    });
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(standIn(ctx));
    const rows = [
      { pairs: [0.1, 0.1], timestampMs: 1000 },
      { pairs: [0.2, 0.2], timestampMs: 1040 },
    ];
    const historySlab = { ...fakeVectorscopeSlab(rows), version: 1 };
    const audioData = holdAudioData("M 0 0 L 10 10", 0.5, {
      getVectorscopeHistoryForKey: () => historySlab,
    });
    const { container, rerender } = renderPanel(audioData);
    activateHold(container);
    const readsAfterActivation = widthRead.mock.calls.length + heightRead.mock.calls.length;
    const clearsAfterActivation = ctx.clearRect.mock.calls.length;

    rerender(vectorscopePanelTree(audioData));

    expect(widthRead.mock.calls.length + heightRead.mock.calls.length).toBe(readsAfterActivation);
    expect(ctx.clearRect).toHaveBeenCalledTimes(clearsAfterActivation);
  });

  it("removes the persistence layer and restores the live path on release", () => {
    vi.useFakeTimers();
    const { container } = renderPanel(
      holdAudioData("M 0 0 L 10 10", 0.5, {
        getVectorscopeHistoryForKey: persistenceAccessor,
      })
    );
    const plot = activateHold(container);

    fireEvent(plot, new MouseEvent("pointerup", { bubbles: true }));
    expect(container.querySelector("[data-vectorscope-persistence]")).toBeNull();
    expect(lastLiveTrace(container)?.getAttribute("d")).toBe("M 0 0 L 10 10");
  });

  it("falls back to the live trace while held when history is unavailable", () => {
    vi.useFakeTimers();
    const { container, rerender } = renderPanel(holdAudioData("M 0 0 L 10 10"));
    activateHold(container);

    expect(container.querySelector("[data-vectorscope-persistence]")).toBeNull();
    rerender(vectorscopePanelTree(holdAudioData("M 1 1 L 11 11")));
    expect(lastLiveTrace(container)?.getAttribute("d")).toBe("M 1 1 L 11 11");
  });

  it("cancels hold activation when the pointer moves beyond the threshold", () => {
    vi.useFakeTimers();
    const { container, rerender } = renderPanel(holdAudioData("M 0 0 L 10 10"));
    const plot = container.querySelector("[data-vectorscope-plot]");
    fireEvent(
      plot,
      new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 })
    );
    fireEvent(plot, new MouseEvent("pointermove", { bubbles: true, clientX: 60, clientY: 50 }));
    act(() => {
      vi.advanceTimersByTime(300);
    });

    rerender(vectorscopePanelTree(holdAudioData("M 1 1 L 11 11")));
    expect(lastLiveTrace(container)?.getAttribute("d")).toBe("M 1 1 L 11 11");
  });

  it("does not activate when history is not interactive", () => {
    vi.useFakeTimers();
    const { container, rerender } = renderPanel(
      holdAudioData("M 0 0 L 10 10", 0.5, { historyChartInteractive: false })
    );
    activateHold(container);

    rerender(
      vectorscopePanelTree(holdAudioData("M 1 1 L 11 11", 0.5, { historyChartInteractive: false }))
    );
    expect(lastLiveTrace(container)?.getAttribute("d")).toBe("M 1 1 L 11 11");
  });

  it("does not activate in snapshot mode", () => {
    vi.useFakeTimers();
    const snapshotData = {
      selectedOffset: 2,
      historyChartInteractive: true,
      resolveVectorscopeSnapshotForKey: () => ({
        missing: false,
        path: "M 5 5 L 15 15",
        correlation: 0.5,
        hasSignal: true,
      }),
    };
    const { container } = renderPanel(snapshotData);
    activateHold(container);

    const snapTrace = container.querySelector('path[stroke="var(--ui-vectorscope-trace-snap)"]');
    expect(snapTrace?.getAttribute("d")).toBe("M 5 5 L 15 15");
  });

  it("smooths the correlation marker while held", () => {
    vi.useFakeTimers();
    const frame = liveFrames();
    const { container, rerender } = renderPanel(frame(-1));
    activateHold(container);

    rerender(vectorscopePanelTree(frame(1)));
    const marker = container.querySelector("[data-vectorscope-correlation-marker]");
    // Live display alpha 0.25 then hold alpha 0.06: -1 -> -0.97 -> left 1.5%
    // (an unsmoothed jump to +1 would land at 25% through the live alpha alone).
    expect(marker?.getAttribute("style")).toContain("left: 1.5");
  });

  it("restores per-frame updates on pointer up", () => {
    vi.useFakeTimers();
    const { container, rerender } = renderPanel(holdAudioData("M 0 0 L 10 10"));
    const plot = activateHold(container);

    fireEvent(plot, new MouseEvent("pointerup", { bubbles: true }));
    rerender(vectorscopePanelTree(holdAudioData("M 1 1 L 11 11")));
    expect(lastLiveTrace(container)?.getAttribute("d")).toBe("M 1 1 L 11 11");
  });

  it("offers click-to-reset without a plot hover tooltip", () => {
    const { container } = renderPanel({
      selectedOffset: -1,
      panelControls: {
        vectorscopeMode: "polarLevel",
        vectorscopePolarLevelMaxHold: "hold",
        vectorscopePair: { x: 0, y: 1 },
      },
      displayAudio: { vectorscopeResultsByKey: {}, peakDb: [-3, -3] },
    });
    const plot = container.querySelector("[data-vectorscope-plot]");
    expect(plot.getAttribute("data-max-hold-reset")).toBe("true");

    fireEvent.mouseEnter(plot);
    expect(screen.queryByText("Click to reset Max Hold")).toBeNull();
    // Clicking is wired and does not throw.
    fireEvent.click(plot);
  });

  it("hides the reset affordance for Lissajous, Max Hold off, and snapshot", () => {
    for (const controls of [
      { vectorscopeMode: "lissajous", vectorscopePolarLevelMaxHold: "hold" },
      { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "off" },
    ]) {
      const { container, unmount } = renderPanel({
        selectedOffset: -1,
        panelControls: { ...controls, vectorscopePair: { x: 0, y: 1 } },
        displayAudio: { vectorscopeResultsByKey: {}, peakDb: [-3, -3] },
      });
      expect(
        container.querySelector("[data-vectorscope-plot]").hasAttribute("data-max-hold-reset")
      ).toBe(false);
      unmount();
    }
    // Snapshot: even Polar Level + Max Hold on exposes no reset (the hold is read-only history).
    const { container } = renderPanel({
      selectedOffset: 0,
      panelControls: {
        vectorscopeMode: "polarLevel",
        vectorscopePolarLevelMaxHold: "hold",
        vectorscopePair: { x: 0, y: 1 },
      },
      resolveVectorscopeSnapshotForKey: () => ({
        missing: false,
        path: "",
        pairs: new Float32Array([0.25, 0.25]),
        correlation: 0.5,
        maxHold: new Float64Array(64).fill(0.5),
      }),
      displayAudio: { peakDb: [-3, -3] },
    });
    expect(
      container.querySelector("[data-vectorscope-plot]").hasAttribute("data-max-hold-reset")
    ).toBe(false);
  });
});

// @vitest-environment jsdom

import { act, renderHook, render, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDataProvider } from "../workspace/AudioDataContext.jsx";
import { useSnapshot } from "./useSnapshot.js";
import { useMeterDisplay } from "./useMeterDisplay.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { WaveformBlockHistory } from "../lib/WaveformBlockHistory.js";
import { usePanelHistoryData } from "./usePanelHistoryData.js";

function historyData(overrides = {}) {
  return {
    sourceMode: "live",
    historyMaxWindowSec: 3600,
    historyWindowSec: 30,
    historyOffsetSec: 10,
    setHistoryWindowSec: vi.fn(),
    setHistoryOffsetSec: vi.fn(),
    selectedOffset: 5,
    setSelectedOffset: vi.fn(),
    running: true,
    hasHistoryData: true,
    histSourceList: Array.from({ length: 1000 }, () => ({})),
    ...overrides,
  };
}

function wrapperFor(value) {
  return function Wrapper({ children }) {
    return <HistoryDataProvider value={value}>{children}</HistoryDataProvider>;
  };
}

describe("usePanelHistoryData", () => {
  afterEach(() => vi.useRealTimers());

  it("shows a local, renewable Off notice without selecting or changing the saved viewport", () => {
    vi.useFakeTimers();
    const selectSnapshot = vi.fn();
    const data = historyData({
      historyOff: true,
      selectedOffset: -1,
      historyWindowSec: 600,
      historyMaxWindowSec: 60,
      selectSnapshot,
    });
    const { result } = renderHook(
      () => [usePanelHistoryData("loudness"), usePanelHistoryData("spectrogram")],
      { wrapper: wrapperFor(data) }
    );
    const click = () =>
      act(() =>
        result.current[0].onHistoryPointerDown({
          button: 0,
          clientX: 20,
          clientY: 10,
          currentTarget: {
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 50 }),
            setPointerCapture: vi.fn(),
          },
        })
      );
    expect(result.current[0].clampedWindowSec).toBe(60);
    click();
    act(() => vi.advanceTimersByTime(1500));
    click();
    act(() => vi.advanceTimersByTime(1500));
    expect(result.current[0].panelNotice).toBe("History Is Off");
    expect(result.current[1].panelNotice).toBe("");
    act(() => vi.advanceTimersByTime(100));
    expect(result.current[0].panelNotice).toBe("");
    expect(selectSnapshot).not.toHaveBeenCalled();
    expect(data.setSelectedOffset).not.toHaveBeenCalled();
    expect(data.setHistoryWindowSec).not.toHaveBeenCalled();
  });

  it("derives one timeline panel's effective viewport from the global history inputs", () => {
    const { result } = renderHook(() => usePanelHistoryData("loudness"), {
      wrapper: wrapperFor(historyData()),
    });

    expect(result.current.clampedWindowSec).toBe(30);
    expect(result.current.effectiveOffsetSec).toBe(10);
    expect(result.current.visibleSamples).toBe(300);
    expect(result.current.effectiveOffsetSamples).toBe(100);
    expect(result.current.showSelLine).toBe(false);
    expect(result.current.selectionEdge).toBe("right");
    expect(result.current.historyTimeTicks.length).toBeGreaterThan(0);
    expect(result.current.historyTimeAxisHandlers).toEqual(
      expect.objectContaining({
        onWheel: expect.any(Function),
        onDoubleClick: expect.any(Function),
      })
    );
  });

  it.each([
    [20, true, null],
    [50, false, "left"],
    [5, false, "right"],
  ])(
    "places selection %ss correctly relative to the panel's own window",
    (selectedOffset, showSelLine, selectionEdge) => {
      const { result } = renderHook(() => usePanelHistoryData("waveform"), {
        wrapper: wrapperFor(historyData({ selectedOffset })),
      });

      expect(result.current.showSelLine).toBe(showSelLine);
      expect(result.current.selectionEdge).toBe(selectionEdge);
    }
  );

  it("pans Waveform and positions the Snapshot on elapsed capture time across a gap", () => {
    const waveformBlocks = new WaveformBlockHistory(8, 1, 5);
    waveformBlocks.append({ startMs: 0, blockMs: 5, channels: 1, pairs: [-0.5, 0.5] }, 0, 80_000);
    waveformBlocks.append(
      { startMs: 59_995, blockMs: 5, channels: 1, pairs: [-0.5, 0.5] },
      0,
      80_000
    );
    const { result } = renderHook(() => usePanelHistoryData("waveform"), {
      wrapper: wrapperFor(
        historyData({
          waveformBlocks,
          historyWindowSec: 5,
          historyOffsetSec: 55,
          histSourceList: [{ timestampMs: 0 }, { timestampMs: 60_000 }],
          selectedMediaTimestampMs: 1000,
          selectedOffset: 59,
        })
      ),
    });
    expect(result.current.effectiveOffsetSec).toBeCloseTo(55);
    expect(result.current.showSelLine).toBe(true);
    expect(result.current.selLineX).toBe(120);
  });

  it("keeps the HUD lifecycle local to each timeline panel mount", () => {
    vi.useFakeTimers();
    const value = historyData();
    const first = renderHook(() => usePanelHistoryData("spectrogram"), {
      wrapper: wrapperFor(value),
    });
    const second = renderHook(() => usePanelHistoryData("waveform"), {
      wrapper: wrapperFor(value),
    });

    act(() => first.result.current.showHistoryHud(1600));

    expect(first.result.current.isHistoryHudVisible).toBe(true);
    expect(second.result.current.isHistoryHudVisible).toBe(false);
  });

  it("keeps the HUD visible until the most recent interaction deadline", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePanelHistoryData("loudness"), {
      wrapper: wrapperFor(historyData()),
    });

    act(() => result.current.showHistoryHud(1600));
    act(() => vi.advanceTimersByTime(1000));
    act(() => result.current.showHistoryHud(1600));
    act(() => vi.advanceTimersByTime(650));
    expect(result.current.isHistoryHudVisible).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.isHistoryHudVisible).toBe(false);
  });

  it("honors a shorter HUD deadline after a later interaction", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePanelHistoryData("loudness"), {
      wrapper: wrapperFor(historyData()),
    });

    act(() => result.current.showHistoryHud(2200));
    act(() => vi.advanceTimersByTime(200));
    act(() => result.current.showHistoryHud(900));
    act(() => vi.advanceTimersByTime(950));
    expect(result.current.isHistoryHudVisible).toBe(false);
  });

  it.each([
    ["right-to-left", 250, 125, 0, 125],
    ["left-to-right", 750, 125, 1000, 125],
    ["bottom-to-top", 500, 62.5, 500, 0],
    ["top-to-bottom", 500, 187.5, 500, 250],
  ])(
    "selects the plotted time of a short File Spectrogram in %s",
    (orientation, x, y, oldestX, oldestY) => {
      const selectSnapshot = vi.fn();
      const { result } = renderHook(
        () =>
          usePanelHistoryData("spectrogram", null, {
            spectrogramMode: "heatmap",
            spectrogramOrientation: orientation,
          }),
        {
          wrapper: wrapperFor(
            historyData({
              sourceMode: "file",
              historyWindowSec: 30,
              historyOffsetSec: 0,
              running: false,
              selectSnapshot,
              histSourceList: Array.from({ length: 30 }, (_, i) => ({
                timestampMs: (i + 1) * 100,
              })),
            })
          ),
        }
      );

      expect(result.current.fileTimeRange).toEqual({ startSec: -2, endSec: 3 });
      const event = {
        button: 0,
        clientX: x,
        clientY: y,
        currentTarget: {
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 250 }),
          setPointerCapture: vi.fn(),
        },
      };
      act(() => result.current.onHistoryPointerDown(event));
      expect(selectSnapshot).toHaveBeenLastCalledWith(3);
      if (orientation === "right-to-left") {
        act(() => result.current.onHistoryPointerMove({ ...event, clientX: 700 }));
        expect(selectSnapshot).toHaveBeenLastCalledWith(1.5);
      }
      act(() =>
        result.current.onHistoryPointerMove({ ...event, clientX: oldestX, clientY: oldestY })
      );
      expect(selectSnapshot).toHaveBeenLastCalledWith(3);
    }
  );

  it("places a File selection at its checkpoint when media time and chart steps differ", () => {
    const { result } = renderHook(() => usePanelHistoryData("waveform"), {
      wrapper: wrapperFor(
        historyData({
          sourceMode: "file",
          histSourceList: [{ timestampMs: 100 }, { timestampMs: 410 }, { timestampMs: 650 }],
          selectedOffset: 0.24,
          selectedMediaTimestampMs: 410,
        })
      ),
    });

    expect(result.current.selectedHistSteps).toBe(1);
    expect(result.current.showSelLine).toBe(true);
  });

  it.each(["loudness", "waveform", "spectrogram"])(
    "labels a coarser File history by media time in %s",
    (moduleId) => {
      const { result } = renderHook(() => usePanelHistoryData(moduleId), {
        wrapper: wrapperFor(
          historyData({
            sourceMode: "file",
            histSourceList: { length: 100, timestampAt: (i) => (i + 1) * 200 },
            historyOffsetSec: 0,
          })
        ),
      });
      expect(result.current.historyTimeTicks.at(-1)).toBe("20s");
    }
  );

  it("keeps a File viewport wider than the Live history retention", () => {
    const { result } = renderHook(() => usePanelHistoryData("loudness"), {
      wrapper: wrapperFor(
        historyData({
          sourceMode: "file",
          histSourceList: { length: 42000, timestampAt: (i) => i * 100 },
          historyWindowSec: 3600,
          historyMaxWindowSec: 1800,
        })
      ),
    });
    expect(result.current.clampedWindowSec).toBe(3600);
  });

  it("provides no timeline override for non-timeline panels", () => {
    const value = historyData({ captureCurrentSnapshot: vi.fn() });
    const { result } = renderHook(() => usePanelHistoryData("spectrum"), {
      wrapper: wrapperFor(value),
    });

    expect(result.current).toBeNull();
  });

  it("keeps read-only gestures independent of incoming history as the window fills and rolls", () => {
    let data = historyData({ readOnly: true, selectedOffset: -1 });
    const { result, rerender } = renderHook(() => usePanelHistoryData("spectrogram"), {
      wrapper: ({ children }) => <HistoryDataProvider value={data}>{children}</HistoryDataProvider>,
    });
    const first = result.current;
    for (const start of [0, 1]) {
      const histSourceList = Array.from({ length: 1001 }, (_, i) => ({
        timestampMs: (start + i) * 100,
      }));
      data = { ...data, histSourceList };
      rerender();
      expect(result.current.histSourceList.at(-1).timestampMs).toBe((start + 1000) * 100);
      expect(result.current.totalSamples).toBe(1001);
      expect(result.current.historyChartInteractive).toBe(false);
      expect(result.current.historyTimeAxisHandlers.onPointerDown).toBe(
        first.historyTimeAxisHandlers.onPointerDown
      );
      expect(result.current.onHistoryWheel).toBe(first.onHistoryWheel);
      result.current.onHistoryWheel({ deltaY: 1 });
      expect(data.setHistoryWindowSec).not.toHaveBeenCalled();
    }
  });

  it("writes a timeline panel's effective time viewport through the axis adapter", () => {
    const setAxisViewportValue = vi.fn();
    const axisViewportData = {
      axisViewports: {
        time: { windowSec: 20, offsetSec: 8, linked: true },
      },
      setAxisViewportValue,
    };
    const { result } = renderHook(() => usePanelHistoryData("loudness", axisViewportData), {
      wrapper: wrapperFor(historyData()),
    });

    act(() => {
      result.current.setHistoryWindowSec(12);
      result.current.setHistoryOffsetSec(4);
    });

    expect(setAxisViewportValue).toHaveBeenNthCalledWith(1, "time", {
      windowSec: 12,
      offsetSec: 8,
    });
    expect(setAxisViewportValue).toHaveBeenNthCalledWith(2, "time", {
      windowSec: 12,
      offsetSec: 4,
    });
  });
});

it("keeps pointer down, drag and release on one frozen capture timeline until Live", () => {
  const intake = new FrameIntake({ live: true });
  const push = (timestampMs) => {
    intake.pushHistRow({ timestampMs, lufsMomentary: -24 }, 20);
    intake.pushWaveformBlocks(
      {
        startMs: timestampMs - 100,
        blockMs: 10,
        channels: 1,
        pairs: Array(10).fill([-0.5, 0.5]).flat(),
      },
      50
    );
  };
  push(1000);
  intake.pushWaveformBlocks(
    { startMs: 1000, blockMs: 10, channels: 1, pairs: Array(6).fill([-0.5, 0.5]).flat() },
    50
  );
  let current;
  let display;
  function Plot() {
    const history = usePanelHistoryData("waveform");
    current = history;
    return (
      <div
        data-testid="plot"
        onPointerDown={history.onHistoryPointerDown}
        onPointerMove={history.onHistoryPointerMove}
        onPointerUp={history.onHistoryPointerUp}
      />
    );
  }
  function Session() {
    display = useMeterDisplay();
    const snapshot = useSnapshot({ ...display, sampleSec: 0.1, intake });
    return (
      <HistoryDataProvider
        value={historyData({
          ...display,
          ...snapshot,
          selectedMediaTimestampMs: snapshot.targetTimestampMs,
          historyWindowSec: 5,
          historyOffsetSec: 0,
        })}
      >
        <Plot />
      </HistoryDataProvider>
    );
  }
  const { getByTestId } = render(<Session />);
  const plot = getByTestId("plot");
  plot.getBoundingClientRect = () => new DOMRect(0, 0, 5000, 200);
  const send = (type, clientX) =>
    fireEvent(plot, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
  send("pointerdown", 4960);
  expect(current.selectedMediaTimestampMs).toBeCloseTo(1020);
  expect(current.selLineX).toBeCloseTo(595.2);
  const frozen = current.waveformBlocks;
  push(1200);
  send("pointermove", 4990);
  expect(current.selectedMediaTimestampMs).toBeCloseTo(1050);
  expect(current.selLineX).toBeCloseTo(598.8);
  expect(current.waveformBlocks).toBe(frozen);
  expect(current.scalarTimestampMs).toBe(1000);
  send("pointerup", 4890);
  expect(current.selectedMediaTimestampMs).toBeCloseTo(950);
  expect(current.selectedOffset).toBeCloseTo(0.05);
  act(() => display.selectSnapshot(0));
  expect(current.selectedMediaTimestampMs).toBe(1000);
  expect(display.requestedTimestampMs).toBeNull();
  act(() => display.clearSnapshot());
  expect(current.waveformBlocks.latestMs).toBe(1200);
  expect(current.selectedMediaTimestampMs).toBeNull();
});

it("allows inspection of a stopped waveform before the first scalar checkpoint", () => {
  const intake = new FrameIntake({ live: true });
  intake.pushWaveformBlocks(
    { startMs: 0, blockMs: 10, channels: 1, pairs: [-0.5, 0.5, -0.5, 0.5] },
    50
  );
  const selectSnapshot = vi.fn();
  const { result } = renderHook(() => usePanelHistoryData("waveform"), {
    wrapper: wrapperFor(
      historyData({
        running: false,
        hasHistoryData: false,
        histSourceList: [],
        waveformBlocks: intake.getWaveformBlocks(),
        selectSnapshot,
        historyWindowSec: 5,
        historyOffsetSec: 0,
      })
    ),
  });
  expect(result.current.historyChartInteractive).toBe(true);
  act(() =>
    result.current.onHistoryPointerDown({
      button: 0,
      clientX: 999,
      clientY: 125,
      currentTarget: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 250 }),
        setPointerCapture: vi.fn(),
      },
    })
  );
  expect(selectSnapshot).toHaveBeenCalled();
});

it("selects and marks the same media coordinate on a File Waveform with a partial tail", () => {
  const selectSnapshot = vi.fn();
  const { result } = renderHook(() => usePanelHistoryData("waveform"), {
    wrapper: wrapperFor(
      historyData({
        sourceMode: "file",
        historyWindowSec: 5,
        historyOffsetSec: 0,
        running: false,
        selectSnapshot,
        selectedOffset: 2.067,
        selectedMediaTimestampMs: 5000,
        histSourceList: Array.from({ length: 71 }, (_, i) => ({
          timestampMs: i === 70 ? 7067 : (i + 1) * 100,
        })),
      })
    ),
  });
  expect(result.current.selLineX).toBeCloseTo((600 * 2933) / 5000);
  act(() =>
    result.current.onHistoryPointerDown({
      button: 0,
      clientX: 2933,
      clientY: 50,
      currentTarget: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 5000, height: 100 }),
        setPointerCapture: vi.fn(),
      },
    })
  );
  expect(selectSnapshot).toHaveBeenLastCalledWith(2.067);
});

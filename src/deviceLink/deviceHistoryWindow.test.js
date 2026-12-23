import { deviceTimeTicks } from "./deviceAxisTicks.js";
import { displayFromHello } from "./deviceDisplay.js";
import { describe, expect, it } from "vitest";
import {
  deviceSelectionPositions,
  deviceHistoryWindow,
  fileDeviceTimeViewport,
  liveDeviceTimeViewport,
} from "./deviceHistoryWindow.js";

describe("positioned time ticks", () => {
  const display = displayFromHello({ positionedTimeTicks: true });
  const size = { width: 434, height: 420 };
  it.each(["loudness", "spectrogram", "waveform"])("uses the plot clock for %s", (moduleId) => {
    const controls = { orientation: "right-to-left", mode: "heatmap", windowSec: 30, offsetSec: 0 };
    const ticks = deviceTimeTicks(moduleId, controls, null, size, display, 12);
    expect(ticks.timeTicks).toEqual(["30s", "25s", "20s", "15s", "10s", "5s", "0s"]);
    expect(ticks.timePositions).toEqual([0, 10923, 21845, 32768, 43690, 54613, 65535]);
    expect(deviceTimeTicks(moduleId, controls, null, size, displayFromHello({}), 12)).toEqual({});
    const vertical = deviceTimeTicks(
      moduleId,
      { ...controls, orientation: "top-to-bottom", offsetSec: 60 },
      null,
      size,
      display,
      12
    );
    expect(vertical.timeTicks[0]).toBe("1m\n30s");
    expect(vertical.timePositions.at(-1)).toBe(65535);
  });
  it("uses the first and last Live timestamps without shortening waveform blocks", () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ timestampMs: 100 * i }));
    const requested = { windowSec: 30, offsetSec: 0 };
    for (const id of ["loudness", "spectrogram", "waveform"]) {
      const view = liveDeviceTimeViewport(
        id,
        {},
        requested,
        rows,
        { length: 300, firstMs: 0, latestMs: 30000 },
        60
      );
      expect(view.clock(0)).toBe(id === "waveform" ? 30 : 29.9);
      expect(view.clock(1)).toBe(0);
      const ticks = deviceTimeTicks(id, requested, view, size, display, 12);
      expect(ticks.timeTicks.includes("30s")).toBe(id === "waveform");
    }
  });

  it("keeps uneven file timestamps at their plotted row positions", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      timestampMs: i <= 24 ? (1000 * i) / 24 : 1000 + (i - 24) * 160,
    }));
    const view = fileDeviceTimeViewport("loudness", {}, { windowSec: 5 }, rows, null);
    const ticks = deviceTimeTicks("loudness", {}, view, size, display, 12);
    const at = ticks.timeTicks.indexOf("1s");
    expect(ticks.timePositions[at]).toBe(Math.round((24 * 65535) / 49));
  });

  it("positions the short file's last whole second before the end", () => {
    const short = Array.from({ length: 24 }, (_, i) => ({ timestampMs: 100 * i }));
    const view = fileDeviceTimeViewport("spectrogram", {}, { windowSec: 60 }, short, null);
    const ticks = deviceTimeTicks(
      "spectrogram",
      { orientation: "right-to-left", mode: "heatmap" },
      view,
      size,
      display,
      12
    );
    expect(ticks.timeTicks).toEqual(["0s", "1s", "2s"]);
    expect(ticks.timePositions).toEqual([0, 28493, 56987]);
  });
});

describe("deviceHistoryWindow", () => {
  it("takes the window and the scroll-back offset in whole history rows, with the desktop's labels", () => {
    const view = deviceHistoryWindow({}, { windowSec: 19.21, offsetSec: 15.6 });
    expect(view).toMatchObject({
      windowSec: 19.2,
      offsetSec: 15.6,
      visibleSamples: 192,
      offsetSamples: 156,
    });
    // Oldest first, counted back from the live end: 34.8 s ago to 15.6 s ago.
    expect(view.timeTicks).toEqual(["35s", "30s", "25s", "20s", "16s"]);
  });

  it("is the live end without a time viewport", () => {
    const view = deviceHistoryWindow({ historyWindowSec: 30 }, null);
    expect(view).toMatchObject({ windowSec: 30, offsetSec: 0, offsetSamples: 0 });
  });
});

describe("Live and frozen display timelines", () => {
  it.each(["loudness", "spectrogram", "waveform"])(
    "bounds %s ticks and rows together as the window fills",
    (moduleId) => {
      const view = (length) =>
        deviceHistoryWindow(
          {},
          liveDeviceTimeViewport(
            moduleId,
            {},
            { windowSec: 60, offsetSec: 20 },
            { length },
            null,
            3600
          )
        );
      expect(view(100)).toEqual(deviceHistoryWindow({}, { windowSec: 60, offsetSec: 0 }));
      expect(view(650).offsetSamples).toBe(50);
      expect(view(900).offsetSamples).toBe(200);
    }
  );
  it("uses PCM coverage for waveform and honors the Live retention limit", () => {
    expect(
      liveDeviceTimeViewport(
        "waveform",
        {},
        { windowSec: 90, offsetSec: 20 },
        { length: 100 },
        { length: 1, firstMs: 1000, latestMs: 66500 },
        60
      )
    ).toEqual({ windowSec: 60, offsetSec: 5.5, clock: expect.any(Function) });
  });
});

describe("File display timeline", () => {
  const history = Array.from({ length: 1201 }, (_, i) => ({ timestampMs: 90000 + 100 * i }));

  it.each(["loudness", "waveform", "spectrogram"])(
    "labels %s with absolute file position after zoom and pan",
    (module) => {
      const view = fileDeviceTimeViewport(
        module,
        {},
        { windowSec: 30, offsetSec: 20 },
        history,
        null
      );
      expect(deviceHistoryWindow({}, view)).toMatchObject({
        offsetSamples: 200,
        visibleSamples: 300,
        timeTicks: ["2m40s", "2m48s", "2m55s", "3m3s", "3m10s"],
      });
    }
  );

  it("fits a short file into the requested window and clamps pan", () => {
    const short = Array.from({ length: 24 }, (_, i) => ({ timestampMs: 100 * i }));
    const { fileWindow } = fileDeviceTimeViewport(
      "spectrogram",
      {},
      { windowSec: 60, offsetSec: 8 },
      short,
      null
    );
    expect(fileWindow).toMatchObject({
      windowSec: 5,
      offsetSec: 0,
      timeTicks: ["0s", "1s", "1s", "2s", "2s"],
      mediaRange: { startSec: 0, endSec: 2.3 },
    });
  });
});

it("projects two sub-row times and edge hints independently for each Config slot", () => {
  const history = Array.from({ length: 101 }, (_, i) => ({ timestampMs: i * 100 }));
  const panels = ["waveform", "loudness", "spectrogram"].map((moduleId, i) => ({
    id: i + 1,
    panelId: moduleId,
    moduleId,
  }));
  const times = new Map(
    panels.map(({ moduleId }) => [
      moduleId,
      { moduleId, time: { windowSec: 5, offsetSec: moduleId === "spectrogram" ? 5 : 0 } },
    ])
  );
  const selection = (targetTimestampMs, snapshotActive = true) =>
    deviceSelectionPositions(
      {
        snapshotActive,
        targetTimestampMs,
        selectedHistSteps: 20,
        histSourceList: history,
        waveformBlocks: { length: 100, firstMs: 0, latestMs: 10000 },
        sourceMode: "live",
      },
      panels,
      times,
      42
    );
  expect(selection(8000)).toEqual([
    [0, 42],
    [1, 600001],
    [2, 591838],
    [3, 1000002],
  ]);
  expect(selection(8010)[1]).toEqual([1, 602001]);
  expect(selection(1000)[1]).toEqual([1, 0]);
  expect(selection(8000, false)).toEqual([]);
});

it("retains sub-row File positions through a short final interval", () => {
  const history = Array.from({ length: 51 }, (_, i) => ({
    timestampMs: i === 50 ? 4950 : i * 100,
  }));
  const panels = ["waveform", "loudness", "spectrogram"].map((moduleId, i) => ({
    id: i + 1,
    panelId: moduleId,
    moduleId,
  }));
  const times = new Map(
    panels.map(({ moduleId }) => [
      moduleId,
      { moduleId, time: fileDeviceTimeViewport(moduleId, {}, { windowSec: 5.1 }, history, null) },
    ])
  );
  const selection = (targetTimestampMs) =>
    deviceSelectionPositions(
      {
        snapshotActive: true,
        targetTimestampMs,
        selectedHistSteps: 0,
        histSourceList: history,
        waveformBlocks: null,
        sourceMode: "file",
      },
      panels,
      times,
      9
    );
  expect(selection(4940)).toEqual([
    [0, 9],
    [1, 996001],
    [2, 996001],
    [3, 997981],
  ]);
  expect(selection(4950)).toEqual([
    [0, 9],
    [1, 1000001],
    [2, 1000001],
    [3, 1000001],
  ]);
});

it("places a 5 s marker on the same partial-tail grid as the desktop Waveform", () => {
  const history = Array.from({ length: 71 }, (_, i) => ({
    timestampMs: i === 70 ? 7067 : (i + 1) * 100,
  }));
  const time = fileDeviceTimeViewport("waveform", {}, { windowSec: 5 }, history, null);
  const positions = deviceSelectionPositions(
    {
      snapshotActive: true,
      targetTimestampMs: 5000,
      selectedHistSteps: 21,
      histSourceList: history,
      waveformBlocks: null,
      sourceMode: "file",
    },
    [{ id: 1, panelId: "waveform", moduleId: "waveform" }],
    new Map([["waveform", { moduleId: "waveform", time }]]),
    9
  );
  expect(positions).toEqual([
    [0, 9],
    [1, 586601],
  ]);
});

import { describe, expect, it } from "vitest";
import { deviceAxisTicks, deviceChartPlot, deviceTimeExtent } from "./deviceAxisTicks.js";
import {
  DEFAULT_DISPLAY,
  displayChannels,
  displayFromHello,
  displayWithAxes,
} from "./deviceDisplay.js";

describe("displayFromHello", () => {
  it("uses the extra chart inset only for Spectrum and horizontal Loudness", () => {
    const display = displayFromHello({
      insets: { chart: [28, 4, 8, 22], chartWithTopInset: [28, 8, 8, 22] },
      insetsBare: {
        chart: [8, 4, 8, 4],
        chartWithTopInset: [8, 8, 8, 4],
        meterVertical: [8, 8, 8, 4],
        meterHorizontal: [8, 4, 8, 4],
      },
    });
    const size = { width: 300, height: 200 };
    expect(deviceChartPlot(size, display, "spectrum")).toEqual({ width: 264, height: 170 });
    expect(deviceChartPlot(size, display, "waveform")).toEqual({ width: 264, height: 174 });
    expect(deviceChartPlot(size, display, "loudness", { orientation: "right-to-left" })).toEqual({
      width: 264,
      height: 170,
    });
    expect(deviceTimeExtent("loudness", { orientation: "bottom-to-top" }, size, display)).toBe(174);
    expect(deviceChartPlot(size, displayWithAxes(display, false), "spectrum")).toEqual({
      width: 284,
      height: 188,
    });
    expect(deviceChartPlot(size, DEFAULT_DISPLAY, "spectrum")).toEqual(
      deviceChartPlot(size, DEFAULT_DISPLAY)
    );
  });

  it("takes what the display reports", () => {
    const display = displayFromHello({
      maxPanels: 16,
      maxNodes: 64,
      maxChildren: 8,
      maxChannels: 12,
      body: [1000, 500],
      gap: 0,
      insets: { chart: [50, 40, 10, 30] },
      label: [9, 18],
      modulePanels: { waveform: 2 },
      moduleChannels: { waveform: 6 },
    });
    expect(display.limits).toEqual({
      maxPanels: 16,
      maxNodes: 64,
      maxChildren: 8,
      maxChannels: 12,
    });
    expect(display.body).toEqual({ width: 1000, height: 500 });
    expect(display.gap).toBe(0);
    expect(display.insets.chart).toEqual([50, 40, 10, 30]);
    expect(display.insets.meterVertical).toEqual(DEFAULT_DISPLAY.insets.meterVertical);
    expect(display.label).toEqual({ charWidth: 9, lineHeight: 18 });
    expect(display.modulePanels).toEqual({ waveform: 2 });
    expect(displayChannels(display, "waveform")).toBe(6);
    expect(displayChannels(display, "levelMeter")).toBe(12);
  });

  it("is the default for firmware that reports none of it, or reports it unusably", () => {
    expect(displayFromHello(undefined)).toEqual(DEFAULT_DISPLAY);
    expect(
      displayFromHello({
        maxPanels: null,
        body: [0, 416],
        gap: -1,
        insets: { chart: [1, 2, 3] },
        insetsBare: { chart: [8, 8, 8, 8] },
        label: "7x14",
        modulePanels: null,
        moduleChannels: null,
      })
    ).toEqual(DEFAULT_DISPLAY);
  });

  it("gives the labels' space to the plot while the Workbench hides axes and labels", () => {
    const bare = [8, 8, 8, 8];
    const display = displayFromHello({
      insets: { chart: [50, 40, 10, 30] },
      insetsBare: { chart: bare, meterVertical: bare, meterHorizontal: [4, 8, 8, 8] },
    });
    expect(displayWithAxes(display, true)).toBe(display);
    const hidden = displayWithAxes(display, false);
    expect(hidden.insets).toEqual({
      chart: bare,
      meterVertical: bare,
      meterHorizontal: [4, 8, 8, 8],
    });
    expect(deviceChartPlot({ width: 300, height: 200 }, hidden)).toEqual({
      width: 284,
      height: 184,
    });
    // A display that always draws them keeps its insets.
    expect(displayWithAxes(DEFAULT_DISPLAY, false)).toBe(DEFAULT_DISPLAY);
  });

  it("drives the axis lengths and how close labels may stand", () => {
    const size = { width: 400, height: 200 };
    /** @type {import("./deviceDisplay.js").DeviceDisplay} */
    const display = {
      ...DEFAULT_DISPLAY,
      insets: { ...DEFAULT_DISPLAY.insets, chart: [10, 20, 30, 40] },
      label: { charWidth: 7, lineHeight: 60 },
    };
    expect(deviceChartPlot(size, display)).toEqual({ width: 360, height: 140 });
    const controls = { orientation: "right-to-left" };
    expect(deviceTimeExtent("loudness", controls, size, display)).toBe(360);
    const published = { value: [0, -10, -20, -30, -40].map((v) => ({ v, lb: String(v) })) };
    const ticks = (of) =>
      deviceAxisTicks(
        "loudness",
        { ...controls, range: { min: -40, max: 0 } },
        size,
        null,
        [],
        published,
        of
      ).valueTicks.map(({ v }) => v);
    expect(ticks(DEFAULT_DISPLAY)).toEqual([0, -10, -20, -30, -40]);
    // Zero is always kept, and the ends.
    expect(ticks(display)).toEqual([0, -20, -40]);
  });
});

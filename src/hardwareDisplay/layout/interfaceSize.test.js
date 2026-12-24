import { describe, expect, it } from "vitest";
import { interfaceScale } from "../../preferences/interfaceScale.js";
import { buildDeviceConfig } from "../protocol/content.js";
import { displayFromHello, displayWithAxes } from "../protocol/capabilities.js";
import { deviceInterfaceSize, displayWithInterfaceSize } from "./interfaceSize.js";

const hello = {
  body: [1016, 540],
  label: [7, 15],
  insets: {
    chart: [28, 4, 8, 22],
    chartWithTopInset: [28, 8, 8, 22],
    meterVertical: [28, 8, 8, 20],
    meterHorizontal: [28, 4, 8, 18],
  },
  insetsBare: {
    chart: [8, 4, 8, 4],
    chartWithTopInset: [8, 8, 8, 4],
    meterVertical: [8, 8, 8, 4],
    meterHorizontal: [8, 4, 8, 4],
  },
};

describe("display Interface Size", () => {
  it.each([
    ["small", [11, 11, 12, 13, 12, 16, 24]],
    ["default", [12, 12, 13, 14, 13, 18, 24]],
    ["large", [14, 14, 15, 16, 15, 21, 28]],
    ["extra-large", [16, 16, 17, 18, 17, 24, 32]],
  ])("preserves the P4 Config tuple for %s", (size, expected) => {
    expect(deviceInterfaceSize(size)).toEqual(expected);
  });

  it.each([
    ["small", 28],
    ["default", 32],
    ["large", 36],
    ["extra-large", 40],
  ])("aligns linked display plots with the %s desktop scale", (size, left) => {
    const display = displayFromHello({ ...hello, interfaceSizing: true, chartStart: true });
    const scaled = displayWithInterfaceSize(display, String(size));
    for (const inset of Object.values(scaled.insets)) expect(inset[0]).toBe(left);
    expect(displayWithAxes(scaled, false).insets.chart[0]).toBe(8);
  });

  it.each(["small", "default", "large", "extra-large"])(
    "uses desktop font roles and control height for %s",
    (size) => {
      const display = displayFromHello({
        ...hello,
        interfaceSizing: true,
        chartStart: true,
        sharedTypography: true,
      });
      const { fontS: s, fontM: m, fontL: l, heightS: h, chartStart } = interfaceScale(size);
      expect(deviceInterfaceSize(size, display.sharedTypography)).toEqual([s, s, m, m, m, l, h]);
      const scaled = displayWithInterfaceSize(display, size);
      expect(scaled.body.height).toBe(540 - (h - 24));
      expect(scaled.insets.chart[0]).toBe(chartStart);
      expect(scaled.insets.meterVertical[3]).toBe(20 + s - 12);
    }
  );

  it("sends the negotiated chart start only for labelled plots", () => {
    const config = (chartStart, axes) => {
      const base = displayFromHello({ ...hello, interfaceSizing: true, chartStart });
      return buildDeviceConfig({
        revision: 1,
        resolveColor: () => 0,
        channelLabels: [],
        layout: { layout: null, panels: [] },
        getControls: () => ({}),
        interfaceSizes: deviceInterfaceSize("large"),
        display: displayWithAxes(displayWithInterfaceSize(base, "large"), axes),
        axes,
      });
    };
    expect(config(true, true).chartStart).toBe(36);
    expect(config(true, false)).not.toHaveProperty("chartStart");
    expect(config(false, true)).not.toHaveProperty("chartStart");
  });

  it("fits labels to the new board geometry and reserves space for the taller Header", () => {
    const display = displayFromHello({ ...hello, interfaceSizing: true });
    const large = displayWithInterfaceSize(display, "large");
    expect(large.body).toEqual({ width: 1016, height: 536 });
    expect(large.insets.chartWithTopInset).toEqual([31, 8, 8, 24]);
    expect(large.insets.meterHorizontal).toEqual([31, 4, 8, 20]);
    expect(displayWithAxes(large, false).insets.chart).toEqual([8, 4, 8, 4]);
  });

  it("preserves base geometry at Default and never changes a legacy peer's geometry", () => {
    const legacy = displayFromHello(hello);
    expect(displayWithInterfaceSize(legacy, "extra-large")).toBe(legacy);
    const display = displayFromHello({ ...hello, interfaceSizing: true });
    expect(displayWithInterfaceSize(display, "default")).toEqual(display);
  });
});

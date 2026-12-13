import { describe, expect, it } from "vitest";
import { displayFromHello, displayWithAxes } from "./deviceDisplay.js";
import { deviceInterfaceSize, displayWithInterfaceSize } from "./deviceInterface.js";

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
  ])("uses desktop text roles for %s", (size, expected) => {
    expect(deviceInterfaceSize(size)).toEqual(expected);
  });

  it("fits labels to the new board geometry and reserves space for the taller Header", () => {
    const display = displayFromHello({ ...hello, interfaceSizing: true });
    const large = displayWithInterfaceSize(display, deviceInterfaceSize("large"));
    expect(large.body).toEqual({ width: 1016, height: 536 });
    expect(large.label).toEqual({ charWidth: 8, lineHeight: 18 });
    expect(large.insets.chartWithTopInset).toEqual([31, 8, 8, 24]);
    expect(large.insets.meterHorizontal).toEqual([31, 4, 8, 20]);
    expect(displayWithAxes(large, false).insets.chart).toEqual([8, 4, 8, 4]);
  });

  it("preserves base geometry at Default and never changes a legacy peer's geometry", () => {
    const legacy = displayFromHello(hello);
    expect(displayWithInterfaceSize(legacy, deviceInterfaceSize("extra-large"))).toBe(legacy);
    const display = displayFromHello({ ...hello, interfaceSizing: true });
    expect(displayWithInterfaceSize(display, deviceInterfaceSize("default"))).toEqual(display);
  });
});

import { describe, expect, it } from "vitest";
import { UI_PREFERENCES } from "./data.js";
import {
  DEFAULT_INTERFACE_SIZE,
  INTERFACE_SIZE_OPTIONS,
  normalizeInterfaceSize,
  resolveInterfacePreferences,
} from "./interfaceSize.js";

describe("interface size profiles", () => {
  it("scales the floating editors with Interface Size", () => {
    // The editors' columns are sized in em, so their contents grow with the
    // Interface Size while a fixed panel width would not: the rule rows ran out
    // of room for the metric names at extra-large before this scaled too.
    const widths = ["small", "default", "large", "extra-large"].map(
      (size) => resolveInterfacePreferences(UI_PREFERENCES, size).scale.widthM
    );

    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    expect(new Set(widths).size).toBe(widths.length);
  });

  it("grows the control height with the text it has to hold", () => {
    // A fixed 24px control clipped 17px and 18px text at the larger sizes, which is why the
    // Settings select once carried its own "grow to fit" exception.
    const heights = ["small", "default", "large", "extra-large"].map(
      (size) => resolveInterfacePreferences(UI_PREFERENCES, size).scale.heightS
    );

    expect(heights).toEqual([24, 26, 28, 32]);
    for (const size of ["small", "default", "large", "extra-large"]) {
      const resolved = resolveInterfacePreferences(UI_PREFERENCES, size);
      const tallestText = resolved.scale.fontM;
      expect(resolved.scale.heightS).toBeGreaterThanOrEqual(Math.ceil(tallestText * 1.5));
    }
  });

  it("exposes four discrete user-facing options", () => {
    expect(DEFAULT_INTERFACE_SIZE).toBe("default");
    expect(INTERFACE_SIZE_OPTIONS).toEqual([
      { id: "small", label: "Small" },
      { id: "default", label: "Default" },
      { id: "large", label: "Large" },
      { id: "extra-large", label: "Extra Large" },
    ]);
  });

  it("normalizes unknown persisted values to Default", () => {
    expect(normalizeInterfaceSize("small")).toBe("small");
    expect(normalizeInterfaceSize("large")).toBe("large");
    expect(normalizeInterfaceSize("extra-large")).toBe("extra-large");
    expect(normalizeInterfaceSize("huge")).toBe("default");
    expect(normalizeInterfaceSize(null)).toBe("default");
  });

  it("keeps Small text at 12px while allowing room for fixed spacing in Settings", () => {
    const resolved = resolveInterfacePreferences(UI_PREFERENCES, "small");

    expect(resolved).toBe(UI_PREFERENCES);
    expect(resolved.scale.fontM).toBe(12);
    expect(resolved.scale.widthS).toBe(312);
  });

  it("defaults to one scale without mutating the baseline", () => {
    expect(resolveInterfacePreferences(UI_PREFERENCES, "invalid").scale).toEqual(
      resolveInterfacePreferences(UI_PREFERENCES, "default").scale
    );
    expect(UI_PREFERENCES.scale.widthS).toBe(312);
  });

  it("aligns titles with the chart start in each profile", () => {
    expect(
      INTERFACE_SIZE_OPTIONS.map(
        ({ id }) => resolveInterfacePreferences(UI_PREFERENCES, id).scale.chartStart
      )
    ).toEqual([28, 32, 36, 40]);
  });
});

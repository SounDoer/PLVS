/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import {
  applyLayoutToDocument,
  interfaceScale,
  resolveInterfacePreferences,
  UI_PREFERENCES,
} from "../uiPreferences.js";

const keys =
  "font-s font-m font-l height-s icon height-m height-l width-s width-m width-l toggle switch-width toggle-thumb slider-track height-cap".split(
    " "
  );
const expected = {
  small: [10, 12, 16, 24, 14, 28, 32, 288, 384, 480, 16, 28, 12, 8, 560],
  default: [11, 14, 18, 26, 14, 30, 34, 336, 448, 560, 18, 32, 14, 9, 600],
  large: [13, 15, 21, 28, 16, 32, 36, 360, 480, 600, 18, 32, 14, 9, 640],
  "extra-large": [15, 18, 24, 32, 18, 36, 40, 432, 576, 720, 22, 40, 18, 11, 720],
};

it("republishes the complete scale across size changes and fallback", () => {
  for (const size of [...Object.keys(expected), "small", undefined]) {
    const prefs = resolveInterfacePreferences(UI_PREFERENCES, size);
    expect(prefs.scale).toBe(interfaceScale(size));
    applyLayoutToDocument(prefs);
    expect(
      keys.map((key) => document.documentElement.style.getPropertyValue("--ui-" + key))
    ).toEqual(expected[size ?? "default"].map((n) => n + "px"));
  }
});

describe("icon sizing", () => {
  it("keeps standalone icons legible and inside a square target", () => {
    for (const profile of ["small", "default", "large", "extra-large"]) {
      const { icon, heightS, fontM } = interfaceScale(profile);
      expect(icon).toBeGreaterThanOrEqual(Math.max(14, fontM));
      expect(heightS - icon).toBeGreaterThanOrEqual(10);
    }
  });
});

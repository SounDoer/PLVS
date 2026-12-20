/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from "vitest";
import { UI_PREFERENCES } from "./data.js";
import { applyLayoutToDocument } from "./applyDocumentTheme.js";
import { resolveInterfacePreferences } from "./interfaceSize.js";
const CHART_AXIS_ROW_HEIGHT = "max(0.8rem, calc(var(--ui-font-s) * 1.15))";
const CHART_Y_AXIS_RAIL_WIDTH =
  "calc(max(20px, calc(var(--ui-font-s) * 1.65)) + 0.25rem - var(--ui-space-2))";
const DRAWER_WIDTH_VAR = "--ui-width-s";

describe("normal-mode typography variables", () => {
  afterEach(() => {
    document.documentElement.style.cssText = "";
  });
  it.each(["small", "default", "large", "extra-large"])(
    "publishes the complete %s scale",
    (size) => {
      const prefs = resolveInterfacePreferences(UI_PREFERENCES, size);
      applyLayoutToDocument(prefs);
      const style = document.documentElement.style;
      for (const [key, value] of Object.entries(prefs.scale)) {
        const name = key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        expect(style.getPropertyValue("--ui-" + name)).toBe(value + "px");
      }
      expect(
        Array.from(style).filter((name) => /^--ui-(fs-|icon-|control-h|row-h|shell-h)/.test(name))
      ).toEqual([]);
      expect(style.getPropertyValue("--default-transition-duration")).toBe("100ms");
    }
  );

  it("lets the chart axis row grow with readable axis text", () => {
    applyLayoutToDocument(UI_PREFERENCES);

    expect(document.documentElement.style.getPropertyValue("--ui-chart-x-axis-row-h")).toBe(
      CHART_AXIS_ROW_HEIGHT
    );
    expect(document.documentElement.style.getPropertyValue("--ui-chart-y-axis-rail-w")).toBe(
      CHART_Y_AXIS_RAIL_WIDTH
    );
  });

  it("applies the preferred settings drawer width", () => {
    applyLayoutToDocument(UI_PREFERENCES);

    expect(document.documentElement.style.getPropertyValue(DRAWER_WIDTH_VAR)).toBe("288px");
  });

  it("publishes shared chart widths in CSS pixels", () => {
    applyLayoutToDocument(UI_PREFERENCES);
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--ui-chart-trace-width")).toBe("1.5");
    expect(style.getPropertyValue("--ui-chart-envelope-width")).toBe("1");
    expect(style.getPropertyValue("--ui-chart-guide-width")).toBe("1");
  });
});

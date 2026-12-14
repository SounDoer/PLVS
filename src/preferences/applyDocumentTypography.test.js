/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from "vitest";
import { UI_PREFERENCES } from "./data.js";
import { applyLayoutToDocument } from "./applyDocumentTheme.js";
import {
  resolveInterfacePreferences,
  resolveInterfacePreferencesForSurface,
} from "./interfaceSize.js";

const TYPOGRAPHY_VARS = {
  "--ui-fs-caption": "10px",
  "--ui-fs-axis": "11px",
  "--ui-fs-status": "11px",
  "--ui-fs-control": "12px",
  "--ui-fs-metric-meta": "12px",
  "--ui-fs-panel-title": "12px",
  "--ui-fs-display": "13px",
  "--ui-fs-body": "14px",
  "--ui-fs-metric-value": "16px",
};

const ICON_VARS = {
  "--ui-icon-panel-action": "12px",
  "--ui-icon-management-action": "14px",
  "--ui-icon-shell-action": "14px",
  "--ui-icon-panel-module": "14px",
};

const CHART_AXIS_ROW_HEIGHT = "max(0.8rem, calc(var(--ui-fs-axis) * 1.15))";
const CHART_Y_AXIS_RAIL_WIDTH =
  "calc(max(20px, calc(var(--ui-fs-axis) * 1.65)) + 0.25rem - var(--ui-panel-pad-x))";
const DRAWER_WIDTH_VAR = "--ui-drawer-w";

describe("normal-mode typography variables", () => {
  afterEach(() => {
    for (const name of [
      ...Object.keys(TYPOGRAPHY_VARS),
      ...Object.keys(ICON_VARS),
      DRAWER_WIDTH_VAR,
      "--ui-chart-trace-width",
      "--ui-chart-envelope-width",
      "--ui-chart-guide-width",
    ]) {
      document.documentElement.style.removeProperty(name);
    }
  });

  it("applies every semantic role from UI preferences", () => {
    applyLayoutToDocument(UI_PREFERENCES);

    for (const [name, value] of Object.entries(TYPOGRAPHY_VARS)) {
      expect(document.documentElement.style.getPropertyValue(name)).toBe(value);
    }
  });

  it("applies only the independent semantic icon roles", () => {
    applyLayoutToDocument(UI_PREFERENCES);

    for (const [name, value] of Object.entries(ICON_VARS)) {
      expect(document.documentElement.style.getPropertyValue(name)).toBe(value);
    }
  });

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

    expect(document.documentElement.style.getPropertyValue(DRAWER_WIDTH_VAR)).toBe("320px");
  });

  it("publishes shared chart widths in CSS pixels", () => {
    applyLayoutToDocument(UI_PREFERENCES);
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--ui-chart-trace-width")).toBe("1.5");
    expect(style.getPropertyValue("--ui-chart-envelope-width")).toBe("1");
    expect(style.getPropertyValue("--ui-chart-guide-width")).toBe("1");
  });
});

it("publishes the shared editor height policy for ordinary floating frames", () => {
  applyLayoutToDocument(UI_PREFERENCES);
  expect(document.documentElement.style.getPropertyValue("--ui-editor-height-cap")).toBe(
    `${UI_PREFERENCES.layout.editor.maxHeightPx}px`
  );
  expect(document.documentElement.style.getPropertyValue("--ui-editor-max-h")).toBe(
    `min(var(--ui-editor-height-cap), ${UI_PREFERENCES.layout.editor.maxViewportFraction * 100}vh)`
  );
});

it("publishes the same text-surface widths in normal and compact Dock hosts", () => {
  const sizes = ["small", "default", "large", "extra-large"];
  const widths = { compact: [], dialog: [], wide: [], status: [] };
  for (const size of sizes) {
    const normal = resolveInterfacePreferences(UI_PREFERENCES, size);
    for (const surface of [null, "dock-editor", "dock-update", "dock-import", "dock-authoring"]) {
      applyLayoutToDocument(resolveInterfacePreferencesForSurface(UI_PREFERENCES, size, surface));
      for (const kind of Object.keys(widths)) {
        expect(document.documentElement.style.getPropertyValue(`--ui-surface-${kind}-w`)).toBe(
          `${normal.layout.surfaces[`${kind}WidthPx`]}px`
        );
      }
    }
    for (const kind of Object.keys(widths))
      widths[kind].push(normal.layout.surfaces[`${kind}WidthPx`]);
  }
  expect(widths.compact).toEqual([288, 320, 368, 416]);
  for (const values of Object.values(widths))
    expect(values.every((width, i) => i === 0 || width > values[i - 1])).toBe(true);
});

import { describe, it, expect } from "vitest";
import { UI_PREFERENCES } from "./data.js";

describe("chart layout", () => {
  it("uses one axis rail width source for chart Y axes", () => {
    expect(UI_PREFERENCES.layout.widthsPx).toEqual({ yAxisRailMin: 20 });
  });
});

describe("metric row tuning", () => {
  it("keeps only the row dimensions still used by StatsPanel", () => {
    expect(UI_PREFERENCES.modules.stats.metrics).toEqual({
      valueColumnCh: 5.5,
      rowMinHeightRem: 1.25,
    });
    expect(UI_PREFERENCES.modules.loudness).not.toHaveProperty("metrics");
    expect(UI_PREFERENCES.modules.stats.metrics).not.toHaveProperty("rowPaddingYRem");
    expect(UI_PREFERENCES.radii).not.toHaveProperty("metricRow");
  });
});

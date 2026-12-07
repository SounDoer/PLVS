import { describe, it, expect } from "vitest";
import { UI_PREFERENCES } from "./data.js";

const sizes = UI_PREFERENCES.typography.sizesPx;

describe("typography size scale", () => {
  it("defines the complete normal-mode semantic type scale", () => {
    expect(sizes).toEqual({
      caption: 10,
      axis: 11,
      status: 11,
      control: 12,
      metricMeta: 12,
      panelTitle: 12,
      display: 13,
      body: 14,
      metricValue: 16,
    });
  });
});

describe("spacing data", () => {
  it("legacy panel section gap fields are removed", () => {
    expect(UI_PREFERENCES.layout.splitters).not.toHaveProperty("sectionGapPx");
    expect(UI_PREFERENCES.layout.splitters).not.toHaveProperty("sectionGapRem");
  });

  it("pads panel content as far in as the panel header's icon and actions", () => {
    expect(UI_PREFERENCES.layout.articlePadding).toMatchObject({
      defaultXRem: 0.5,
      defaultYRem: 0.25,
    });
    expect(UI_PREFERENCES.layout.articlePadding).not.toHaveProperty("metricsRem");
  });

  it("uses compact footer padding", () => {
    expect(UI_PREFERENCES.layout.footer).toMatchObject({
      paddingXRem: 0.5,
      paddingYRem: 0.25,
    });
  });

  it("uses tighter metric list spacing", () => {
    expect(UI_PREFERENCES.layout.spacingRem.metricsListGap).toBe(0);
  });

  it("uses compact vertical chart insets", () => {
    expect(UI_PREFERENCES.layout.spacingRem).toMatchObject({
      chartInsetTop: 0.25,
      chartInsetBottom: 0,
    });
  });

  it("keeps one shared chart axis gap and no retired display padding aliases", () => {
    const spacing = UI_PREFERENCES.layout.spacingRem;

    expect(spacing).toHaveProperty("chartAxisGap");
    expect(spacing).not.toHaveProperty("axisGapX");
    expect(spacing).not.toHaveProperty("axisGapY");
    expect(spacing).not.toHaveProperty("peakDisplayTopInset");
    expect(spacing).not.toHaveProperty("peakDisplayBottomInset");
    expect(spacing).not.toHaveProperty("historyDisplayTopInset");
    expect(spacing).not.toHaveProperty("historyDisplayBottomInset");
    expect(spacing).not.toHaveProperty("spectrumDisplayTopInset");
    expect(spacing).not.toHaveProperty("spectrumDisplayBottomInset");
    expect(spacing).toHaveProperty("chartInsetTop");
    expect(spacing).toHaveProperty("chartInsetBottom");
    expect(spacing).not.toHaveProperty("historySvgPad");
    expect(spacing).not.toHaveProperty("spectrumSvgPad");
    expect(spacing).not.toHaveProperty("chartPad");
    expect(spacing).toHaveProperty("vectorOuterInset");
    expect(spacing).not.toHaveProperty("chartOuterInset");
  });

  it("uses one axis rail width source for chart Y axes", () => {
    expect(UI_PREFERENCES.layout.widthsPx).toEqual({ yAxisRailMin: 20 });
  });
});

describe("metric row tuning", () => {
  it("keeps only the row dimensions still used by StatsPanel", () => {
    expect(UI_PREFERENCES.modules.stats.metrics).toMatchObject({
      valueColumnCh: 5.5,
      unitColumnEm: 3.2,
      rowMinHeightRem: 1.25,
      rowPaddingXRem: 0.25,
      rowGapRem: 0.5,
    });
    expect(UI_PREFERENCES.modules.loudness).not.toHaveProperty("metrics");
    expect(UI_PREFERENCES.modules.stats.metrics).not.toHaveProperty("rowPaddingYRem");
    expect(UI_PREFERENCES.radii).not.toHaveProperty("metricRow");
  });
});

import { describe, it, expect } from "vitest";
import {
  ANNOTATION_TEXT,
  CAPTION_TEXT,
  FOOTER_DIVIDER,
  FOOTER_LABEL,
  FOOTER_VALUE,
  PANEL_HEADER_BAR,
  PANEL_HEADER_PIN_ICON,
  PANEL_HEADER_TAB_LIST,
  PANEL_HEADER_TITLE_GROUP,
  SHELL_HEADER_ACTIONS,
  SHELL_FOOTER,
  SHELL_FOOTER_OVERLAY,
  SHELL_HEADER,
  SHELL_HEADER_OVERLAY,
  W_LOUDNESS_Y_AXIS,
  W_PEAK_TICKS,
  W_SPECTRUM_Y_AXIS,
} from "./shellLayout";

describe("shellLayout token names", () => {
  it("CAPTION_TEXT uses the compact scale", () => {
    expect(CAPTION_TEXT).toContain("--ui-font-s");
    expect(CAPTION_TEXT).not.toContain("--ui-fs-axis-value");
    expect(CAPTION_TEXT).toContain("--ui-font-sans");
    expect(CAPTION_TEXT).toContain("proportional-nums");
    expect(CAPTION_TEXT).toContain("text-muted-foreground");
    expect(ANNOTATION_TEXT).toContain("--ui-text-annotation");
  });

  it("SHELL_FOOTER uses --ui-font-s", () => {
    expect(SHELL_FOOTER).toContain("--ui-font-s");
  });

  it("footer item helpers share the status typography token", () => {
    expect(FOOTER_LABEL).toContain("--ui-font-s");
    expect(FOOTER_VALUE).toContain("text-muted-foreground");
    for (const className of [FOOTER_LABEL, FOOTER_VALUE]) {
      expect(className).not.toContain("text-[10px]");
      expect(className).not.toContain("text-xs");
    }
    expect(FOOTER_DIVIDER).toContain("h-3");
    expect(FOOTER_DIVIDER).toContain("mx-2");
  });

  it("SHELL_HEADER takes the surface rung, not a hand-rolled radius", () => {
    expect(SHELL_HEADER).toContain("rounded-md");
    expect(SHELL_HEADER).not.toContain("--ui-radius-card");
    expect(SHELL_HEADER).not.toMatch(/rounded-\[/);
  });

  it("SHELL_FOOTER takes the surface rung, not a hand-rolled radius", () => {
    expect(SHELL_FOOTER).toContain("rounded-md");
    expect(SHELL_FOOTER).not.toContain("--ui-radius-card");
    expect(SHELL_FOOTER).not.toMatch(/rounded-\[/);
  });

  it("normal and auto-revealed headers omit outer borders", () => {
    for (const classes of [SHELL_HEADER, SHELL_HEADER_OVERLAY]) {
      expect(classes).not.toMatch(/(?:^|\s)border(?:\s|-)/);
    }
  });

  it("header actions have adjacent targets", () => {
    expect(SHELL_HEADER_ACTIONS).toContain("gap-0");
    expect(SHELL_HEADER_ACTIONS).not.toContain("gap-1");
  });

  it("normal and auto-revealed footers omit outer borders", () => {
    for (const classes of [SHELL_FOOTER, SHELL_FOOTER_OVERLAY]) {
      expect(classes).not.toMatch(/(?:^|\s)border(?:\s|-)/);
    }
  });

  it("shell structure uses the surface opacity", () => {
    for (const className of [SHELL_HEADER, SHELL_FOOTER]) {
      expect(className).toContain("--ui-surface-panel");
      expect(className).not.toContain("--ui-surface-highlight");
      expect(className).not.toMatch(/rgba\(/);
    }
  });

  it("uses one semantic elevation for auto-revealed shell overlays", () => {
    for (const className of [SHELL_HEADER_OVERLAY, SHELL_FOOTER_OVERLAY]) {
      expect(className).toContain("bg-popover");
      expect(className).toContain("shadow-raised");
      expect(className).not.toContain("--ui-overlay-shadow");
    }
  });

  it("panel title groups clip overflow before action buttons", () => {
    expect(PANEL_HEADER_BAR).toContain("@container");
    expect(PANEL_HEADER_TITLE_GROUP).toContain("min-w-0");
    expect(PANEL_HEADER_TITLE_GROUP).toContain("overflow-hidden");
    expect(PANEL_HEADER_TITLE_GROUP).toContain("@max-[80px]:hidden");
    expect(PANEL_HEADER_TITLE_GROUP).toContain("--ui-font-m");
    expect(PANEL_HEADER_TAB_LIST).toContain("@max-[80px]:hidden");
    expect(PANEL_HEADER_TAB_LIST).toContain("overflow-x-auto");
  });

  it("optically scales pin icons against the shared panel action size", () => {
    expect(PANEL_HEADER_PIN_ICON).toContain("--ui-icon");
    expect(PANEL_HEADER_PIN_ICON).toContain("*0.9");
  });

  it("panel axis rail helpers share one CSS variable", () => {
    for (const widthClass of [W_LOUDNESS_Y_AXIS, W_SPECTRUM_Y_AXIS, W_PEAK_TICKS]) {
      expect(widthClass).toContain("--ui-chart-y-axis-rail-w");
      expect(widthClass).not.toContain("--ui-w-loudness-y-axis");
      expect(widthClass).not.toContain("--ui-w-spectrum-y-axis");
      expect(widthClass).not.toContain("--ui-w-peak-ticks");
    }
  });
});

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { BUILTIN_THEMES_V2 } from "../../theme/builtinThemesV2.js";
import { compileTheme } from "../../theme/compileTheme.js";
import { badgeVariants } from "./badge.jsx";
import { buttonVariants } from "./button.jsx";

/** Every app source except tests, keyed by path. */
function appSources() {
  const sources = import.meta.glob("../../**/*.{js,jsx}", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  return Object.fromEntries(Object.entries(sources).filter(([path]) => !path.includes(".test.")));
}

describe("theme color contract", () => {
  it("uses the destructive foreground token for destructive buttons", () => {
    const classes = buttonVariants({ variant: "destructive" });

    expect(classes).toContain("text-destructive-foreground");
    expect(classes).not.toMatch(/(?:^|\s)text-white(?:\s|$)/);
  });

  it("suppresses focus outlines globally rather than per component", () => {
    // The browser draws its own unless something says otherwise, so this one rule
    // carries the whole decision.
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const base = css.match(/@layer base \{[\s\S]*?\n\}/)?.[0] ?? "";

    expect(base).toMatch(/:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
  });

  it("paints the focus ring only during keyboard navigation", () => {
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const rule =
      css.match(
        /html\[data-keyboard-nav="true"\] :not\(\[data-slot="dialog-content"\]\):focus-visible \{[\s\S]*?\n\}/
      )?.[0] ?? "";

    expect(rule).toContain("outline: 2px solid var(--ring)");
    // Nothing else may raise an outline: one selector, gated on the navigation attribute.
    expect(css.match(/:focus-visible\s*\{[^}]*outline:(?!\s*none)/g)).toHaveLength(1);
  });

  it("mirrors a button's hover treatment on focus only during keyboard navigation", () => {
    // A button that only got focus back from a closed popover must not look hovered.
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const focusedButtonSelectors = css.match(/^.*button:not\(:disabled\).*:focus-visible.*$/gm);

    expect(focusedButtonSelectors).toHaveLength(2);
    for (const selector of focusedButtonSelectors) {
      expect(selector.startsWith('html[data-keyboard-nav="true"] ')).toBe(true);
    }
  });

  it("leaves no per-component focus ring to fight the global rule", () => {
    const offenders = Object.entries(appSources())
      .filter(([, source]) => /focus(?:-visible)?:(?:ring|outline|border-ring)/.test(source))
      .map(([path]) => path);

    expect(offenders).toEqual([]);
  });

  it.each(Object.values(BUILTIN_THEMES_V2))(
    "uses Tertiary Text for 3D spectrogram ticks in $id",
    (theme) => {
      const { css, canvas } = compileTheme(theme);
      expect(canvas["spectrogram.axisLabel"]).toBe(css["--muted-foreground"]);
    }
  );

  it("routes technical annotations through the public Secondary Text role", () => {
    const registry = readFileSync(
      new URL("../../theme/themeRoleRegistry.js", import.meta.url),
      "utf8"
    );
    const consumers = [
      "../panels/ChartHoverHud.jsx",
      "../panels/SpectrumPeakOverlay.jsx",
      "../panels/ChannelLabel.jsx",
      "../panels/LevelMeterPanel.jsx",
      "../../lib/shellLayout.js",
    ];

    expect(registry).toContain('css: ["--ui-text-annotation"]');
    for (const path of consumers) {
      expect(readFileSync(new URL(path, import.meta.url), "utf8"), path).toContain(
        "--ui-text-annotation"
      );
    }
    for (const panel of ["LoudnessHistoryChart", "SpectrogramPanel", "StereoMapPanel"]) {
      expect(readFileSync(new URL(`../panels/${panel}.jsx`, import.meta.url), "utf8")).toContain(
        "<ChartHoverHud>"
      );
    }
  });

  it("never spends the accent surface on hover", () => {
    // `--accent` marks what is currently active. Hover is where the pointer is,
    // which is not the same claim and must not borrow the same color.
    const offenders = Object.entries(appSources())
      .filter(([, source]) => /(?:hover|focus):bg-accent/.test(source))
      .map(([path]) => path);

    expect(offenders).toEqual([]);
  });

  it("keeps one neutral hover for every transparent-base control", () => {
    // Filled and transparent-base controls use centrally derived opaque colours.
    const offenders = Object.entries(appSources())
      .filter(([path]) => !/(?:^|\/)(?:badge|button)\.jsx$/.test(path))
      .filter(([, source]) =>
        /hover:bg-secondary|(?:hover|focus|focus-within|focus-visible):bg-muted/.test(source)
      )
      .map(([path]) => path);

    expect(offenders).toEqual([]);
  });

  it("uses the Select primitive's highlighted state for option feedback", () => {
    const select = readFileSync(new URL("./select.jsx", import.meta.url), "utf8");

    expect(select).toContain("hover:bg-ui-hover");
    expect(select).toContain("data-[highlighted]:bg-ui-hover");
    expect(select).toContain("focus:bg-ui-hover");
    // The option row, the two scroll buttons, and the three trigger variants.
    expect(select.match(/hover:bg-ui-hover/g)).toHaveLength(6);
  });

  it("derives neutral hover from the nearest opaque surface, including portaled menus", () => {
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const rules = css.split("}");
    for (const [selector, base] of [
      [".bg-card", "card"],
      ["--ui-surface-panel", "card"],
      [".bg-popover", "popover"],
      ["--ui-surface-dock", "popover"],
      [".bg-muted", "muted"],
      [".bg-background", "background"],
    ]) {
      const rule = rules.find(
        (rule) => rule.split("{")[0].includes(selector) && rule.includes("--ui-neutral-hover:")
      );
      expect(rule, selector).toContain(
        "--ui-neutral-hover: color-mix(in srgb, var(--" + base + ") 90%, var(--foreground))"
      );
    }
    expect(css).toMatch(/\.bg-secondary\s*\{\s*--ui-neutral-hover: var\(--ui-secondary-hover\)/);
  });

  it("keeps transparent field borders hidden on pointer hover", () => {
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const hoverRule =
      css.match(
        /:is\(\.plvs-input, \[data-control-field\]\):not\(:disabled\):not\(\[readonly\]\):hover \{[\s\S]*?\n\}/
      )?.[0] ?? "";
    const offenders = Object.entries(appSources())
      .filter(([, source]) => /border-transparent[^"'\n]*hover:border-border/.test(source))
      .map(([path]) => path);

    expect(hoverRule).toContain("background-color: var(--ui-neutral-hover)");
    expect(hoverRule).not.toContain("border-color");
    expect(offenders).toEqual([]);
  });

  it("does not attenuate ordinary Border, Input, or semantic text roles a second time", () => {
    const offenders = Object.entries(appSources())
      .filter(([, source]) =>
        /(?:border-(?:border|input)|text-(?:foreground|muted-foreground|popover-foreground))\/[0-9]+/.test(
          source
        )
      )
      .map(([path]) => path);

    expect(offenders).toEqual([]);
  });

  it("uses only semantic product elevations", () => {
    const offenders = Object.entries(appSources())
      .filter(([, source]) => /shadow-(?:xs|sm|md|lg|xl|2xl)(?:\s|"|')/.test(source))
      .map(([path]) => path);

    expect(offenders).toEqual([]);
  });

  it("paints grid lines at the colour the theme resolved for them", () => {
    // Optional panel grids resolve one colour from the theme and use it directly;
    // renderers must not add module-specific opacity or borrow another panel's token.
    const offenders = Object.entries(appSources())
      .filter(([, source]) => /--ui-spectrum-grid-opacity|stroke="var\(--border\)"/.test(source))
      .map(([path]) => path);

    expect(offenders).toEqual([]);

    const loudness = readFileSync(
      new URL("../panels/LoudnessHistoryChart.jsx", import.meta.url),
      "utf8"
    );
    const spectrum = readFileSync(new URL("../panels/SpectrumPanel.jsx", import.meta.url), "utf8");
    const stereoMap = readFileSync(new URL("../panels/StereoMapPlot.jsx", import.meta.url), "utf8");
    expect(loudness).toContain("var(--ui-loudness-grid)");
    expect(spectrum).toContain("var(--ui-spectrum-grid)");
    expect(stereoMap).toContain("resolveColors(themeColors, paletteKey)");
    expect(
      readFileSync(new URL("../../lib/stereoMapColors.js", import.meta.url), "utf8")
    ).toContain("themeColors.grid");
  });

  it("keeps timeline Selection ownership local to each module", () => {
    const spectrogram = readFileSync(
      new URL("../panels/SpectrogramPanel.jsx", import.meta.url),
      "utf8"
    );
    const waveform = readFileSync(new URL("../panels/WaveformPanel.jsx", import.meta.url), "utf8");

    expect(spectrogram).toContain("spectrogramTheme.selection");
    expect(waveform).toContain("themeColors.selection");
    expect(spectrogram).not.toContain('stroke="var(--ui-loudness-selection)"');
    expect(waveform).not.toContain('stroke="var(--ui-loudness-selection)"');
  });

  it("uses the shared chart trace width for Stereo Map", () => {
    const stereoMap = readFileSync(new URL("../panels/StereoMapPlot.jsx", import.meta.url), "utf8");

    expect(stereoMap).toContain("chartTraceWidth(canvas)");
    expect(stereoMap).not.toContain("--ui-spectrum-stroke-width");
    expect(stereoMap).not.toContain("--ui-stereo-map-fill-opacity");
  });

  it("uses fixed classic Waveform fill in the shared renderer", () => {
    const waveform = readFileSync(new URL("../panels/WaveformPanel.jsx", import.meta.url), "utf8");
    const dockWaveform = readFileSync(
      new URL("../../dock/modules/DockWaveform.jsx", import.meta.url),
      "utf8"
    );
    const layoutPublisher = readFileSync(
      new URL("../../preferences/applyDocumentTheme.js", import.meta.url),
      "utf8"
    );

    expect(waveform).toContain("CHART_FILL_OPACITY");
    expect(dockWaveform).toContain("component={WaveformPanel}");
    expect(waveform).not.toContain("--ui-waveform-fill-opacity");
    expect(dockWaveform).not.toContain("--ui-waveform-fill-opacity");
    expect(layoutPublisher).not.toContain("--ui-waveform-fill-opacity");
  });

  it("does not route runtime consumers through the retired shared signal bindings", () => {
    const offenders = Object.entries(appSources())
      .filter(
        ([path]) =>
          !path.includes("/theme/legacy/") &&
          !path.endsWith("/theme/legacyBuiltinThemes.js") &&
          !path.endsWith("/theme/buildThemeTokens.js") &&
          !path.includes("/theme/fixtures/")
      )
      .filter(([, source]) => /--ui-signal-(?:good|warn|bad)/.test(source))
      .map(([path]) => path);

    expect(offenders).toEqual([]);
  });

  it("publishes semantic Raised and Modal shadows in a colour the theme owns", () => {
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const theme = css.match(/@theme[^{]*\{[\s\S]*?\n\}/)?.[0] ?? "";

    expect(theme).toMatch(/--shadow-raised:[^;]*var\(--ui-shadow-color\)/);
    expect(theme).not.toContain("--shadow-modal:");
  });

  it("uses the destructive foreground token for destructive badges", () => {
    const classes = badgeVariants({ variant: "destructive" });

    expect(classes).toContain("text-destructive-foreground");
    expect(classes).not.toMatch(/(?:^|\s)text-white(?:\s|$)/);
  });
});

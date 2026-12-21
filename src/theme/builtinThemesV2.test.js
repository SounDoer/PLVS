import { describe, expect, it } from "vitest";

import { BUILTIN_THEMES_V2, getBuiltinThemeV2 } from "./builtinThemesV2.js";
import { themeContrastRatio } from "./themeVisualAnalysis.js";
import { mixOpaqueColors } from "./colorMix.js";
import { compileTheme } from "./compileTheme.js";
import { applyPalettePreset } from "./palettePresets.js";
import { isCurrentThemeDocument } from "./themeSchema.js";

describe("Theme V2 builtins", () => {
  it.each(Object.keys(BUILTIN_THEMES_V2))("normalizes and compiles %s", (id) => {
    expect(isCurrentThemeDocument(BUILTIN_THEMES_V2[id])).toBe(true);
    expect(() => compileTheme(BUILTIN_THEMES_V2[id])).not.toThrow();
  });

  it.each(Object.values(BUILTIN_THEMES_V2))(
    "keeps ordinary text legible on $id surfaces",
    (theme) => {
      const { css } = compileTheme(theme);
      const hover = mixOpaqueColors(css["--card"], css["--foreground"], 0.1);
      for (const surface of [
        "--background",
        "--card",
        "--popover",
        "--secondary",
        "--muted",
        "hover",
      ]) {
        const bg = surface === "hover" ? hover : css[surface];
        let previous = Infinity;
        for (const token of ["--foreground", "--ui-text-annotation", "--muted-foreground"]) {
          const ratio = themeContrastRatio(css[token], bg);
          const lightTertiary =
            theme.id === "plvs-light" && token === "--muted-foreground" && surface !== "--card";
          expect(ratio, token + " on " + surface).toBeGreaterThanOrEqual(
            lightTertiary ? 3.68 : 4.5
          );
          expect(ratio).toBeLessThan(previous);
          previous = ratio;
        }
      }
    }
  );

  it("preserves explicit text overrides under their original keys", () => {
    const theme = structuredClone(BUILTIN_THEMES_V2["plvs-light"]);
    theme.overrides = {
      "interface.text.annotation": { kind: "color", value: "#135790" },
      "interface.text.secondary": { kind: "color", value: "#246801" },
    };
    const { css } = compileTheme(theme);
    expect(css["--ui-text-annotation"]).toBe("#135790");
    expect(css["--muted-foreground"]).toBe("#246801");
  });

  // Explicitly update these snapshots only after reviewing a default-theme design change.
  // Frozen V1 output remains covered independently in legacy/resolveV1Theme.test.js.
  it.each(Object.keys(BUILTIN_THEMES_V2))("matches the reviewed current design for %s", (id) => {
    const { css, canvas, native } = compileTheme(BUILTIN_THEMES_V2[id]);
    expect({ css, canvas, native }).toMatchSnapshot();
  });

  it.each(Object.keys(BUILTIN_THEMES_V2))("authors %s without a single override", (id) => {
    expect(BUILTIN_THEMES_V2[id].overrides).toEqual({});
  });

  it.each([
    ["plvs-dark", "status-plvs", "frequency-plvs", "interface-plvs"],
    ["plvs-light", "status-plvs", "frequency-plvs", "interface-plvs"],
  ])(
    "builds %s from its named simple palette presets",
    (id, statusId, frequencyId, interfaceId) => {
      expect(BUILTIN_THEMES_V2[id].palettes.status).toEqual(applyPalettePreset("status", statusId));
      expect(BUILTIN_THEMES_V2[id].palettes.frequency).toEqual(
        applyPalettePreset("frequency", frequencyId)
      );
      expect(BUILTIN_THEMES_V2[id].palettes.interface).toEqual(
        applyPalettePreset("interface", interfaceId)
      );
    }
  );

  it("is deeply immutable and falls back to Dark", () => {
    expect(Object.isFrozen(BUILTIN_THEMES_V2["plvs-dark"].core)).toBe(true);
    expect(getBuiltinThemeV2("missing")).toBe(BUILTIN_THEMES_V2["plvs-dark"]);
  });
});

import { describe, expect, it } from "vitest";

import { compileTheme, ThemeCompilerError } from "./compileTheme.js";
import { hexToOklch } from "./colorTransform.js";
import { applyPalettePreset } from "./palettePresets.js";
import { THEME_ROLE_REGISTRY } from "./themeRoleRegistry.js";

function authoringTheme(overrides = {}) {
  return {
    formatVersion: 2,
    semanticsVersion: 6,
    id: "test-theme",
    name: "Test Theme",
    colorScheme: "dark",
    core: {
      workspace: "#070707",
      surface: "#151515",
      text: "#f2f2f2",
      interfaceAccent: "#fb923c",
      primaryData: "#fb923c",
      secondaryData: "#38bdf8",
    },
    palettes: {
      status: applyPalettePreset("status", "status-plvs"),
      intensity: applyPalettePreset("intensity", "intensity-inferno"),
      frequency: applyPalettePreset("frequency", "frequency-plvs"),
      interface: {
        presetId: null,
        success: "#34d399",
        warning: "#fbbf24",
        danger: "#f94144",
      },
    },
    overrides: {},
    ...overrides,
  };
}

describe("compileTheme", () => {
  it("propagates Primary Text to ordinary surfaces while preserving explicit solid-action overrides", () => {
    const resolved = compileTheme(
      authoringTheme({
        overrides: {
          "interface.text.primary": { kind: "color", value: "#123456" },
          "interface.content.onAccent": { kind: "color", value: "#abcdef" },
        },
      })
    );
    for (const binding of [
      "--foreground",
      "--card-foreground",
      "--popover-foreground",
      "--secondary-foreground",
    ]) {
      expect(resolved.css[binding], binding).toBe("#123456");
    }
    expect(resolved.css["--primary-foreground"]).toBe("#abcdef");
    expect(resolved.css["--destructive-foreground"]).toBe("#123456");
  });
  it("resolves every registered role and publication binding", () => {
    const resolved = compileTheme(authoringTheme());

    expect(Object.keys(resolved.roles)).toHaveLength(THEME_ROLE_REGISTRY.length);
    for (const entry of THEME_ROLE_REGISTRY) {
      expect(resolved.roles[entry.id], entry.id).toBeDefined();
      for (const binding of entry.bindings.css ?? []) expect(resolved.css[binding]).toBeDefined();
      for (const binding of entry.bindings.canvas ?? []) {
        expect(resolved.canvas[binding]).toBeDefined();
      }
    }
    expect(resolved.native).toEqual({ colorScheme: "dark" });
  });

  it("is deterministic and returns no shared mutable palette data", () => {
    const input = authoringTheme();
    const first = compileTheme(input, { revision: 7 });
    const second = compileTheme(input, { revision: 7 });

    expect(first).toEqual(second);
    first.roles["palette.intensity.stops"][0].color = "#ffffff";
    expect(second.roles["palette.intensity.stops"][0].color).toBe("#000004");
    expect(input.palettes.intensity.stops[0].color).toBe("#000004");
  });

  it("keeps Interface Accent independent from Primary Data", () => {
    const theme = authoringTheme();
    theme.core.interfaceAccent = "#ff0000";
    theme.core.primaryData = "#00ff00";
    const resolved = compileTheme(theme);

    expect(resolved.css["--primary"]).toBe("#ff0000");
    expect(resolved.css["--ui-spectrum-primary"]).toBe("#00ff00");
  });

  it("publishes the Loudness grid instead of leaving an unresolved CSS variable", () => {
    const resolved = compileTheme(authoringTheme());

    expect(resolved.css["--ui-loudness-grid"]).toBe(resolved.roles["loudness.grid"]);
    expect(resolved.css["--ui-loudness-grid"]).toBe("#272727");
  });

  it.each(["dark", "light"])(
    "derives an opaque %s Grid independently from Border",
    (colorScheme) => {
      const resolved = compileTheme(
        authoringTheme({
          colorScheme,
          overrides: {
            "interface.surface.panel": { kind: "color", value: "#000000" },
            "interface.border.default": { kind: "color", value: "#ffffff" },
          },
        })
      );

      const expected = "#131313";
      for (const role of [
        "data.grid",
        "loudness.grid",
        "spectrum.grid",
        "spectrogram.grid",
        "stereoMap.grid",
        "vectorscope.guides",
      ]) {
        expect(resolved.roles[role]).toBe(expected);
      }
    }
  );

  it("maps Status directly without deriving it from either accent", () => {
    const theme = authoringTheme();
    theme.core.interfaceAccent = "#000000";
    theme.core.primaryData = "#ffffff";
    theme.palettes.status = {
      presetId: null,
      safe: "#112233",
      warning: "#445566",
      critical: "#778899",
    };
    const resolved = compileTheme(theme);

    expect(resolved.css["--ui-level-safe"]).toBe("#112233");
    expect(resolved.css["--ui-stats-warning-value"]).toBe("#445566");
    expect(resolved.css["--ui-vectorscope-correlation-critical"]).toBe("#778899");
  });

  it("applies explicit colors and compatible references after automatic recipes", () => {
    const theme = authoringTheme({
      overrides: {
        "waveform.centroid": { kind: "color", value: "#123456" },
        "spectrum.primary": { kind: "reference", source: "core.secondaryData" },
      },
    });
    const resolved = compileTheme(theme);

    expect(resolved.css["--ui-waveform-centroid"]).toBe("#123456");
    expect(resolved.css["--ui-spectrum-primary"]).toBe("#38bdf8");
  });

  it("rejects unknown and incompatible Advanced overrides", () => {
    expect(() =>
      compileTheme(
        authoringTheme({ overrides: { "missing.role": { kind: "color", value: "#123456" } } })
      )
    ).toThrow("Unknown override role");

    expect(() =>
      compileTheme(
        authoringTheme({
          overrides: {
            "spectrum.primary": { kind: "reference", source: "palette.status.safe" },
          },
        })
      )
    ).toThrow("is not compatible");
  });

  it("reports compiler failures with stable codes and paths", () => {
    let error;
    try {
      compileTheme(
        authoringTheme({ overrides: { "missing.role": { kind: "color", value: "#123456" } } })
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ThemeCompilerError);
    expect(error.issues).toEqual([
      expect.objectContaining({ code: "unknownRole", path: "$.overrides.missing.role" }),
    ]);
  });

  it("shares an opaque Border between ordinary and input controls", () => {
    const resolved = compileTheme(authoringTheme());

    expect(resolved.roles["interface.border.default"]).toBe("#383838");
    expect(resolved.css["--border"]).toBe("#383838");
    expect(resolved.css["--input"]).toBe(resolved.css["--border"]);
  });

  it("publishes the exact authored Border colour without changing Grid", () => {
    const resolved = compileTheme(
      authoringTheme({
        overrides: {
          "interface.border.default": { kind: "color", value: "#112233" },
        },
      })
    );

    expect(resolved.css["--border"]).toBe("#112233");
    expect(resolved.css["--input"]).toBe("#112233");
    expect(resolved.roles["data.grid"]).toBe(compileTheme(authoringTheme()).roles["data.grid"]);
  });

  it("retains compiler-owned Shadow opacity when its colour is customized", () => {
    const resolved = compileTheme(
      authoringTheme({
        overrides: {
          "interface.shadow": { kind: "color", value: "#112233" },
        },
      })
    );
    expect(resolved.roles["interface.shadow"]).toEqual({ color: "#112233", opacity: 0.5 });
  });

  it("refuses a recipe result that does not match its registered value kind", () => {
    const registry = THEME_ROLE_REGISTRY.map((entry) =>
      entry.id === "interface.surface.panel" ? { ...entry, valueKind: "colorEffect" } : entry
    );

    expect(() => compileTheme(authoringTheme(), { registry })).toThrow(
      "Recipe surface-panel outputs solidColor, not colorEffect, for interface.surface.panel."
    );
  });

  it("rejects explicit effect opacity for compiler-owned effects", () => {
    const theme = authoringTheme({
      overrides: {
        "interface.border.default": { kind: "effect", color: "#112233", opacity: 0.25 },
      },
    });
    expect(() => compileTheme(theme)).toThrow("Override mode effect is not allowed");
  });

  it("shares Interface seeds with feedback while activity follows measurement-state data", () => {
    const theme = authoringTheme();
    theme.palettes.interface = {
      presetId: null,
      success: "#147a54",
      warning: "#fbbf24",
      danger: "#b83238",
    };
    const { roles } = compileTheme(theme);

    expect(roles["interface.success"]).toBe("#147a54");
    expect(roles["interface.danger"]).toBe("#b83238");
    for (const key of ["success", "warning", "danger"]) {
      expect(roles[`interface.feedback.${key}`]).toBe(roles[`interface.${key}`]);
    }
    expect(roles["activity.live"]).toBe(roles["palette.status.critical"]);
    expect(roles["activity.snapshot"]).toBe(roles["data.history.primary"]);

    const light = compileTheme({
      ...theme,
      colorScheme: "light",
      core: { ...theme.core, workspace: "#e9e5e2", surface: "#fdf9f6", text: "#140e0a" },
    }).roles;
    for (const key of ["success", "warning", "danger"]) {
      expect(light[`interface.feedback.${key}`]).toBe(light[`interface.${key}`]);
    }
  });

  it("maps Loudness traces onto the primary and secondary data families", () => {
    const { roles } = compileTheme(authoringTheme());

    expect(roles["loudness.momentary"]).toBe(roles["data.primary"]);
    expect(roles["loudness.shortTerm"]).toBe(roles["data.secondary"]);
    expect(roles["loudness.momentarySnapshot"]).toBe(roles["data.history.primary"]);
    expect(roles["loudness.shortTermSnapshot"]).toBe(roles["data.history.secondary"]);
  });

  it("keeps monochrome ink unchanged and tones palettes without turning their hues", () => {
    const theme = authoringTheme({
      core: {
        ...authoringTheme().core,
        workspace: "#000000",
        surface: "#050505",
        primaryData: "#ffffff",
        secondaryData: "#777777",
      },
    });
    const { roles } = compileTheme(theme);

    expect(roles["data.history.primary"]).not.toBe(roles["data.primary"]);
    expect(roles["data.history.primary"]).toMatch(/^#([0-9a-f]{2})\1\1$/i);
    expect(roles["spectrogram.inkHistory"]).toBe(roles["spectrogram.ink"]);
    expect(roles["spectrogram.surfaceInkHistory"]).toBe(roles["spectrogram.surfaceInk"]);
    expect(roles["history.intensity"].map((stop) => stop.position)).toEqual(
      roles["palette.intensity.stops"].map((stop) => stop.position)
    );
    expect(roles["history.intensity"].map((stop) => stop.color)).not.toEqual(
      roles["palette.intensity.stops"].map((stop) => stop.color)
    );
    for (const family of ["status", "frequency"]) {
      for (const key of family === "status"
        ? ["safe", "warning", "critical"]
        : ["low", "mid", "high"]) {
        const live = hexToOklch(roles[`palette.${family}.${key}`]);
        const history = hexToOklch(roles[`history.${family}.${key}`]);
        const hueDistance = Math.abs(((history.H - live.H + 180) % 360) - 180);
        expect(hueDistance).toBeLessThan(2);
      }
    }
  });

  it("keeps the meter Gradient on the same palette History as Level Zones", () => {
    const { roles, css } = compileTheme(authoringTheme());

    expect(roles["level.safeHistory"]).not.toBe(roles["level.safe"]);
    expect(roles["level.warningHistory"]).not.toBe(roles["level.warning"]);
    expect(roles["level.criticalHistory"]).not.toBe(roles["level.critical"]);
    expect(css["--ui-meter-gradient-bottom-history"]).toBeUndefined();
    expect(css["--ui-meter-gradient-mid-history"]).toBeUndefined();
    expect(css["--ui-meter-gradient-top-history"]).toBeUndefined();
  });

  it.each(["dark", "light"])("uses final Panel and Primary in %s", (colorScheme) => {
    const { roles } = compileTheme(
      authoringTheme({
        colorScheme,
        overrides: {
          "interface.surface.panel": { kind: "color", value: "#000000" },
          "interface.text.primary": { kind: "color", value: "#ffffff" },
        },
      })
    );
    expect(roles["interface.surface.muted"]).toBe("#0a0a0a");
    expect(roles["interface.surface.raised"]).toBe("#141414");
    expect(roles["interface.surface.control"]).toBe("#1f1f1f");
    expect(roles["interface.border.default"]).toBe("#292929");
    expect(roles["interface.text.annotation"]).toBe("#cccccc");
    expect(roles["interface.text.secondary"]).toBe("#a6a6a6");
    expect(roles["interface.shadow"]).toEqual({
      color: "#000000",
      opacity: colorScheme === "dark" ? 0.5 : 0.18,
    });
    expect(roles["data.selection"]).toBe(roles["core.interfaceAccent"]);
  });
});

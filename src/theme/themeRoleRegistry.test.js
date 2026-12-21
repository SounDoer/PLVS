import { describe, expect, it } from "vitest";

import {
  createThemeRoleRegistry,
  getThemeRole,
  THEME_ROLE_REGISTRY,
  validateThemeRoleRegistry,
} from "./themeRoleRegistry.js";

function testRole(id, override = {}) {
  return {
    id,
    valueKind: "solidColor",
    family: "test",
    recipe: "identity",
    dependencies: [],
    bindings: {},
    ...override,
  };
}

describe("Theme Role Registry", () => {
  it("validates the complete registry", () => {
    expect(validateThemeRoleRegistry(THEME_ROLE_REGISTRY)).toEqual([]);
    expect(THEME_ROLE_REGISTRY.length).toBeGreaterThan(80);
  });

  it("keeps curated editor metadata separate from dependency order", () => {
    const centroid = getThemeRole("waveform.centroid");
    const loudnessGrid = getThemeRole("loudness.grid");

    expect(centroid.advanced).toMatchObject({
      section: "Waveform",
      label: "Spectral Centroid",
      allowedModes: ["color", "reference"],
    });
    expect(centroid.dependencies).toContain("core.text");
    expect(loudnessGrid.bindings.css).toContain("--ui-loudness-grid");
    expect(loudnessGrid.advanced.section).toBe("Loudness");
    expect(getThemeRole("missing")).toBeNull();
  });

  it("keeps optional Grid roles distinct from always-visible Vectorscope Guides", () => {
    expect(getThemeRole("data.grid").dependencies).toEqual([
      "interface.surface.panel",
      "interface.text.primary",
    ]);
    expect(getThemeRole("vectorscope.guides")).toMatchObject({
      bindings: {
        css: ["--ui-vectorscope-guides-stroke"],
        canvas: ["vectorscope.guides"],
      },
      advanced: { section: "Vectorscope", label: "Guides" },
    });
    expect(getThemeRole("vectorscope.grid")).toBeNull();
    expect(getThemeRole("data.gridSubtle")).toBeNull();
    expect(getThemeRole("spectrogram.gridSubtle")).toBeNull();
    expect(getThemeRole("waveform.grid")).toBeNull();
  });

  it("publishes Secondary Text and the keyboard focus ring to theme authors", () => {
    expect(getThemeRole("interface.text.annotation")).toMatchObject({
      bindings: { css: ["--ui-text-annotation"] },
      advanced: { label: "Secondary Text" },
    });
    expect(getThemeRole("spectrogram.axisLabel").dependencies).toEqual([
      "interface.text.secondary",
    ]);
    expect(getThemeRole("interface.focusRing").advanced).toMatchObject({
      section: "Interface",
      label: "Focus Ring",
      description: "Keyboard focus outline shown during Tab navigation.",
    });
  });

  it("models History as shared data roles with flat module exceptions", () => {
    expect(getThemeRole("data.history.primary")).toMatchObject({
      dependencies: ["data.primary", "interface.surface.panel"],
      advanced: { section: "Live & Snapshot", label: "History Primary" },
    });
    expect(getThemeRole("data.history.secondary")).toMatchObject({
      dependencies: ["data.secondary", "interface.surface.panel"],
      advanced: { section: "Live & Snapshot", label: "History Secondary" },
    });
    expect(getThemeRole("waveform.snapshot")).toMatchObject({
      dependencies: ["data.history.primary"],
      advanced: { section: "Waveform", label: "History" },
    });
    expect(getThemeRole("spectrogram.intensityHistory").advanced).toBeUndefined();
    expect(getThemeRole("history.status.safe").recipe).toBe("history-palette-color");
    expect(getThemeRole("history.frequency.low").recipe).toBe("history-palette-color");
    expect(getThemeRole("level.gradientBottomHistory")).toBeNull();
    expect(getThemeRole("level.gradientMidHistory")).toBeNull();
    expect(getThemeRole("level.gradientTopHistory")).toBeNull();
  });

  it("freezes the public registry deeply", () => {
    expect(Object.isFrozen(THEME_ROLE_REGISTRY)).toBe(true);
    expect(Object.isFrozen(getThemeRole("waveform.centroid").advanced)).toBe(true);
  });

  it("reports duplicate and missing IDs explicitly", () => {
    const errors = validateThemeRoleRegistry([
      testRole("a", { dependencies: ["missing"] }),
      testRole("a"),
    ]);

    expect(errors).toContain("Duplicate role ID: a.");
    expect(errors).toContain("Missing dependency for a: missing.");
  });

  it("reports dependency cycles", () => {
    const errors = validateThemeRoleRegistry([
      testRole("a", { dependencies: ["b"] }),
      testRole("b", { dependencies: ["a"] }),
    ]);

    expect(errors.some((error) => error.startsWith("Dependency cycle:"))).toBe(true);
  });

  it("reports unknown recipes and incompatible references", () => {
    const errors = validateThemeRoleRegistry([
      testRole("palette", { valueKind: "colorScale", recipe: "unknown" }),
      testRole("color", {
        advanced: {
          section: "Test",
          label: "Color",
          description: "A test color.",
          allowedModes: ["color", "reference"],
          references: ["palette"],
        },
      }),
    ]);

    expect(errors).toContain("Unknown recipe for palette: unknown.");
    expect(errors).toContain("Incompatible reference for color: palette.");
  });

  it("validates recipe input and output value kinds", () => {
    const errors = validateThemeRoleRegistry([
      testRole("source", { valueKind: "colorScale" }),
      testRole("consumer", {
        recipe: "surface-panel",
        dependencies: ["source", "source"],
      }),
      testRole("effect", {
        valueKind: "solidColor",
        recipe: "shadow",
        dependencies: ["consumer", "consumer"],
      }),
    ]);

    expect(errors).toContain(
      "Recipe surface-panel cannot consume colorScale, colorScale for consumer."
    );
    expect(errors).toContain("Recipe shadow outputs colorEffect, not solidColor, for effect.");
  });

  it("reports malformed Advanced metadata and duplicate bindings", () => {
    const errors = validateThemeRoleRegistry([
      testRole("a", {
        bindings: { css: ["--test"] },
        advanced: { section: "", allowedModes: [] },
      }),
      testRole("b", { bindings: { css: ["--test"] } }),
    ]);

    expect(errors).toContain("Advanced metadata is incomplete for a.");
    expect(errors).toContain("Advanced modes are missing for a.");
    expect(errors).toContain("Duplicate css binding --test: a and b.");
  });

  it("rejects a color scale published as one CSS color", () => {
    const errors = validateThemeRoleRegistry([
      testRole("scale", {
        valueKind: "colorScale",
        bindings: { css: ["--invalid-scale"] },
      }),
    ]);

    expect(errors).toContain("A colorScale role cannot publish a CSS color binding: scale.");
  });

  it("requires every direct authoring role to feed a registered consumer", () => {
    const errors = validateThemeRoleRegistry([
      testRole("core.published", {
        family: "core",
        authoring: true,
        bindings: { css: ["--background"] },
      }),
      testRole("core.lonely", { family: "core", authoring: true }),
    ]);

    expect(errors).not.toContain("Authoring role has no downstream consumer: core.published.");
    expect(errors).toContain("Authoring role has no downstream consumer: core.lonely.");
  });

  it("refuses to create an invalid registry", () => {
    expect(() => createThemeRoleRegistry([testRole("a", { recipe: "missing" })])).toThrow(
      "Unknown recipe for a: missing."
    );
  });
});

import { describe, expect, it } from "vitest";
import { BUILTIN_THEMES_V2 } from "./builtinThemesV2.js";
import {
  PORTABLE_THEME_FORMAT_VERSION,
  PORTABLE_THEME_KIND,
  PORTABLE_THEME_SEMANTICS_VERSION,
  PortableThemeError,
  assessPortableThemeSharesetsPublication,
  hashPortableTheme,
  portableToStoredTheme,
  serializePortableTheme,
  themeToPortable,
  validatePortableTheme,
} from "./portableTheme.js";
import { THEME_SEMANTICS_VERSION } from "./themeSchema.js";

function storedTheme(overrides = {}) {
  return {
    ...structuredClone(BUILTIN_THEMES_V2["plvs-dark"]),
    id: "custom-studio",
    name: "Studio",
    ...overrides,
  };
}

describe("portable Theme contract", () => {
  it("shares one semantics generation with the stored Theme contract", () => {
    // The release gate reads only the portable number to demand a minimum app version.
    expect(PORTABLE_THEME_SEMANTICS_VERSION).toBe(THEME_SEMANTICS_VERSION);
  });

  it("retains explicit appearance and old axis links while migrating generation 5", () => {
    const portable = themeToPortable(storedTheme());
    expect(portable.appearanceMode).toBe("auto");
    delete portable.appearanceMode;
    portable.semanticsVersion = 5;
    portable.colorScheme = "light";
    portable.overrides["spectrogram.axisLabel"] = {
      kind: "reference",
      source: "interface.text.annotation",
    };
    const imported = portableToStoredTheme(portable, "custom-old");
    expect(imported.appearanceMode).toBeUndefined();
    expect(imported.colorScheme).toBe("light");
    expect(imported.overrides).toEqual(portable.overrides);
  });

  it("imports retired selection colors without weakening unknown-role validation", () => {
    const raw = themeToPortable(storedTheme());
    raw.overrides["interface.surface.selected"] = { kind: "color", value: "#123456" };
    raw.overrides["interface.content.onSelected"] = { kind: "color", value: "#ffffff" };
    const before = structuredClone(raw);
    expect(portableToStoredTheme(raw, "custom-imported").overrides).toEqual({});
    expect(raw).toEqual(before);
    raw.overrides["unknown.role"] = { kind: "color", value: "#123456" };
    expect(() => validatePortableTheme(raw)).toThrow();
  });
  it.each([
    "spectrum.fillOpacityTop",
    "spectrum.fillOpacityBottom",
    "stereoMap.fillOpacity",
    "waveform.fillOpacity",
  ])("rejects the unpublished fill override %s", (roleId) => {
    const raw = themeToPortable(storedTheme());
    raw.overrides[roleId] = { kind: "number", value: 0.5 };
    expect(() => validatePortableTheme(raw)).toThrow();
  });

  it("rejects numeric overrides on color roles", () => {
    const raw = themeToPortable(storedTheme());
    raw.overrides["spectrum.primary"] = { kind: "number", value: 0.5 };
    expect(() => validatePortableTheme(raw)).toThrow();
  });

  it("exports authoring intent without local identity or preset provenance", () => {
    const theme = storedTheme();
    theme.palettes.status.presetId = "preset-from-another-installation";
    const portable = themeToPortable(theme);

    expect(portable).toMatchObject({
      kind: PORTABLE_THEME_KIND,
      formatVersion: PORTABLE_THEME_FORMAT_VERSION,
      semanticsVersion: 6,
      name: "Studio",
      colorScheme: "dark",
    });
    expect(portable).not.toHaveProperty("id");
    expect(JSON.stringify(portable)).not.toContain("presetId");
  });

  it("round-trips through a caller-owned local ID", () => {
    const source = storedTheme({
      overrides: {
        "interface.surface.panel": { kind: "color", value: "rgb(16 32 48)" },
      },
    });
    const portable = themeToPortable(source);
    const imported = portableToStoredTheme(portable, "custom-imported");

    expect(imported.id).toBe("custom-imported");
    expect(imported.palettes.status.presetId).toBeNull();
    expect(imported.overrides["interface.surface.panel"]).toEqual({
      kind: "color",
      value: "#102030",
    });
    expect(themeToPortable(imported)).toEqual(portable);
  });

  it("produces stable canonical JSON and hashes across IDs, provenance, and key order", async () => {
    const first = storedTheme({
      id: "custom-one",
      overrides: {
        "interface.surface.raised": { kind: "color", value: "#202122" },
        "interface.surface.panel": { kind: "color", value: "#101112" },
      },
    });
    const second = structuredClone(first);
    second.id = "custom-two";
    second.palettes.status.presetId = null;
    second.overrides = {
      "interface.surface.panel": first.overrides["interface.surface.panel"],
      "interface.surface.raised": first.overrides["interface.surface.raised"],
    };

    const firstPortable = themeToPortable(first);
    const secondPortable = themeToPortable(second);
    expect(serializePortableTheme(firstPortable)).toBe(serializePortableTheme(secondPortable));
    expect(await hashPortableTheme(firstPortable)).toBe(await hashPortableTheme(secondPortable));
    expect(await hashPortableTheme(firstPortable)).toBe(
      "sha256:a804e34c46bd36ffd2c8f804e29db0ff29b3b0736a41c5febd9dda59493eafbd"
    );
  });

  it("aggregates shape, version, provenance, role, and override errors", () => {
    const portable = themeToPortable(storedTheme());
    Object.assign(portable, { extra: true });
    portable.formatVersion = 99;
    portable.semanticsVersion = 999;
    portable.palettes.status.presetId = "status-default";
    portable.overrides["missing.role"] = { kind: "effect", color: "#ffffff", opacity: 0.5 };

    expect(() => validatePortableTheme(portable)).toThrowError(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "unknownField", path: "$.extra" }),
          expect.objectContaining({ code: "unsupportedFormatVersion" }),
          expect.objectContaining({ code: "unsupportedSemanticsVersion" }),
          expect.objectContaining({
            code: "unknownField",
            path: "$.palettes.status.presetId",
          }),
          expect.objectContaining({ code: "unsupportedPortableOverride" }),
          expect.objectContaining({ code: "unknownRole" }),
        ]),
      })
    );
  });

  it("migrates readable Semantics 1 Grid roles into the current semantics", () => {
    const portable = themeToPortable(storedTheme());
    portable.semanticsVersion = 1;
    portable.overrides = {
      "vectorscope.grid": { kind: "color", value: "#123456" },
      "waveform.grid": { kind: "color", value: "#234567" },
      "spectrogram.gridSubtle": { kind: "color", value: "#345678" },
    };

    expect(validatePortableTheme(portable)).toMatchObject({
      semanticsVersion: 6,
      overrides: { "vectorscope.guides": { kind: "color", value: "#123456" } },
    });
    expect(validatePortableTheme(portable).overrides).not.toHaveProperty("waveform.grid");
    expect(validatePortableTheme(portable).overrides).not.toHaveProperty("spectrogram.gridSubtle");
  });

  it("rejects non-documents and invalid destination IDs", () => {
    expect(() => validatePortableTheme(null)).toThrow(PortableThemeError);
    expect(() => portableToStoredTheme(themeToPortable(storedTheme()), "bad id")).toThrow(
      PortableThemeError
    );
  });

  it("keeps visual review non-blocking in the shared sharesets assessment", () => {
    const accessible = themeToPortable(storedTheme());
    expect(assessPortableThemeSharesetsPublication(accessible)).toMatchObject({
      document: accessible,
      sharesetsPublication: { eligible: true, blockers: [] },
    });

    const lowContrast = structuredClone(accessible);
    lowContrast.overrides["interface.text.annotation"] = {
      kind: "color",
      value: "#151515",
    };
    expect(assessPortableThemeSharesetsPublication(lowContrast)).toMatchObject({
      sharesetsPublication: {
        eligible: true,
        blockers: [],
        scope: "visualReviewOnly",
      },
      warnings: expect.arrayContaining([
        expect.objectContaining({
          code: "contrast",
          standard: "WCAG 2.2 SC 1.4.3",
        }),
      ]),
    });

    expect(() => assessPortableThemeSharesetsPublication({})).toThrow(PortableThemeError);
  });
});

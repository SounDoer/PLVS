import {
  isThemeValueOfKind,
  recipeContract,
  THEME_RECIPES,
  THEME_VALUE_KINDS,
} from "./themeRecipes.js";

const BINDING_KINDS = ["css", "canvas", "native"];
const ROLE_KINDS = new Set(Object.values(THEME_VALUE_KINDS));
const AUTHORING_FAMILIES = new Set(["core", "palette"]);
const LEGACY_KIND_TO_VALUE_KIND = Object.freeze({
  color: THEME_VALUE_KINDS.SOLID_COLOR,
  palette: THEME_VALUE_KINDS.COLOR_SCALE,
  effect: THEME_VALUE_KINDS.COLOR_EFFECT,
});

/**
 * @param {string} id
 */
function role(id, options) {
  const { kind, ...rest } = options;
  return {
    id,
    dependencies: [],
    bindings: {},
    valueKind: LEGACY_KIND_TO_VALUE_KIND[kind] ?? kind,
    ...rest,
  };
}

/**
 * @param {string} id
 */
function direct(id, kind = "color", options = {}) {
  return role(id, {
    kind,
    family: id.split(".")[0],
    recipe: "identity",
    authoring: true,
    ...options,
  });
}

/**
 * @param {string[]} allowedModes
 */
function advanced(section, label, description, allowedModes, references = []) {
  return { section, label, description, allowedModes, references };
}

const colorOverride = (
  /** @type {string} */ section,
  /** @type {string} */ label,
  /** @type {string} */ description
) => advanced(section, label, description, ["color"]);

const dataOverride = (section, label, /** @type {string} */ description, references) =>
  advanced(section, label, description, ["color", "reference"], references);

const RAW_THEME_ROLE_REGISTRY = [
  direct("core.workspace", "color", { bindings: { css: ["--background"] } }),
  direct("core.surface"),
  direct("core.text"),
  direct("core.interfaceAccent", "color", { bindings: { css: ["--primary"] } }),
  direct("core.primaryData"),
  direct("core.secondaryData"),
  direct("palette.status.safe"),
  direct("palette.status.warning"),
  direct("palette.status.critical"),
  direct("palette.interface.success"),
  direct("palette.interface.warning"),
  direct("palette.interface.danger"),
  direct("palette.intensity.stops", "palette"),
  direct("palette.frequency.low"),
  direct("palette.frequency.mid"),
  direct("palette.frequency.high"),

  role("interface.surface.panel", {
    kind: "color",
    family: "interface",
    recipe: "surface-panel",
    dependencies: ["core.surface"],
    bindings: { css: ["--card"] },
    advanced: colorOverride("Interface", "Panel Surface", "Main panels and content surfaces."),
  }),
  role("interface.surface.raised", {
    kind: "color",
    family: "interface",
    recipe: "surface-raised",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
    bindings: { css: ["--popover"] },
    advanced: colorOverride("Interface", "Raised Surface", "Menus, popovers, and raised layers."),
  }),
  role("interface.surface.control", {
    kind: "color",
    family: "interface",
    recipe: "surface-control",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
    bindings: { css: ["--secondary"] },
    advanced: colorOverride("Interface", "Control Surface", "Buttons and neutral controls."),
  }),
  role("interface.surface.muted", {
    kind: "color",
    family: "interface",
    recipe: "surface-muted",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
    bindings: { css: ["--muted"] },
    advanced: colorOverride("Interface", "Muted Surface", "Subdued and inactive regions."),
  }),

  role("interface.text.primary", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["core.text"],
    bindings: { css: ["--foreground"] },
    advanced: colorOverride("Interface", "Primary Text", "Headings and normal body text."),
  }),
  role("interface.text.secondary", {
    kind: "color",
    family: "interface",
    recipe: "text-secondary",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
    bindings: { css: ["--muted-foreground"] },
    advanced: colorOverride(
      "Interface",
      "Tertiary Text",
      "Chart axes, supporting labels and descriptions."
    ),
  }),
  role("interface.text.annotation", {
    kind: "color",
    family: "interface",
    recipe: "text-annotation",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
    bindings: { css: ["--ui-text-annotation"] },
    advanced: colorOverride("Interface", "Secondary Text", "Units and compact annotations."),
  }),
  role("interface.content.onAccent", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--primary-foreground"] },
    advanced: colorOverride(
      "Interface",
      "Text on Accent",
      "Content placed on accent-colored areas."
    ),
  }),
  role("interface.content.onPanel", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--card-foreground"] },
  }),
  role("interface.content.onRaised", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--popover-foreground"] },
  }),
  role("interface.content.onControl", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--secondary-foreground"] },
  }),

  role("interface.content.onSuccess", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--ui-content-on-success"] },
    advanced: colorOverride(
      "Interface",
      "Text on Success",
      "Content placed on solid success-colored areas."
    ),
  }),
  role("interface.content.onWarning", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--ui-content-on-warning"] },
    advanced: colorOverride(
      "Interface",
      "Text on Warning",
      "Content placed on solid warning-colored areas."
    ),
  }),
  role("interface.content.onDanger", {
    kind: "color",
    family: "interface",
    recipe: "text-primary",
    dependencies: ["interface.text.primary"],
    bindings: { css: ["--destructive-foreground"] },
    advanced: colorOverride(
      "Interface",
      "Text on Danger",
      "Content placed on solid danger-colored areas."
    ),
  }),
  role("interface.border.default", {
    kind: "color",
    family: "interface",
    recipe: "border",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
    bindings: { css: ["--border"] },
    advanced: colorOverride(
      "Interface",
      "Border Color",
      "Opaque control outlines and interface separators."
    ),
  }),
  role("interface.border.input", {
    kind: "color",
    family: "interface",
    recipe: "identity",
    dependencies: ["interface.border.default"],
    bindings: { css: ["--input"] },
  }),
  role("interface.focusRing", {
    kind: "color",
    family: "interface",
    recipe: "focus-ring",
    dependencies: ["core.interfaceAccent"],
    bindings: { css: ["--ring"] },
    advanced: colorOverride(
      "Interface",
      "Focus Ring",
      "Keyboard focus outline shown during Tab navigation."
    ),
  }),
  role("interface.shadow", {
    kind: "effect",
    family: "interface",
    recipe: "shadow",
    dependencies: [],
    bindings: { css: ["--ui-shadow-color"] },
    advanced: colorOverride("Interface", "Shadow Color", "Cast by floating panels and dialogs."),
  }),
  role("interface.success", {
    kind: "color",
    family: "interface",
    recipe: "semantic",
    dependencies: ["palette.interface.success"],
    bindings: { css: ["--ui-interface-success"] },
  }),
  role("interface.warning", {
    kind: "color",
    family: "interface",
    recipe: "semantic",
    dependencies: ["palette.interface.warning"],
    bindings: { css: ["--ui-interface-warning"] },
  }),
  role("interface.danger", {
    kind: "color",
    family: "interface",
    recipe: "semantic",
    dependencies: ["palette.interface.danger"],
    bindings: { css: ["--destructive", "--ui-interface-danger"] },
  }),
  role("interface.feedback.success", {
    kind: "color",
    family: "interface",
    recipe: "identity",
    dependencies: ["interface.success"],
    bindings: { css: ["--ui-feedback-success"] },
    advanced: colorOverride(
      "Interface",
      "Success",
      "Successful application feedback on ordinary or tinted surfaces."
    ),
  }),
  role("interface.feedback.warning", {
    kind: "color",
    family: "interface",
    recipe: "identity",
    dependencies: ["interface.warning"],
    bindings: { css: ["--ui-feedback-warning"] },
    advanced: colorOverride(
      "Interface",
      "Warning",
      "Application cautions and recoverable problems."
    ),
  }),
  role("interface.feedback.danger", {
    kind: "color",
    family: "interface",
    recipe: "identity",
    dependencies: ["interface.danger"],
    bindings: { css: ["--ui-feedback-danger"] },
    advanced: colorOverride(
      "Interface",
      "Danger",
      "Errors, invalid states, and destructive emphasis."
    ),
  }),

  role("activity.live", {
    kind: "color",
    family: "activity",
    recipe: "identity",
    dependencies: ["palette.status.critical"],
    bindings: { css: ["--ui-activity-live"] },
    advanced: colorOverride(
      "Live & Snapshot",
      "Live Indicator",
      "Live capture, recording, and stop activity in transport controls."
    ),
  }),
  role("activity.snapshot", {
    kind: "color",
    family: "activity",
    recipe: "identity",
    dependencies: ["data.history.primary"],
    bindings: { css: ["--ui-activity-snapshot"] },
    advanced: colorOverride(
      "Live & Snapshot",
      "Snapshot Indicator",
      "Snapshot capture activity in transport controls. Panel snapshot traces use module roles."
    ),
  }),

  role("data.primary", {
    kind: "color",
    family: "data",
    recipe: "identity",
    dependencies: ["core.primaryData"],
  }),
  role("data.secondary", {
    kind: "color",
    family: "data",
    recipe: "identity",
    dependencies: ["core.secondaryData"],
  }),
  role("data.history.primary", {
    kind: "color",
    family: "data",
    recipe: "history",
    dependencies: ["data.primary", "interface.surface.panel"],
    advanced: dataOverride(
      "Live & Snapshot",
      "History Primary",
      "Shared primary data color while a retained snapshot is selected.",
      ["core.primaryData", "core.secondaryData"]
    ),
  }),
  role("data.history.secondary", {
    kind: "color",
    family: "data",
    recipe: "history",
    dependencies: ["data.secondary", "interface.surface.panel"],
    advanced: dataOverride(
      "Live & Snapshot",
      "History Secondary",
      "Shared secondary data color while a retained snapshot is selected.",
      ["core.primaryData", "core.secondaryData"]
    ),
  }),
  role("data.selection", {
    kind: "color",
    family: "data",
    recipe: "selection",
    dependencies: ["core.interfaceAccent"],
  }),
  role("data.grid", {
    kind: "color",
    family: "data",
    recipe: "grid",
    dependencies: ["interface.surface.panel", "interface.text.primary"],
  }),
  role("data.annotation", {
    kind: "color",
    family: "data",
    recipe: "identity",
    dependencies: ["interface.text.annotation"],
  }),

  role("meter.safe", {
    kind: "color",
    family: "meter",
    recipe: "identity",
    dependencies: ["palette.status.safe"],
  }),
  role("meter.warning", {
    kind: "color",
    family: "meter",
    recipe: "identity",
    dependencies: ["palette.status.warning"],
  }),
  role("meter.critical", {
    kind: "color",
    family: "meter",
    recipe: "identity",
    dependencies: ["palette.status.critical"],
  }),

  role("history.status.safe", {
    kind: "color",
    family: "history",
    recipe: "history-palette-color",
    dependencies: ["palette.status.safe", "interface.surface.panel"],
  }),
  role("history.status.warning", {
    kind: "color",
    family: "history",
    recipe: "history-palette-color",
    dependencies: ["palette.status.warning", "interface.surface.panel"],
  }),
  role("history.status.critical", {
    kind: "color",
    family: "history",
    recipe: "history-palette-color",
    dependencies: ["palette.status.critical", "interface.surface.panel"],
  }),
  role("history.frequency.low", {
    kind: "color",
    family: "history",
    recipe: "history-palette-color",
    dependencies: ["palette.frequency.low", "interface.surface.panel"],
  }),
  role("history.frequency.mid", {
    kind: "color",
    family: "history",
    recipe: "history-palette-color",
    dependencies: ["palette.frequency.mid", "interface.surface.panel"],
  }),
  role("history.frequency.high", {
    kind: "color",
    family: "history",
    recipe: "history-palette-color",
    dependencies: ["palette.frequency.high", "interface.surface.panel"],
  }),
  role("history.intensity", {
    kind: "palette",
    family: "history",
    recipe: "history-color-scale",
    dependencies: ["palette.intensity.stops", "interface.surface.panel"],
  }),

  ...moduleRoles(),
];

function moduleRoles() {
  const primaryRefs = ["core.primaryData", "core.secondaryData"];
  const historyPrimaryRefs = [
    "data.history.primary",
    "data.history.secondary",
    "core.primaryData",
    "core.secondaryData",
  ];
  return [
    moduleColor(
      "loudness.momentary",
      "Loudness",
      "Momentary",
      "data.primary",
      "identity",
      {
        css: ["--ui-loudness-momentary"],
        canvas: ["loudness.momentary"],
      },
      primaryRefs
    ),
    moduleColor(
      "loudness.momentarySnapshot",
      "Loudness",
      "Momentary History",
      "data.history.primary",
      "identity",
      { css: ["--ui-loudness-momentary-snap"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "loudness.shortTerm",
      "Loudness",
      "Short-term",
      "data.secondary",
      "identity",
      {
        css: ["--ui-loudness-shortterm"],
        canvas: ["loudness.shortTerm"],
      },
      primaryRefs
    ),
    moduleColor(
      "loudness.shortTermSnapshot",
      "Loudness",
      "Short-term History",
      "data.history.secondary",
      "identity",
      { css: ["--ui-loudness-shortterm-snap"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "loudness.reference",
      "Loudness",
      "Reference Guide",
      "data.annotation",
      "identity",
      { css: ["--ui-loudness-reference"] },
      primaryRefs
    ),
    moduleColor(
      "loudness.selection",
      "Loudness",
      "Selection",
      "data.selection",
      "identity",
      { css: ["--ui-loudness-selection"] },
      primaryRefs
    ),
    moduleColor(
      "loudness.grid",
      "Loudness",
      "Grid",
      "data.grid",
      "identity",
      { css: ["--ui-loudness-grid"] },
      primaryRefs
    ),

    moduleColor(
      "spectrum.primary",
      "Spectrum",
      "Primary Trace",
      "data.primary",
      "identity",
      { css: ["--ui-spectrum-primary"], canvas: ["spectrum.primary"] },
      primaryRefs
    ),
    moduleColor(
      "spectrum.primarySnapshot",
      "Spectrum",
      "Primary History",
      "data.history.primary",
      "identity",
      { css: ["--ui-spectrum-primary-snap"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "spectrum.secondary",
      "Spectrum",
      "Secondary Trace",
      "data.secondary",
      "identity",
      { css: ["--ui-spectrum-secondary"], canvas: ["spectrum.secondary"] },
      primaryRefs
    ),
    moduleColor(
      "spectrum.secondarySnapshot",
      "Spectrum",
      "Secondary History",
      "data.history.secondary",
      "identity",
      { css: ["--ui-spectrum-secondary-snap"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "spectrum.grid",
      "Spectrum",
      "Grid",
      "data.grid",
      "identity",
      { css: ["--ui-spectrum-grid"] },
      primaryRefs
    ),

    role("spectrogram.intensity", {
      kind: "palette",
      family: "spectrogram",
      recipe: "identity",
      dependencies: ["palette.intensity.stops"],
      bindings: { canvas: ["spectrogram.intensity"] },
    }),
    role("spectrogram.intensityHistory", {
      kind: "palette",
      family: "spectrogram",
      recipe: "identity",
      dependencies: ["history.intensity"],
      bindings: { canvas: ["spectrogram.intensityHistory"] },
    }),
    moduleColor(
      "spectrogram.ink",
      "Spectrogram",
      "Monochrome Lines",
      "interface.text.secondary",
      "identity",
      { canvas: ["spectrogram.ink"] },
      ["core.text", ...primaryRefs]
    ),
    moduleColor(
      "spectrogram.surfaceInk",
      "Spectrogram",
      "Monochrome Surface",
      "interface.text.primary",
      "identity",
      { canvas: ["spectrogram.surfaceInk"] },
      ["core.text", ...primaryRefs]
    ),
    historyModuleColor(
      "spectrogram.inkHistory",
      "spectrogram.ink",
      {
        canvas: ["spectrogram.inkHistory"],
      },
      "identity"
    ),
    historyModuleColor(
      "spectrogram.surfaceInkHistory",
      "spectrogram.surfaceInk",
      {
        canvas: ["spectrogram.surfaceInkHistory"],
      },
      "identity"
    ),
    moduleColor(
      "spectrogram.grid",
      "Spectrogram",
      "Grid",
      "data.grid",
      "identity",
      { canvas: ["spectrogram.grid"] },
      primaryRefs
    ),
    // Match the Tertiary text used by DOM axes unless the theme overrides this role.
    moduleColor(
      "spectrogram.axisLabel",
      "Spectrogram",
      "Axis Labels",
      "interface.text.secondary",
      "identity",
      { canvas: ["spectrogram.axisLabel"] },
      ["interface.text.secondary", "interface.text.annotation", "core.text", ...primaryRefs]
    ),
    moduleColor(
      "spectrogram.selection",
      "Spectrogram",
      "Selection",
      "data.selection",
      "identity",
      { canvas: ["spectrogram.selection"] },
      primaryRefs
    ),

    moduleColor(
      "vectorscope.trace",
      "Vectorscope",
      "Trace",
      "data.primary",
      "identity",
      { css: ["--ui-vectorscope-trace"], canvas: ["vectorscope.trace"] },
      primaryRefs
    ),
    moduleColor(
      "vectorscope.snapshot",
      "Vectorscope",
      "History",
      "data.history.primary",
      "identity",
      { css: ["--ui-vectorscope-trace-snap"], canvas: ["vectorscope.snapshot"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "vectorscope.guides",
      "Vectorscope",
      "Guides",
      "data.grid",
      "identity",
      { css: ["--ui-vectorscope-guides-stroke"], canvas: ["vectorscope.guides"] },
      primaryRefs
    ),
    moduleColor(
      "vectorscope.correlationSafe",
      "Vectorscope",
      "Correlation Safe",
      "palette.status.safe",
      "identity",
      { css: ["--ui-vectorscope-correlation-safe"] },
      ["palette.status.safe"]
    ),
    moduleColor(
      "vectorscope.correlationWarning",
      "Vectorscope",
      "Correlation Warning",
      "palette.status.warning",
      "identity",
      { css: ["--ui-vectorscope-correlation-warning"] },
      ["palette.status.warning"]
    ),
    moduleColor(
      "vectorscope.correlationCritical",
      "Vectorscope",
      "Correlation Critical",
      "palette.status.critical",
      "identity",
      { css: ["--ui-vectorscope-correlation-critical"] },
      ["palette.status.critical"]
    ),
    historyModuleColor("vectorscope.correlationSafeHistory", "vectorscope.correlationSafe", {
      css: ["--ui-vectorscope-correlation-safe-history"],
    }),
    historyModuleColor("vectorscope.correlationWarningHistory", "vectorscope.correlationWarning", {
      css: ["--ui-vectorscope-correlation-warning-history"],
    }),
    historyModuleColor(
      "vectorscope.correlationCriticalHistory",
      "vectorscope.correlationCritical",
      { css: ["--ui-vectorscope-correlation-critical-history"] }
    ),

    moduleColor(
      "stereoMap.primary",
      "Stereo Map",
      "Primary Side",
      "data.primary",
      "identity",
      { css: ["--ui-stereo-map-primary"], canvas: ["stereoMap.primary"] },
      primaryRefs
    ),
    moduleColor(
      "stereoMap.primarySnapshot",
      "Stereo Map",
      "Primary History",
      "data.history.primary",
      "identity",
      { css: ["--ui-stereo-map-primary-snap"], canvas: ["stereoMap.primarySnapshot"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "stereoMap.secondary",
      "Stereo Map",
      "Secondary Side",
      "data.secondary",
      "identity",
      { css: ["--ui-stereo-map-secondary"], canvas: ["stereoMap.secondary"] },
      primaryRefs
    ),
    moduleColor(
      "stereoMap.secondarySnapshot",
      "Stereo Map",
      "Secondary History",
      "data.history.secondary",
      "identity",
      { css: ["--ui-stereo-map-secondary-snap"], canvas: ["stereoMap.secondarySnapshot"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "stereoMap.grid",
      "Stereo Map",
      "Grid",
      "data.grid",
      "identity",
      { canvas: ["stereoMap.grid"] },
      primaryRefs
    ),

    moduleColor(
      "stereoMap.safeRange",
      "Stereo Map",
      "Safe Range",
      "palette.status.safe",
      "identity",
      { canvas: ["stereoMap.safeRange"] },
      ["palette.status.safe"]
    ),
    moduleColor(
      "stereoMap.warningRange",
      "Stereo Map",
      "Warning Range",
      "palette.status.warning",
      "identity",
      { canvas: ["stereoMap.warningRange"] },
      ["palette.status.warning"]
    ),
    moduleColor(
      "stereoMap.criticalRange",
      "Stereo Map",
      "Critical Range",
      "palette.status.critical",
      "identity",
      { canvas: ["stereoMap.criticalRange"] },
      ["palette.status.critical"]
    ),
    historyModuleColor("stereoMap.safeRangeHistory", "stereoMap.safeRange", {
      canvas: ["stereoMap.safeRangeHistory"],
    }),
    historyModuleColor("stereoMap.warningRangeHistory", "stereoMap.warningRange", {
      canvas: ["stereoMap.warningRangeHistory"],
    }),
    historyModuleColor("stereoMap.criticalRangeHistory", "stereoMap.criticalRange", {
      canvas: ["stereoMap.criticalRangeHistory"],
    }),

    moduleColor(
      "waveform.trace",
      "Waveform",
      "Trace",
      "data.primary",
      "identity",
      { css: ["--ui-waveform-trace"], canvas: ["waveform.trace"] },
      primaryRefs
    ),
    moduleColor(
      "waveform.snapshot",
      "Waveform",
      "History",
      "data.history.primary",
      "identity",
      { css: ["--ui-waveform-trace-snap"], canvas: ["waveform.snapshot"] },
      historyPrimaryRefs
    ),
    moduleColor(
      "waveform.frequencyLow",
      "Waveform",
      "Low Frequency",
      "palette.frequency.low",
      "identity",
      { css: ["--ui-waveform-frequency-low"], canvas: ["waveform.frequencyLow"] },
      ["palette.frequency.low", ...primaryRefs]
    ),
    moduleColor(
      "waveform.frequencyMid",
      "Waveform",
      "Mid Frequency",
      "palette.frequency.mid",
      "identity",
      { css: ["--ui-waveform-frequency-mid"], canvas: ["waveform.frequencyMid"] },
      ["palette.frequency.mid", ...primaryRefs]
    ),
    moduleColor(
      "waveform.frequencyHigh",
      "Waveform",
      "High Frequency",
      "palette.frequency.high",
      "identity",
      { css: ["--ui-waveform-frequency-high"], canvas: ["waveform.frequencyHigh"] },
      ["palette.frequency.high", ...primaryRefs]
    ),
    moduleColor(
      "waveform.frequencyNeutral",
      "Waveform",
      "No Dominant Frequency",
      "core.surface",
      "frequency-neutral",
      { css: ["--ui-waveform-frequency-neutral"], canvas: ["waveform.frequencyNeutral"] },
      primaryRefs,
      ["palette.frequency.low", "palette.frequency.mid", "palette.frequency.high"]
    ),
    moduleColor(
      "waveform.centroid",
      "Waveform",
      "Spectral Centroid",
      "core.text",
      "centroid",
      { css: ["--ui-waveform-centroid"], canvas: ["waveform.centroid"] },
      ["core.text", ...primaryRefs],
      ["core.surface"]
    ),
    moduleColor(
      "waveform.selection",
      "Waveform",
      "Selection",
      "data.selection",
      "identity",
      { canvas: ["waveform.selection"] },
      primaryRefs
    ),
    historyModuleColor("waveform.frequencyLowHistory", "waveform.frequencyLow", {
      canvas: ["waveform.frequencyLowHistory"],
    }),
    historyModuleColor("waveform.frequencyMidHistory", "waveform.frequencyMid", {
      canvas: ["waveform.frequencyMidHistory"],
    }),
    historyModuleColor("waveform.frequencyHighHistory", "waveform.frequencyHigh", {
      canvas: ["waveform.frequencyHighHistory"],
    }),
    historyModuleColor("waveform.frequencyNeutralHistory", "waveform.frequencyNeutral", {
      canvas: ["waveform.frequencyNeutralHistory"],
    }),

    moduleColor(
      "waveform.warningRange",
      "Waveform",
      "Warning Range",
      "palette.status.warning",
      "identity",
      { css: ["--ui-waveform-warning-range"] },
      ["palette.status.warning"]
    ),
    moduleColor(
      "waveform.criticalRange",
      "Waveform",
      "Critical Range",
      "palette.status.critical",
      "identity",
      { css: ["--ui-waveform-critical-range"] },
      ["palette.status.critical"]
    ),
    historyModuleColor("waveform.warningRangeHistory", "waveform.warningRange", {
      css: ["--ui-waveform-warning-range-history"],
    }),
    historyModuleColor("waveform.criticalRangeHistory", "waveform.criticalRange", {
      css: ["--ui-waveform-critical-range-history"],
    }),
    moduleColor(
      "level.safe",
      "Level Meter",
      "Safe",
      "palette.status.safe",
      "identity",
      { css: ["--ui-level-safe", "--ui-meter-gradient-bottom"] },
      ["palette.status.safe"]
    ),
    moduleColor(
      "level.warning",
      "Level Meter",
      "Warning",
      "palette.status.warning",
      "identity",
      { css: ["--ui-level-warning", "--ui-meter-gradient-mid"] },
      ["palette.status.warning"]
    ),
    moduleColor(
      "level.critical",
      "Level Meter",
      "Critical",
      "palette.status.critical",
      "identity",
      { css: ["--ui-level-critical", "--ui-meter-gradient-top"] },
      ["palette.status.critical"]
    ),
    historyModuleColor("level.safeHistory", "level.safe", {
      css: ["--ui-level-safe-history"],
    }),
    historyModuleColor("level.warningHistory", "level.warning", {
      css: ["--ui-level-warning-history"],
    }),
    historyModuleColor("level.criticalHistory", "level.critical", {
      css: ["--ui-level-critical-history"],
    }),
    moduleColor(
      "stats.warningValue",
      "Stats",
      "Warning Value",
      "palette.status.warning",
      "identity",
      { css: ["--ui-stats-warning-value"] },
      ["palette.status.warning"]
    ),
    moduleColor(
      "stats.criticalValue",
      "Stats",
      "Critical Value",
      "palette.status.critical",
      "identity",
      { css: ["--ui-stats-critical-value"] },
      ["palette.status.critical"]
    ),
    historyModuleColor("stats.warningValueHistory", "stats.warningValue", {
      css: ["--ui-stats-warning-value-history"],
    }),
    historyModuleColor("stats.criticalValueHistory", "stats.criticalValue", {
      css: ["--ui-stats-critical-value-history"],
    }),
  ];
}

function historyModuleColor(id, dependency, bindings, recipe = "history-palette-color") {
  return role(id, {
    kind: "color",
    family: id.split(".")[0],
    recipe,
    dependencies: recipe === "identity" ? [dependency] : [dependency, "interface.surface.panel"],
    bindings,
  });
}

/**
 * @param {string} id
 * @param {string} section
 * @param {string} label
 * @param {string} dependency
 * @param {string} recipe
 * @param {string[]} references
 */
function moduleColor(id, section, label, dependency, recipe, bindings, references, extra = []) {
  const advancedRole = dataOverride(
    section,
    label,
    `Color used for ${label.toLowerCase()}.`,
    references
  );
  // Retain legacy overrides for theme round trips without offering inactive controls.
  if (id.startsWith("vectorscope.correlation"))
    Object.assign(advancedRole, { editorVisible: false });
  if (dependency.startsWith("data.history.")) {
    advancedRole.editorReferences = references.filter(
      (reference) => reference.startsWith("data.history.") && reference !== dependency
    );
  }
  return role(id, {
    kind: "color",
    family: id.split(".")[0],
    recipe,
    dependencies: [dependency, ...extra],
    bindings,
    advanced: advancedRole,
  });
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

export function validateThemeRoleRegistry(roles) {
  const errors = [];
  if (!Array.isArray(roles)) return ["Registry must be an array."];

  const byId = new Map();
  for (const entry of roles) {
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string") {
      errors.push("Every registry entry must have a string ID.");
      continue;
    }
    if (byId.has(entry.id)) errors.push(`Duplicate role ID: ${entry.id}.`);
    else byId.set(entry.id, entry);
  }

  const bindingOwners = new Map();
  for (const entry of byId.values()) {
    if (!ROLE_KINDS.has(entry.valueKind)) {
      errors.push(`Unknown value kind for ${entry.id}: ${entry.valueKind}.`);
    }
    if (!THEME_RECIPES[entry.recipe]) {
      errors.push(`Unknown recipe for ${entry.id}: ${entry.recipe}.`);
    }
    if (!Array.isArray(entry.dependencies)) {
      errors.push(`Dependencies for ${entry.id} must be an array.`);
    } else {
      for (const dependency of entry.dependencies) {
        if (!byId.has(dependency))
          errors.push(`Missing dependency for ${entry.id}: ${dependency}.`);
      }
    }
    validateRecipeContract(entry, byId, errors);
    validateAdvanced(entry, byId, errors);
    validateBindings(entry, bindingOwners, errors);
  }

  validateCycles(byId, errors);
  validateAuthoringConsumers(byId, errors);
  return errors;
}

/**
 * @param {string[]} errors
 */
function validateAdvanced(entry, byId, errors) {
  if (!entry.advanced) return;
  const { section, label, description, allowedModes, references = [] } = entry.advanced;
  if (![section, label, description].every((value) => typeof value === "string" && value.trim())) {
    errors.push(`Advanced metadata is incomplete for ${entry.id}.`);
  }
  if (!Array.isArray(allowedModes) || allowedModes.length === 0) {
    errors.push(`Advanced modes are missing for ${entry.id}.`);
    return;
  }
  const unknownModes = allowedModes.filter(
    (mode) => mode !== "color" && mode !== "reference" && mode !== "effect"
  );
  if (unknownModes.length)
    errors.push(`Unknown Advanced mode for ${entry.id}: ${unknownModes[0]}.`);
  if (!allowedModes.includes("reference") && references.length) {
    errors.push(`References are not enabled for ${entry.id}.`);
  }
  for (const reference of references) {
    const source = byId.get(reference);
    if (!source) errors.push(`Missing compatible reference for ${entry.id}: ${reference}.`);
    else if (source.valueKind !== entry.valueKind) {
      errors.push(`Incompatible reference for ${entry.id}: ${reference}.`);
    }
  }
  if (
    entry.advanced.editorReferences &&
    entry.advanced.editorReferences.some((reference) => !references.includes(reference))
  ) {
    errors.push(`Editor references must be allowed references for ${entry.id}.`);
  }
}

/**
 * @param {string[]} errors
 */
function validateRecipeContract(entry, byId, errors) {
  const contract = recipeContract(entry.recipe, entry.valueKind);
  if (!contract || !Array.isArray(entry.dependencies)) return;
  if (contract.outputKind !== entry.valueKind) {
    errors.push(
      `Recipe ${entry.recipe} outputs ${contract.outputKind}, not ${entry.valueKind}, for ${entry.id}.`
    );
  }
  if (entry.recipe === "constant" && !isThemeValueOfKind(entry.defaultValue, entry.valueKind)) {
    errors.push(`Invalid constant default for ${entry.id}.`);
  }
  const actualInputs = entry.dependencies.map((dependency) => byId.get(dependency)?.valueKind);
  const matches = contract.inputKinds.some(
    (signature) =>
      signature.length === actualInputs.length &&
      signature.every((kind, index) => kind === actualInputs[index])
  );
  if (!matches && actualInputs.every(Boolean)) {
    errors.push(
      `Recipe ${entry.recipe} cannot consume ${actualInputs.join(", ")} for ${entry.id}.`
    );
  }
}

/**
 * @param {string[]} errors
 */
function validateBindings(entry, owners, errors) {
  if (!entry.bindings || typeof entry.bindings !== "object" || Array.isArray(entry.bindings)) {
    errors.push(`Bindings for ${entry.id} must be an object.`);
    return;
  }
  for (const [kind, values] of Object.entries(entry.bindings)) {
    if (!BINDING_KINDS.includes(kind) || !Array.isArray(values)) {
      errors.push(`Invalid binding group for ${entry.id}: ${kind}.`);
      continue;
    }
    if (kind === "css" && entry.valueKind === THEME_VALUE_KINDS.COLOR_SCALE) {
      errors.push(`A colorScale role cannot publish a CSS color binding: ${entry.id}.`);
    }
    for (const value of values) {
      if (typeof value !== "string" || !value.trim()) {
        errors.push(`Invalid ${kind} binding for ${entry.id}.`);
        continue;
      }
      const key = `${kind}:${value}`;
      if (owners.has(key))
        errors.push(`Duplicate ${kind} binding ${value}: ${owners.get(key)} and ${entry.id}.`);
      else owners.set(key, entry.id);
    }
  }
}

/**
 * @param {string[]} errors
 */
function validateCycles(byId, errors) {
  const visiting = new Set();
  const visited = new Set();
  function visit(id, path) {
    if (visiting.has(id)) {
      errors.push(`Dependency cycle: ${[...path, id].join(" -> ")}.`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const entry = byId.get(id);
    for (const dependency of entry?.dependencies ?? []) {
      if (byId.has(dependency)) visit(dependency, [...path, id]);
    }
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id, []);
}

/**
 * @param {string[]} errors
 */
function validateAuthoringConsumers(byId, errors) {
  const consumed = new Set();
  for (const entry of byId.values()) {
    // A published color such as Workspace can be consumed directly by the shell.
    if (entry.bindings?.css?.length || entry.bindings?.canvas?.length) consumed.add(entry.id);
    for (const dependency of entry.dependencies ?? []) consumed.add(dependency);
  }
  for (const entry of byId.values()) {
    if (entry.authoring && AUTHORING_FAMILIES.has(entry.family) && !consumed.has(entry.id)) {
      errors.push(`Authoring role has no downstream consumer: ${entry.id}.`);
    }
  }
}

export function createThemeRoleRegistry(roles) {
  const errors = validateThemeRoleRegistry(roles);
  if (errors.length) throw new Error(errors.join("\n"));
  return deepFreeze(roles.map((entry) => structuredClone(entry)));
}

export const THEME_ROLE_REGISTRY = createThemeRoleRegistry(RAW_THEME_ROLE_REGISTRY);
const THEME_ROLES_BY_ID = new Map(THEME_ROLE_REGISTRY.map((entry) => [entry.id, entry]));

/**
 * @param {string} id
 */
export function getThemeRole(id) {
  return THEME_ROLES_BY_ID.get(id) ?? null;
}

export const KNOWN_RECIPES = new Set(Object.keys(THEME_RECIPES));

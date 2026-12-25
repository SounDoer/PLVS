import { SHORT_MS } from "../lib/motion.js";
import { themeRuntime } from "../theme/themeRuntime.js";
import { installKeyboardNavigationTracking } from "../lib/keyboardNavigation.js";
import { UI_PREFERENCES, resolveInterfacePreferences } from "./data.js";

/**
 * @param {string} name
 * @param {string} value
 */
function setCssVar(name, value) {
  if (value === undefined || value === null) return;
  document.documentElement.style.setProperty(name, String(value));
}

/**
 * Spatial / typographic / iconographic / non-palette tuning (ADR 0002 `applyLayout`).
 * @param {typeof UI_PREFERENCES} prefs
 */
export function applyLayoutToDocument(prefs = UI_PREFERENCES) {
  if (typeof document === "undefined") return;
  setCssVar("--default-transition-duration", SHORT_MS + "ms");
  for (const [key, value] of Object.entries(prefs.scale)) {
    const suffix = key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
    setCssVar("--ui-" + suffix, value + "px");
  }
  const { typography, radii, spaceRem } = prefs;
  const { heightsRem } = prefs.layout;
  setCssVar("--ui-font-sans", typography.fontFamily);
  setCssVar("--radius", radii.card);
  spaceRem.forEach((rem, i) => setCssVar("--ui-space-" + i, rem + "rem"));
  // The Dock supplies its own outer padding, so only the top inset needs a local override.
  setCssVar("--ui-chart-inset-top", "var(--ui-space-1)");
  setCssVar("--ui-min-h-history", `${heightsRem.historyModuleMin}rem`);
  setCssVar("--ui-min-h-spectrum", `${heightsRem.spectrumModuleMin}rem`);
  setCssVar(
    "--ui-chart-x-axis-row-h",
    `max(${heightsRem.chartXAxisRowRem}rem, calc(var(--ui-font-s) * 1.15))`
  );

  setCssVar(
    "--ui-chart-y-axis-rail-w",
    // The panel supplies the left inset and the gap to the plot.
    "calc(var(--ui-chart-start) - var(--ui-space-2) - var(--ui-space-1))"
  );

  const sm = prefs.modules.stats.metrics;
  setCssVar("--ui-chart-trace-width", String(prefs.chart.traceWidth));
  setCssVar("--ui-chart-envelope-width", String(prefs.chart.envelopeWidth));
  setCssVar("--ui-chart-guide-width", String(prefs.chart.guideWidth));
  setCssVar("--ui-metric-row-min-h", `${sm.rowMinHeightRem}rem`);
}

/**
 * Theme-owned palette tokens (ADR 0002 `applyTheme`).
 * @param {string} themeId
 */
export function applyThemeToDocument(themeId, customThemes = {}) {
  if (typeof document === "undefined") return null;
  return themeRuntime.publishSelection(themeId, customThemes);
}

// Both entry points supply resolved preferences. Only Desktop reads them from storage.
export function applyPanelAppearance(themeId, interfaceSize, customThemes = {}) {
  applyLayoutToDocument(resolveInterfacePreferences(UI_PREFERENCES, interfaceSize));
  applyThemeToDocument(themeId, customThemes);
}

export function initializePanelDocument(themeId, interfaceSize, customThemes = {}) {
  applyPanelAppearance(themeId, interfaceSize, customThemes);
  return installKeyboardNavigationTracking();
}

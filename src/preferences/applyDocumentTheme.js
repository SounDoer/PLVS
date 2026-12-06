import { themeRuntime } from "../theme/themeRuntime.js";
import { UI_PREFERENCES } from "./data.js";
import { AXIS_RAIL_CONTENT_VAR } from "../lib/axisRailWidth.js";

// Measured in Inter: "-120" is 2.11 axis font sizes wide, "9.9k" 2.04, "20k" 1.79, "LFE" 1.76.
const Y_AXIS_RAIL_EM = 2.15;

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
  const { typography, iconography, radii } = prefs;
  const { shell, splitters, header, footer, articlePadding, spacingRem, heightsRem, widthsPx } =
    prefs.layout;

  setCssVar("--ui-font-sans", typography.fontFamily);

  const s = typography.sizesPx;
  setCssVar("--ui-fs-caption", `${s.caption}px`);
  setCssVar("--ui-fs-axis", `${s.axis}px`);
  setCssVar("--ui-fs-status", `${s.status}px`);
  setCssVar("--ui-fs-control", `${s.control}px`);
  setCssVar("--ui-fs-metric-meta", `${s.metricMeta}px`);
  setCssVar("--ui-fs-panel-title", `${s.panelTitle}px`);
  setCssVar("--ui-fs-display", `${s.display}px`);
  setCssVar("--ui-fs-body", `${s.body}px`);
  setCssVar("--ui-fs-metric-value", `${s.metricValue}px`);

  const icons = iconography.sizesPx;
  setCssVar("--ui-icon-panel-action", `${icons.panelAction}px`);
  setCssVar("--ui-icon-management-action", `${icons.managementAction}px`);
  setCssVar("--ui-icon-shell-action", `${icons.shellAction}px`);
  setCssVar("--ui-icon-panel-module", `${icons.panelModule}px`);

  setCssVar("--radius", radii.card);

  setCssVar("--ui-shell-pad", `${shell.paddingRem.base}rem`);
  setCssVar("--ui-shell-gap", `${shell.gapRem.base}rem`);

  setCssVar("--ui-min-h-history", `${heightsRem.historyModuleMin}rem`);
  setCssVar("--ui-min-h-spectrum", `${heightsRem.spectrumModuleMin}rem`);
  setCssVar("--ui-min-h-history-chart", `${heightsRem.historyChartMin}rem`);
  setCssVar(
    "--ui-chart-x-axis-row-h",
    `max(${heightsRem.chartXAxisRowRem}rem, calc(var(--ui-fs-axis) * 1.15))`
  );

  setCssVar(
    "--ui-chart-y-axis-rail-w",
    // Fits every value label up to "-120" and "9.9k"; wider ones ("12.5k", "Ch12") borrow the
    // panel's left padding. Only channel names wider still widen it (src/lib/axisRailWidth.js).
    `max(${widthsPx.yAxisRailMin}px, calc(var(--ui-fs-axis) * ${Y_AXIS_RAIL_EM}), calc(var(${AXIS_RAIL_CONTENT_VAR}, 0px) - var(--ui-panel-pad-x)))`
  );

  setCssVar("--ui-splitter-bar-thickness", `${splitters.barThicknessPx}px`);

  const lh = prefs.modules.loudness.history;
  const sm = prefs.modules.stats.metrics;
  setCssVar("--ui-loudness-momentary-stroke-width", String(lh.momentaryStrokeWidth));
  setCssVar("--ui-loudness-shortterm-stroke-width", String(lh.shortTermStrokeWidth));
  setCssVar("--ui-loudness-selection-stroke-width", String(lh.selectionStrokeWidth));
  setCssVar("--ui-metric-row-min-h", `${sm.rowMinHeightRem}rem`);
  setCssVar("--ui-metric-row-pad-x", `${sm.rowPaddingXRem}rem`);
  setCssVar("--ui-metric-row-gap", `${sm.rowGapRem}rem`);

  setCssVar("--ui-header-pad-x", `${header.paddingXRem}rem`);
  setCssVar("--ui-header-pad-y", `${header.paddingYRem}rem`);
  setCssVar("--ui-header-action-gap", `${header.actionGapRem}rem`);

  setCssVar("--ui-panel-pad-x", `${articlePadding.defaultXRem}rem`);
  setCssVar("--ui-panel-pad-y", `${articlePadding.defaultYRem}rem`);

  setCssVar("--ui-metric-list-gap", `${spacingRem.metricsListGap}rem`);
  setCssVar("--ui-chart-axis-gap", `${spacingRem.chartAxisGap}rem`);
  setCssVar("--ui-metric-inline-gap", `${spacingRem.inlineValueGap}rem`);
  setCssVar("--ui-peak-channel-gap", `${spacingRem.peakChannelGap}rem`);
  setCssVar("--ui-chart-inset-top", `${spacingRem.chartInsetTop}rem`);
  setCssVar("--ui-chart-inset-bottom", `${spacingRem.chartInsetBottom}rem`);
  setCssVar("--ui-meter-chart-inset-x", `${spacingRem.meterChartInsetX}rem`);
  setCssVar("--ui-vector-outer-inset", `${spacingRem.vectorOuterInset}rem`);
  setCssVar("--ui-chart-hud-inset", `${spacingRem.hudInset}rem`);

  setCssVar("--ui-footer-pad-x", `${footer.paddingXRem}rem`);
  setCssVar("--ui-footer-pad-y", `${footer.paddingYRem}rem`);

  const drawer = prefs.layout.drawer;
  setCssVar("--ui-drawer-w", `${drawer.preferredWidthPx}px`);
  setCssVar("--ui-editor-w", `${prefs.layout.editor.preferredWidthPx}px`);
  const surfaces = prefs.layout.surfaces;
  setCssVar("--ui-surface-compact-w", `${surfaces.compactWidthPx}px`);
  setCssVar("--ui-surface-dialog-w", `${surfaces.dialogWidthPx}px`);
  setCssVar("--ui-surface-wide-w", `${surfaces.wideWidthPx}px`);
  setCssVar("--ui-surface-status-w", `${surfaces.statusWidthPx}px`);
  setCssVar("--ui-editor-height-cap", `${prefs.layout.editor.maxHeightPx}px`);
  setCssVar(
    "--ui-editor-max-h",
    `min(var(--ui-editor-height-cap), ${prefs.layout.editor.maxViewportFraction * 100}vh)`
  );
  setCssVar("--ui-control-h", `${prefs.layout.control.heightPx}px`);
  setCssVar("--ui-drawer-pad", `${drawer.paddingRem}rem`);
  setCssVar("--ui-drawer-gap", `${drawer.sectionGapRem}rem`);
  setCssVar("--ui-drawer-row-gap", `${drawer.rowGapRem}rem`);

  const vs = prefs.modules.vectorscope;
  setCssVar("--ui-vectorscope-stroke-width", String(vs.strokeWidth));
  setCssVar("--ui-vectorscope-grid-dash", vs.gridDiagDash);

  const spectrum = prefs.modules.spectrum;
  setCssVar("--ui-spectrum-stroke-width", String(spectrum.strokeWidth));

  const stereoMap = prefs.modules.stereoMap;
  setCssVar("--ui-stereo-map-stroke-width", String(stereoMap.strokeWidth ?? 1.5));

  setCssVar("--ui-waveform-stroke-width", String(prefs.modules.waveform.strokeWidth ?? 1));
}

/**
 * Theme-owned palette tokens (ADR 0002 `applyTheme`).
 * @param {string} themeId
 */
export function applyThemeToDocument(themeId, customThemes = {}) {
  if (typeof document === "undefined") return null;
  return themeRuntime.publishSelection(themeId, customThemes);
}

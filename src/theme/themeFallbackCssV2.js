// History belongs to one surface. A live Dock keeps its own colors.
// Emit the same aliases for CSS and for displays without a DOM.
export const HISTORY_COLOR_ALIASES = Object.freeze({
  "--ui-loudness-momentary": "--ui-loudness-momentary-snap",
  "--ui-loudness-shortterm": "--ui-loudness-shortterm-snap",
  "--ui-spectrum-primary": "--ui-spectrum-primary-snap",
  "--ui-spectrum-secondary": "--ui-spectrum-secondary-snap",
  "--ui-vectorscope-trace": "--ui-vectorscope-trace-snap",
  "--ui-waveform-trace": "--ui-waveform-trace-snap",
  "--ui-level-safe": "--ui-level-safe-history",
  "--ui-level-warning": "--ui-level-warning-history",
  "--ui-level-critical": "--ui-level-critical-history",
  "--ui-meter-gradient-bottom": "--ui-level-safe-history",
  "--ui-meter-gradient-mid": "--ui-level-warning-history",
  "--ui-meter-gradient-top": "--ui-level-critical-history",
  "--ui-stats-warning-value": "--ui-stats-warning-value-history",
  "--ui-stats-critical-value": "--ui-stats-critical-value-history",
  "--ui-vectorscope-correlation-safe": "--ui-vectorscope-correlation-safe-history",
  "--ui-vectorscope-correlation-warning": "--ui-vectorscope-correlation-warning-history",
  "--ui-vectorscope-correlation-critical": "--ui-vectorscope-correlation-critical-history",
  "--ui-waveform-warning-range": "--ui-waveform-warning-range-history",
  "--ui-waveform-critical-range": "--ui-waveform-critical-range-history",
});

/** Build deterministic first-paint CSS from a compiled Theme V2 CSS binding map. */
/**
 * Build deterministic first-paint CSS from a compiled Theme V2 CSS binding map.
 * @param {string} radiusCss
 */
export function buildThemeFallbackCssV2(cssBindings, radiusCss) {
  const lines = [
    "/* AUTO-GENERATED — run `npm run theme:generate` after editing Theme V2 builtins */",
    "/* First-paint tokens compiled from plvs-dark; runtime republishes the active theme */",
    "",
    ":root {",
    `  --radius: ${radiusCss};`,
  ];
  for (const [name, value] of Object.entries(cssBindings)) lines.push(`  ${name}: ${value};`);
  lines.push("}", "", "[data-history] {");
  for (const [name, target] of Object.entries(HISTORY_COLOR_ALIASES))
    lines.push(`  ${name}: var(${target});`);
  lines.push("}", "");
  return lines.join("\n");
}

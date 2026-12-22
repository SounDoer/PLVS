import { interfaceScale } from "./interfaceScale.js";

/**
 * Default layout, typography, iconography, radii, and per-module **non-theme** tuning (`UI_PREFERENCES`).
 * Instrument colours are derived from theme seeds; chart geometry and meter gradient geometry live here.
 */

export const UI_PREFERENCES = {
  scale: interfaceScale("small"),
  // Shared by CSS and layout calculations. One step is 4 CSS pixels.
  spaceRem: Object.freeze([0, 0.25, 0.5, 0.75]),
  layout: {
    heightsRem: {
      historyModuleMin: 10,
      spectrumModuleMin: 10,
      chartXAxisRowRem: 0.8,
    },
  },

  typography: {
    fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  },

  /** `card` is used for `--radius` at runtime and for generated first-paint CSS (`scripts/generate-theme-fallbacks.mjs`). */
  radii: {
    card: "8px",
  },

  chart: { traceWidth: 1.5, envelopeWidth: 1, guideWidth: 1 },

  modules: {
    loudness: {
      history: {
        defaultWindowSec: 60,
      },
    },
    stats: {
      metrics: {
        valueColumnCh: 5.5,
        rowMinHeightRem: 1.25,
      },
    },
    vectorscope: {
      plotRadius: 240,
    },
  },
};

/**
 * @param {string} rawSize
 */
export function resolveInterfacePreferences(prefs = UI_PREFERENCES, rawSize) {
  const scale = interfaceScale(rawSize);
  return prefs.scale === scale ? prefs : { ...prefs, scale };
}

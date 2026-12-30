/**
 * Device colour roles and the desktop CSS colour each takes. Status colours follow the Stats
 * value colours (`loudnessStatusValueClass`): ok stays at the foreground colour.
 */
export const THEME_ROLE_COLORS = Object.freeze({
  background: "var(--background)",
  panel: "var(--ui-surface-panel)",
  text: "var(--foreground)",
  mutedText: "var(--muted-foreground)",
  annotation: "var(--ui-text-annotation)",
  accent: "var(--primary)",
  accentText: "var(--primary-foreground)",
  activityLive: "var(--ui-activity-live)",
  activitySnapshot: "var(--ui-activity-snapshot)",
  statusOk: "var(--foreground)",
  statusWarn: "var(--ui-stats-warning-value)",
  statusFail: "var(--ui-stats-critical-value)",
  feedbackSuccess: "var(--ui-feedback-success)",
  feedbackWarning: "var(--ui-feedback-warning)",
  feedbackDanger: "var(--ui-feedback-danger)",
  headerSurface: "var(--ui-surface-panel)",
  headerStartPressed: "var(--ui-primary-hover)",
  headerLive: "var(--ui-live-active)",
  headerLivePressed: "var(--ui-live-hover)",
  headerSnapshot: "var(--ui-snapshot-active)",
  headerSnapshotPressed: "var(--ui-snapshot-hover)",
  headerClearPressed: "var(--ui-neutral-hover)",
});

export const DASHBOARD_ROLE_TOKENS = Object.freeze({
  readySurface: "--secondary",
  readyBorder: "--border",
  liveSurface: "--ui-live-surface",
  liveBorder: "--ui-live-border",
  snapshotSurface: "--ui-snapshot-surface",
  snapshotBorder: "--ui-snapshot-border",
});

/**
 * Resolves desktop CSS colours (`var(--token)` or any CSS colour) to 0xRRGGBB for the hardware
 * display. Painting one pixel lets the browser do the parsing, so every colour syntax a Theme
 * uses (hex, rgb(), oklch(), color-mix()) resolves the way the desktop renders it.
 * The opaque display uses the theme background behind translucent panel surfaces.
 */
const VAR_PATTERN = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/;

/** @param {Element} [root] */
export function createThemeColorResolver(root = document.documentElement) {
  const styles = getComputedStyle(root);
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext?.("2d", { willReadFrequently: true });
  const canPaint =
    typeof context?.fillRect === "function" && typeof context?.getImageData === "function";
  const cache = new Map();

  /** @param {string} css @returns {number} */
  return function resolveColor(css) {
    if (cache.has(css)) return cache.get(css);
    let value = String(css).trim();
    const variable = VAR_PATTERN.exec(value);
    if (variable) value = styles.getPropertyValue(variable[1]).trim() || variable[2] || "";
    let rgb = 0;
    if (canPaint && value) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#000";
      if (variable?.[1] === "--ui-surface-panel") {
        context.fillStyle = styles.getPropertyValue("--background").trim();
        context.fillRect(0, 0, 1, 1);
      }
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      rgb = (r << 16) | (g << 8) | b;
    }
    cache.set(css, rgb);
    return rgb;
  };
}

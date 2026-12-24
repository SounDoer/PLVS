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

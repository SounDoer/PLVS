// The File Header uses a single-frame, 2-bit alpha mask. The display supplies
// the ink color so the same image works with any theme.
const HEIGHT = 24;
const BASELINE = 18;
const graphemes =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function fitName(name, fits) {
  if (fits(name)) return name;
  const chars = graphemes
    ? Array.from(graphemes.segment(name), ({ segment }) => segment)
    : Array.from(name);
  // Keep a short extension together, plus as much of the stem's end as fits.
  const dot = chars.lastIndexOf(".");
  const extension = dot > 0 && chars.length - dot <= 6 ? chars.length - dot : 0;
  for (let count = chars.length - 1; count >= extension; count--) {
    const tail = Math.max(extension, Math.ceil(count / 2));
    const text =
      chars.slice(0, count - tail).join("") + "…" + chars.slice(chars.length - tail).join("");
    if (fits(text)) return text;
  }
  return "…";
}

export function renderDeviceFileName(fileName, maxWidth, fontPx = 16, weight = 600) {
  const canvas = document.createElement("canvas");
  canvas.width = maxWidth;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.font = `${weight} ${fontPx}px Inter, system-ui, sans-serif`;
  context.direction = "ltr";
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  const name = Array.from(fileName, (char) => (char < " " || char === "\u007f" ? " " : char))
    .join("")
    .normalize("NFC");
  const measure = (text) => {
    const metrics = context.measureText(text);
    const left = Math.max(0, Math.ceil(metrics.actualBoundingBoxLeft));
    return {
      left,
      width: Math.ceil(left + Math.max(metrics.width, metrics.actualBoundingBoxRight)),
    };
  };
  const text = fitName(name, (candidate) => measure(candidate).width <= maxWidth);
  const { left, width } = measure(text);
  if (width < 1 || width > maxWidth) return null;
  // System fallback fonts can extend beyond Inter's ascent or descent.
  const { actualBoundingBoxAscent, actualBoundingBoxDescent } = context.measureText(text);
  const top = Math.ceil(actualBoundingBoxAscent);
  const bottom = HEIGHT - Math.ceil(actualBoundingBoxDescent);
  const preferred = BASELINE + Math.round((fontPx - 16) / 2);
  const baseline =
    top <= bottom ? Math.min(Math.max(preferred, top), bottom) : Math.round((top + bottom) / 2);
  context.fillText(text, left, baseline);
  const { data } = context.getImageData(0, 0, width, HEIGHT);
  const stride = Math.ceil(width / 4);
  const pixels = new Array(stride * HEIGHT).fill(0);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = Math.round((data[(y * width + x) * 4 + 3] * 3) / 255);
      pixels[y * stride + (x >> 2)] |= alpha << (6 - (x % 4) * 2);
    }
  }
  return { width, pixels };
}

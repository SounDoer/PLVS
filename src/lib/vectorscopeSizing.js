// Inter tabular digits and signs advance just under 0.65em each.
// Reserve five glyphs for -1, 0 and +1, plus two 1em gaps.
export const VECTOR_CORRELATION_MIN_EM = 5 * 0.65 + 2;
// Reserve the largest Dock horizontal inset so the minimum never depends on height.
export const VECTOR_DOCK_PAD_X_PX = 8;

export function vectorDockMinWidth(axisFontPx, showAxes = true) {
  // Three reference dots (4 CSS px each), with an axis-font-sized gap between them.
  if (!showAxes) return Math.ceil(3 * 4 + 2 * axisFontPx + 2 * VECTOR_DOCK_PAD_X_PX);
  return Math.ceil(axisFontPx * VECTOR_CORRELATION_MIN_EM + 2 * VECTOR_DOCK_PAD_X_PX);
}

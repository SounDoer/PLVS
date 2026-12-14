/**
 * Backing-store pixels per CSS pixel, per axis, read from the canvas itself.
 *
 * Visual sizes in PLVS are CSS px (see "Screen-space sizes" in docs/architecture.md). The global
 * devicePixelRatio is the wrong conversion wherever a backing store is capped, and the Waveform caps
 * width only, so the two axes can differ.
 */
export function canvasCssScale(canvas) {
  return {
    x: canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth : 1,
    y: canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1,
  };
}

export const HIST_SAMPLE_SEC = 0.1;
export const VISUAL_HIST_SAMPLE_SEC = 0.04;

// The duration belongs to the viewport, independent of how many rows have arrived.
export function historyWindowBounds(endMs, visibleSamples, sampleMs) {
  return { startMs: endMs - Math.max(1, visibleSamples) * sampleMs, endMs };
}

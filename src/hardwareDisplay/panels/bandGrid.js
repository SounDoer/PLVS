import { matchesGrid, saveGrid } from "../../lib/displayRows.js";

// Four byte planes plus metadata and peak labels fit one 4096-byte PanelData frame.
// Only the wire grid is uniform. Keep measurements and Hold on their native FFT grid.
const MAX_POINTS = 958;
const plans = new Map();

/**
 * `Math.max` that skips an unavailable (NaN) sample, so one missing value in a dense bin cannot
 * hide the bin's peak. A bin with no available sample stays NaN and sits at the bottom, as on the
 * desktop.
 */
function strongestAvailable(a, b) {
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return Math.max(a, b);
}

export function deviceBandGrid(centers, { min, max }) {
  if (centers.length < 2) return { x: [0, 1], project: (values) => values };
  const key = [min, max, centers.length].join("|");
  const previous = plans.get(key);
  if (matchesGrid(previous, centers)) return previous.grid;
  function remember(grid) {
    if (plans.size >= 16) plans.delete(plans.keys().next().value);
    plans.set(key, { ...saveGrid(centers), grid });
    return grid;
  }

  const lo = Math.log10(min);
  const span = Math.log10(max) - lo;
  const positions = Array.from(centers, (hz) => (Math.log10(hz) - lo) / span);
  const first = positions[0],
    last = positions.at(-1);
  // A log-uniform source already satisfies the wire contract.
  if (
    positions.length <= MAX_POINTS &&
    positions.every(
      (x, i) => Math.abs(x - first - ((last - first) * i) / (positions.length - 1)) < 1e-8
    )
  ) {
    return remember({ x: [first, last], project: (values) => values });
  }
  const start = Math.max(0, first),
    end = Math.min(1, last);
  if (end <= start) return { x: [0, 1], project: () => [] };
  const pitch = (end - start) / (MAX_POINTS - 1);
  const bins = Array.from({ length: MAX_POINTS }, () => ({ from: -1, to: -1, mix: 0 }));
  for (let i = 0; i < positions.length; i++) {
    const x = positions[i];
    if (x < start || x > end) continue;
    const bin = bins[Math.round((x - start) / pitch)];
    if (bin.from < 0) bin.from = i;
    bin.to = i + 1;
  }
  let left = 0;
  for (let j = 0; j < bins.length; j++) {
    const bin = bins[j];
    if (bin.from >= 0) continue;
    const x = start + j * pitch;
    while (left + 2 < positions.length && positions[left + 1] < x) left++;
    bin.from = left;
    bin.mix = Math.max(
      0,
      Math.min(1, (x - positions[left]) / (positions[left + 1] - positions[left]))
    );
  }

  // Keep the strongest native peak in dense bins. Interpolate sparse spans in
  // log frequency, never bridging a gated Stereo Map sample.
  function project(
    values,
    stronger = strongestAvailable,
    interpolate = (a, b, t) => a + (b - a) * t
  ) {
    return bins.map(({ from, to, mix }) => {
      let value = values[from];
      if (to < 0) return interpolate(value, values[from + 1], mix);
      for (let i = from + 1; i < to; i++) value = stronger(value, values[i]);
      return value;
    });
  }
  return remember({ x: [start, end], project });
}

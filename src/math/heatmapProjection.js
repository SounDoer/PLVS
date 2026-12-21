import { SPECTRUM_BANK_MIN_DB, SPECTRUM_TILT_PIVOT_HZ } from "./spectrumMath.js";

// In canonical canvas coordinates high frequencies are at the top. Split the
// log axis halfway between row anchors, so each visible center belongs to one row.
export function heatmapProjection(bands, height, minHz, maxHz, tilt = 0, intervals = height) {
  const span = Math.log(maxHz / minHz);
  const rows = Array.from({ length: height }, () => ({ first: -1, end: -1, mix: 0, hz: 0 }));
  const offsets = new Float64Array(bands.length);
  let first = -1,
    last = -1;
  for (let i = 0; i < bands.length; i++) {
    const hz = bands[i].fCenter;
    offsets[i] = tilt * Math.log2(hz / SPECTRUM_TILT_PIVOT_HZ);
    if (hz < minHz || hz > maxHz) continue;
    if (first < 0) first = i;
    last = i;
    const row = rows[Math.min(height - 1, Math.round((intervals * Math.log(maxHz / hz)) / span))];
    if (row.first < 0) row.first = i;
    row.end = i + 1;
  }
  // If zoom leaves no centers in view, interpolate between the bracketing
  // samples. Otherwise clamp at the first and last visible centers.
  if (first < 0) {
    first = 0;
    last = bands.length - 1;
  }
  let hi = last;
  for (let j = 0; j < height; j++) {
    const row = rows[j];
    if (row.first >= 0) continue;
    const hz = maxHz * Math.exp((-j * span) / intervals);
    while (hi > first && bands[hi - 1].fCenter >= hz) hi--;
    const lo = Math.max(first, hi - 1);
    row.first = lo;
    row.hz = Math.max(bands[lo].fCenter, Math.min(hz, bands[hi].fCenter));
    row.mix =
      hi === lo
        ? 0
        : Math.log(row.hz / bands[lo].fCenter) / Math.log(bands[hi].fCenter / bands[lo].fCenter);
  }
  return { bands, rows, offsets };
}

function level(snap, k) {
  return typeof snap.dbAt === "function" ? snap.dbAt(k) : snap.dbList[k];
}

// Return the tilted display value. Hover uses the same winner and checks validity before Tilt.
export function heatmapLevel(plan, snap, y, reading) {
  const row = plan.rows[y];
  const { offsets, bands } = plan;
  let winner = row.first;
  let raw = level(snap, winner);
  let db = raw + offsets[winner];
  if (row.end < 0) {
    if (row.mix > 0) {
      raw += (level(snap, winner + 1) - raw) * row.mix;
      db = raw + offsets[winner] + (offsets[winner + 1] - offsets[winner]) * row.mix;
    }
  } else {
    for (let k = winner + 1; k < row.end; k++) {
      const value = level(snap, k);
      const candidate = value + offsets[k];
      if (candidate > db) {
        winner = k;
        db = candidate;
        raw = value;
      }
    }
  }
  if (reading) {
    reading.hz = row.hz || bands[winner].fCenter;
    reading.db = raw > SPECTRUM_BANK_MIN_DB ? db : NaN;
  }
  return db;
}

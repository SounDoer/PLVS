export const DECAY_HOLD_MS = 1000;
const DRAG_MS = 500;
const DELAY_MS = DRAG_MS * Math.LN2;

// Integral of tanh(t / tau), the velocity under quadratic drag relative to
// terminal speed. Use the asymptote once the correction is below precision.
function dragDistance(ms) {
  return DRAG_MS * Math.log(Math.cosh(ms / DRAG_MS));
}

// Hundreds of bands share the same row timestamps during history replay.
// Cache whole milliseconds only. Animation frames retain sub-ms precision.
const distances = new Float64Array(20 * DRAG_MS);
function travel(ms) {
  if (ms <= 0) return 0;
  if (ms >= distances.length) return ms - DELAY_MS;
  if (!Number.isInteger(ms)) return dragDistance(ms);
  return (distances[ms] ||= dragDistance(ms));
}

// Fixed visual reference, independent of zoom: 60 dB spans the same time
// as the full -1 to +1 range of Position and Correlation.
const UNITS_PER_DB = 2 / 60;
export const DB_PER_MS = 18 / 1000;
export const UNIT_PER_MS = DB_PER_MS * UNITS_PER_DB;

// Work in the outward direction. Negate both inputs for a lower edge.
// Integrate only the part of this frame after expiry, then stop at the trace.
export function decayToward(held, live, until, previous, now, rate = DB_PER_MS) {
  if (live >= held) return live;
  if (now <= until || now <= previous || !rate) return held;
  const distance = (travel(now - until) - travel(previous - until)) * rate;
  return Math.max(live, held - distance);
}

// The initial acceleration costs at most tau * ln(2) relative to terminal speed.
export function decayWindow(span, rate = DB_PER_MS) {
  return DECAY_HOLD_MS + DELAY_MS + span / rate;
}

// Each Live panel starts independently. Before a slab overwrites a missed
// measurement, advance paused panels privately. An active panel normally
// consumes the row first, so it pays no second replay. Weak references keep
// the intake from retaining panels after a layout change or a local clear.
export class DecayFollowers {
  cursors = new Set();
  track(cursor, state, version, copy, step) {
    if (!cursor) {
      cursor = { copy, step, owner: this };
      this.cursors.add(new WeakRef(cursor));
    }
    cursor.state = state;
    cursor.version = version;
    cursor.pending = null;
    return cursor;
  }
  beforeAppend(history) {
    for (const ref of this.cursors) {
      const cursor = ref.deref();
      if (!cursor) {
        this.cursors.delete(ref);
        continue;
      }
      if (cursor.version === history.version || !history.length) continue;
      const row = history.rowAt(history.length - 1);
      if (row && Number.isFinite(row.timestampMs)) {
        cursor.pending = cursor.step(cursor.pending ?? cursor.copy(cursor.state), row);
      }
      cursor.version = history.version;
    }
  }
}

export function copyDecayPlane(plane) {
  return plane ? { values: plane.values.slice(), until: plane.until.slice() } : null;
}

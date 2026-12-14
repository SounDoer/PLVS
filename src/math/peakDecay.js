import { historyTimestampAt } from "../lib/historyTimestamps.js";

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

// Match 20 dB and 0.70 of directional travel in 2.15 s after the hold.
const REFERENCE = travel(2150);
export const DB_PER_MS = 20 / REFERENCE;
export const UNIT_PER_MS = 0.7 / REFERENCE;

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

// Walk back from the selected row so even a long pause in a full ring only
// visits rows that can still contribute. Never cross a panel's reset boundary.
export function decayStart(history, index, duration, earliest = 0) {
  const cutoff = historyTimestampAt(history, index) - duration;
  while (index > earliest && historyTimestampAt(history, index - 1) >= cutoff) index--;
  return index;
}

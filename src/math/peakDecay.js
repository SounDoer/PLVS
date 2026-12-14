import { historyTimestampAt } from "../lib/historyTimestamps.js";

// Measurement time in ms. The integral of the velocity ramp lets a slow frame
// cross both boundaries without charging a whole frame at the final speed.
export const DECAY_HOLD_MS = 1000;
export const DB_PER_MS = 10 / 1000;
export const UNIT_PER_MS = 0.35 / 1000;
const RAMP_MS = 300;
const LANDING_MS = 150;

function travel(ms) {
  if (ms <= 0) return 0;
  return ms < RAMP_MS ? (ms * ms) / (2 * RAMP_MS) : ms - RAMP_MS / 2;
}

// Work in the outward direction. Negate both inputs for a lower edge.
// In the last 150 ms of travel, match the incoming speed with an exponential
// approach. Snap the sub-millisecond remainder so idle animations can stop.
export function decayToward(held, live, until, previous, now, rate = DB_PER_MS) {
  if (live >= held) return live;
  if (now <= until || now <= previous || !rate) return held;
  const distance = (travel(now - until) - travel(previous - until)) * rate;
  const zone = rate * LANDING_MS;
  const gap = held - live;
  if (gap - distance >= zone) return held - distance;
  const remaining = Math.min(gap, zone) * Math.exp((Math.max(0, gap - zone) - distance) / zone);
  return remaining < rate ? live : live + remaining;
}

// Include acceleration and the full tail down to the snap threshold.
export function decayWindow(span, rate = DB_PER_MS) {
  return DECAY_HOLD_MS + RAMP_MS / 2 + span / rate + LANDING_MS * Math.log(LANDING_MS);
}

// Walk back from the selected row so even a long pause in a full ring only
// visits rows that can still contribute. Never cross a panel's reset boundary.
export function decayStart(history, index, duration, earliest = 0) {
  const cutoff = historyTimestampAt(history, index) - duration;
  while (index > earliest && historyTimestampAt(history, index - 1) >= cutoff) index--;
  return index;
}

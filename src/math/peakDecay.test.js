import { expect, it } from "vitest";
import { DB_PER_MS, UNIT_PER_MS, decayToward } from "./peakDecay.js";

it.each([DB_PER_MS, UNIT_PER_MS])(
  "integrates the attack, ramp and soft landing at %s per ms",
  (rate) => {
    const start = rate * 1000;
    const at = (now) => decayToward(start, 0, 1000, 0, now, rate);
    expect(at(1000)).toBe(start);
    expect(at(1150)).toBeCloseTo(start - rate * 37.5, 10);
    expect(at(1300)).toBeCloseTo(start - rate * 150, 10);
    expect(at(2000)).toBeCloseTo(rate * 150, 10);
    expect(at(2150)).toBeCloseTo((rate * 150) / Math.E, 10);
    expect(at(3000)).toBe(0);
    let held = start,
      last = 0;
    for (const now of [300, 1050, 1190, 1510, 1971, 2040, 2200, 2220, 2400, 3000]) {
      held = decayToward(held, 0, 1000, last, now, rate);
      expect(held).toBeCloseTo(at(now), 10);
      last = now;
    }
    expect(decayToward(held, start, 4000, last, last, rate)).toBe(start);
  }
);

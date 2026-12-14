import { expect, it } from "vitest";
import { DB_PER_MS, UNIT_PER_MS, decayToward, decayWindow } from "./peakDecay.js";

it.each([
  [DB_PER_MS, 18],
  [UNIT_PER_MS, 0.63],
])("matches the selected terminal speed of %s per ms", (rate, speed) => {
  const start = 2 * speed;
  const at = (now) => decayToward(start, 0, 1000, 0, now, rate);
  expect(at(1000)).toBe(start);
  expect(rate * 1000).toBeCloseTo(speed, 12);
  expect(at(10000000)).toBe(0);
  let held = start,
    last = 0;
  for (const now of [20, 950, 1000, 1016.67, 1190, 1300, 2100, 3150, 3640, 4700, 5200]) {
    held = decayToward(held, 0, 1000, last, now, rate);
    const expected = speed * 0.5 * Math.log(Math.cosh(Math.max(0, now - 1000) / 500));
    expect(held).toBeCloseTo(Math.max(0, start - expected), 11);
    expect(held).toBeCloseTo(at(now), 11);
    last = now;
  }
  expect(at(decayWindow(start, rate))).toBeCloseTo(0, 10);
  expect(decayToward(held, start, 4000, last, last, rate)).toBe(start);
});

it("accelerates from rest, stays within terminal speed and stops at the live value", () => {
  const at = (t) => decayToward(0, -120, 0, 0, t);
  const steps = [0, 250, 500, 1000, 3000, 6000].map((t) => at(t) - at(t + 50));
  for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1]);
  expect(steps.at(-1)).toBeLessThanOrEqual(DB_PER_MS * 50);
  expect(decayToward(-6, -46, 1000, 0, 3568)).toBeGreaterThan(-46);
  expect(decayToward(-6, -46, 1000, 0, 3570)).toBe(-46);
  expect(decayToward(-6, -26, 1000, 0, 3600000)).toBe(-26);
  expect(decayToward(-6, -26, 1000, 2000, 2000)).toBe(-6);
  expect(decayToward(-6, -26, 1000, 0, 3600000, 0)).toBe(-6);
});

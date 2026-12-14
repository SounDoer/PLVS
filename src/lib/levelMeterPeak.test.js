import { it, expect } from "vitest";
import { createPeakEnvelope, registerPeakEnvelope, peakCheckpoint } from "./levelMeterPeak.js";

it.each([
  ["slow", 12],
  ["medium", 24],
  ["fast", 48],
])("attacks in one frame and releases at %s regardless of cadence", (speed, rate) => {
  for (const times of [[500], [20, 39, 61, 82, 122, 500]]) {
    const env = createPeakEnvelope();
    const step = (value, time) => env.advance([value], speed, "decay", time)[0];
    step(-60, 0);
    expect(step(-3, 100).bar).toBe(-3);
    for (const time of times) step(-80, 100 + time);
    expect(step(-80, 600).bar).toBeCloseTo(-3 - rate / 2);
    expect(step(-80, 3099).line).toBe(-3);
    expect(step(-80, 3350).line).toBeCloseTo(-3 - rate / 4);
  }
});
it("restarts on a higher peak and accepts a new hit during fall", () => {
  const env = createPeakEnvelope();
  const step = (value, time) => env.advance([value], "medium", "decay", time)[0];
  step(-10, 0);
  step(-4, 2500);
  expect(step(-20, 5400).line).toBe(-4);
  expect(step(-9, 6000).line).toBe(-9);
  expect(step(-40, 8800).line).toBe(-9);
});
it("holds across silence and resets only this panel's lines, including on the link", () => {
  const env = createPeakEnvelope();
  const unregister = registerPeakEnvelope("a", env);
  env.advance([-6, -10], "slow", "hold", 10);
  env.advance([-50, -42], "slow", "hold", 5010);
  expect(peakCheckpoint("a")).toEqual([-50, -6, -1, -42, -10, -1]);
  env.resetHold();
  expect(peakCheckpoint("a")).toEqual([-50, null, 0, -42, null, 0]);
  unregister();
  expect(peakCheckpoint("a")).toBeUndefined();
});

it("expires the numeric hold without reporting the animated release as a measurement", () => {
  const env = createPeakEnvelope();
  const step = (value, time) => env.advance([value], "medium", "decay", time)[0];
  step(-3, 0);
  expect(step(-30, 2999).held).toBe(-3);
  expect(step(-30, 3000).held).toBeUndefined();
  expect(step(-30, 3250)).toMatchObject({ line: -9, captured: -3, held: undefined });
  expect(step(-7, 3260)).toMatchObject({ captured: -7, held: -7 });
});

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
    expect(step(-80, 1099).line).toBe(-3);
    expect(step(-80, 1400).line).toBeCloseTo(-4.531218, 5);
  }
});
it("checkpoints the elapsed acceleration separately for each channel", () => {
  const env = createPeakEnvelope();
  env.advance([-3, -50], "slow", "decay", 100);
  env.advance([-60, -6], "fast", "decay", 1400);
  const ages = [];
  const checkpoint = env.checkpoint(1400, ages);
  expect(ages).toEqual([300, 0]);
  expect(checkpoint[1]).toBeCloseTo(-4.531218, 5);
  expect(checkpoint[5]).toBe(1000);
});

it("restarts on a higher peak and accepts a new hit during fall", () => {
  const env = createPeakEnvelope();
  const step = (value, time) => env.advance([value], "medium", "decay", time)[0];
  step(-10, 0);
  step(-4, 2500);
  expect(step(-20, 3400).line).toBe(-4);
  expect(step(-20, 4100).line).toBeCloseTo(-9.343201, 5);
  expect(step(-7, 4110).line).toBe(-7);
  expect(step(-40, 5000).line).toBe(-7);
});
it("uses the shared session maxima for Hold checkpoints, including across silence", () => {
  const env = createPeakEnvelope();
  const unregister = registerPeakEnvelope("a", env);
  env.advance([-6, -10], "slow", "hold", 10, true, [-6, -10]);
  env.advance([-50, -42], "slow", "hold", 5010, true, [-6, -10]);
  expect(peakCheckpoint("a")).toEqual([-50, -6, -1, -42, -10, -1]);
  env.advance([-50, -42], "slow", "hold", 5010, false, []);
  expect(peakCheckpoint("a")).toEqual([-50, null, 0, -42, null, 0]);
  unregister();
  expect(peakCheckpoint("a")).toBeUndefined();
});

it("expires the numeric hold without reporting the animated release as a measurement", () => {
  const env = createPeakEnvelope();
  const step = (value, time) => env.advance([value], "medium", "decay", time)[0];
  step(-3, 0);
  expect(step(-30, 999).held).toBe(-3);
  expect(step(-30, 1000).held).toBeUndefined();
  expect(step(-30, 1300)).toMatchObject({
    line: expect.closeTo(-4.531218, 5),
    captured: -3,
    held: undefined,
  });
  expect(step(-3, 1310)).toMatchObject({ captured: -3, held: -3 });
});

it.each([30, 60, 90, 120, 144, 240])("keeps draws and checkpoints read-only at %i Hz", (hz) => {
  const env = createPeakEnvelope();
  env.advance([-80, -2], "medium", "decay", 0);
  env.advance([-2, -80], "medium", "decay", 100);
  for (let i = 1; (i * 1000) / hz < 20; i++) {
    const now = 100 + (i * 1000) / hz;
    expect(env.sample(now)[0].bar).toBe(-2);
    expect(env.checkpoint(now)[1]).toBe(-2);
  }
  env.advance([-80, -80], "medium", "decay", 120);
  expect(env.sample(120)[0].bar).toBeCloseTo(-2.48, 8);
  expect(env.checkpoint(600)[0]).toBeCloseTo(-14, 8);
  expect(env.sample(3100)[0].held).toBeUndefined();
  expect(env.sample(1400)[0].line).toBeCloseTo(-3.531218, 5);
});

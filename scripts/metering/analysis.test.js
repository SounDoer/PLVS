import { describe, expect, it } from "vitest";
import { createAnalysis } from "./analysis.mjs";
import { dft, dftTarget, power, scopeReference, stereoReference } from "./analysisReference.mjs";
import { evaluate, summarize } from "./report.mjs";

describe("analysis references", () => {
  it("uses the last symmetric window, single-sided gain and undoubled DC and Nyquist", () => {
    const impulse = [99, 0, 0, 1, 0];
    // The nonzero sample has Hann weight 3/4.
    expect(dft(impulse, 4, 0).re).toBeCloseTo(3 / 16, 12);
    expect(dft(impulse, 4, 1).re).toBeCloseTo(-3 / 8, 12);
    expect(power(dft(impulse, 4, 2))).toBeCloseTo((3 / 16) ** 2, 12);
    expect(() => dft([], 4, 0)).toThrow(/Incomplete/);
  });

  it.each([44100, 48000])("uses every pair in the last 300 ms for correlation at %i Hz", (rate) => {
    const frames = 0.3 * rate;
    const left = new Float32Array(frames + 1).fill(1);
    const right = left.map((_, i) => (i % 2 ? -1 : 1));
    expect(scopeReference(left, right, rate)).toBe(0);
    expect(scopeReference(left.subarray(0, 3), right.subarray(0, 3), rate)).toBeCloseTo(1 / 3, 12);
  });

  it("distinguishes left dominance from phase cancellation at the active frequency", () => {
    const left = Float32Array.from({ length: 4096 }, (_, i) => Math.sin((Math.PI * i) / 16));
    const ref = stereoReference(
      left,
      left.map((x) => -x * 0.5),
      48000,
      1500
    );
    expect(ref.position).toBeCloseTo(0.6, 10);
    expect(ref.correlation).toBeCloseTo(-1, 10);
    expect(ref.monoLossDb).toBeCloseTo(-20 * Math.log10(3), 10);
  });

  it("uses the same near-zero reference on arm64 and x64 and blocks calculation drift", () => {
    const target = (value) => dftTarget("stereo/phase-90", "c", value, 0.0000012493896861541804);
    expect(target(-9.027905460199092e-11)).toBe(-9.02790546561878e-11);
    expect(target(-9.02790546561878e-11)).toBe(-9.02790546561878e-11);
    expect(() => target(0)).toThrow(/reference drift/);
    expect(() => target(NaN)).toThrow(/reference drift/);
  });

  const { cases } = createAnalysis();
  const observations = (item) =>
    Object.fromEntries(item.checks.map(({ metric, expected }) => [metric, expected]));
  it("retains all checks including nulls and cancellation after a report round trip", () => {
    const rows = cases.map((item) => evaluate(item, observations(item), item.input));
    const totals = summarize(cases, JSON.parse(JSON.stringify(rows)));
    expect(totals.pass).toBe(cases.length);
    expect(totals.blocked).toBe(0);
  });

  it.each([
    ["calibration", "rust", 16],
    ["spectrum/48000/on-bin", "peak near 1500 Hz", 1501],
    ["spectrum/48000/on-bin", "windowPower", 0.16],
    ["stereo/unequal", "position", -0.6],
    ["stereo/phase-180", "monoLossDb", 0],
    ["stereo/phase-180", "c", 0.062],
    ["stereo/fade-61", "historyOpacity", 0.1],
    ["spatial/lfe-only", "visible/0", true],
    ["spatial/height-only", "centre/1/1", 0],
    ["dialogue/live", "dialogueCoveragePercent", 100],
    ["dialogue/file", "loudnessToDialogueRatioLu", 0],
  ])("rejects an incorrect %s reading for %s", (id, metric, wrong) => {
    const item = cases.find((row) => row.id === id);
    const result = evaluate(item, { ...observations(item), [metric]: wrong }, item.input);
    expect(result.checks.filter((check) => check.status === "fail").map((c) => c.metric)).toEqual([
      metric,
    ]);
  });
});

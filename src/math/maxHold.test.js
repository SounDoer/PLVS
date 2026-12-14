import { expect, it } from "vitest";
import {
  liveStereoPeaks,
  polarDecay,
  polarDecayAt,
  stereoDecayAt,
  stereoPeaks,
} from "./maxHold.js";

const row = (value) => ({ points: [{ value, opacity: 1, state: "finite" }], values: [value] });

it("retains a polar peak for 300 ms then falls at 24 dB per second independent of cadence", () => {
  for (const times of [[1300], [200, 300, 450, 900, 1300]]) {
    let s = polarDecay(null, [1], 0);
    for (const time of times) s = polarDecay(s, [0], time);
    expect(s.values[0]).toBeCloseTo(10 ** (-24 / 20), 8);
    expect(polarDecay(s, [0.5], 1310).values[0]).toBe(0.5);
  }
});

it("starts a new panel interval when switching from Decay to Hold or rewinding", () => {
  let state = stereoPeaks(null, "position", "decay", row(-1), 0);
  state = stereoPeaks(state, "position", "decay", row(0.75), 800);
  expect(state.values).toEqual({ minimum: [-0.5], maximum: [0.75] });
  state = stereoPeaks(state, "position", "hold", row(0.25), 900);
  expect(state.values).toEqual({ minimum: [0.25], maximum: [0.25] });
  state = stereoPeaks(state, "position", "hold", row(-1), 8000);
  expect(state.values).toEqual({ minimum: [-1], maximum: [0.25] });
  expect(stereoPeaks(state, "position", "hold", row(0), 0).values).toEqual({
    minimum: [0],
    maximum: [0],
  });
  expect(stereoPeaks(state, "position", "off", row(0), 1)).toBeNull();
});

it.each([
  ["correlation", -1, 1, -0.5],
  ["msRatioDb", 10, -16, -2],
  ["monoLossDb", -24, 0, -12],
])("reconstructs %s Decay only through the selected row", (mode, start, end, held) => {
  const data = [start, end, start].map((value, i) => ({
    timestampMs: 800 * i,
    derivedForMode: () => row(value),
  }));
  const range = { lowerBound: -48, upperBound: 24 };
  const side = (values) =>
    mode === "monoLossDb" ? values : mode === "correlation" ? values.minimum : values.maximum;
  expect(side(stereoDecayAt(data, 1, mode, range))).toEqual([held]);
  expect(side(stereoDecayAt(data, 0, mode, range))).toEqual([start]);
});
it("does not pick up a later polar peak or mutate an earlier reconstruction", () => {
  const data = [
    { timestampMs: 0, pairs: [0, 0] },
    { timestampMs: 40, pairs: [1, 1] },
  ];
  expect(Math.max(...polarDecayAt(data, 1))).toBeGreaterThan(0);
  expect(Math.max(...polarDecayAt(data, 0))).toBe(0);
});

it("replays skipped measurements independently for panels sharing a full history", () => {
  const history = {
    epoch: 1,
    version: 2,
    length: 2,
    rowAt: (i) => ({ timestampMs: 100 + i, derivedForMode: () => row(i ? 0 : -1) }),
    timestampAt: (i) => 100 + i,
  };
  const read = (prev) =>
    liveStereoPeaks(prev, history, "key", "correlation", "hold", {}, row(0), 101);
  const first = read(null);
  history.version += 2;
  const a = read(first);
  const b = read(null);
  expect(a.state.values.minimum).toEqual([-1]);
  expect(b.state.values.minimum).toEqual([0]);
  history.epoch++;
  expect(read(a).state.values.minimum).toEqual([0]);
});

it("waits 300 ms in measurement time, then releases both signs through silence without promoting a faded sample", () => {
  const quiet = { points: [{ value: 1, opacity: 0.9, state: "finite" }], values: [1] };
  const step = (s, data, t) => stereoPeaks(s, "correlation", "decay", data, t);
  const s = step(null, row(-0.8), 0);
  step(s, row(0.6), 0);
  for (const time of [0, 0, 300])
    expect(step(s, quiet, time).values).toEqual({ minimum: [-0.8], maximum: [0.6] });
  step(s, quiet, 800);
  expect(s.values.minimum[0]).toBeCloseTo(-0.3);
  expect(s.values.maximum[0]).toBeCloseTo(0.1);
  expect(step(s, quiet, 1200).values).toEqual({ minimum: [null], maximum: [null] });
});

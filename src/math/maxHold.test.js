import { VectorscopeHistorySlab } from "../lib/VectorscopeHistorySlab.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "../lib/historyChunkConfig.js";
import { expect, it } from "vitest";
import {
  liveStereoPeaks,
  livePolarDecay,
  polarDecay,
  polarDecayAt,
  stereoDecayAt,
  stereoPeaks,
} from "./maxHold.js";

const row = (value) => ({ points: [{ value, opacity: 1, state: "finite" }], values: [value] });

it("restarts Polar Decay when the falling peak reaches a transient within a frame", () => {
  let state = polarDecay(null, [1], 0);
  const transient = 10 ** (-8 / 20);
  state = polarDecay(state, [0], 1700);
  expect(state.values[0]).toBeGreaterThan(transient);
  state = polarDecay(state, [transient], 1800);
  expect(polarDecay(state, [0], 2800).values[0]).toBe(transient);
  expect(polarDecay(state, [0], 2900).values[0]).toBeLessThan(transient);
});

it("recovers a skipped polar transient without extending the timer by the fan window", () => {
  const rows = [0, 40, 2190].map((timestampMs) => ({
    timestampMs,
    pairs: timestampMs === 40 ? [1, 1] : [0, 0],
  }));
  const history = { version: 1, length: 1, rowAt: (i) => rows[i] };
  const envelope = new Float64Array(64);
  const first = livePolarDecay(null, history, [rows[0]], envelope, 0);
  history.version = history.length = 3;
  const live = livePolarDecay(first, history, [rows[2]], envelope, 2190);
  expect(live.values).toEqual(polarDecayAt(rows, 2));
  expect(Math.max(...live.values)).toBeCloseTo(Math.SQRT2 * 10 ** (-14.55169024 / 20));
});

it("tracks dB beyond the viewport while limiting perfect cancellation to the full scale", () => {
  const clipped = { ...row(-12), values: [-48] };
  const state = stereoPeaks(null, "monoLossDb", "decay", clipped, 0);
  expect(stereoPeaks(state, "monoLossDb", "decay", row(0), 2150).values[0]).toBeCloseTo(
    -33.44831,
    5
  );
  expect(stereoPeaks(state, "monoLossDb", "decay", row(-Infinity), 2190).values).toEqual([-60]);
});

it("retains a polar peak for 1 s then falls at the shared dB rate independent of cadence", () => {
  for (const times of [[2150], [200, 1000, 1150, 1300, 2150]]) {
    let s = polarDecay(null, [1], 0);
    for (const time of times) s = polarDecay(s, [0], time);
    expect(s.values[0]).toBeCloseTo(10 ** (-14.55169024 / 20), 8);
    expect(polarDecay(s, [0.5], 2160).values[0]).toBe(0.5);
  }
});

it("starts a new panel interval when switching from Decay to Hold or rewinding", () => {
  let state = stereoPeaks(null, "position", "decay", row(-1), 0);
  state = stereoPeaks(state, "position", "decay", row(0.75), 800);
  expect(state.values).toEqual({ minimum: [-1], maximum: [0.75] });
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
  ["correlation", -1, 1, -0.51494365855],
  ["msRatioDb", 10, -16, -4.55169024346],
  ["monoLossDb", -24, 0, -9.44830975654],
])("reconstructs %s Decay only through the selected row", (mode, start, end, held) => {
  const data = [start, end, start].map((value, i) => ({
    timestampMs: 2150 * i,
    derivedForMode: () => row(value),
  }));
  const range = { lowerBound: -48, upperBound: 24 };
  const side = (values) =>
    mode === "monoLossDb" ? values : mode === "correlation" ? values.minimum : values.maximum;
  expect(side(stereoDecayAt(data, 1, mode, range))[0]).toBeCloseTo(held, 10);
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

it("waits 1 s in measurement time, then releases both signs through silence without promoting a faded sample", () => {
  const quiet = { points: [{ value: 1, opacity: 0.9, state: "finite" }], values: [1] };
  const step = (s, data, t) => stereoPeaks(s, "correlation", "decay", data, t);
  const s = step(null, row(-0.8), 0);
  step(s, row(0.6), 0);
  for (const time of [0, 0, 1000])
    expect(step(s, quiet, time).values).toEqual({ minimum: [-0.8], maximum: [0.6] });
  step(s, quiet, 2150);
  expect(s.values.minimum[0]).toBeCloseTo(-0.314944, 5);
  expect(s.values.maximum[0]).toBeCloseTo(0.114944, 5);
  expect(step(s, quiet, 4200).values).toEqual({ minimum: [null], maximum: [null] });
});

it.each(["decay", "hold"])(
  "keeps a single new checkpoint before a quieter live frame in %s",
  (choice) => {
    const history = {
      epoch: 1,
      version: 1,
      length: 1,
      rowAt: () => ({ timestampMs: 100, derivedForMode: () => row(-1) }),
      timestampAt: () => 100,
    };
    const read = (prev) =>
      liveStereoPeaks(prev, history, "key", "correlation", choice, {}, row(0), 100);
    const first = read(null);
    history.version++;
    expect(read(first).state.values.minimum).toEqual([-1]);
    expect(read(null).state.values.minimum).toEqual([0]);
  }
);

it("does not revive a suppressed Polar transient when scrubbing past the old replay cutoff", () => {
  const rows = Array.from({ length: 411 }, (_, i) => ({
    timestampMs: i * 10,
    pairs: [i === 0 ? 1 : i === 300 ? 10 ** (-32 / 20) : 0, 0],
  }));
  const snap = polarDecayAt(rows, 400);
  const after = polarDecayAt(rows, 410);
  expect(Math.max(...after)).toBeLessThan(10 ** (-48 / 20));
  expect(Math.max(...after)).toBeLessThan(Math.max(...snap));
  expect(polarDecayAt(rows, 400)).toEqual(snap);
  expect(Math.max(...after)).toBeCloseTo(Math.max(...polarDecayAt([rows[0], rows[410]], 1)), 10);
});

it("seeds only a frozen Live Polar preview from history beyond the fan window", () => {
  const rows = [
    { timestampMs: 0, pairs: [1, 1] },
    { timestampMs: 400, pairs: [0, 0] },
  ];
  const view = { length: 2, version: 1, rowAt: (i) => rows[i] };
  const read = (history) =>
    livePolarDecay(null, history, [rows[1]], new Float64Array(64), 400).values;
  expect(Math.max(...read(view))).toBe(0);
  expect(read({ ...view, frozenPreview: true })).toEqual(polarDecayAt(rows, 1));
});

it("bounds Live catch-up after a long Snapshot and still records a recent transient", () => {
  let reads = 0;
  const history = {
    length: 1,
    version: 1,
    timestampAt: (i) => i * 40,
    rowAt: (i) => {
      reads++;
      return { timestampMs: i * 40, pairs: i === history.length - 2 ? [1, 1] : [0, 0] };
    },
  };
  const envelope = new Float64Array(64);
  const first = livePolarDecay(null, history, [history.rowAt(0)], envelope, 0);
  history.length = history.version = VISUAL_HISTORY_CHUNK_ROWS * 10;
  reads = 0;
  const live = livePolarDecay(first, history, [], envelope, (history.length - 1) * 40);
  expect(reads).toBeLessThanOrEqual(VISUAL_HISTORY_CHUNK_ROWS);
  expect(Math.max(...live.values)).toBeGreaterThan(1);
});

it("keeps the initial Mono Loss timer when a later transient was suppressed", () => {
  const rows = Array.from({ length: 119 }, (_, i) => ({
    timestampMs: i * 40,
    derivedForMode: () => row(i === 0 ? -60 : i === 60 ? -36 : 0),
  }));
  const history = {
    version: 1,
    length: 1,
    rowAt: (i) => rows[i],
    timestampAt: (i) => rows[i].timestampMs,
  };
  const read = (prev) =>
    liveStereoPeaks(
      prev,
      history,
      "key",
      "monoLossDb",
      "decay",
      {},
      rows[history.length - 1].derivedForMode(),
      0
    );
  const first = read(null);
  history.length = history.version = rows.length;
  expect(stereoDecayAt(rows, 118, "monoLossDb", {})[0]).toBe(0);
  expect(read(first).state.values[0]).toBe(0);
});

it("keeps Polar dwell decisions before the last chunk during a long pause", () => {
  const history = new VectorscopeHistorySlab(80, 2);
  let live, delayed;
  for (let i = 0; i <= 1041; i++) {
    const db = i === 1041 ? -16.75 : i % 20 === 1 ? -(i - 1) / 80 : -Infinity;
    history.push({ pairs: [10 ** (db / 20), 0], correlation: 0, timestampMs: i * 40 });
    const read = (prev) =>
      livePolarDecay(
        prev,
        history,
        [history.rowAt(history.length - 1)],
        new Float64Array(64),
        i * 40
      );
    live = read(live);
    if (i === 0 || i === 1041) delayed = read(delayed);
  }
  expect(delayed.values).toEqual(live.values);
  expect(delayed.values).toEqual(polarDecayAt(history.freeze(), history.length - 1));
});

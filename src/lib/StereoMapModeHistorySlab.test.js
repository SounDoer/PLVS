import { stereoDecayAt, liveStereoPeaks } from "../math/maxHold.js";
import { describe, expect, it } from "vitest";
import { StereoMapModeHistorySlab } from "./StereoMapModeHistorySlab.js";

const centers = new Float32Array([100, 1000]);

function append(slab, timestampMs, { pl = [1, 1], pr = [0.25, 1], c = [0.25, 0] } = {}) {
  slab.append({
    timestampMs,
    sampleRateHz: 48_000,
    bandCentersHz: centers,
    pl: new Float32Array(pl),
    pr: new Float32Array(pr),
    c: new Float32Array(c),
  });
}

describe("StereoMapModeHistorySlab", () => {
  it("stores selected modes in 12-bit planes and shared visibility in 4-bit", () => {
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1);

    const row = slab.rowAt(0);
    expect(row.derivedForMode("position", { lowerBound: -1, upperBound: 1 }).values[0]).toBeCloseTo(
      0.6,
      3
    );
    expect(row.derivedForMode("correlation", { lowerBound: -1, upperBound: 1 })).toBeNull();
    expect(slab.storageStats()).toMatchObject({
      retainedModes: ["position"],
      arrayTypes: { values: "Uint8Array (12-bit)", opacity: "Uint8Array (4-bit)" },
    });
  });

  it("resolves a scrubbed row's visibility from the stored plane", () => {
    // Band 1 sits about 60 dB under band 0, which puts it below the gate. A gated band carries no
    // value at all -- that is how the live path marks it too -- so it comes back invalid rather
    // than as a fully transparent point.
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1, { pl: [1, 1e-9], pr: [1, 1e-9], c: [0, 0] });

    const derived = slab.rowAt(0).derivedForMode("position", { lowerBound: -1, upperBound: 1 });

    expect(derived.points[0].opacity).toBe(1);
    expect(derived.points[1].state).toBe("invalid");
  });

  it("round-trips a band sitting inside the fade as a partial opacity", () => {
    // The ramp is the only place the 4-bit plane quantizes, so it is the only place worth pinning.
    // Band 1 is placed about 6 dB above the gate, half way up the 12 dB fade.
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1, { pl: [1, 4e-6], pr: [1, 4e-6], c: [0, 0] });

    const derived = slab.rowAt(0).derivedForMode("position", { lowerBound: -1, upperBound: 1 });

    expect(derived.points[0].opacity).toBe(1);
    expect(derived.points[1].opacity).toBeGreaterThan(0.4);
    expect(derived.points[1].opacity).toBeLessThan(0.6);
  });

  it("does not report a band as hidden before its row has been written", () => {
    // Hidden is a real state, so an unwritten band has to be distinguishable from a gated one.
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1);

    const derived = slab.rowAt(0).derivedForMode("position", { lowerBound: -1, upperBound: 1 });
    expect(derived.points[0].opacity).not.toBeUndefined();
    expect(slab.rowAt(1)).toBeUndefined();
  });

  it("no longer reports an energy figure with a scrubbed row", () => {
    // The plane stores how visible a band is, not how much energy it carries; there is no dB value
    // left to hand back, and a caller must not silently read `undefined` as a level.
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1);

    const derived = slab.rowAt(0).derivedForMode("position", { lowerBound: -1, upperBound: 1 });
    expect(derived).not.toHaveProperty("energyDb");
    expect(derived).not.toHaveProperty("fullGridPeakDb");
  });

  it("drops a deselected mode immediately and does not backfill a newly selected mode", () => {
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1);
    slab.setRetainedModes(["correlation"]);
    append(slab, 2);

    expect(slab.rowAt(0).derivedForMode("position", { lowerBound: -1, upperBound: 1 })).toBeNull();
    expect(
      slab.rowAt(0).derivedForMode("correlation", { lowerBound: -1, upperBound: 1 })
    ).toBeNull();
    expect(
      slab.rowAt(1).derivedForMode("correlation", { lowerBound: -1, upperBound: 1 }).values[0]
    ).toBeCloseTo(0.5, 3);
  });

  it("releases a frozen view without changing the live slab or another snapshot", () => {
    const slab = new StereoMapModeHistorySlab(10, ["position"]);
    append(slab, 1);
    const retired = slab.freeze();
    const kept = slab.freeze();

    retired.release();

    expect(retired.storageStats()).toMatchObject({ chunkCount: 0, retainedRows: 0 });
    expect(retired.rowAt(0)).toBeUndefined();
    expect(retired.holdAt(0)).toBeNull();
    expect(kept.timestampAt(0)).toBe(1);
    expect(slab.timestampAt(0)).toBe(1);
  });

  it("preserves both signs of Correlation and infinite M/S extremes", () => {
    const slab = new StereoMapModeHistorySlab(10, ["correlation", "msRatioDb"]);
    append(slab, 1, { pr: [1, 1], c: [-1, 1] });
    append(slab, 2, { pr: [1, 1], c: [1, -1] });
    const { values } = slab.freeze().holdAt(1);
    expect(values.correlation).toEqual({ minimum: [-1, -1], maximum: [1, 1] });
    expect(values.msRatioDb).toEqual({
      minimum: [-Infinity, -Infinity],
      maximum: [Infinity, Infinity],
    });
  });

  it("freezes packed rows and answers Hold from incremental chunk summaries", () => {
    const slab = new StereoMapModeHistorySlab(10, ["position", "correlation"]);
    append(slab, 1);
    append(slab, 2, { pl: [0.25, 1], pr: [1, 1], c: [-0.25, 0] });
    const frozen = slab.freeze();
    const held = frozen.holdAt(1);

    expect(held.values.position.minimum[0]).toBeCloseTo(-0.6, 3);
    expect(held.values.position.maximum[0]).toBeCloseTo(0.6, 3);
    expect(held.values.correlation.maximum[0]).toBeCloseTo(0.5, 3);
    expect(held.values.correlation.minimum[0]).toBeCloseTo(-0.5, 3);
    expect(frozen.storageStats()).toMatchObject({ retainedRows: 2, copiedTailRows: 2 });
  });
});

it("keeps directional timers across a frozen chunk boundary without reviving a removed mode", () => {
  const mode = "correlation",
    range = { lowerBound: -1, upperBound: 1 };
  const history = new StereoMapModeHistorySlab(3, [mode]);
  const push = (i) =>
    append(history, i * 40, { pl: [1, 1], pr: [1, 1], c: i === 1022 ? [-1, 1] : [0, 0] });
  const read = (prev) =>
    liveStereoPeaks(
      prev,
      history,
      "key",
      mode,
      "decay",
      range,
      history.rowAt(history.length - 1).derivedForMode(mode, range),
      0
    );
  push(0);
  const first = read(null);
  for (let i = 1; i <= 1025; i++) push(i);
  const frozen = history.freeze();
  expect(read(first).state.values.minimum[0]).toBeCloseTo(-1, 3);
  expect(read(null).state.values.minimum[0]).toBeCloseTo(0, 3);
  history.setRetainedModes([]);
  history.setRetainedModes([mode]);
  push(1026);
  expect(stereoDecayAt(history, 2, mode, range).minimum[0]).toBeCloseTo(0, 3);
  for (const index of [2, 0, 1]) {
    const replay = stereoDecayAt(frozen, index, mode, range);
    expect(replay.minimum[0]).toBeCloseTo(-1, 3);
    expect(replay.maximum[1]).toBeCloseTo(1, 3);
  }
});

it.each([true, false])(
  "compares packed Correlation values after a panel-local clear (paused %s)",
  (paused) => {
    const mode = "correlation",
      range = { lowerBound: -1, upperBound: 1 };
    const history = new StereoMapModeHistorySlab(80, [mode]);
    let live, delayed;
    const end = paused ? 1040 : 45;
    for (let i = 0; i <= end; i++) {
      const v = paused
        ? i % 20
          ? 0
          : (1800 - (30 * i) / 20) / 2047
        : i === 0
          ? 0.5004
          : i === 20
            ? 0.5003
            : 0;
      append(history, i * 40, { pl: [1, 1], pr: [1, 1], c: [v, 0] });
      const raw = {
        points: [
          { state: "finite", value: v, opacity: 1 },
          { state: "finite", value: 0, opacity: 1 },
        ],
        values: [v, 0],
      };
      const read = (prev) =>
        liveStereoPeaks(prev, history, "key", mode, "decay", range, raw, i * 40);
      if (i === 0 && paused) continue;
      live = read(live);
      if (i === (paused ? 1 : 0) || i === end) delayed = read(delayed);
    }
    const expected = paused
      ? 270 / 2047
      : stereoDecayAt(history.freeze(), end, mode, range).maximum[0];
    expect(live.state.values.maximum[0]).toBeCloseTo(expected, 4);
    expect(delayed.state.values.maximum[0]).toBeCloseTo(expected, 4);
  }
);

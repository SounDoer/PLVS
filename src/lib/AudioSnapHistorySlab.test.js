import { describe, expect, it } from "vitest";
import { AudioSnapHistorySlab } from "./AudioSnapHistorySlab.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";

function snap(overrides = {}) {
  return {
    momentary: -20,
    shortTerm: -22,
    mMax: -18,
    stMax: -20,
    integrated: -23,
    lra: 5,
    dialogueIntegrated: -24,
    dialogueLra: 3,
    dialoguePercent: 70,
    dialogueActiveNow: true,
    truePeakL: -1,
    truePeakR: -1.5,
    tpMax: -1,
    samplePeak: -1,
    tpL: -3,
    tpR: -3.5,
    sampleL: -3,
    sampleR: -3.5,
    samplePeakMaxL: -2.5,
    samplePeakMaxR: -3,
    peakDb: [-6, -7],
    samplePeakMaxByChannel: [-2.5, -3],
    rmsDb: [-24, -25],
    correlation: 0.75,
    sideToMidDb: -8,
    vectorscopePairX: 0,
    vectorscopePairY: 1,
    ...overrides,
  };
}

describe("AudioSnapHistorySlab", () => {
  it("reads back every field of an appended row", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap(), 1000);
    const row = slab.rowAt(0);
    expect(row.momentary).toBeCloseTo(-20, 4);
    expect(row.integrated).toBeCloseTo(-23, 4);
    expect(row.dialogueActiveNow).toBe(true);
    expect(row.dialoguePercent).toBeCloseTo(70, 4);
    expect(Array.from(row.peakDb)).toEqual([-6, -7]);
    expect(Array.from(row.samplePeakMaxByChannel)).toEqual([-2.5, -3]);
    expect(Array.from(row.rmsDb)).toEqual([-24, -25]);
    expect(row.correlation).toBeCloseTo(0.75, 4);
    expect(slab.timestampAt(0)).toBe(1000);
  });

  it("round-trips -Infinity, which the audio snap uses for 'no value'", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ momentary: -Infinity, tpMax: -Infinity }), 0);
    const row = slab.rowAt(0);
    expect(row.momentary).toBe(-Infinity);
    expect(row.tpMax).toBe(-Infinity);
  });

  it("keeps a silent channel at -Infinity rather than full scale", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ peakDb: [-Infinity, -Infinity], rmsDb: [-Infinity, -24] }), 0);
    const row = slab.rowAt(0);
    expect(Array.from(row.peakDb)).toEqual([-Infinity, -Infinity]);
    expect(Array.from(row.rmsDb)).toEqual([-Infinity, -24]);
  });

  it("round-trips a null dialoguePercent", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ dialoguePercent: null }), 0);
    expect(slab.rowAt(0).dialoguePercent).toBeNull();
  });

  it("expires the oldest rows at capacity and keeps index 0 on the window start", () => {
    const slab = new AudioSnapHistorySlab(4);
    for (let i = 0; i < 6; i += 1) slab.push(snap({ momentary: -i }), i);
    expect(slab.length).toBe(4);
    expect(slab.rowAt(0).momentary).toBeCloseTo(-2, 4);
    expect(slab.rowAt(3).momentary).toBeCloseTo(-5, 4);
  });

  it("keeps a frozen view stable while the live slab keeps growing", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ momentary: -10 }), 0);
    const frozen = slab.freeze();
    slab.push(snap({ momentary: -11 }), 100);
    expect(frozen.length).toBe(1);
    expect(frozen.rowAt(0).momentary).toBeCloseTo(-10, 4);
    expect(slab.length).toBe(2);
  });

  it("reports copiedReferences so ScalarHistoryStore stats stay numeric", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap(), 0);
    const stats = slab.freeze().storageStats();
    expect(stats.copiedReferences).toBe(0);
    expect(typeof stats.copiedTailBytes).toBe("number");
  });

  it("stores a -Infinity/null/false sentinel row for a malformed (null) snap, not buildAudioSnap's per-field defaults", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(null, 0);
    const row = slab.rowAt(0);
    expect(row.momentary).toBe(-Infinity);
    expect(row.dialogueLra).toBe(-Infinity);
    expect(row.vectorscopePairX).toBe(-Infinity);
    expect(row.vectorscopePairY).toBe(-Infinity);
    expect(row.dialoguePercent).toBeNull();
    expect(row.dialogueActiveNow).toBe(false);
    expect(Array.from(row.peakDb)).toEqual([]);
    expect(Array.from(row.rmsDb)).toEqual([]);
  });

  it("shares sealed chunks and copies only the active chunk on freeze, with rows on both sides of the boundary intact", () => {
    const slab = new AudioSnapHistorySlab(VISUAL_HISTORY_CHUNK_ROWS + 1);
    for (let index = 0; index <= VISUAL_HISTORY_CHUNK_ROWS; index += 1) {
      slab.push(snap({ momentary: -index }), index);
    }
    const frozen = slab.freeze();

    expect(frozen.storageStats()).toMatchObject({
      sharedSealedChunks: 1,
      copiedTailRows: 1,
    });
    expect(frozen.rowAt(0).momentary).toBeCloseTo(0, 4);
    expect(frozen.rowAt(VISUAL_HISTORY_CHUNK_ROWS - 1).momentary).toBeCloseTo(
      -(VISUAL_HISTORY_CHUNK_ROWS - 1),
      4
    );
    expect(frozen.rowAt(VISUAL_HISTORY_CHUNK_ROWS).momentary).toBeCloseTo(
      -VISUAL_HISTORY_CHUNK_ROWS,
      4
    );
    slab.push(snap({ momentary: -99_999 }), 99_999);
    expect(frozen.length).toBe(VISUAL_HISTORY_CHUNK_ROWS + 1);
  });

  it("carries a channel count that changes row to row through the ragged peakDb/rmsDb columns", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ peakDb: [-6, -7], rmsDb: [-24, -25] }), 0);
    slab.push(
      snap({
        peakDb: [-1, -2, -3, -4, -5, -6],
        rmsDb: [-11, -12, -13, -14, -15, -16],
      }),
      1
    );
    slab.push(snap({ peakDb: [-8, -9], rmsDb: [-28, -29] }), 2);

    expect(Array.from(slab.rowAt(0).peakDb)).toEqual([-6, -7]);
    expect(Array.from(slab.rowAt(0).rmsDb)).toEqual([-24, -25]);
    expect(Array.from(slab.rowAt(1).peakDb)).toEqual([-1, -2, -3, -4, -5, -6]);
    expect(Array.from(slab.rowAt(1).rmsDb)).toEqual([-11, -12, -13, -14, -15, -16]);
    expect(Array.from(slab.rowAt(2).peakDb)).toEqual([-8, -9]);
    expect(Array.from(slab.rowAt(2).rmsDb)).toEqual([-28, -29]);
  });

  // Regression: buildAudioSnap's peakDb/rmsDb are plain Arrays, and downstream readers
  // (App.jsx, peakChannelMath.js, VectorscopePanel.jsx, statsCatalog.js) gate on
  // Array.isArray. Wrapping the read in Array.from() before asserting -- as the other tests
  // above do -- would normalise a Float32Array into an Array and hide a type regression, so
  // this checks the container type directly, unwrapped.
  it("reads peakDb/rmsDb back as plain Arrays, not typed-array views", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ peakDb: [-6, -7], rmsDb: [-24, -25] }), 0);
    const row = slab.rowAt(0);
    expect(Array.isArray(row.peakDb)).toBe(true);
    expect(Array.isArray(row.rmsDb)).toBe(true);
  });

  it("keeps whether the loudness layout was known", () => {
    const slab = new AudioSnapHistorySlab(8);
    slab.push(snap({ loudnessLayoutKnown: false }), 100);
    slab.push(snap({ loudnessLayoutKnown: true }), 200);
    slab.push(snap(), 300);
    expect(slab.at(0).loudnessLayoutKnown).toBe(false);
    expect(slab.at(1).loudnessLayoutKnown).toBe(true);
    expect(slab.at(2).loudnessLayoutKnown).toBe(true);
    expect(slab.freeze().at(0).loudnessLayoutKnown).toBe(false);
  });

  it("keeps multichannel peakDb/rmsDb as plain Arrays after freeze, on the snapshot/scrub path", () => {
    const slab = new AudioSnapHistorySlab(8);
    const channels = [-6, -7, -8, -9, -10, -11];
    slab.push(snap({ peakDb: channels, rmsDb: channels.map((v) => v - 1) }), 0);
    const frozen = slab.freeze();
    const row = frozen.rowAt(0);
    expect(Array.isArray(row.peakDb)).toBe(true);
    expect(Array.isArray(row.rmsDb)).toBe(true);
    expect(row.peakDb).toHaveLength(6);
    expect(row.rmsDb).toHaveLength(6);
    expect(row.peakDb).toEqual(channels);
  });
});

it("retains native role mappings per historical sample and frozen snapshot", () => {
  const slab = new AudioSnapHistorySlab(8);
  const roles = ["L", "R", "generic", "LFE"];
  slab.push(snap({ autoChannelRoles: roles }), 100);
  roles[0] = "C";
  slab.push(snap({ autoChannelRoles: roles }), 200);
  const frozen = slab.freeze();
  slab.push(snap(), 300);
  expect(frozen.at(0).autoChannelRoles).toEqual(["L", "R", "generic", "LFE"]);
  expect(frozen.at(1).autoChannelRoles).toEqual(["C", "R", "generic", "LFE"]);
  expect(slab.at(2).autoChannelRoles).toBeNull();
});

it("freezes each precision flag with the corresponding session value", () => {
  const slab = new AudioSnapHistorySlab(8);
  slab.push(snap({ precisionLimited: 5, integrated: -Infinity }), 100);
  const frozen = slab.freeze();
  slab.push(snap(), 200);
  expect(frozen.at(0)).toMatchObject({ precisionLimited: 5, integrated: -Infinity });
  expect(slab.at(1).precisionLimited ?? 0).toBe(0);
});

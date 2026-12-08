import { describe, expect, it } from "vitest";
import {
  LIVE_WAVEFORM_CONTOUR_MAX_SEC,
  WaveformVisualHistorySlab,
} from "./WaveformVisualHistorySlab.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";

function row(value, timestampMs = value) {
  return {
    waveformMin: [-value, -value / 2],
    waveformMax: [value, value / 2],
    dominantFrequencyHz: [100 + value, 200 + value],
    spectralCentroidHz: [300 + value, 400 + value],
    tonality: [0.25, 0.75],
    timestampMs,
  };
}

describe("WaveformVisualHistorySlab", () => {
  it("stores fixed-width waveform metrics in columnar Float32 chunks", () => {
    const slab = new WaveformVisualHistorySlab(4, 2);
    slab.push(row(1, 1000));

    expect(slab.rowAt(0)).toMatchObject({ timestampMs: 1000 });
    expect(Array.from(slab.rowAt(0).waveformMin)).toEqual([-1, -0.5]);
    expect(slab.storageStats()).toMatchObject({
      channelCount: 2,
      valueArrayType: "Float32Array",
    });
  });

  it("allocates frequency bytes on demand, expires them and preserves frozen gaps", () => {
    const capacity = VISUAL_HISTORY_CHUNK_ROWS;
    const slab = new WaveformVisualHistorySlab(capacity, 2);
    slab.push(row(0));
    expect(slab.chunkAt(0).chunk.spatialBands).toBeUndefined();
    const bands = new Uint8Array(60).fill(1);
    bands[13] = 218;
    slab.push({ ...row(1), spatialBands: bands });
    const frozen = slab.freeze();
    expect(slab.chunkAt(1).chunk.spatialBands.byteLength).toBe(capacity * 60);
    for (let i = 0; i < capacity * 2; i++) slab.push(row(i));
    expect(slab.length).toBe(capacity);
    expect(slab.chunkAt(0).chunk.spatialBands).toBeUndefined();
    expect(frozen.rowAt(0).spatialBands).toBeUndefined();
    expect(frozen.rowAt(1).spatialBands[13]).toBe(218);
  });

  it("bounds live contour rows and clears their index without shortening visual history", () => {
    const visualCapacity = 2 * VISUAL_HISTORY_CHUNK_ROWS;
    const slab = new WaveformVisualHistorySlab(visualCapacity, 2);
    const detail = { ...row(1), waveformSubPairs: [-1, 1, -0.5, 0.5] };
    const liveCapacity = LIVE_WAVEFORM_CONTOUR_MAX_SEC * 25 + 2;
    slab.push(row(0));
    expect(slab.liveContour).toBeNull();

    for (let index = 1; index <= visualCapacity; index++) {
      slab.push({ ...detail, timestampMs: index * 40 });
    }
    const { rows, index } = slab.liveContour;
    expect(slab.length).toBe(visualCapacity);
    expect(rows.length).toBe(liveCapacity);
    expect(rows.retainedStartSequence).toBe(index.retainedStartSequence);
    expect(rows.rowAt(rows.length - 1).waveformSubCount).toBe(1);
    expect(slab.freeze().rowAt(0).timestampMs).toBe(40);
    slab.clear();
    expect(slab.liveContour).toBeNull();
    slab.push({ ...detail, timestampMs: 40 });
    expect(slab.liveContour.index.retainedStartSequence).toBe(0);
    expect(slab.liveContour.rows.length).toBe(1);
  });

  it("shares sealed chunks and copies only the active chunk on freeze", () => {
    const slab = new WaveformVisualHistorySlab(VISUAL_HISTORY_CHUNK_ROWS + 1, 2);
    for (let index = 0; index <= VISUAL_HISTORY_CHUNK_ROWS; index += 1) slab.push(row(index));
    const frozen = slab.freeze();

    expect(frozen.storageStats()).toMatchObject({
      sharedSealedChunks: 1,
      copiedTailRows: 1,
    });
    slab.push(row(99_999));
    expect(frozen.length).toBe(VISUAL_HISTORY_CHUNK_ROWS + 1);
  });
});

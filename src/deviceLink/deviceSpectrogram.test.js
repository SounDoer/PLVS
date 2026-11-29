import { describe, expect, it } from "vitest";
import { buildSpectrogramLut, spectrogramColorFrac } from "../theme/spectrogramColormap.js";
import {
  SPECTROGRAM_BACKFILL_SLICE,
  SPECTROGRAM_BINS,
  buildDeviceSpectrogramRows,
  createSpectrogramStreams,
  spectrogramDeviceControls,
} from "./deviceSpectrogram.js";

// Bands across the audible range; every band of row i reads -60 + 10·i dB.
const bands = Array.from({ length: 64 }, (_, i) => ({ fCenter: 20 * 1000 ** (i / 63) }));
const history = (count, start = 0) => ({
  bands,
  length: count,
  retainedStartSequence: start,
  rowAt: (i) => ({ dbAt: () => -60 + 10 * i }),
  // Rows about every 48 ms, as the engine emits them.
  timestampAt: (i) => 5000 + 48 * (start + i),
});
const controls = (overrides = {}) => ({
  spectrogramDbFloor: -84,
  spectrumTiltDbPerOctave: 0,
  spectrogramYMinFreq: 20,
  spectrogramYMaxFreq: 20000,
  historyWindowSec: 5,
  ...overrides,
});
const build = (slab, streams, panelControls = controls(), generation = 1) =>
  buildDeviceSpectrogramRows({
    generation,
    panel: 6,
    effectivePanelControls: panelControls,
    getHistory: () => slab,
    streams,
  });

describe("buildDeviceSpectrogramRows", () => {
  it("backfills the window newest first as colour steps per bin, with the palette, then sends new rows", () => {
    const streams = createSpectrogramStreams();
    const first = build(history(3), streams);
    expect(first).toMatchObject({ type: "panelRows", panel: 6, seqs: [2, 1, 0], rowBytes: 256 });
    expect(first.rows).toHaveLength(3 * SPECTROGRAM_BINS);
    const step = (db) => Math.round(spectrogramColorFrac(db, -84) * 255);
    expect(first.rows[0]).toBe(step(-40));
    expect(first.rows[2 * SPECTROGRAM_BINS]).toBe(step(-60));
    expect(first.palette).toEqual(Array.from(buildSpectrogramLut(null)));

    expect(build(history(3), streams)).toBeNull();
    const next = build(history(4), streams);
    expect(next.seqs).toEqual([3]);
    // Times count from the epoch's first row, so the display places rows by time as the desktop.
    expect(first.times).toEqual([96, 48, 0]);
    expect(next.times).toEqual([144]);
    expect(next.palette).toBeNull();
    expect(next.epoch).toBe(first.epoch);
  });

  it("starts a new epoch with a full backfill when what the rows encode changes", () => {
    const streams = createSpectrogramStreams();
    const first = build(history(3), streams);
    const floorChanged = build(history(3), streams, controls({ spectrogramDbFloor: -48 }));
    expect(floorChanged.epoch).not.toBe(first.epoch);
    expect(floorChanged.seqs).toEqual([2, 1, 0]);
    expect(floorChanged.palette).not.toBeNull();
  });

  it("starts a new epoch with a full backfill after each Config, which rebuilds the display", () => {
    const streams = createSpectrogramStreams();
    const at = (layoutRevision) =>
      buildDeviceSpectrogramRows({
        generation: 1,
        panel: 6,
        effectivePanelControls: controls(),
        getHistory: () => history(3),
        streams,
        layoutRevision,
      });
    const first = at(1);
    expect(at(1)).toBeNull();
    const rebuilt = at(2);
    expect(rebuilt.epoch).not.toBe(first.epoch);
    expect(rebuilt.seqs).toEqual([2, 1, 0]);
    expect(rebuilt.palette).not.toBeNull();
  });

  it("backfills a long window with one row per nominal column, anchored to sequence numbers", () => {
    const streams = createSpectrogramStreams();
    const slab = history(3000, 500);
    const long = controls({ historyWindowSec: 120 });
    // 120 s at 40 ms is 3000 rows: buckets of 4 (at most 800 rows), the newest of each, plus the newest row.
    const seqs = [];
    for (let sent = build(slab, streams, long); sent; sent = build(slab, streams, long)) {
      expect(sent.seqs.length).toBeLessThanOrEqual(SPECTROGRAM_BACKFILL_SLICE);
      seqs.push(...sent.seqs);
    }
    expect(seqs[0]).toBe(3499);
    expect(seqs.every((seq) => (seq + 1) % 4 === 0 || seq === 3499)).toBe(true);
    expect(seqs.length).toBe(750);
    expect(seqs.at(-1)).toBe(503);
  });

  it("sends new rows ahead of each backfill slice, so the live end keeps moving", () => {
    const streams = createSpectrogramStreams();
    const first = build(history(100), streams);
    expect(first.seqs).toEqual(
      Array.from({ length: SPECTROGRAM_BACKFILL_SLICE }, (_, i) => 99 - i)
    );
    const next = build(history(102), streams);
    expect(next.seqs.slice(0, 2)).toEqual([100, 101]);
    expect(next.seqs[2]).toBe(99 - SPECTROGRAM_BACKFILL_SLICE);
    // Every time counts from the oldest backfill row.
    expect(next.times.slice(0, 3)).toEqual([4800, 4848, 48 * (99 - SPECTROGRAM_BACKFILL_SLICE)]);
  });
});

describe("spectrogramDeviceControls", () => {
  it("follows the linked time and frequency viewports", () => {
    const sent = spectrogramDeviceControls(controls(), { windowSec: 30 }, { min: 50, max: 8000 });
    expect(sent).toMatchObject({ windowSec: 30, freqRange: { min: 50, max: 8000 } });
    expect(sent.timeTicks).toEqual(["30s", "23s", "15s", "8s", "0s"]);
  });
});

import { SpectrumHistorySlab } from "../../lib/SpectrumHistorySlab.js";
import { describe, expect, it } from "vitest";
import { fileDeviceTimeViewport } from "./historyWindow.js";
import { buildSpectrogramLut, spectrogramColorFrac } from "../../theme/spectrogramColormap.js";
import {
  SPECTROGRAM_BINS,
  buildDeviceSpectrogramRows,
  createSpectrogramStreams,
  spectrogramDeviceControls,
} from "./spectrogram.js";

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
const build = (
  slab,
  streams,
  panelControls = controls(),
  { generation = 1, timeExtent = undefined, layoutKey = 0, nowMs = 0 } = {}
) =>
  buildDeviceSpectrogramRows({
    generation,
    panel: 6,
    effectivePanelControls: panelControls,
    getHistory: () => slab,
    streams,
    timeExtent,
    layoutKey,
    nowMs,
  });
const backfillOf = (messages) => messages.find((m) => m.backfill);
const liveOf = (messages) => messages.find((m) => !m.backfill);

describe("buildDeviceSpectrogramRows", () => {
  it("sends the palette again with new rows every few seconds, in case a frame was lost", () => {
    const streams = createSpectrogramStreams();
    build(history(3), streams, controls(), { nowMs: 0 });
    expect(build(history(4), streams, controls(), { nowMs: 1000 })[0].palette).toBeNull();
    // Nothing new: no message only for the palette.
    expect(build(history(4), streams, controls(), { nowMs: 2500 })).toEqual([]);
    const again = build(history(5), streams, controls(), { nowMs: 2500 });
    expect(again[0].palette).toEqual(Array.from(buildSpectrogramLut(null)));
    expect(build(history(6), streams, controls(), { nowMs: 3000 })[0].palette).toBeNull();
  });

  it("starts an epoch with the palette, then its backfill newest first, then sends new rows", () => {
    const streams = createSpectrogramStreams();
    const first = build(history(3), streams);
    expect(first).toHaveLength(2);
    // The palette goes first on an ordinary message, so the display colours the epoch at once.
    expect(first[0]).toMatchObject({ backfill: false, seqs: [], rows: [] });
    expect(first[0].palette).toEqual(Array.from(buildSpectrogramLut(null)));
    const past = first[1];
    expect(past).toMatchObject({ type: "panelRows", panel: 6, seqs: [2, 1, 0], rowBytes: 256 });
    expect(past.backfill).toBe(true);
    expect(past.palette).toBeNull();
    expect(past.epoch).toBe(first[0].epoch);
    expect(past.rows).toHaveLength(3 * SPECTROGRAM_BINS);
    const step = (db) => Math.round(spectrogramColorFrac(db, -84) * 255);
    expect(past.rows[0]).toBe(step(-40));
    expect(past.rows[2 * SPECTROGRAM_BINS]).toBe(step(-60));
    // Times count from the oldest backfill row, so the display places rows by time as the desktop.
    expect(past.times).toEqual([96, 48, 0]);

    expect(build(history(3), streams)).toEqual([]);
    const next = build(history(4), streams);
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ backfill: false, seqs: [3], times: [144], palette: null });
    expect(next[0].epoch).toBe(past.epoch);
  });

  it("starts a new epoch with a full backfill after a restart, with no new row", () => {
    const streams = createSpectrogramStreams();
    const first = build(history(3), streams);
    expect(build(history(3), streams)).toEqual([]);
    streams.restart(6);
    const again = build(history(3), streams);
    expect(backfillOf(again).epoch).not.toBe(backfillOf(first).epoch);
    expect(backfillOf(again).seqs).toEqual([2, 1, 0]);
  });

  it("starts a new epoch with a full backfill when what the rows encode changes", () => {
    const streams = createSpectrogramStreams();
    const first = build(history(3), streams);
    const floorChanged = build(history(3), streams, controls({ spectrogramDbFloor: -48 }));
    expect(backfillOf(floorChanged).epoch).not.toBe(backfillOf(first).epoch);
    expect(backfillOf(floorChanged).seqs).toEqual([2, 1, 0]);
    expect(liveOf(floorChanged).palette).not.toBeNull();
  });

  it("starts a new epoch with a full backfill when the panel's place on the display changes", () => {
    const streams = createSpectrogramStreams();
    const at = (layoutKey) => build(history(3), streams, controls(), { layoutKey });
    const first = at(1);
    expect(at(1)).toEqual([]);
    const rebuilt = at(2);
    expect(backfillOf(rebuilt).epoch).not.toBe(backfillOf(first).epoch);
    expect(backfillOf(rebuilt).seqs).toEqual([2, 1, 0]);
    expect(liveOf(rebuilt).palette).not.toBeNull();
  });

  it("backfills a long window with at most one row per column, anchored to sequence numbers", () => {
    // 120 s of 48 ms rows is 2500 rows (seqs 1000–3499), not the 3000 a 40 ms count assumes.
    // Without a frame width, 800 columns: runs of 4, the newest of each (3499 among them).
    const { seqs } = backfillOf(
      build(history(3000, 500), createSpectrogramStreams(), controls({ historyWindowSec: 120 }))
    );
    expect(seqs[0]).toBe(3499);
    expect(seqs.every((seq) => (seq + 1) % 4 === 0)).toBe(true);
    expect(seqs.at(-1)).toBe(1003);
    expect(seqs.length).toBe(625);
  });

  it("keeps the 3D backfill within the panel's time extent", () => {
    // A 352 px frame has a 300 px plot: runs of 9 rows over 2500, at most one row per column.
    const { seqs } = backfillOf(
      build(
        history(3000, 500),
        createSpectrogramStreams(),
        controls({ historyWindowSec: 120, spectrogramMode: "lines" }),
        { timeExtent: 300 }
      )
    );
    expect(seqs.every((seq) => (seq + 1) % 9 === 0 || seq === 3499)).toBe(true);
    expect(seqs.length).toBe(278);
    expect(seqs.at(-1)).toBeGreaterThanOrEqual(1000);
  });

  it.each([350, 1900])(
    "restores the same Live heatmap columns after reconnecting at row %i",
    (count) => {
      const opts = { timeExtent: 595 };
      const view = controls({ historyWindowSec: 60 });
      const streams = createSpectrogramStreams();
      const send = (length, target) => build(history(length), target, view, opts);
      const initial = backfillOf(send(1, streams));
      const middle = liveOf(send(count / 2, streams));
      const live = liveOf(send(count, streams));
      // As in the firmware, the newest row in a time column wins. Only the
      // last plot width is visible, regardless of the epoch's time origin.
      const visible = (messages) => {
        const columns = new Map();
        for (const { seqs, times } of messages) {
          seqs.forEach((seq, i) => {
            const col = Math.floor((times[i] * 595) / 60000);
            columns.set(col, Math.max(columns.get(col) ?? -1, seq));
          });
        }
        const right = Math.max(...columns.keys());
        return Array.from({ length: 595 }, (_, i) => columns.get(right - i));
      };
      const restored = backfillOf(send(count, createSpectrogramStreams()));
      expect(restored.seqs.length).toBeLessThanOrEqual(595);
      expect(visible([restored])).toEqual(visible([initial, middle, live]));
    }
  );

  it("starts a fresh epoch when returning from a Snapshot older than the visible window", () => {
    const streams = createSpectrogramStreams();
    const frozen = history(100);
    const before = backfillOf(build(frozen, streams));
    expect(build(frozen, streams)).toEqual([]);
    // The receiver extends only the two ends of an epoch. After row 299 arrives,
    // the old epoch would reject rows 298..195 as already inside its time span.
    const later = build(history(300), streams);
    const past = backfillOf(later);
    expect(past.epoch).toBeGreaterThan(before.epoch);
    expect(later[0]).toMatchObject({ epoch: past.epoch, backfill: false, seqs: [] });
    expect(later[0].palette).toHaveLength(768);
    expect(past.seqs).toEqual(Array.from({ length: 105 }, (_, i) => 299 - i));
    expect(past.times).toEqual(past.seqs.map((seq) => (seq - 195) * 48));
    expect(build(history(301), streams)).toMatchObject([
      { epoch: past.epoch, seqs: [300], times: [105 * 48], backfill: false },
    ]);
  });

  it("returns from Snapshot across archived rows and delivers the missing history in order", async () => {
    const streams = createSpectrogramStreams();
    const wide = controls({ historyWindowSec: 120 });
    const values = (i) => -60 + (i % 40);
    const append = (slab, i) =>
      slab.push({ bands, dbList: bands.map(() => values(i)), timestampMs: 5000 + i * 48 });
    const live = new SpectrumHistorySlab(3000, bands, async (_, times) =>
      times.map((time) => new Int16Array(bands.length).fill(100 * values((time - 5000) / 48)))
    );
    const reference = new SpectrumHistorySlab(3000, bands);
    for (let i = 0; i < 2050; i++) {
      append(live, i);
      append(reference, i);
    }
    const loaded = new Promise((resolve) => live.columns.subscribe(resolve));
    build(history(100), streams, wide);
    const expected = liveOf(build(reference, streams, wide));
    const returning = createSpectrogramStreams();
    build(history(100), returning, wide);
    const initial = build(live, returning, wide);
    const backfill = createSpectrogramStreams();
    const first = backfillOf(build(live, backfill, wide));
    expect(first.seqs[0]).toBe(2049);
    expect(first.seqs.at(-1)).toBeGreaterThanOrEqual(1024);
    await loaded;
    const resumed = build(live, returning, wide);
    const delivered = [...initial, ...resumed];
    for (const key of ["seqs", "times", "rows"]) {
      expect(delivered.flatMap((m) => m[key])).toEqual(expected[key]);
    }
    expect(build(live, returning, wide)).toEqual([]);
    const complete = backfillOf(build(reference, createSpectrogramStreams(), wide));
    append(live, 2050);
    const next = build(live, backfill, wide);
    expect(liveOf(next).seqs).toEqual([2050]);
    const older = backfillOf(next);
    expect(older.epoch).toBe(first.epoch);
    for (const key of ["seqs", "times", "rows"]) {
      expect([...first[key], ...older[key]]).toEqual(complete[key]);
    }
    expect(build(live, backfill, wide)).toEqual([]);
  });

  it("rebases the hardware image when a rebuilt Snapshot numbers retained rows from zero", () => {
    const streams = createSpectrogramStreams();
    const live = backfillOf(build(history(100, 20), streams));
    const frozen = { ...history(100), timestampAt: history(100, 20).timestampAt };
    const pinned = backfillOf(build(frozen, streams));
    expect(pinned.epoch).toBeGreaterThan(live.epoch);
    expect(pinned.times).toEqual(live.times);
    const resumed = backfillOf(build(history(100, 22), streams));
    expect(resumed.epoch).toBeGreaterThan(pinned.epoch);
    expect(resumed.seqs[0]).toBe(121);
    expect(resumed.times.at(-1)).toBe(0);
  });

  it("continues a short Snapshot in order without clearing the retained image", () => {
    const streams = createSpectrogramStreams();
    const before = backfillOf(build(history(100), streams));
    expect(build(history(103), streams)).toMatchObject([
      { epoch: before.epoch, seqs: [100, 101, 102], backfill: false },
    ]);
  });

  it("replaces a short rebuilt Snapshot when the Live cursor has already expired", () => {
    const streams = createSpectrogramStreams();
    const pinned = backfillOf(
      build({ ...history(8), timestampAt: history(8, 40).timestampAt }, streams)
    );
    const resumed = backfillOf(build(history(6, 44), streams));
    expect(resumed.epoch).toBeGreaterThan(pinned.epoch);
    expect(resumed.seqs).toEqual([49, 48, 47, 46, 45, 44]);
    expect(resumed.times.at(-1)).toBe(0);
  });
});

describe("buildDeviceSpectrogramRows scrolled back", () => {
  it("anchors file rows to the window that labels the plot", () => {
    const master = Array.from({ length: 103 }, (_, i) => ({ timestampMs: 100 * i }));
    const viewport = fileDeviceTimeViewport(
      "spectrogram",
      controls(),
      { windowSec: 5, offsetSec: 2 },
      master,
      null
    );
    const config = spectrogramDeviceControls(controls(), viewport, null);
    expect(config).toMatchObject({ fileSpanMs: 4900, timeTicks: ["3s", "5s", "6s", "7s", "8s"] });
    const backfill = backfillOf(
      buildDeviceSpectrogramRows({
        generation: 1,
        panel: 6,
        effectivePanelControls: controls(),
        timeViewport: viewport,
        getHistory: () => history(120),
        streams: createSpectrogramStreams(),
      })
    );
    // The visible window is 3300–8200 ms. The data starts at 5000 ms, leaving 1700 ms blank.
    expect(backfill.seqs.at(0)).toBe(66);
    expect(backfill.times.at(0)).toBe(4868);
    expect(backfill.times.at(-1)).toBe(1700);
  });

  it("sends rows only up to the meter-history row the window ends at", () => {
    // Meter rows every 100 ms from 5000 ms; scrolled back 1 s, the window ends at 5000 + 100·(29 − 10).
    const master = Array.from({ length: 30 }, (_, i) => ({ timestampMs: 5000 + 100 * i }));
    const messages = buildDeviceSpectrogramRows({
      generation: 1,
      panel: 6,
      effectivePanelControls: controls(),
      timeViewport: { windowSec: 5, offsetSec: 1 },
      getHistory: () => history(70),
      masterHistory: master,
      streams: createSpectrogramStreams(),
    });
    // Spectrogram rows every 48 ms from 5000 ms: rows 0–39 are at or before 6900 ms.
    expect(backfillOf(messages).seqs[0]).toBe(39);
  });
});

describe("spectrogramDeviceControls", () => {
  it("follows the linked time and frequency viewports", () => {
    const sent = spectrogramDeviceControls(controls(), { windowSec: 30 }, { min: 50, max: 8000 });
    expect(sent).toMatchObject({ windowSec: 30, freqRange: { min: 50, max: 8000 } });
    expect(sent.timeTicks).toEqual(["30s", "23s", "15s", "8s", "0s"]);
  });

  it("sends what the 3D modes need to turn colour steps into heights and to draw them", () => {
    const sent = spectrogramDeviceControls(
      controls({ spectrogramMode: "lines", spectrogram3dAzimuthDeg: 100 }),
      null,
      null,
      (css) => (css === "#abcdef" ? 0xabcdef : 0x123456),
      { lines: "#abcdef", surface: "#654321" }
    );
    expect(sent).toMatchObject({
      mode: "lines",
      dbFloor: -84,
      dbScale: { min: -84, max: 0 },
      colorize: true,
      heightGain: 1,
      azimuthDeg: 100,
      elevationDeg: 60,
      colors: { ink: 0xabcdef, surfaceInk: 0x123456 },
    });
  });
});

it("clears the File epoch once when the window precedes the first row", () => {
  const streams = createSpectrogramStreams();
  const master = Array.from({ length: 103 }, (_, i) => ({ timestampMs: 100 * i }));
  const send = (offsetSec) =>
    buildDeviceSpectrogramRows({
      generation: 1,
      panel: 6,
      effectivePanelControls: controls(),
      streams,
      timeViewport: fileDeviceTimeViewport(
        "spectrogram",
        controls(),
        { windowSec: 3, offsetSec },
        master,
        null
      ),
      getHistory: () => history(120),
    });
  const current = backfillOf(send(2));
  const empty = send(6);
  expect(empty).toHaveLength(1);
  expect(empty[0]).toMatchObject({
    seqs: [],
    rows: [],
    palette: Array.from(buildSpectrogramLut(null)),
  });
  expect(empty[0].epoch).not.toBe(current.epoch);
  expect(send(6)).toEqual([]);
  expect(backfillOf(send(2)).seqs.length).toBeGreaterThan(0);
});

function fileRows(streams, slab) {
  return buildDeviceSpectrogramRows({
    generation: 1,
    panel: 6,
    effectivePanelControls: controls(),
    streams,
    getHistory: () => slab,
    timeViewport: {
      fileWindow: {
        windowSec: 16.2,
        offsetSamples: 0,
        mediaRange: { startSec: 16.1, endSec: 32.3 },
      },
    },
  });
}
const endpoints = { ...history(2), timestampAt: (i) => [16100, 32300][i] };
it("includes both exact millisecond File boundaries", () => {
  expect(backfillOf(fileRows(createSpectrogramStreams(), endpoints))?.seqs).toEqual([1, 0]);
});
it("clears a missing File history once and backfills on arrival", () => {
  const streams = createSpectrogramStreams();
  const initial = fileRows(streams, { ...history(2), timestampAt: (i) => 20000 + i * 48 });
  const clear = fileRows(streams, null);
  expect(clear).toHaveLength(1);
  expect(clear[0].epoch).not.toBe(initial[0].epoch);
  expect(clear[0].seqs).toEqual([]);
  expect(fileRows(streams, history(0))).toEqual([]);
  expect(
    backfillOf(fileRows(streams, { ...history(2), timestampAt: (i) => 20000 + i * 48 })).seqs
  ).toEqual([1, 0]);
});

it.each([1, 2, 300])(
  "thins a fixed File window into %i columns with the newest endpoint first",
  (timeExtent) => {
    const rows = buildDeviceSpectrogramRows({
      generation: 1,
      panel: 6,
      effectivePanelControls: controls(),
      streams: createSpectrogramStreams(),
      timeExtent,
      getHistory: () => history(2501),
      timeViewport: {
        fileWindow: { windowSec: 120, offsetSamples: 0, mediaRange: { startSec: 5, endSec: 125 } },
      },
    });
    const { seqs } = backfillOf(rows);
    expect(seqs).toHaveLength(timeExtent);
    expect(seqs[0]).toBe(2500);
    if (timeExtent > 1) expect(seqs.at(-1)).toBe(0);
  }
);

it("resamples a fixed window when axis visibility changes the plot width", () => {
  const streams = createSpectrogramStreams();
  const send = (timeExtent) =>
    buildDeviceSpectrogramRows({
      generation: 1,
      panel: 6,
      effectivePanelControls: controls(),
      streams,
      timeExtent,
      getHistory: () => history(2501),
      timeViewport: {
        fileWindow: { windowSec: 120, offsetSamples: 0, mediaRange: { startSec: 5, endSec: 125 } },
      },
    });
  const first = backfillOf(send(300));
  const resized = backfillOf(send(320));
  expect(resized?.seqs).toHaveLength(320);
  expect(resized.epoch).not.toBe(first.epoch);
  expect(send(320)).toEqual([]);
});

it("clears stale rows once and starts a fresh epoch when data returns", () => {
  const streams = createSpectrogramStreams();
  const [before] = build(history(6), streams);
  const [clear] = build(null, streams);
  expect(clear.epoch).not.toBe(before.epoch);
  expect(clear.seqs).toEqual([]);
  expect(build(null, streams)).toEqual([]);
  const after = backfillOf(build(history(6), streams));
  expect(after.epoch).not.toBe(clear.epoch);
  expect(after.seqs.length).toBeGreaterThan(0);
});

it("backfills the same bands and rows when reconnecting to a frozen intake", () => {
  const slab = new SpectrumHistorySlab(8, bands);
  for (let i = 0; i < 6; i++) {
    slab.push({ bands, dbList: bands.map(() => -60 + 10 * i), timestampMs: 5000 + i * 48 });
  }
  const live = backfillOf(build(slab, createSpectrogramStreams()));
  const frozen = slab.freeze();
  const snapshot = backfillOf(build(frozen, createSpectrogramStreams()));
  expect(snapshot).toMatchObject({ seqs: live.seqs, times: live.times, rows: live.rows });
  frozen.release();
});

it("keeps a narrow peak between row anchors and rebuilds the 3D endpoint grid", () => {
  const streams = createSpectrogramStreams();
  const slab = {
    ...history(1),
    bands: [20, 1000, 1001, 1002, 20000].map((fCenter) => ({ fCenter })),
    rowAt: () => ({ dbAt: (i) => (i === 2 ? 0 : -100) }),
  };
  const heat = backfillOf(build(slab, streams));
  expect(heat.rows[Math.round((256 * Math.log(20000 / 1001)) / Math.log(1000))]).toBe(255);
  const surface = backfillOf(build(slab, streams, controls({ spectrogramMode: "surface" })));
  expect(surface.epoch).not.toBe(heat.epoch);
  expect(surface.rows[Math.round((255 * Math.log(20000 / 1001)) / Math.log(1000))]).toBe(255);
});

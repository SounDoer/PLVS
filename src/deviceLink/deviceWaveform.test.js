import { describe, expect, it } from "vitest";
import {
  buildDeviceWaveformRows,
  createWaveformStreams,
  waveformDeviceControls,
} from "./deviceWaveform.js";

// History rows every 100 ms; row i swings ±i/100 on the left channel and ±i/200 on the right.
const history = (count) =>
  Array.from({ length: count }, (_, i) => ({
    timestampMs: 1000 + 100 * i,
    waveformMin: [-i / 100, -i / 200],
    waveformMax: [i / 100, i / 200],
  }));
const build = (rows, streams, { frameWidth = 152, windowSec = 10, layoutRevision = 0 } = {}) =>
  buildDeviceWaveformRows({
    generation: 1,
    panel: 4,
    panelControls: { historyWindowSec: windowSec },
    history: rows,
    channelCount: 2,
    streams,
    layoutRevision,
    frameWidth,
  });
const byte = (v) => Math.round(v * 127) & 0xff;

describe("buildDeviceWaveformRows", () => {
  it("sends the newest bucket, then backfills the window newest first", () => {
    // A 152 px frame has a 100 px plot; 10 s is 100 rows, one per column.
    const [live, past] = build(history(20), createWaveformStreams());
    expect(live).toMatchObject({
      type: "panelRows",
      panel: 4,
      seqs: [19],
      rowBytes: 4,
      backfill: false,
    });
    expect(live.rows).toEqual([byte(-0.19), byte(0.19), byte(-0.095), byte(0.095)]);
    expect(past.backfill).toBe(true);
    expect(past.epoch).toBe(live.epoch);
    expect(past.seqs).toEqual(Array.from({ length: 19 }, (_, i) => 18 - i));
  });

  it("resends the newest bucket with each new row, and nothing without one", () => {
    const streams = createWaveformStreams();
    build(history(20), streams);
    expect(build(history(20), streams)).toEqual([]);
    const [next] = build(history(21), streams);
    expect(next.seqs).toEqual([19, 20]);
    expect(next.backfill).toBe(false);
  });

  it("keeps bucket numbers when several rows share a column", () => {
    // 50 px plot over 100 rows: two rows per bucket, bucket k covering rows 2k and 2k+1.
    const streams = createWaveformStreams();
    const [live] = build(history(21), streams, { frameWidth: 102 });
    expect(live.seqs).toEqual([10]);
    const [next] = build(history(22), streams, { frameWidth: 102 });
    // Row 21 completes bucket 10.
    expect(next.seqs).toEqual([10]);
    expect(next.rows.slice(0, 2)).toEqual([byte(-0.21), byte(0.21)]);
  });

  it("starts a new epoch when the plot width or the layout changes", () => {
    const streams = createWaveformStreams();
    const [first] = build(history(20), streams);
    const [wider, widerPast] = build(history(20), streams, { frameWidth: 252 });
    expect(wider.epoch).not.toBe(first.epoch);
    expect(widerPast.backfill).toBe(true);
    const [relaid] = build(history(20), streams, { frameWidth: 252, layoutRevision: 2 });
    expect(relaid.epoch).not.toBe(wider.epoch);
  });
});

describe("buildDeviceWaveformRows scrolled back", () => {
  it("ends the buckets that many rows before the newest, as the desktop's window", () => {
    const [live] = buildDeviceWaveformRows({
      generation: 1,
      panel: 4,
      panelControls: {},
      timeViewport: { windowSec: 10, offsetSec: 0.5 },
      history: history(20),
      channelCount: 2,
      streams: createWaveformStreams(),
      frameWidth: 152,
    });
    // Five rows back from row 19: the newest bucket shown is row 14's.
    expect(live.seqs).toEqual([14]);
    expect(live.rows.slice(0, 2)).toEqual([byte(-0.14), byte(0.14)]);
  });
});

describe("waveformDeviceControls", () => {
  it("follows the linked time viewport and resolves the trace colour", () => {
    const resolveColor = (css) => (css.includes("-snap") ? 0x222222 : 0x111111);
    const sent = waveformDeviceControls({}, { windowSec: 30 }, resolveColor);
    expect(sent).toMatchObject({
      windowSec: 30,
      orientation: "right-to-left",
      colors: { trace: 0x111111 },
    });
    expect(sent.timeTicks).toEqual(["30s", "23s", "15s", "8s", "0s"]);
    expect(waveformDeviceControls({}, null, resolveColor, true).colors.trace).toBe(0x222222);
  });
});

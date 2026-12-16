import { describe, expect, it, vi } from "vitest";
import { fileDeviceTimeViewport } from "./deviceHistoryWindow.js";
import { WaveformBlockHistory } from "../lib/WaveformBlockHistory.js";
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
const build = (rows, streams, { timeExtent = 100, windowSec = 10, layoutKey = 0 } = {}) =>
  buildDeviceWaveformRows({
    generation: 1,
    panel: 4,
    panelControls: { historyWindowSec: windowSec },
    history: rows,
    channelCount: 2,
    streams,
    layoutKey,
    timeExtent,
  });
const byte = (v) => Math.round(v * 127) & 0xff;

describe("capture-time Waveform columns", () => {
  it("backfills indexed blocks and only queries open or new columns on the next send", () => {
    const blocks = new WaveformBlockHistory(8, 2, 10);
    const append = (startMs, peak) =>
      blocks.append(
        {
          startMs,
          blockMs: 10,
          channels: 2,
          pairs: [-peak, peak, -peak, peak],
        },
        0,
        400_000
      );
    append(0, 0.25);
    append(10, 0.5);
    append(99_990, 0.75);
    const streams = createWaveformStreams();
    const send = () =>
      buildDeviceWaveformRows({
        generation: 1,
        panel: 4,
        panelControls: { historyWindowSec: 300 },
        history: [],
        waveformBlocks: blocks,
        channelCount: 2,
        streams,
        timeExtent: 300,
      });
    const [live, initial] = send();
    expect(live.seqs).toEqual([99]);
    expect(initial.seqs).toEqual([0]);
    expect(initial.rows).toEqual([byte(-0.5), byte(0.5), byte(-0.5), byte(0.5)]);
    expect(send()).toEqual([]);

    const query = vi.spyOn(blocks, "queryRange");
    append(100_000, 1);
    const [advanced] = send();
    expect(advanced.epoch).toBe(live.epoch);
    expect(advanced.seqs).toEqual([99, 100]);
    expect(advanced.rows.slice(-4)).toEqual([byte(-1), byte(1), byte(-1), byte(1)]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("bounds a scroll-back beyond the retained blocks, as the desktop", () => {
    const blocks = new WaveformBlockHistory(8, 2, 10);
    for (const startMs of [0, 500, 990]) {
      blocks.append(
        { startMs, blockMs: 10, channels: 2, pairs: [-0.5, 0.5, -0.5, 0.5] },
        0,
        400_000
      );
    }
    const rows = buildDeviceWaveformRows({
      generation: 1,
      panel: 4,
      panelControls: { historyWindowSec: 10 },
      timeViewport: { windowSec: 10, offsetSec: 60 },
      history: [],
      waveformBlocks: blocks,
      channelCount: 2,
      streams: createWaveformStreams(),
      timeExtent: 100,
    });
    const sent = rows.flatMap((row) => row.rows);
    expect(sent).toContain(byte(0.5));
  });
});

describe("Frequency Color and Centroid", () => {
  const themeColors = {
    frequencyLow: "#ff0000",
    frequencyMid: "#00ff00",
    frequencyHigh: "#0000ff",
    frequencyNeutral: "#000000",
  };
  // One spectral row per meter row, loud and tonal at 20 Hz on the left, silent on the right.
  const visual = (count) =>
    Array.from({ length: count }, (_, i) => ({
      timestampMs: 1000 + 100 * i,
      dominantFrequencyHz: [20, 0],
      spectralCentroidHz: [20, 0],
      tonality: [1, 0],
    }));
  const spectral = (rows, streams, panelControls) =>
    buildDeviceWaveformRows({
      generation: 1,
      panel: 4,
      panelControls: { historyWindowSec: 10, ...panelControls },
      history: rows,
      channelCount: 2,
      streams,
      timeExtent: 100,
      visualHistory: visual(rows.length),
      themeColors,
    });

  it("adds each channel's colour and centroid height", () => {
    const both = { waveformFrequencyColor: true, waveformCentroid: true };
    const [, past] = spectral(history(20), createWaveformStreams(), both);
    expect(past.rowBytes).toBe(10);
    // Red in RGB565 and the lane's bottom; then the neutral colour and no centroid.
    expect(past.rows.slice(2, 5)).toEqual([0x00, 0xf8, 255]);
    expect(past.rows.slice(7, 10)).toEqual([0, 0, 0]);
  });

  it("leaves out whichever is off", () => {
    const [, past] = spectral(history(20), createWaveformStreams(), { waveformCentroid: true });
    expect(past.rows.slice(2, 5)).toEqual([0, 0, 255]);
  });

  it("sends every bucket again in the same epoch when the palette changes", () => {
    const streams = createWaveformStreams();
    const send = (colors) =>
      buildDeviceWaveformRows({
        generation: 1,
        panel: 4,
        panelControls: { historyWindowSec: 10, waveformFrequencyColor: true },
        history: history(20),
        channelCount: 2,
        streams,
        timeExtent: 100,
        visualHistory: visual(20),
        themeColors: colors,
      });
    const [first] = send(themeColors);
    expect(send(themeColors)).toEqual([]);
    const [live, past] = send({ ...themeColors, frequencyLow: "#00ff00" });
    expect(live.epoch).toBe(first.epoch);
    expect(live.seqs).toEqual([16, 17, 18, 19]);
    expect(past.seqs).toEqual(Array.from({ length: 16 }, (_, i) => 15 - i));
    expect(past.backfill).toBe(true);
  });

  it("sends the last few buckets again, as their spectral rows may come later", () => {
    const streams = createWaveformStreams();
    const on = { waveformFrequencyColor: true };
    spectral(history(20), streams, on);
    expect(spectral(history(21), streams, on)[0].seqs).toEqual([16, 17, 18, 19, 20]);
  });
});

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
    const [live] = build(history(21), streams, { timeExtent: 50 });
    expect(live.seqs).toEqual([10]);
    const [next] = build(history(22), streams, { timeExtent: 50 });
    // Row 21 completes bucket 10.
    expect(next.seqs).toEqual([10]);
    expect(next.rows.slice(0, 2)).toEqual([byte(-0.21), byte(0.21)]);
  });

  it("starts a new epoch when the plot width or the layout changes", () => {
    const streams = createWaveformStreams();
    const [first] = build(history(20), streams);
    const [wider, widerPast] = build(history(20), streams, { timeExtent: 200 });
    expect(wider.epoch).not.toBe(first.epoch);
    expect(widerPast.backfill).toBe(true);
    const [relaid] = build(history(20), streams, { timeExtent: 200, layoutKey: 2 });
    expect(relaid.epoch).not.toBe(wider.epoch);
  });

  it("starts a new epoch with the whole window after a restart, with no new row", () => {
    const streams = createWaveformStreams();
    const [first] = build(history(20), streams);
    expect(build(history(20), streams)).toEqual([]);
    streams.restart(4);
    const [live, past] = build(history(20), streams);
    expect(live.epoch).not.toBe(first.epoch);
    expect(past.backfill).toBe(true);
    expect(past.seqs).toHaveLength(19);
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
      timeExtent: 100,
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

it("clears stale rows once and starts a fresh epoch when data returns", () => {
  const streams = createWaveformStreams();
  const [before] = build(history(6), streams);
  const [clear] = build([], streams);
  expect(clear.epoch).not.toBe(before.epoch);
  expect(clear.seqs).toEqual([]);
  expect(build([], streams)).toEqual([]);
  const [after] = build(history(6), streams);
  expect(after.epoch).not.toBe(clear.epoch);
  expect(after.seqs.length).toBeGreaterThan(0);
});

it("places a short final File peak in the last transmitted column of the media window", () => {
  const rows = Array.from({ length: 71 }, (_, i) => ({
    timestampMs: Math.min(7012, (i + 1) * 100),
    waveformMin: [i === 70 ? -1 : -0.25],
    waveformMax: [i === 70 ? 1 : 0.25],
  }));
  const [latest] = buildDeviceWaveformRows({
    generation: 1,
    panel: 4,
    panelControls: { waveformFrequencyColor: false, waveformCentroid: false },
    timeViewport: fileDeviceTimeViewport("waveform", {}, { windowSec: 5 }, rows, null),
    history: rows,
    channelCount: 1,
    streams: createWaveformStreams(),
    timeExtent: 500,
  });
  // The final 12 ms spans columns 700 and 701 at 10 ms per column.
  expect(latest.seqs).toEqual([701]);
  expect(latest.rows).toEqual([byte(-1), byte(1)]);
});

it("rescales both polarities before quantization and backfills unchanged history on zoom", () => {
  const streams = createWaveformStreams();
  const rows = history(20);
  const send = (waveformAmplitudeRangeDbfs) =>
    buildDeviceWaveformRows({
      generation: 1,
      panel: 4,
      panelControls: { historyWindowSec: 10, waveformAmplitudeRangeDbfs },
      history: rows,
      channelCount: 2,
      streams,
      layoutKey: 0,
      timeExtent: 100,
    });
  const [normal] = send(0);
  const [zoom, past] = send(-20);
  expect(zoom.epoch).not.toBe(normal.epoch);
  expect(zoom.rows).toEqual([byte(-1), byte(1), byte(-0.95), byte(0.95)]);
  expect(past.backfill).toBe(true);
  expect(send(-20)).toEqual([]);
  expect(
    waveformDeviceControls({ waveformAmplitudeRangeDbfs: -48 }, null, () => 0).amplitudeLabel
  ).toBe("-48");
  expect(send(0)[0].rows).toEqual(normal.rows);
});

import { WaveformBlockHistory } from "../../src/lib/WaveformBlockHistory.js";
import { WaveformHistoryIndex } from "../../src/math/waveformHistoryIndex.js";
import { fileIntervalRange } from "../../src/math/historyMath.js";
import {
  createWaveformBlockProjector,
  sliceWaveformViewport,
} from "../../src/math/waveformMath.js";
import { resolveSnapshotTime } from "../../src/lib/snapshotResolve.js";
import { rate } from "./displaySignals.mjs";

// Compare only complete Live blocks. File also flushes a short final block.
function extrema(samples, start, end) {
  const limits = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = start; i < end; i++) {
    for (let ch = 0; ch < 2; ch++) {
      const value = samples[2 * i + ch];
      limits[ch * 2] = Math.min(limits[ch * 2], value);
      limits[ch * 2 + 1] = Math.max(limits[ch * 2 + 1], value);
    }
  }
  return limits.join(",");
}

function checkColumns(samples, intervals, first = 0) {
  const checks = [];
  for (const [column, [start, end]] of intervals.entries()) {
    checks.push({
      metric: "frames " + start + ".." + (end - 1),
      expected: extrema(samples, start, end),
    });
    checks.push({ metric: "end sample " + column, expected: end, unit: "samples" });
  }
  return {
    checks,
    read(view) {
      const values = {};
      for (const [column, [start, end]] of intervals.entries()) {
        const i = first + column;
        values["frames " + start + ".." + (end - 1)] = [
          view.mins[0][i],
          view.maxes[0][i],
          view.mins[1][i],
          view.maxes[1][i],
        ].join(",");
        values["end sample " + column] = Math.round((view.timestampAtBucket(i) * rate) / 1000);
      }
      return values;
    },
  };
}

function live(samples, snapshot) {
  const start = snapshot ? 16 : 256;
  const end = snapshot ? 192 : 448;
  const width = (end - start) / 16;
  const columns = checkColumns(
    samples,
    Array.from({ length: width }, (_, i) => [(start + i * 16) * 48, (start + i * 16 + 16) * 48])
  );
  return {
    id: snapshot ? "waveform/frozen" : "waveform/rollover",
    reference: "16 ms columns in L min, L max, R min, R max order, 192 ms retention",
    input: { signal: "pulses", start, end, width },
    checks: [
      ...columns.checks,
      { metric: "last complete sample count", expected: snapshot ? 9472 : 21504 },
      { metric: "old block expired", expected: true },
      { metric: "packet alignment", expected: true },
    ],
    measure({ pulses }) {
      const history = new WaveformBlockHistory(64, 2, 256 / 48);
      const packets = pulses.live.flatMap((f) => f.waveformBlocks ?? []);
      const offset = -packets[0].startMs;
      let frozen,
        blocks = 0,
        aligned = true;
      for (const [i, batch] of packets.entries()) {
        aligned &&=
          Math.round((batch.startMs + offset) * 48) === blocks * 256 &&
          batch.channels === 2 &&
          Math.abs(batch.blockMs * 48 - 256) < 1e-6;
        history.append(batch, offset, 192);
        blocks += batch.pairs.length / 4;
        if (i === 1) frozen = history.freeze();
      }
      const view = snapshot ? frozen : history;
      const result = columns.read(
        createWaveformBlockProjector(view, 2, width)({ startMs: start, endMs: end })
      );
      result["last complete sample count"] = Math.round(view.latestMs * 48);
      result["old block expired"] = history.queryRange(0, 16) === null;
      result["packet alignment"] = aligned && blocks === 84;
      frozen.release();
      return result;
    },
  };
}

function file(samples, name, visible, offset, intervals, first = 0) {
  const columns = checkColumns(samples, intervals, first);
  const target = intervals.at(-1)[1] / 48;
  return {
    id: "waveform/" + name,
    reference: "File checkpoints, 100 ms grid with 50 ms tail",
    input: { signal: "pulses", visible, offset, target },
    checks: [
      ...columns.checks,
      { metric: "selected checkpoint", expected: target, unit: "ms" },
      { metric: "checkpoints", expected: "100,200,300,400,450" },
      { metric: "sub-blocks", expected: "19,19,19,19,10" },
      { metric: "peak sample", expected: 21503 },
      { metric: "peak channel", expected: 0 },
    ],
    measure({ pulses }) {
      const rows = pulses.file.flatMap((frame) => frame.loudnessHistBatch ?? []);
      const index = new WaveformHistoryIndex(8);
      for (const row of rows) index.append(row);
      const cursor = resolveSnapshotTime({
        histSourceList: rows,
        selectedOffset: (450 - target) / 1000,
        sampleSec: 0.1,
        requestedTimestampMs: target,
      });
      const back = rows.length - 1 - cursor.snapIdx;
      const range = fileIntervalRange(rows, visible, back, 100);
      const view = sliceWaveformViewport(rows, index, visible, back, 2, visible, range);
      const peak = pulses.summary.maximaLocations.samplePeakMax;
      return {
        ...columns.read(view),
        "selected checkpoint": cursor.scalarTimestampMs,
        checkpoints: rows.map((r) => r.timestampMs).join(","),
        "sub-blocks": rows.map((r) => r.waveformSubCount).join(","),
        "peak sample": peak.framePosition,
        "peak channel": peak.channelIndex,
      };
    },
  };
}

export function waveformCases({ pulses }) {
  return [
    live(pulses, true),
    live(pulses, false),
    file(pulses, "file-before-tail", 4, 1, [
      [0, 4800],
      [4800, 9600],
      [9600, 14400],
      [14400, 19200],
    ]),
    file(pulses, "file-seek", 2, 2, [
      [4800, 9600],
      [9600, 14400],
    ]),
    file(
      pulses,
      "file-end",
      5,
      0,
      [
        [0, 4800],
        [4800, 9600],
        [9600, 14400],
        [14400, 19200],
        [19200, 21600],
      ],
      1
    ),
  ];
}

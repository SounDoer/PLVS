import { describe, expect, it } from "vitest";
import { parseRecord, summarise } from "./hardware-display-report.mjs";

const status = (seconds, over = {}) => ({
  type: "status",
  at: 1_000_000 + seconds * 1000,
  uptimeMs: seconds * 1000,
  ok: seconds * 10,
  bad: 0,
  fps: 30,
  sent: seconds * 1000,
  waiting: 0,
  roundMs: 6,
  roundIn: "receiving",
  memory: [90_000, 80_000, 5_000_000, 4_900_000],
  ...over,
});

describe("hardware-display-report", () => {
  it("weights counters by elapsed time and separates performance connections", () => {
    const connection = { type: "connected", firmwareBuild: "dev/performance", at: 0 };
    const sample = [
      1000,
      60,
      62,
      900,
      3,
      1,
      2,
      12,
      16,
      101,
      4,
      6,
      22,
      0,
      0,
      0,
      360000,
      ...Array(19).fill(0),
    ];
    const first = { type: "performance", at: 1000, uptimeMs: 1000, sample };
    const second = { ...first, at: 4000, uptimeMs: 4000, sample: [2000, 90, ...sample.slice(2)] };
    const report = summarise([
      connection,
      first,
      { ...first, sample: sample.slice(1) },
      second,
      { ...connection, firmwareBuild: "dev/normal" },
      first,
      connection,
    ]);
    expect(report.performance).toMatchObject([
      {
        samples: 2,
        elapsedMs: 3000,
        gaps: 1,
        redrawsPerSec: 50,
        pixelsPerSec: 600,
        invalidationOverflows: 2,
        fullRefreshes: 6,
        msPerSec: { refresh: 240 },
        motion: {
          spectrogram: { advances: 24, moves: 32, longestGapMs: 101 },
          waveform: { movesPerSec: 4, longestGapMs: 22 },
          loudness: { moves: 0, longestGapMs: null },
        },
      },
      { samples: 0, redrawsPerSec: null },
    ]);
    expect(summarise([status(1)])).not.toHaveProperty("performance");
  });

  it("skips a line cut off", () => {
    expect(parseRecord('{"type":"opened","at":1}\n{"type":"sta')).toEqual([
      { type: "opened", at: 1 },
    ]);
  });

  it("counts damage across restarts of the display, whose counters start again", () => {
    const report = summarise([
      status(0),
      status(5, { bad: 2 }),
      { type: "portLost", at: 1_006_000, reason: "x" },
      { type: "connected", at: 1_008_000, again: false },
      status(10, { uptimeMs: 1000, ok: 4, bad: 1, sent: 500 }),
      status(15, { uptimeMs: 6000, ok: 50, bad: 1, sent: 5500 }),
    ]);
    expect(report).toMatchObject({
      displayRestarts: 1,
      framesDamaged: 3,
      framesIntact: 100,
      connections: 1,
      portLost: 1,
    });
    expect(report.bytesPerSec).toBe(Math.round((5000 + 500 + 5000) / 15));
  });

  it("counts both same-port recovery and a reopened USB link without inventing a device reboot", () => {
    const connected = (seconds, again) => ({
      type: "connected",
      at: 1_000_000 + seconds * 1000,
      again,
    });
    const report = summarise([
      connected(0, false),
      status(1),
      { type: "silent", at: 1_002_000 },
      connected(3, true),
      status(5),
      { type: "portLost", at: 1_006_000 },
      { type: "opened", at: 1_007_000 },
      connected(8, false),
      // The new session has already sent more bytes than the old one.
      status(10, { sent: 6000 }),
    ]);
    expect(report).toMatchObject({
      connections: 3,
      reconnects: 2,
      portLost: 1,
      silent: 1,
      displayRestarts: 0,
      framesIntact: 90,
      bytesPerSec: 1000,
    });
  });

  it("reports memory lost an hour, leaving out the first minute, and the stalls", () => {
    const events = Array.from({ length: 200 }, (_, i) =>
      status(i * 10, { memory: [90_000 - Math.max(0, i - 6), 80_000, 5_000_000, 4_900_000] })
    );
    events.push({ type: "stall", at: 1_500_000, ms: 1200, in: "receiving" });
    const report = summarise(events);
    // One byte every ten seconds.
    expect(report.internal.perHour).toBe(-360);
    expect(report.psram.perHour).toBe(0);
    expect(report.stalls).toEqual([
      { at: new Date(1_500_000).toISOString(), ms: 1200, place: "receiving" },
    ]);
    expect(report.clockDriftPpm).toBe(0);
  });
});

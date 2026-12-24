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

import { describe, expect, it } from "vitest";
import { createStatsWindow, startWebDisplayStats, STATS_INTERVAL_MS } from "./webDisplayStats.js";

describe("createStatsWindow", () => {
  it("counts arrivals, bytes and the gaps between them", () => {
    const window = createStatsWindow();
    for (const at of [0, 20, 40, 160, 180]) window.arrival(at, 1000);
    expect(window.take(5000)).toMatchObject({
      windowMs: 5000,
      frames: 5,
      bytes: 5000,
      maxArrivalGapMs: 120,
      lateArrivals: 1,
    });
  });

  it("counts paints and the long ones", () => {
    const window = createStatsWindow();
    for (const at of [0, 16, 33, 100, 116]) window.paint(at);
    expect(window.take(5000)).toMatchObject({ paints: 5, maxPaintGapMs: 67, longPaints: 1 });
  });

  it("starts each window empty but measures a gap across the boundary", () => {
    const window = createStatsWindow();
    window.arrival(0, 10);
    window.take(5000);
    window.arrival(300, 10);
    expect(window.take(5000)).toMatchObject({ frames: 1, maxArrivalGapMs: 300, lateArrivals: 1 });
  });

  it("counts at most one new view per refresh and carries gaps across windows", () => {
    const window = createStatsWindow();
    window.processed(1.25);
    window.processed(4.5);
    window.commit();
    window.commit();
    window.paint(16);
    window.paint(32);
    window.commit();
    expect(window.take(40)).toMatchObject({
      paints: 2,
      updates: 1,
      processingMs: 6,
      maxProcessingMs: 5,
    });
    window.paint(100);
    expect(window.take(60)).toMatchObject({
      updates: 1,
      maxUpdateGapMs: 84,
      longPaints: 1,
      processingMs: 0,
      maxProcessingMs: 0,
    });
  });
});

describe("startWebDisplayStats", () => {
  function harness() {
    let time = 0;
    let paint, tick;
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const sent = [];
    const stats = startWebDisplayStats((message) => sent.push(message), {
      now: () => time,
      page,
      requestFrame: (fn) => (paint = fn),
      cancelFrame: () => (paint = null),
      setInterval: (fn) => (tick = fn),
      clearInterval: () => (tick = null),
    });
    return {
      sent,
      stats,
      at: (t) => (time = t),
      paint: () => paint?.(time),
      tick: () => tick?.(),
      hide(value) {
        page.visibilityState = value ? "hidden" : "visible";
        page.dispatchEvent(new Event("visibilitychange"));
      },
      get scheduled() {
        return Boolean(paint || tick);
      },
    };
  }

  it("sends one stats message per window", () => {
    const page = harness();
    page.at(10);
    const start = page.stats.arrival(500);
    page.at(14);
    page.stats.processed(start);
    page.stats.commit();
    page.paint();
    page.at(STATS_INTERVAL_MS);
    page.tick();
    expect(page.sent).toEqual([
      expect.objectContaining({
        type: "stats",
        windowMs: STATS_INTERVAL_MS,
        frames: 1,
        bytes: 500,
        processingMs: 4,
        paints: 1,
        updates: 1,
      }),
    ]);
    page.stats.stop();
  });

  it("discards interrupted windows even if the browser freezes all timers while hidden", () => {
    const page = harness();
    page.stats.arrival(900);
    page.stats.commit();
    page.paint();
    page.hide(true);
    expect(page.scheduled).toBe(false);
    page.tick();
    page.at(60000);
    page.hide(false);
    page.stats.arrival(40);
    page.paint();
    page.at(65000);
    page.tick();
    expect(page.sent).toEqual([
      expect.objectContaining({
        frames: 1,
        bytes: 40,
        updates: 0,
        windowMs: 5000,
        maxArrivalGapMs: 0,
        maxPaintGapMs: 0,
      }),
    ]);
    page.stats.stop();
  });

  it("cannot restart a closed socket's measurements by changing visibility", () => {
    const page = harness();
    page.stats.stop();
    page.hide(true);
    page.hide(false);
    expect(page.scheduled).toBe(false);
    page.tick();
    expect(page.sent).toEqual([]);
  });
});

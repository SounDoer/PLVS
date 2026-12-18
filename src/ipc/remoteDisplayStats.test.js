import { describe, expect, it } from "vitest";
import {
  createStatsWindow,
  startRemoteDisplayStats,
  STATS_INTERVAL_MS,
} from "./remoteDisplayStats.js";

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

  it("does not report time spent hidden as a gap", () => {
    const window = createStatsWindow();
    window.arrival(0, 10);
    window.paint(0);
    window.resume();
    window.arrival(60_000, 10);
    window.paint(60_000);
    expect(window.take(5000)).toMatchObject({ maxArrivalGapMs: 0, maxPaintGapMs: 0 });
  });
});

describe("startRemoteDisplayStats", () => {
  function harness() {
    let time = 0;
    let arrivals = null;
    let paint = null;
    let tick = null;
    let hidden = false;
    const sent = [];
    const connection = {
      subscribeArrivals: (fn) => {
        arrivals = fn;
        return () => (arrivals = null);
      },
      send: (message) => sent.push(message),
    };
    const stop = startRemoteDisplayStats(connection, {
      now: () => time,
      requestFrame: (fn) => {
        paint = fn;
        return 1;
      },
      cancelFrame: () => (paint = null),
      isHidden: () => hidden,
      setInterval: /** @type {any} */ (
        (fn) => {
          tick = fn;
          return 1;
        }
      ),
      clearInterval: /** @type {any} */ (() => (tick = null)),
    });
    return {
      sent,
      stop,
      at: (t) => (time = t),
      arrive: (bytes) => arrivals?.(bytes),
      paint: () => paint?.(time),
      tick: () => tick?.(),
      hide: (value) => (hidden = value),
      get subscribed() {
        return arrivals !== null;
      },
    };
  }

  it("sends one stats message per window", () => {
    const page = harness();
    page.at(10);
    page.arrive(500);
    page.paint();
    page.at(STATS_INTERVAL_MS);
    page.tick();
    expect(page.sent).toEqual([
      expect.objectContaining({
        type: "stats",
        windowMs: STATS_INTERVAL_MS,
        frames: 1,
        bytes: 500,
        paints: 1,
      }),
    ]);
  });

  it("skips windows that saw the page hidden", () => {
    const page = harness();
    page.hide(true);
    page.tick();
    page.hide(false);
    page.tick();
    page.tick();
    expect(page.sent).toHaveLength(1);
  });

  it("stops measuring when stopped", () => {
    const page = harness();
    page.stop();
    expect(page.subscribed).toBe(false);
    page.tick();
    expect(page.sent).toEqual([]);
  });
});

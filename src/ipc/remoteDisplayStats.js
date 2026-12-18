/**
 * The Remote Display page's own measurements, sent to PLVS as a `stats` message every few
 * seconds. PLVS logs them beside the frames it had to drop for the page, so smoothness can be
 * read from numbers: frames lost before sending, late arrivals (the network), and late paints
 * (the device). The same figures will drive automatic frame-rate reduction (design.md,
 * "Transport, bandwidth and gaps").
 */

export const STATS_INTERVAL_MS = 5000;
/** An arrival gap this long is a visible pause at 50 frames a second. */
export const LATE_ARRIVAL_MS = 100;
/** A paint interval this long is three missed refreshes at 60 Hz. */
export const LONG_PAINT_MS = 50;

/** Accumulates one reporting window. Pure apart from the timestamps it is given. */
export function createStatsWindow() {
  let frames = 0;
  let bytes = 0;
  let lastArrival = null;
  let maxArrivalGapMs = 0;
  let lateArrivals = 0;
  let paints = 0;
  let lastPaint = null;
  let maxPaintGapMs = 0;
  let longPaints = 0;

  return {
    /** @param {number} at ms  @param {number} byteLength */
    arrival(at, byteLength) {
      frames += 1;
      bytes += byteLength;
      if (lastArrival !== null) {
        const gap = at - lastArrival;
        maxArrivalGapMs = Math.max(maxArrivalGapMs, gap);
        if (gap >= LATE_ARRIVAL_MS) lateArrivals += 1;
      }
      lastArrival = at;
    },
    /** @param {number} at ms */
    paint(at) {
      paints += 1;
      if (lastPaint !== null) {
        const gap = at - lastPaint;
        maxPaintGapMs = Math.max(maxPaintGapMs, gap);
        if (gap >= LONG_PAINT_MS) longPaints += 1;
      }
      lastPaint = at;
    },
    /**
     * Ends the window and starts the next one. Gaps that span two windows count in the later.
     * @param {number} windowMs
     */
    take(windowMs) {
      const report = {
        windowMs: Math.round(windowMs),
        frames,
        bytes,
        maxArrivalGapMs: Math.round(maxArrivalGapMs),
        lateArrivals,
        paints,
        maxPaintGapMs: Math.round(maxPaintGapMs),
        longPaints,
      };
      frames = 0;
      bytes = 0;
      maxArrivalGapMs = 0;
      lateArrivals = 0;
      paints = 0;
      maxPaintGapMs = 0;
      longPaints = 0;
      return report;
    },
    /** Forget the last timestamps, so time spent hidden is not reported as a gap. */
    resume() {
      lastArrival = null;
      lastPaint = null;
    },
  };
}

/**
 * Measures the page and reports to PLVS until the returned function is called.
 *
 * @param {{ subscribeArrivals: (fn: (byteLength: number) => void) => () => void, send: (message: object) => void }} connection
 * @param {{
 *   now?: () => number,
 *   requestFrame?: (fn: (at: number) => void) => number,
 *   cancelFrame?: (id: number) => void,
 *   isHidden?: () => boolean,
 *   setInterval?: typeof globalThis.setInterval,
 *   clearInterval?: typeof globalThis.clearInterval,
 * }} [env]
 */
export function startRemoteDisplayStats(connection, env = {}) {
  const now = env.now ?? (() => performance.now());
  const requestFrame = env.requestFrame ?? ((fn) => requestAnimationFrame(fn));
  const cancelFrame = env.cancelFrame ?? ((id) => cancelAnimationFrame(id));
  const isHidden = env.isHidden ?? (() => document.visibilityState === "hidden");
  const startInterval = env.setInterval ?? globalThis.setInterval;
  const stopInterval = env.clearInterval ?? globalThis.clearInterval;

  const window = createStatsWindow();
  let windowStart = now();
  let wasHidden = isHidden();
  let frameId = 0;
  let stopped = false;

  const unsubscribe = connection.subscribeArrivals((byteLength) => {
    window.arrival(now(), byteLength);
  });
  const onPaint = (at) => {
    if (stopped) return;
    window.paint(at);
    frameId = requestFrame(onPaint);
  };
  frameId = requestFrame(onPaint);

  const timer = startInterval(() => {
    const at = now();
    const hidden = isHidden();
    const report = window.take(at - windowStart);
    windowStart = at;
    // A window that saw the page hidden measures the browser's throttling, not the display.
    if (!hidden && !wasHidden) connection.send({ type: "stats", ...report });
    if (hidden !== wasHidden) window.resume();
    wasHidden = hidden;
  }, STATS_INTERVAL_MS);

  return () => {
    stopped = true;
    unsubscribe();
    cancelFrame(frameId);
    stopInterval(timer);
  };
}

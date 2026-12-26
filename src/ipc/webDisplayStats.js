// One foreground interval per socket. A requestAnimationFrame callback
// indicates a refresh opportunity. Count it as an update only if React has
// committed a new view since the previous callback.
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
  let processingMs = 0;
  let maxProcessingMs = 0;
  let pending = false;
  let updates = 0;
  let lastUpdate = null;
  let maxUpdateGapMs = 0;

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
    processed(duration) {
      processingMs += duration;
      maxProcessingMs = Math.max(maxProcessingMs, duration);
    },
    commit() {
      pending = true;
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
      if (pending) {
        pending = false;
        updates++;
        if (lastUpdate !== null) maxUpdateGapMs = Math.max(maxUpdateGapMs, at - lastUpdate);
        lastUpdate = at;
      }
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
        processingMs: Math.round(processingMs),
        maxProcessingMs: Math.round(maxProcessingMs),
        updates,
        maxUpdateGapMs: Math.round(maxUpdateGapMs),
      };
      frames = 0;
      bytes = 0;
      maxArrivalGapMs = 0;
      lateArrivals = 0;
      paints = 0;
      maxPaintGapMs = 0;
      longPaints = 0;
      processingMs = 0;
      maxProcessingMs = 0;
      updates = 0;
      maxUpdateGapMs = 0;
      return report;
    },
  };
}

/** Start only after this socket has been accepted by the host. */
export function startWebDisplayStats(send, env = {}) {
  const now = env.now ?? (() => performance.now());
  const requestFrame = env.requestFrame ?? ((fn) => requestAnimationFrame(fn));
  const cancelFrame = env.cancelFrame ?? ((id) => cancelAnimationFrame(id));
  const page = env.page ?? document;
  const startInterval = env.setInterval ?? globalThis.setInterval;
  const stopInterval = env.clearInterval ?? globalThis.clearInterval;
  let frameId, timer, stats;

  function suspend() {
    if (!stats) return;
    stats = null;
    cancelFrame(frameId);
    stopInterval(timer);
  }

  function visibility() {
    suspend();
    if (page.visibilityState === "hidden") return;
    const active = (stats = createStatsWindow());
    let start = now();
    const onPaint = (at) => {
      if (stats !== active) return;
      active.paint(at);
      frameId = requestFrame(onPaint);
    };
    frameId = requestFrame(onPaint);
    timer = startInterval(() => {
      if (stats !== active || page.visibilityState === "hidden") return;
      const at = now();
      send({ type: "stats", ...active.take(at - start) });
      start = at;
    }, STATS_INTERVAL_MS);
  }

  page.addEventListener("visibilitychange", visibility);
  visibility();
  return {
    arrival(bytes) {
      if (!stats) return;
      const at = now();
      stats.arrival(at, bytes);
      return at;
    },
    processed(start) {
      if (start != null) stats?.processed(now() - start);
    },
    commit() {
      stats?.commit();
    },
    stop() {
      page.removeEventListener("visibilitychange", visibility);
      suspend();
    },
  };
}

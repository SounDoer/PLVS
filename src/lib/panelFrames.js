// One pending browser callback per Workbench. Callers keep the latest draw
// parameters locally. A new request during a draw belongs to the next frame.
export function createPanelFrames() {
  let pending = new Set();
  let frame;
  let active;

  function flush() {
    frame = undefined;
    const now = performance.now();
    active = pending;
    pending = new Set();
    const errors = [];
    for (const draw of active) {
      try {
        draw(now);
      } catch (error) {
        errors.push(error);
      }
    }
    active = undefined;
    // Preserve independent browser callbacks' failure isolation.
    for (const error of errors) {
      if (typeof globalThis.reportError === "function") globalThis.reportError(error);
      else
        queueMicrotask(() => {
          throw error;
        });
    }
  }

  function request(draw) {
    pending.add(draw);
    if (frame === undefined) frame = requestAnimationFrame(flush);
  }

  function cancel(draw) {
    active?.delete(draw);
    pending.delete(draw);
    if (frame !== undefined && !pending.size) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  }

  return { request, cancel };
}

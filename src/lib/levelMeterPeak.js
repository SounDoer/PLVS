/** dB per second. Keep time and level independent of the visible scale. */
export const PEAK_RELEASE = Object.freeze({ slow: 12, medium: 24, fast: 48 });

export function createPeakEnvelope() {
  /** @type {{bar:number, line:number, until:number, captured:number, held?:number}[]} */
  let channels = [];
  let last = 0;
  let previousRate = PEAK_RELEASE.medium;
  let hold = "off";

  function resetHold() {
    for (const channel of channels) {
      channel.line = -Infinity;
      channel.until = 0;
      channel.captured = -Infinity;
      channel.held = undefined;
    }
  }

  function advance(values, release, peakHold, now, measured = true) {
    if (channels.length !== values.length) {
      channels = values.map(() => ({
        bar: -Infinity,
        line: -Infinity,
        until: 0,
        captured: -Infinity,
      }));
    }
    if (hold !== peakHold) resetHold();
    hold = peakHold;
    // A setting change takes effect now, including after idle time below the scale.
    const rate = previousRate;
    previousRate = PEAK_RELEASE[release] ?? PEAK_RELEASE.medium;
    const dt = Math.max(0, now - last);
    for (const [i, c] of channels.entries()) {
      const value = Number.isFinite(values[i]) ? values[i] : -Infinity;
      c.bar = Math.max(value, c.bar - (rate * dt) / 1000);
      if (hold === "off") continue;
      // A frame spanning expiry only falls for the part after the hold.
      c.line -= (rate * Math.min(dt, Math.max(0, now - c.until))) / 1000;
      // Repainting may move an existing line but cannot capture a pre-reset sample.
      if (!measured && Number.isFinite(c.line)) c.line = Math.max(c.line, value);
      if (measured && value >= c.line && Number.isFinite(value)) {
        c.line = value;
        c.captured = value;
        c.until = hold === "infinite" ? Infinity : now + 3000;
      }
      // The line keeps moving after expiry. Only its original measurement belongs in a tooltip.
      c.held = now < c.until ? c.captured : undefined;
    }
    last = now;
    return channels;
  }

  // Send sparse dB anchors, never pixels. They survive dropped intermediate Measures,
  // rebuilds and reconnects. -1 denotes indefinite hold, null denotes no signal.
  function checkpoint(now = performance.now()) {
    return channels.flatMap(({ bar, line, until }) => [
      Number.isFinite(bar) ? bar : null,
      Number.isFinite(line) ? line : null,
      until === Infinity ? -1 : Math.max(0, Math.ceil(until - now)),
    ]);
  }
  return {
    advance,
    resetHold,
    checkpoint,
    reset: () => {
      channels = [];
      last = 0;
    },
  };
}

// The mounted panel owns its envelope. Device Link samples it after layout effects,
// just as it samples the Stats viewport. No cross-panel or persisted measurement state.
const panels = new Map();
const listeners = new Set();
export function registerPeakEnvelope(id, envelope) {
  if (id) panels.set(id, envelope);
  return () => {
    if (panels.get(id) === envelope) panels.delete(id);
  };
}
export function peakCheckpoint(id) {
  return panels.get(id)?.checkpoint();
}
export function notifyPeakChange(id) {
  if (id) for (const listener of listeners) listener(id);
}
export function subscribePeakChange(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

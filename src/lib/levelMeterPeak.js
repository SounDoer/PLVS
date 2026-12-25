import { DECAY_HOLD_MS, decayToward } from "../math/peakDecay.js";

/** dB per second. Keep time and level independent of the visible scale. */
export const PEAK_RELEASE = Object.freeze({ slow: 12, medium: 24, fast: 48 });

// Pure repaint shared with browser viewers. Only a host measurement
// can capture a new hold or restart its timer.
export function samplePeakChannel(channel, input, rate, hold, last, lastLine, now) {
  const value = Number.isFinite(input) ? input : -Infinity;
  const bar = Math.max(value, channel.bar - (rate * Math.max(0, now - last)) / 1000);
  if (hold !== "decay") return { ...channel, bar };
  const line = Number.isFinite(channel.line)
    ? decayToward(channel.line, value, channel.until, lastLine, now)
    : -Infinity;
  return {
    ...channel,
    bar,
    line,
    held: now < channel.until ? (channel.captured ?? channel.held) : undefined,
  };
}

export function createPeakEnvelope() {
  /** @type {{bar:number, line:number, until:number, captured:number, held?:number}[]} */
  let channels = [];
  let input = [];
  let last = 0;
  let lastLine = 0;
  let previousRate = PEAK_RELEASE.medium;
  let hold = "off";

  function resetHold() {
    lastLine = 0;
    for (const channel of channels) {
      channel.line = -Infinity;
      channel.until = 0;
      channel.captured = -Infinity;
      channel.held = undefined;
    }
  }

  function advanceLine(c, value, now, measured) {
    // Repainting may move an existing line but cannot capture a pre-reset sample.
    if (measured || Number.isFinite(c.line))
      c.line = decayToward(c.line, value, c.until, lastLine, now);
    if (measured && value >= c.line && Number.isFinite(value)) {
      c.line = value;
      c.captured = value;
      c.until = now + DECAY_HOLD_MS;
    }
    c.held = now < c.until ? c.captured : undefined;
  }

  function replayDecay(values, now) {
    if (hold !== "decay" || !Number.isFinite(now) || values.length !== channels.length) return;
    for (const [i, channel] of channels.entries()) {
      const value = values[i];
      advanceLine(channel, Number.isFinite(value) ? value : -Infinity, now, true);
    }
    lastLine = Math.max(lastLine, now);
  }

  function advance(values, release, maxHold, now, measured = true, samplePeaks = []) {
    input = values;
    if (channels.length !== values.length) {
      channels = values.map(() => ({
        bar: -Infinity,
        line: -Infinity,
        until: 0,
        captured: -Infinity,
      }));
    }
    if (hold !== maxHold) resetHold();
    hold = maxHold;
    // A setting change takes effect now, including after idle time below the scale.
    const rate = previousRate;
    previousRate = PEAK_RELEASE[release] ?? PEAK_RELEASE.medium;
    const dt = Math.max(0, now - last);
    for (const [i, c] of channels.entries()) {
      const value = Number.isFinite(values[i]) ? values[i] : -Infinity;
      c.bar = Math.max(value, c.bar - (rate * dt) / 1000);
      if (hold === "off") continue;
      if (hold === "hold") {
        // Only the engine has seen every sample since the session's last reset.
        const peak = samplePeaks?.[i];
        c.line = Number.isFinite(peak) ? peak : -Infinity;
        c.until = Number.isFinite(peak) ? Infinity : 0;
        c.captured = c.line;
        c.held = Number.isFinite(peak) ? peak : undefined;
        continue;
      }
      advanceLine(c, value, now, measured);
    }
    last = now;
    lastLine = now;
    return channels;
  }

  // Project each paint from the last measurement. A second view or a Hardware Display
  // read must not advance the measurement clock or restart the hold timer.
  function sample(now) {
    return channels.map((channel, i) =>
      samplePeakChannel(channel, input[i], previousRate, hold, last, lastLine, now)
    );
  }

  // Send sparse dB anchors, never pixels. They survive dropped intermediate Measures,
  // rebuilds and reconnects. -1 denotes indefinite hold, null denotes no signal.
  function checkpoint(now = performance.now(), decayAgeMs = undefined) {
    if (decayAgeMs)
      for (const { line, until } of channels)
        decayAgeMs.push(Number.isFinite(line) && until > 0 ? Math.max(0, now - until) : 0);
    return sample(now).flatMap(({ bar, line, until }) => [
      Number.isFinite(bar) ? bar : null,
      Number.isFinite(line) ? line : null,
      until === Infinity ? -1 : Math.max(0, Math.ceil(until - now)),
    ]);
  }
  return {
    advance,
    replayDecay,
    settleBars(values) {
      if (values.length === channels.length) input = values;
    },
    sample,
    resetHold,
    checkpoint,
    reset: () => {
      channels = [];
      input = [];
      last = 0;
      lastLine = 0;
    },
  };
}

// Mounted views expose the panel envelope to Hardware Display after layout effects,
// just as it samples the Stats viewport. No cross-panel or persisted measurement state.
const panels = new Map();
const listeners = new Set();
export function registerPeakEnvelope(id, envelope) {
  if (id) panels.set(id, envelope);
  return () => {
    if (panels.get(id) === envelope) panels.delete(id);
  };
}
export function peakCheckpoint(id, decayAgeMs = undefined) {
  return panels.get(id)?.checkpoint(performance.now(), decayAgeMs);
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

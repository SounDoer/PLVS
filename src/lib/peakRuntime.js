import { createPeakEnvelope, registerPeakEnvelope } from "./levelMeterPeak.js";

// A Workbench can have two mounted views of one panel while fullscreen is open.
// A Workbench subscription survives both views. Standalone previews release on detach.
export function createPeakRuntime(clock = () => performance.now()) {
  const panels = new Map();

  function resetPanel(panel) {
    panel.envelope.reset();
    panel.input = null;
    panel.measurement = null;
    panel.seen = new WeakSet();
    panel.cursor = null;
  }

  function reconcile(subscriptions, epoch) {
    const retained = new Set();
    for (const { panelId, release, hold } of subscriptions) {
      retained.add(panelId);
      let panel = panels.get(panelId);
      if (!panel) {
        panel = { envelope: createPeakEnvelope(), views: 0, frozen: true };
        panels.set(panelId, panel);
      }
      panel.retained = true;
      configure(panel, epoch, release, hold, clock());
    }
    for (const [key, panel] of panels) {
      if (!panel.retained || retained.has(key)) continue;
      panel.retained = false;
      if (!panel.views) panels.delete(key);
    }
  }

  function attach(id) {
    const key = id || Symbol();
    let panel = panels.get(key);
    if (!panel) {
      panel = { envelope: createPeakEnvelope(), views: 0, frozen: true };
      panels.set(key, panel);
    }
    panel.views++;
    return {
      panel,
      detach() {
        if (--panel.views === 0) {
          panel.unregister?.();
          panel.unregister = null;
          panel.frozen = true;
          if (!panel.retained) panels.delete(key);
        }
      },
    };
  }

  function accept(panel, measurement, values, samplePeaks, history, now) {
    if (panel.seen.has(measurement)) return;
    panel.seen.add(measurement);
    const { release, hold } = panel;
    let measured = true;
    if (hold === "decay" && history?.length && history.rowAt) {
      // A delayed paint can skip a transient entirely. Only replay the missed
      // measurements into the line. The bar retains its own Release clock.
      const prior = panel.cursor;
      // The intake can already contain later frames when React commits this one.
      let end = history.length - 1;
      while (end >= 0 && history.rowAt(end).peakDb !== measurement) end--;
      const version = history.version - (history.length - 1 - end);
      const missed = prior?.history === history ? version - prior.version : 0;
      if (end >= 0 && missed > 1) {
        const latest = history.timestampAt(end);
        // The ring is already bounded. Earlier peaks can suppress later timer restarts.
        const first = Math.max(0, end + 1 - missed);
        // The latest frame is applied below with the current bar input.
        for (let index = first; index < end; index++) {
          const row = history.rowAt(index);
          panel.envelope.replayDecay(row.peakDb, now - (latest - row.timestampMs));
        }
      }
      // A queued render from before a local clear must not recapture its peak.
      if (prior?.history === history && missed <= 0) measured = false;
      else if (end >= 0) panel.cursor = { history, version };
    }

    panel.envelope.advance(values, release, hold, now, measured, samplePeaks);
    panel.measurement = measurement;
    panel.input = values;
    panel.samplePeaks = samplePeaks;
  }

  // Capture before React batches display updates. Use the same cursor when
  // returning from Snapshot so only undelivered measurements are replayed.
  function ingest(values, samplePeaks, history) {
    if (!panels.size || !Array.isArray(values) || !values.length) return;
    const now = clock();
    for (const panel of panels.values()) {
      if (panel.retained || !panel.frozen) accept(panel, values, values, samplePeaks, history, now);
    }
  }

  function configure(panel, epoch, release, hold, now) {
    if (!panel.seen || panel.epoch !== epoch) {
      resetPanel(panel);
      panel.epoch = epoch;
    } else if (panel.hold !== hold) {
      panel.seen = new WeakSet();
      panel.cursor = null;
      panel.envelope.resetHold();
    }
    if (panel.input && (panel.release !== release || panel.hold !== hold)) {
      panel.envelope.advance(panel.input, release, hold, now, false, panel.samplePeaks);
    }
    panel.release = release;
    panel.hold = hold;
  }

  function sync(
    panel,
    { panelId, epoch, release, hold, frozen, measurement, values, history, samplePeaks },
    now
  ) {
    configure(panel, epoch, release, hold, now);
    if (panel.frozen !== frozen) {
      panel.frozen = frozen;
      panel.unregister?.();
      panel.unregister = frozen ? null : registerPeakEnvelope(panelId, panel.envelope);
    }
    if (frozen) return;
    if (hold === "hold" && measurement === panel.measurement && panel.samplePeaks !== samplePeaks) {
      panel.envelope.advance(panel.input, release, hold, now, false, samplePeaks);
      panel.samplePeaks = samplePeaks;
    }
    accept(panel, measurement, values, samplePeaks, history, now);
  }

  return {
    attach,
    ingest,
    sync,
    reconcile,
    sample: (id) => panels.get(id)?.envelope.sample(clock()) ?? [],
    checkpoint: (id, decayAgeMs = undefined) =>
      panels.get(id)?.envelope.checkpoint(clock(), decayAgeMs),
    // Repeated checkpoints must settle at the same target as the stopped
    // meter. A repaint is not a measurement and cannot recapture a Hold.
    settleBars(values) {
      if (!values?.length) return;
      for (const panel of panels.values()) {
        // A restored Hold has channel peaks but no live input yet.
        if ((panel.input ?? panel.samplePeaks)?.length !== values.length) continue;
        panel.envelope.settleBars(values);
        panel.input = values;
      }
    },
    saveHolds() {
      const saved = new Map();
      for (const [id, panel] of panels) {
        if (panel.hold !== "hold") continue;
        const values = panel.envelope.sample(clock());
        if (values.some(({ line }) => Number.isFinite(line)))
          saved.set(
            id,
            values.map(({ line }) => line)
          );
      }
      return saved;
    },
    restoreHolds(saved) {
      for (const [id, peaks] of saved) {
        const panel = panels.get(id);
        if (panel?.hold !== "hold") continue;
        // Restore only the authoritative line. No measurement or current bar
        // can be inferred from the earlier peak.
        panel.samplePeaks = peaks;
        panel.envelope.advance(
          peaks.map(() => -Infinity),
          panel.release,
          panel.hold,
          clock(),
          false,
          peaks
        );
      }
    },
    resetSamplePeakMax() {
      for (const panel of panels.values()) {
        if (panel.hold === "hold") {
          panel.samplePeaks = [];
          panel.envelope.resetHold();
        }
      }
    },
    clearHold: (id) => panels.get(id)?.envelope.resetHold(),
    reset: () => panels.forEach(resetPanel),
  };
}

import { accumulateSpectrumMaxHold } from "../math/spectrumMaxHold.js";
import { stepSpectrumDecay } from "../math/spectrumDecay.js";

export function createSpectrumHold(mode = "hold") {
  let decay = null;
  let centers = null;
  const hold = {
    primary: null,
    secondary: null,
    get bandCentersHz() {
      return centers;
    },
    clear() {
      centers = null;
      decay = null;
      hold.primary = null;
      hold.secondary = null;
    },
    ingest(data, timestampMs = NaN) {
      if (!data?.smoothDb?.length) return;
      const grid = data.bandCentersHz;
      if (
        grid &&
        centers &&
        grid !== centers &&
        (grid.length !== centers.length || grid.some((hz, index) => hz !== centers[index]))
      )
        hold.clear();
      centers = grid;
      if (mode === "decay") {
        // Use the same centi-dB comparisons as history, but follow every
        // delivered curve on the capture clock, even between visual ticks.
        if (!Number.isFinite(timestampMs)) return;
        decay ??= { time: timestampMs };
        if (timestampMs < decay.time) return;
        stepSpectrumDecay(decay, data.smoothDb, data.smoothDbB, timestampMs, true);
        hold.primary = decay.a?.values;
        hold.secondary = decay.b?.values;
        return;
      }
      hold.primary = accumulateSpectrumMaxHold(hold.primary, data.smoothDb);
      hold.secondary = data.smoothDbB?.length
        ? accumulateSpectrumMaxHold(hold.secondary, data.smoothDbB)
        : null;
    },
  };
  return hold;
}

// A subscription lives as long as the open panel and its analysis key.
// Split and fullscreen views can both disappear without retiring it.
export function createLiveSpectrumHolds() {
  let panels = new Map();
  return {
    reconcile(subscriptions) {
      const next = new Map();
      for (const { panelId, key, mode = "hold" } of subscriptions) {
        const previous = panels.get(panelId);
        next.set(
          panelId,
          previous?.key === key && previous.mode === mode
            ? previous
            : { key, mode, hold: createSpectrumHold(mode) }
        );
      }
      panels = next;
    },
    ingest(results, timestampMs = NaN) {
      if (!results) return;
      for (const { key, hold } of panels.values()) hold.ingest(results[key], timestampMs);
    },
    read(panelId, key, mode = "hold") {
      const entry = panels.get(panelId);
      return entry?.key === key && entry.mode === mode ? entry.hold : null;
    },
    saveHolds() {
      const saved = new Map();
      for (const [id, { key, mode, hold }] of panels) {
        if (mode === "hold" && hold.primary && hold.bandCentersHz?.length)
          saved.set(id, {
            key,
            grid: hold.bandCentersHz,
            primary: hold.primary,
            secondary: hold.secondary,
          });
      }
      return saved;
    },
    restoreHolds(saved, centers) {
      for (const [id, { key, grid, primary, secondary }] of saved) {
        const entry = panels.get(id);
        if (
          entry?.mode === "hold" &&
          entry.key === key &&
          primary.length === centers?.length &&
          grid.length === centers.length &&
          grid.every((hz, i) => hz === centers[i])
        )
          entry.hold.ingest({ bandCentersHz: centers, smoothDb: primary, smoothDbB: secondary });
      }
    },
    reset() {
      for (const { hold } of panels.values()) hold.clear();
    },
  };
}

import { dockSubscriptions } from "./displayConfig.js";
import { livePanelSubscriptions, spectrumHoldSubscriptions } from "../analysis/analysisRequests.js";
import { polarEnvelopeAt } from "../math/vectorscopePolarMath.js";
import { fileMarkerCursor } from "./fileMarkerCursor.js";

// File slabs already summarize all recorded modes. Share a single lookup per
// slab revision, including across panels with different axes or Stereo Map modes.
function summaries(project) {
  const cache = new WeakMap();
  return (rows) => {
    if (!rows?.length) return null;
    const cached = cache.get(rows);
    const start = rows.retainedStartSequence;
    const previous = cached?.start === start ? cached : null;
    if (previous && previous.version === rows.version) return previous.result;
    const result = project(rows, rows.length - 1, previous?.result);
    cache.set(rows, { start, version: rows.version, result });
    return result;
  };
}

const polar = summaries((rows, index, previous) => ({
  index,
  envelope: polarEnvelopeAt(rows, index, previous),
}));
const polarHold = summaries((rows, index) => rows.polarMaxHoldAt(index));
const stereo = summaries((rows, index) => rows.holdAt(index)?.values);
const spectrum = summaries((rows, index) => {
  const hold = rows.maxHoldAt(index);
  return { primary: hold?.dbList, secondary: hold?.dbListB };
});

// Use the same effective panel namespace as Live. File Decay stays off.
export function fileSubscriptions(view) {
  const { workspace, derived } = view;
  const subscriptions = {
    peaks: livePanelSubscriptions(workspace, derived, "file").peaks,
    holds: spectrumHoldSubscriptions(workspace, derived.spectrumRequests, "file"),
  };
  if (view.docked && view.dock.length) {
    const dock = dockSubscriptions(view, "file");
    subscriptions.peaks.push(...dock.peaks);
    subscriptions.holds.push(...dock.holds);
  }
  return subscriptions;
}

export function createFileViewInstruments(intake, { peaks, holds }) {
  const spectrumKeys = new Map(holds.map(({ panelId, key }) => [panelId, key]));
  const byPanel = new Map(peaks.map((config) => [config.panelId, config]));
  const cursors = new Map();
  for (const config of peaks) {
    if (config.kind === "markers") cursors.set(config.panelId, fileMarkerCursor(intake, config));
  }
  return {
    pending() {
      for (const cursor of cursors.values()) if (cursor.pending()) return true;
      return false;
    },
    advance(yieldNow = () => false) {
      for (const cursor of cursors.values()) if (!cursor.advance(yieldNow)) return false;
      return true;
    },
    peakRuntime: intake.peakRuntime,
    liveSpectrumHolds: {
      read(panelId, key, mode) {
        if (mode !== "hold" || spectrumKeys.get(panelId) !== key) return null;
        return (
          spectrum(intake.getSpectrogramSnapsForKey(key)) ?? { primary: null, secondary: null }
        );
      },
    },
    livePanelPeaks: {
      correlation: (key) => intake.fileCorrelations?.get(key),
      read(panelId, key) {
        const config = byPanel.get(panelId);
        if (config?.key !== key) return null;
        if (config.kind === "stereo") {
          const values = stereo(intake.getVisualStereoMapHistByKey(key))?.[config.mode];
          return { config, peaks: values ? { values } : null };
        }
        if (config.kind === "polar") {
          const rows = intake.getVisualVectorscopeHistByKey(key);
          const fan = polar(rows);
          if (!fan?.envelope) return { config };
          return {
            config,
            envelope: fan.envelope,
            held: config.choice === "hold" ? polarHold(rows) : null,
          };
        }
        return { config, tracker: cursors.get(panelId).read() };
      },
    },
  };
}

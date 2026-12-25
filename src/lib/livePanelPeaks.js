import {
  createChannelPlaybackMaxTracker,
  createPlaybackMaxTracker,
  hasPlaybackSignal,
  updateChannelPlaybackMax,
  updatePlaybackMax,
} from "./levelMeterPlaybackMax.js";
import { atOrBeforeTimestampIndex } from "./snapshotResolve.js";
import { clampCorrelation, hasPairSignal } from "../math/vectorscopeMath.js";
import { polarDecay, stereoPeaks } from "../math/maxHold.js";
import {
  createStereoMapDerivationScratch,
  visitSelectedStereoMapDerivedPoints,
} from "../math/stereoMapMath.js";
import {
  aggregatePolarLevel,
  polarPeaks,
  smoothPolarBins,
  selectPolarWindow,
  POLAR_LEVEL_WINDOW_MS,
  updatePolarLevelEnvelope,
  updatePolarMaxHold,
} from "../math/vectorscopePolarMath.js";
import {
  createSpectrumPeakTracker,
  updateSpectrumPeakTracker,
} from "../math/spectrumPeakMarkers.js";
import { spectrumTiltOffsets } from "../math/spectrumMath.js";

// One capture clock and one maximum per mode, shared by every Live surface.
function createPlaybackTrackers() {
  return {
    peak: createChannelPlaybackMaxTracker("peak"),
    rms: createChannelPlaybackMaxTracker("rms"),
    momentary: createPlaybackMaxTracker("momentary"),
    shortTerm: createPlaybackMaxTracker("shortTerm"),
  };
}

function ingestPlayback(playback, frame, nowMs) {
  if (!Number.isFinite(nowMs) || !frame.peakDb?.length) return;
  const audible = hasPlaybackSignal(frame.peakDb);
  for (const mode of ["peak", "rms"]) {
    const values = mode === "peak" ? frame.peakDb : frame.rmsDb;
    if (!values?.length) continue;
    const count = playback[mode].playbackMax.length;
    if (count && count !== values.length) playback[mode] = createChannelPlaybackMaxTracker(mode);
    updateChannelPlaybackMax(playback[mode], { enabled: true, mode, values, nowMs });
  }
  for (const mode of ["momentary", "shortTerm"]) {
    updatePlaybackMax(playback[mode], {
      enabled: true,
      mode,
      nowMs,
      audible,
      value: mode === "momentary" ? frame.lufsMomentary : frame.lufsShortTerm,
    });
  }
}

function sameGrid(a, b) {
  return a === b || (a?.length === b.length && b.every((hz, i) => hz === a[i]));
}

function createEntry(config) {
  return {
    config,
    grid: null,
    held: null,
    peaks: null,
    tracker: null,
    envelope: null,
    time: null,
    history: null,
  };
}

// Requests own the expensive analysis. Each open panel gets its own clear
// boundary, including while no React view exists for that tab.
export function createLivePanelPeaks() {
  let panels = new Map();
  const stereoGroups = new Map();
  let stereoScratch = null;
  const peakInputs = new Map();
  let playback = createPlaybackTrackers();
  // Advance once per changed input, independent of tab visibility and USB pacing.
  const correlations = new Map();
  function ingestCorrelations(frame) {
    const results = frame.vectorscopeResultsByKey;
    for (const key of correlations.keys()) {
      if (!results?.[key]) correlations.delete(key);
    }
    for (const key in results) {
      const row = results[key];
      if (!row) continue;
      const value = hasPairSignal(frame.peakDb, row.pairX ?? 0, row.pairY ?? 1)
        ? clampCorrelation(row.correlation)
        : null;
      if (value == null) correlations.delete(key);
      else correlations.set(key, value);
    }
  }
  function reconcile(subscriptions) {
    const next = new Map();
    for (const config of subscriptions) {
      const old = panels.get(config.panelId);
      const prev = old?.config;
      const entry =
        prev && prev.key === config.key && prev.kind === config.kind && prev.mode === config.mode
          ? old
          : createEntry(config);
      if (prev?.choice !== config.choice) entry.peaks = entry.held = null;
      if (prev?.tilt !== config.tilt || prev?.min !== config.min || prev?.max !== config.max)
        entry.tracker = null;
      entry.config = config;
      next.set(config.panelId, entry);
    }
    panels = next;
    stereoGroups.clear();
    for (const { config } of panels.values()) {
      if (config.kind !== "stereo") continue;
      let group = stereoGroups.get(config.key);
      if (!group) {
        group = { modes: new Set(), ids: [] };
        stereoGroups.set(config.key, group);
      }
      group.modes.add(config.mode);
      group.ids.push(config.panelId);
    }
    if (!stereoGroups.size) {
      stereoScratch = null;
      peakInputs.clear();
    }
  }

  // Hold and Decay consume only opaque, unprojected values. Normalize the
  // pair once for all subscribed modes. Each panel still owns its timers.
  function ingestStereo(frame, time) {
    for (const [key, group] of stereoGroups) {
      const row = frame.stereoMapResultsByKey?.[key];
      const grid = row?.bandCentersHz;
      if (!grid?.length) continue;
      const ready =
        Number.isFinite(time) &&
        row.pl?.length === grid.length &&
        row.pr?.length === grid.length &&
        row.c?.length === grid.length;
      if (ready) {
        if (stereoScratch?.bandCount !== grid.length) {
          stereoScratch = createStereoMapDerivationScratch(grid.length);
          peakInputs.clear();
        }
        for (const mode of group.modes) {
          if (!peakInputs.has(mode)) peakInputs.set(mode, { values: new Array(grid.length) });
        }
        visitSelectedStereoMapDerivedPoints(
          row,
          group.modes,
          (mode, band, value, state, opacity) => {
            peakInputs.get(mode).values[band] = state === "valid" && opacity === 1 ? value : null;
          },
          stereoScratch
        );
      }
      for (const id of group.ids) {
        const entry = panels.get(id);
        if (!sameGrid(entry.grid, grid)) entry.peaks = null;
        entry.grid = grid;
        if (!ready) continue;
        const { mode, choice } = entry.config;
        entry.peaks = stereoPeaks(
          entry.peaks,
          mode,
          choice,
          peakInputs.get(mode),
          time,
          choice === "decay"
        );
      }
    }
  }

  function ingest(frame, time) {
    ingestPlayback(playback, frame, time);
    ingestCorrelations(frame);
    ingestStereo(frame, time);
    for (const entry of panels.values()) {
      const { kind, key, tilt, min, max } = entry.config;
      if (kind !== "markers") continue;
      const row = frame.spectrumResultsByKey?.[key];
      const grid = row?.bandCentersHz;
      if (!grid?.length) continue;
      if (!sameGrid(entry.grid, grid)) {
        entry.peaks = null;
        entry.tracker = null;
      }
      entry.grid = grid;
      if (row.smoothDb?.length !== grid.length) continue;
      if (!entry.tracker) {
        entry.tracker = createSpectrumPeakTracker();
        entry.bands = Array.from(grid, (fCenter) => ({ fCenter }));
        entry.offsets = spectrumTiltOffsets(grid, tilt);
      }
      updateSpectrumPeakTracker(entry.tracker, {
        bands: entry.bands,
        octaveSmoothing: entry.config.octaveSmoothing,
        db: row.smoothDb,
        offsets: entry.offsets,
        minHz: min,
        maxHz: max,
      });
    }
  }

  function ingestPolar(key, history, time, delayed = null) {
    // The review slab may extend past this delivery. End the fan at the
    // actual tick, excluding later observations even on a tied millisecond.
    let window = history;
    if (delayed) {
      const index = atOrBeforeTimestampIndex(history, time - 1) + 1;
      window = {
        length: index + 1,
        timestampAt: (i) => (i === index ? time : history.timestampAt(i)),
        rowAt: (i) => (i === index ? delayed : history.rowAt(i)),
      };
    }
    let rows, target, instant, raw;
    for (const entry of panels.values()) {
      const config = entry.config;
      if (config.kind !== "polar" || config.key !== key) continue;
      if (entry.history !== history) {
        // A restored Hold has no history slab until the first new row.
        if (entry.history) Object.assign(entry, createEntry(config));
        entry.history = history;
      }
      rows ??= selectPolarWindow(window, POLAR_LEVEL_WINDOW_MS);
      target ??= aggregatePolarLevel(rows);
      const elapsed = entry.time === null ? 0 : Math.max(0, time - entry.time);
      entry.time = time;
      entry.envelope = updatePolarLevelEnvelope(entry.envelope, target, elapsed);
      if (config.choice === "decay") {
        // Only the current row starts timers. The wider fan window is visual.
        raw ??= polarPeaks(rows.slice(-1));
        instant ??= smoothPolarBins(raw);
        entry.peaks = polarDecay(entry.peaks, instant, time);
        entry.held = entry.peaks.values.map((value, i) => Math.max(value, entry.envelope[i]));
      } else if (config.choice === "hold") {
        // A local clear must not bring a pre-clear transient back from the 180 ms window.
        raw ??= polarPeaks(rows.slice(-1));
        entry.peaks = updatePolarMaxHold(entry.peaks, raw, { enabled: true });
        entry.held = smoothPolarBins(entry.peaks);
      }
    }
  }

  function read(panelId, key) {
    const entry = panels.get(panelId);
    return entry?.config.key === key ? entry : null;
  }

  return {
    reconcile,
    ingest,
    ingestPolar,
    playbackMax: (mode) => playback[mode]?.playbackMax,
    correlation(key) {
      return correlations.get(key);
    },
    read,
    clear(panelId, key) {
      const entry = read(panelId, key);
      if (entry) entry.peaks = entry.held = null;
    },
    savePolarLevels() {
      const levels = new Map();
      for (const [id, { config, envelope }] of panels) {
        if (config.kind === "polar" && envelope) levels.set(id, { key: config.key, envelope });
      }
      return levels;
    },
    restorePolarLevels(levels) {
      for (const [id, { key, envelope }] of levels) {
        const entry = read(id, key);
        if (entry?.config.kind === "polar") entry.envelope = envelope;
      }
    },
    saveHolds() {
      const saved = new Map();
      for (const [id, { config, grid, peaks }] of panels) {
        // Exclude history, current envelopes, Decay timers and marker trackers.
        if (config.choice === "hold" && peaks) saved.set(id, { config, grid, peaks });
      }
      return saved;
    },
    restoreHolds(saved, centers) {
      for (const [id, { config, grid, peaks }] of saved) {
        const entry = read(id, config.key);
        if (
          entry?.config.choice !== "hold" ||
          entry.config.kind !== config.kind ||
          entry.config.mode !== config.mode
        )
          continue;
        if (config.kind === "polar") {
          entry.peaks = peaks;
          entry.held = smoothPolarBins(peaks);
        } else if (centers && sameGrid(grid, centers)) {
          entry.grid = centers;
          // A resumed stream can restart its local timestamps at zero.
          entry.peaks = { ...peaks, time: -Infinity };
        }
      }
    },
    reset() {
      playback = createPlaybackTrackers();
      correlations.clear();
      for (const [id, entry] of panels) panels.set(id, createEntry(entry.config));
    },
  };
}

import { decodePacket } from "./wire.js";
import { buildStatsMetrics } from "../lib/statsCatalog.js";
import { PEAK_RELEASE } from "../lib/levelMeterPeak.js";
import { decayToward } from "../math/peakDecay.js";

function applyPages(previous, pages) {
  const tracks = new Map();
  for (const page of pages) {
    const old = page.reset ? null : previous.get(page.id);
    const rows = old?.rows ?? new Map();
    if (old) {
      for (let n = old.first; n < page.first; n++) rows.delete(n);
    }
    for (const [seq, row] of page.changes) rows.set(seq, row);
    tracks.set(page.id, {
      first: page.first,
      last: page.last,
      kind: page.kind,
      key: page.key,
      step: page.step,
      rows,
      bands: page.bands ?? old?.bands,
      start: Math.max(
        page.first,
        Math.min(old?.start ?? Infinity, page.changes[0]?.[0] ?? Infinity)
      ),
    });
  }
  return tracks;
}

function slab(length, rowAt, version) {
  return { length, version, rowAt, timestampAt: (i) => rowAt(i)?.timestampMs };
}

function chartInputs({ length, base, times, blocks }, tracks, version) {
  const clocks = new Map(times);
  const scalar = [],
    wave = [],
    spectra = {},
    byKey = new Map();
  for (const track of tracks.values()) {
    const { kind, key, rows, start, last, bands } = track;
    if (kind === "blocks") wave.push(track);
    else if (kind === "spectrum") {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ start, last, rows, bands });
    } else scalar.push(rows);
  }
  for (const [key, parts] of byKey) {
    // A gap between two unlinked charts with the same key stays a gap.
    const ranges = [];
    for (const part of parts.sort((a, b) => a.start - b.start)) {
      const prior = ranges.at(-1);
      const first = Math.max(part.start, prior ? prior.last + 1 : part.start);
      if (first <= part.last)
        ranges.push({
          ...part,
          first,
          offset: prior?.end ?? 0,
          end: (prior?.end ?? 0) + part.last - first + 1,
        });
    }
    const view = slab(
      ranges.at(-1)?.end ?? 0,
      (i) => {
        const range = ranges.find((r) => i >= r.offset && i < r.end);
        if (!range) return;
        const row = range.rows.get(i - range.offset + range.first);
        return row ? { ...row, bands: range.bands } : undefined;
      },
      version
    );
    view.bands = parts[0]?.bands;
    spectra[key] = view;
  }
  const histSourceList = {
    length,
    retainedStartSequence: base,
    rowAt(i) {
      if (i < 0 || i >= length) return;
      const row = { timestampMs: clocks.get(i) };
      for (const rows of scalar) Object.assign(row, rows.get(base + i));
      return row;
    },
    timestampAt(i) {
      return clocks.get(i) ?? this.rowAt(i)?.timestampMs;
    },
  };
  const waveformBlocks = blocks && {
    ...blocks,
    queryRange(start, end, channels = blocks.channels) {
      let extrema = null;
      for (const { step, rows, first, last } of wave) {
        const to = Math.min(last, Math.ceil(end / step) - 1);
        for (let i = Math.max(first, Math.floor(start / step)); i <= to; i++) {
          const row = rows.get(i);
          if (!row) continue;
          if (!extrema)
            extrema = {
              mins: Array(channels).fill(Infinity),
              maxes: Array(channels).fill(-Infinity),
            };
          for (let c = 0; c < channels; c++) {
            extrema.mins[c] = Math.min(extrema.mins[c], row.mins[c]);
            extrema.maxes[c] = Math.max(extrema.maxes[c], row.maxes[c]);
          }
        }
      }
      return extrema;
    },
  };
  return {
    histSourceList,
    waveformBlocks,
    snapshotSpectrumByKey: spectra,
    getSpectrogramSnapsForKey: (key) => spectra[key],
  };
}

// Rebase the host's monotonic clock without synchronizing the two machines.
// Only animate release. A viewer never captures a new peak.
function peakRuntime(frame, state) {
  const arrived = performance.now();
  return {
    sample(id) {
      const c = state.panelControlsById[id];
      const age = performance.now() - arrived;
      return (frame.meters[id] ?? []).map((channel, i) => {
        const input = frame.audio.peakDb?.[i] ?? -Infinity;
        const until = channel.until - frame.now + arrived;
        const bar = Math.max(
          input,
          channel.bar - (age * (PEAK_RELEASE[c.levelMeterRelease] ?? 24)) / 1000
        );
        if (c.levelMeterMaxHold !== "decay") return { ...channel, bar, until };
        const now = arrived + age;
        const line = Number.isFinite(channel.line)
          ? decayToward(channel.line, input, until, arrived, now)
          : -Infinity;
        return { ...channel, bar, until, line, held: now < until ? channel.held : undefined };
      });
    },
  };
}

export function createViewReceiver() {
  let generation = -1,
    config,
    retained = {},
    tracks = new Map(),
    version = 0;
  return ({ generation: incoming, config: setup, frame, timeline, pages, sections }) => {
    if (incoming < generation || (!setup && incoming !== generation)) return null;
    if (setup) {
      config = setup;
      retained = {};
      generation = incoming;
      tracks = new Map();
    }
    if (sections) {
      for (const [key, value] of Object.entries(sections)) retained[key] = decodePacket(value);
      for (const [key, value] of Object.entries(retained)) {
        if (key.endsWith("ResultsByKey")) frame.audio[key] = value;
        else frame[key] = value;
      }
    }
    tracks = applyPages(tracks, pages);
    version++;
    const { state, profile, topology, panelChromeData, appearance } = config;
    const { audio, history, selected } = frame;
    const playbackMax = (mode) => frame.playback[mode];
    const rules = profile?.rules ?? [];
    return {
      state,
      profile,
      panelChromeData,
      appearance,
      frameData: {
        ...topology,
        displayAudio: audio,
        peakFrozen: frame.peakFrozen,
        correlation: frame.correlation,
        hasTpMaxValue: frame.hasTpMaxValue,
        measurementResetEpoch: frame.measurementResetEpoch,
        peakRuntime: peakRuntime(frame, state),
        snapshotPlaybackMax: frame.peakFrozen ? playbackMax : null,
        liveSpectrumHolds: { read: (id) => frame.holds[id] },
        livePanelPeaks: {
          read: (id) => frame.peaks[id],
          correlation: (key) => frame.correlations[key],
          playbackMax,
        },
      },
      historyData: {
        ...history,
        visualWaveformHist: frame.spatialBands
          ? [
              {
                timestampMs: history.visualTimestampMs ?? history.selectedMediaTimestampMs,
                spatialBands: frame.spatialBands,
              },
            ]
          : null,
        ...chartInputs(timeline, tracks, version),
        momentaryRules: rules.filter((rule) => rule.metricId === "momentary"),
        shortTermRules: rules.filter((rule) => rule.metricId === "shortTerm"),
        getVectorscopeHistoryForKey(key) {
          const rows = frame.vectors[key];
          return rows ? slab(rows.length, (i) => rows[i], version) : null;
        },
        resolveSpectrumSnapshotForKey: (key, { withMaxHold = false } = {}) =>
          selected[JSON.stringify([key, withMaxHold])],
        resolveVectorscopeSnapshotForKey: (key, { withMaxHold = false } = {}) =>
          selected[JSON.stringify([key, withMaxHold])],
        resolveStereoMapSnapshotForKey: (key, mode, range, { withHold = false } = {}) =>
          selected[JSON.stringify([key, mode, range.lowerBound, range.upperBound, withHold])],
      },
      metricsData: {
        statsMetrics: buildStatsMetrics(audio),
        dialogueActiveNow: audio.dialogueActiveNow,
        dialogueOffHint: frame.dialogueOffHint,
      },
    };
  };
}

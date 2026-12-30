import { markDisplayRow } from "../lib/displayRows.js";
import {
  decodePacket,
  spectrumSnapshotKey,
  vectorscopeSnapshotKey,
  stereoMapSnapshotKey,
} from "./wire.js";
import { buildStatsMetrics, loudnessTraceRules } from "../lib/statsCatalog.js";
import { PEAK_RELEASE, samplePeakChannel } from "../lib/levelMeterPeak.js";

// Visual history is searched by timestamp. Keep only received runs in its
// index so binary searches never encounter an undelivered column in a gap.
function receivedRanges(previous, page) {
  const ranges = [];
  function add(start, last) {
    if (last < page.first) return;
    const prior = ranges.at(-1);
    if (prior && start <= prior.last + 1) prior.last = Math.max(prior.last, last);
    else ranges.push({ start: Math.max(start, page.first), last });
  }
  let i = 0;
  for (const [seq, row] of page.changes) {
    while (i < previous.length && previous[i].start <= seq) {
      add(previous[i].start, previous[i].last);
      i++;
    }
    if (row) add(seq, seq);
  }
  for (; i < previous.length; i++) add(previous[i].start, previous[i].last);
  return ranges;
}

// Published views may still be on screen when the next packet arrives.
// Copy touched chunks only, even on a long rolling history.
const CHUNK_SIZE = 128;
function rowAt(chunks, seq) {
  return chunks.get(Math.floor(seq / CHUNK_SIZE))?.get(seq);
}

function updateRows(old, page) {
  const chunks = new Map(old?.rows);
  function writable(index) {
    if (chunks.get(index) === old?.rows.get(index)) {
      chunks.set(index, new Map(chunks.get(index)));
    }
    return chunks.get(index);
  }
  if (old && page.first > old.first) {
    const head = Math.floor(page.first / CHUNK_SIZE);
    for (const index of chunks.keys()) {
      if (index < head) chunks.delete(index);
    }
    if (chunks.has(head) && page.first % CHUNK_SIZE) {
      const chunk = writable(head);
      for (const seq of chunk.keys()) if (seq < page.first) chunk.delete(seq);
    }
  }
  for (const [seq, row] of page.changes) writable(Math.floor(seq / CHUNK_SIZE)).set(seq, row);
  return chunks;
}

function sameTracks(a, b) {
  return a.length === b?.length && a.every((track, i) => track === b[i]);
}

function applyPages(previous, pages) {
  const tracks = new Map();
  for (const page of pages) {
    const old = page.reset ? null : previous.get(page.trackId);
    if (
      old &&
      !page.changes.length &&
      page.bands == null &&
      old.first === page.first &&
      old.last === page.last &&
      old.key === page.key &&
      old.kind === page.kind &&
      old.step === page.step &&
      old.id === page.id
    ) {
      tracks.set(page.trackId, old);
      continue;
    }
    const rows = updateRows(old, page);
    tracks.set(page.trackId, {
      id: page.id,
      first: page.first,
      last: page.last,
      kind: page.kind,
      key: page.key,
      step: page.step,
      rows,
      bands: page.bands ?? old?.bands,
      ranges:
        page.kind === "spectrum" || page.kind === "overlay"
          ? receivedRanges(old?.ranges ?? [], page)
          : undefined,
    });
  }
  return tracks;
}

function slab(length, rowAt, version) {
  return { length, version, rowAt, timestampAt: (i) => rowAt(i)?.timestampMs };
}

function visualHistory(parts, version) {
  // Unlinked panels can cover overlapping or disjoint portions of one key.
  const runs = parts.flatMap(({ ranges, rows, bands }) =>
    ranges.map(({ start, last }) => ({ start, last, rows, bands }))
  );
  const ranges = [];
  for (const part of runs.sort((a, b) => a.start - b.start)) {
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
  // Time searches need no copy of the row with its band metadata attached.
  function lookup(i, timeOnly) {
    if (i < 0) return;
    let lo = 0,
      hi = ranges.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ranges[mid].end <= i) lo = mid + 1;
      else hi = mid;
    }
    const range = ranges[lo];
    if (!range) return;
    const row = rowAt(range.rows, i - range.offset + range.first);
    if (timeOnly) return row?.timestampMs;
    return range.bands && row ? { ...row, bands: range.bands } : row;
  }
  return {
    length: ranges.at(-1)?.end ?? 0,
    version,
    rowAt: (i) => lookup(i, false),
    timestampAt: (i) => lookup(i, true),
  };
}

function samePairs(a = [], b = []) {
  return (
    a.length === b.length && a.every(([i, value], n) => i === b[n][0] && Object.is(value, b[n][1]))
  );
}

function scalarHistory({ length, base, times, scrollBounds }, parts, cache) {
  // A clock or scroll boundary may move without a new measurement row.
  const prior = cache.scalar;
  if (
    prior &&
    length === prior.length &&
    base === prior.base &&
    sameTracks(parts, prior.parts) &&
    samePairs(times, prior.times) &&
    samePairs(scrollBounds, prior.scrollBounds)
  )
    return prior.view;
  const clocks = new Map(times);
  const scalar = [];
  const markers = new Map();
  for (const { kind, rows } of parts) {
    if (kind !== "markers") {
      scalar.push(rows);
      continue;
    }
    for (const chunk of rows.values()) {
      for (const [seq, marker] of chunk) {
        if (Number.isFinite(marker.timestampMs)) clocks.set(seq - base, marker.timestampMs);
        markers.set(seq, { from: marker.from, to: marker.to });
      }
    }
  }
  const histSourceList = {
    length,
    retainedStartSequence: base,
    scrollBounds: new Map(scrollBounds),
    rowAt(i) {
      if (i < 0 || i >= length) return;
      const row = { timestampMs: clocks.get(i) };
      for (const rows of scalar) Object.assign(row, rowAt(rows, base + i));
      return row;
    },
    timestampAt(i) {
      return clocks.get(i) ?? this.rowAt(i)?.timestampMs;
    },
  };
  const view = {
    histSourceList,
    frequencyMarkerIndex: {
      query(from, to) {
        return [...markers]
          .filter(([seq]) => seq - base >= from && seq - base <= to)
          .map(([seq, marker]) => ({ logicalIndex: seq - base, marker }))
          .sort((a, b) => a.logicalIndex - b.logicalIndex);
      },
    },
  };
  cache.scalar = { length, base, times, scrollBounds, parts, view };
  return view;
}

function chartInputs(timeline, tracks, version, cache, live) {
  const { blocks } = timeline;
  const scalar = [],
    wave = new Map(),
    overlays = new Map(),
    spectra = {},
    byKey = new Map();
  cache.overlays ??= new WeakMap();
  for (const track of tracks.values()) {
    const { kind, key } = track;
    if (kind === "overlay") {
      if (!cache.overlays.has(track)) cache.overlays.set(track, visualHistory([track], version));
      overlays.set(track.id, cache.overlays.get(track));
    } else if (kind === "blocks") wave.set(track.id, track);
    else if (kind === "spectrum") {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(track);
    } else scalar.push(track);
  }
  const nextSpectra = new Map();
  for (const [key, parts] of byKey) {
    const prior = cache.spectra?.get(key);
    if (prior?.live === live && sameTracks(parts, prior?.parts)) {
      spectra[key] = prior.view;
      nextSpectra.set(key, prior);
      continue;
    }
    const view = visualHistory(parts, version);
    view.bands = parts[0]?.bands;
    // Only the receiver owns immutable decoded levels. Repaired rows get fresh arrays.
    // Keep the opt-in local to this baseline and analysis key.
    if (live) view.liveColorSource = prior?.view.liveColorSource ?? {};
    spectra[key] = view;
    nextSpectra.set(key, { parts, view, live });
  }
  cache.spectra = nextSpectra;
  // Block widths can differ between unlinked time axes. Never fold a
  // coarse panel's extrema into another panel's fine query.
  function getWaveformView(id) {
    const track = wave.get(id);
    const waveformBlocks = track && {
      ...blocks,
      queryRange(start, end, channels = blocks.channels) {
        let extrema = null;
        const { step, rows, first, last } = track;
        const to = Math.min(last, Math.ceil(end / step) - 1);
        for (let i = Math.max(first, Math.floor(start / step)); i <= to; i++) {
          const row = rowAt(rows, i);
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
        return extrema;
      },
    };
    return { waveformBlocks, visualWaveformHist: overlays.get(id) };
  }
  return {
    ...scalarHistory(timeline, scalar, cache),
    getWaveformView,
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
      const now = performance.now();
      const rate = PEAK_RELEASE[c.levelMeterRelease] ?? PEAK_RELEASE.medium;
      return (frame.meters[id] ?? []).map((channel, i) => {
        const sample = samplePeakChannel(
          channel,
          frame.audio.peakDb?.[i],
          rate,
          c.levelMeterMaxHold,
          frame.now,
          frame.now,
          frame.now + (now - arrived)
        );
        sample.until = channel.until - frame.now + arrived;
        return sample;
      });
    },
  };
}

export function createViewReceiver() {
  let generation = -1,
    config,
    traceRules,
    retained = {},
    cache = {},
    tracks = new Map(),
    version = 0;
  return ({ generation: incoming, config: setup, frame, timeline, pages, sections }) => {
    if (incoming < generation || (!setup && incoming !== generation)) return null;
    if (setup) {
      config = setup;
      traceRules = loudnessTraceRules(setup.profile);
      retained = {};
      generation = incoming;
      cache = {};
      tracks = new Map();
    }
    if (sections) {
      for (const [key, value] of Object.entries(sections)) {
        retained[key] = decodePacket(value);
        if (key === "bandCentersByKey") {
          for (const grid of Object.values(retained[key])) {
            if (Array.isArray(grid)) markDisplayRow(grid);
          }
        }
      }
      for (const [key, value] of Object.entries(retained)) {
        if (key === "channelMaxima") Object.assign(frame.audio, value);
        else if (key.endsWith("ResultsByKey")) frame.audio[key] = value;
        else frame[key] = value;
      }
    }
    tracks = applyPages(tracks, pages);
    version++;
    const { state, profile, topology, panelChromeData, appearance } = config;
    const { audio, history, selected } = frame;
    // Axes and values can change independently. Keep retained sections and
    // previously published views intact when combining the two.
    if (frame.bandCentersByKey) {
      for (const name of ["spectrumResultsByKey", "stereoMapResultsByKey"]) {
        const results = {};
        for (const [key, values] of Object.entries(audio[name])) {
          results[key] = { ...values, bandCentersHz: frame.bandCentersByKey[key] };
        }
        audio[name] = results;
      }
    }
    const playbackMax = (mode) => frame.playback[mode];
    return {
      state,
      profile,
      webLabels: frame.webLabels,
      webTransport: frame.webTransport,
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
        ...chartInputs(
          timeline,
          tracks,
          version,
          cache,
          history.sourceMode === "live" && history.selectedOffset < 0 && history.running === true
        ),
        ...traceRules,
        getVectorscopeHistoryForKey(key) {
          const rows = frame.vectors[key];
          return rows ? slab(rows.length, (i) => rows[i], version) : null;
        },
        resolveSpectrumSnapshotForKey: (key, options) =>
          selected[spectrumSnapshotKey(key, options)],
        resolveVectorscopeSnapshotForKey: (key, options) =>
          selected[vectorscopeSnapshotKey(key, options)],
        resolveStereoMapSnapshotForKey: (key, mode, range, options) =>
          selected[stereoMapSnapshotKey(key, mode, range, options)],
      },
      metricsData: {
        statsMetrics: buildStatsMetrics(audio),
        dialogueActiveNow: audio.dialogueActiveNow ?? false,
        dialogueOffHint: frame.dialogueOffHint,
      },
    };
  };
}

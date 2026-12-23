import { VISUAL_HIST_SAMPLE_SEC } from "./historyCadence.js";
import { buildVectorscopeSvgFromPairs } from "../math/vectorscopeMath.js";
import {
  buildPolarLevelMaxHoldTable,
  polarEnvelopeAt,
  polarLevelMaxHoldAt,
} from "../math/vectorscopePolarMath.js";
import { buildSpectrumMaxHoldTable, spectrumMaxHoldAt } from "../math/spectrumMaxHold.js";
import { deriveStereoMapRow } from "../math/stereoMapMath.js";
import {
  atOrBeforeTimestampIndex,
  nearestTimestampIndex,
  resolveKeyedVisualIndex,
} from "./snapshotResolve.js";
import { historyTimestampAt } from "./historyTimestamps.js";
import { rowAt } from "./historyRow.js";

const VECTORSCOPE_SIGNAL_FLOOR = 10 ** (-90 / 20);

/** 40 s of visual rows per bucket. See spectrumMaxHoldFor. */
const SPECTRUM_MAX_HOLD_BUCKET_ROWS = 1000;

function vectorscopePairsHaveSignal(pairs) {
  if (!pairs?.length) return false;
  for (const sample of pairs) {
    if (Number.isFinite(sample) && Math.abs(sample) > VECTORSCOPE_SIGNAL_FLOOR) return true;
  }
  return false;
}

export function bindSnapshot(source, token) {
  if (source.details) {
    source.audio.details = source.details;
    if (source.playback) source.playback.details = source.details;
  }
  return { ...source, token };
}

export function attachSnapshotColumns(source) {
  const { token } = source;
  source.waveformBlocks?.columns?.attach(token);
  source.details?.columns.attach(token);
  for (const view of Object.values(source.spectrumByKey)) view.columns?.attach(token);
}

export function releaseSnapshot(snapshot) {
  for (const view of [
    snapshot.details,
    snapshot.playback,
    snapshot.loudness,
    snapshot.audio,
    snapshot.corr,
    snapshot.channelMetadata,
    snapshot.frequencyMarkerIndex,
    snapshot.loudnessDisplayIndex,
    snapshot.waveformHistoryIndex,
    snapshot.waveformBlocks,
    snapshot.visualWaveform,
    ...Object.values(snapshot.spectrumByKey),
    ...Object.values(snapshot.vectorscopeByKey),
    ...Object.values(snapshot.stereoMapByKey),
  ]) {
    view?.release?.();
  }
}

function resultCacheForKey(cache, key, entries) {
  let record = cache.get(key);
  if (!record || record.entries !== entries) {
    record = { entries, values: new Map() };
    cache.set(key, record);
  }
  return record.values;
}

export function snapshotMeter(snapSource, resolved, sampleSec) {
  // Sample the nearest meter observation independently of loudness. A cumulative
  // readout has a separate cutoff and must never include a later observation.
  const meterRows = snapSource?.playback;
  const meterIndex = nearestTimestampIndex(meterRows, resolved.targetTimestampMs);
  const meterCovered =
    meterIndex >= 0 &&
    Math.abs(resolved.targetTimestampMs - historyTimestampAt(meterRows, meterIndex)) <=
      sampleSec * 1000;
  const displayAudio = meterCovered
    ? { ...resolved.displayAudio, ...rowAt(meterRows, meterIndex) }
    : resolved.displayAudio;
  return { displayAudio, meterCovered };
}

export function snapshotPlayback(
  playback,
  resultEnd,
  meterRows,
  meterCovered,
  histSourceList,
  resolved,
  displayAudio
) {
  if (!playback) return null;
  const through =
    resultEnd ??
    ((meterRows ? meterCovered : resolved.snapIdx >= 0)
      ? atOrBeforeTimestampIndex(meterRows ?? histSourceList, resolved.targetTimestampMs)
      : -1);
  const values = new Map();
  return (mode) => {
    if (!values.has(mode)) {
      const value = playback(mode, through);
      const levels = mode === "rms" ? displayAudio.rmsDb : displayAudio.peakDb;
      values.set(
        mode,
        Array.isArray(value) ? (levels ?? []).map((_, i) => value[i] ?? -Infinity) : value
      );
    }
    return values.get(mode);
  };
}

export function matchVisualTime(snapSource, visualTimestampMs, isFile = false) {
  // Every key in a visual tick shares the tick timestamp. If the nearest
  // tick omitted this key, a neighbouring tick must not fill in the hole.
  const visualRows = snapSource?.visualWaveform;

  if (isFile || !visualRows?.length || !Number.isFinite(visualTimestampMs))
    return visualTimestampMs;
  const match = resolveKeyedVisualIndex(
    visualRows,
    visualTimestampMs,
    VISUAL_HIST_SAMPLE_SEC * 1000
  );
  return historyTimestampAt(visualRows, match.index) ?? visualTimestampMs;
}

// The prefix tables follow a frozen view across seeks. Projections live
// only until the cursor or its loaded chunks change.
export function createSnapshotTables() {
  return { spectrum: new WeakMap(), polar: new WeakMap() };
}

export function snapshotVisuals(
  snapSource,
  matchTimeMs,
  prefixMs,
  keyToleranceMs,
  tables,
  visualPages = new Map()
) {
  const prefixIndex = (entries, index) =>
    Number.isFinite(prefixMs) ? atOrBeforeTimestampIndex(entries, prefixMs) : index;
  const keyedResultCache = {
    spectrum: new Map(),
    vectorscope: new Map(),
    stereoMap: new Map(),
    stereoMapMaxHold: new Map(),
  };
  // Spectrum Max Hold in snapshot mode folds the frozen history up to the selected row (see
  // spectrumMaxHold). One bucket per 40 s of rows: the table stays small enough to keep while a
  // query replays at most a bucket. Built only when a panel with Max Hold on asks, so scrubbing
  // without the feature never pays for it.
  const spectrumMaxHoldFor = (entries, /** @type {number} */ index) => {
    if (!entries || index < 0) return null;
    if (entries.columns) return entries.maxHoldAt(index);
    const cache = tables.spectrum;
    let table = cache.get(entries);
    if (!table) {
      table = buildSpectrumMaxHoldTable(entries, SPECTRUM_MAX_HOLD_BUCKET_ROWS);
      cache.set(entries, table);
    }
    return spectrumMaxHoldAt(table, index);
  };
  const resolveSpectrumSnapshotForKey = (key, { withMaxHold = false } = {}) => {
    const entries = snapSource?.spectrumByKey?.[key];
    const optionCache = snapSource
      ? resultCacheForKey(keyedResultCache.spectrum, key, entries)
      : null;
    if (optionCache?.has(withMaxHold)) return optionCache.get(withMaxHold);

    const { index, missing } = resolveKeyedVisualIndex(entries, matchTimeMs, keyToleranceMs);
    let result;
    if (missing) {
      result = { missing: true, data: null, maxHold: null };
    } else {
      const through = withMaxHold ? prefixIndex(entries, index) : -1;
      const snap = entries.rowAt(index);
      // Rows only, no paths: the panel owns the dB→y mapping because it owns the display range
      // and the slope tilt, and it rebuilds the path from these rows either way.
      result = {
        missing: false,
        data: { bands: snap.bands ?? [], dbList: snap.dbList ?? [], dbListB: snap.dbListB ?? [] },
        maxHold: through < 0 ? null : spectrumMaxHoldFor(entries, through),
      };
    }
    optionCache?.set(withMaxHold, result);
    return result;
  };
  // Polar Level Max hold in snapshot mode is reconstructed from the frozen history up to the
  // selected row (see vectorscopePolarMath). Only built when a Polar Level panel with Max hold on
  // asks for it (withMaxHold), so Lissajous/Sample scrubbing never pays for it.
  const maxHoldEnvelopeFor = (entries, /** @type {number} */ index) => {
    if (!entries || index < 0) return null;
    const cache = tables.polar;
    let table = cache.get(entries);
    if (!table) {
      table = buildPolarLevelMaxHoldTable(entries);
      cache.set(entries, table);
    }
    return polarLevelMaxHoldAt(table, index);
  };
  const resolveVectorscopeSnapshotForKey = (
    key,
    { withMaxHold = false, withPolarLevel = withMaxHold } = {}
  ) => {
    const frozen = snapSource?.vectorscopeByKey?.[key];
    const entries = visualPages.get(frozen) ?? frozen;
    if (entries?.readState) return { missing: false, readState: entries.readState };
    const optionCache = snapSource
      ? resultCacheForKey(keyedResultCache.vectorscope, key, entries)
      : null;
    const option = withMaxHold ? "hold" : withPolarLevel ? "fan" : "pairs";
    if (optionCache?.has(option)) return optionCache.get(option);

    const { index, missing } = resolveKeyedVisualIndex(entries, matchTimeMs, keyToleranceMs);
    let result;
    const through = withPolarLevel ? prefixIndex(entries, index) : index;
    // Hold and Off can share a fan for this cut. A missing prefix must
    // never fall back to drawing the nearest (possibly later) row.
    const envelope =
      withPolarLevel && !missing
        ? (optionCache?.get("fan")?.envelope ??
          optionCache?.get("hold")?.envelope ??
          polarEnvelopeAt(entries, through))
        : null;
    if (missing || (withPolarLevel && !envelope)) {
      result = {
        missing: true,
        path: "",
        pairs: null,
        correlation: -Infinity,
        maxHold: null,
      };
    } else {
      const snap = rowAt(entries, index);
      const pairs = snap?.pairs ?? [];
      result = {
        missing: false,
        path: buildVectorscopeSvgFromPairs(pairs),
        pairs,
        ...(withPolarLevel && { envelope }),
        maxHold: withMaxHold ? maxHoldEnvelopeFor(entries, through) : null,
        correlation: Number.isFinite(snap?.correlation) ? snap.correlation : -Infinity,
        hasSignal: vectorscopePairsHaveSignal(pairs),
      };
    }
    optionCache?.set(option, result);
    return result;
  };
  // Stereo Map: select the primitive row for the request key with the same keyed/no-backfill
  // semantics as Spectrum/Vectorscope above, then derive the caller's selected Mode from that one
  // retained row. Mode is a pure frontend projection (see stereoMapMath.js), so switching Mode
  // never changes which row is selected or re-queries history.
  // Hold is reconstructed by walking the retained rows up to the selected one, which is far more
  // expensive than deriving the selected row itself, so it is opt-in (`withHold`) exactly like
  // Polar Level's Max hold above: a panel with Hold switched off must not pay for it on every
  // scrub tick. One summary covers all four Modes and carries no Y range, so it is cached per
  // (key, timestamp) — never per Mode — and two panels differing only in Mode or zoom share it.
  const resolveStereoMapHold = (key, entries) => {
    if (typeof entries?.holdAtOrBeforeTimestamp !== "function") return null;
    const cache = snapSource
      ? resultCacheForKey(keyedResultCache.stereoMapMaxHold, key, entries)
      : null;
    if (cache?.has(prefixMs)) return cache.get(prefixMs);
    const holdResult = entries.holdAtOrBeforeTimestamp(prefixMs);
    const values = holdResult ? holdResult.values : null;
    cache?.set(prefixMs, values);
    return values;
  };
  const resolveStereoMapSnapshotForKey = (
    key,
    /** @type {string} */ mode,
    range,
    { withHold = false } = {}
  ) => {
    const frozen = snapSource?.stereoMapByKey?.[key];
    const entries = visualPages.get(frozen) ?? frozen;
    if (entries?.readState) return { missing: false, readState: entries.readState };
    const optionCache = snapSource
      ? resultCacheForKey(keyedResultCache.stereoMap, key, entries)
      : null;
    const modeCacheKey = `${mode}|${range?.lowerBound}|${range?.upperBound}`;
    let base = optionCache?.get(modeCacheKey);
    if (!base) {
      const { index, missing } = resolveKeyedVisualIndex(entries, matchTimeMs, keyToleranceMs);
      if (missing) {
        base = { missing: true, mode, bandCentersHz: null, derived: null };
      } else {
        const row = entries.rowAt(index);
        const derived =
          typeof row?.derivedForMode === "function"
            ? row.derivedForMode(mode, range)
            : deriveStereoMapRow(mode, row, range);
        base = derived
          ? {
              missing: false,
              mode,
              bandCentersHz: row.bandCentersHz,
              derived,
            }
          : { missing: true, mode, bandCentersHz: null, derived: null };
      }
      optionCache?.set(modeCacheKey, base);
    }

    const holdValues = withHold && !base.missing ? resolveStereoMapHold(key, entries) : null;
    return { ...base, hold: holdValues ? (holdValues[mode] ?? null) : null };
  };

  return {
    resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey,
  };
}

import { useHistoryColumns } from "./useHistoryColumns.js";
import { isTauri } from "../ipc/env.js";
import { useArchivedVisuals } from "./useArchivedVisuals.js";
import { useSpectrumPages } from "./useSpectrumPages.js";
import { spectrumDecayAt } from "../math/spectrumDecay.js";
import { polarDecayAt, stereoDecayAt } from "../math/maxHold.js";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { VISUAL_HIST_SAMPLE_SEC } from "./useLoudnessHistory.js";
import { buildVectorscopeSvgFromPairs } from "../math/vectorscopeMath.js";
import { buildPolarLevelMaxHoldTable, polarLevelMaxHoldAt } from "../math/vectorscopePolarMath.js";
import { buildSpectrumMaxHoldTable, spectrumMaxHoldAt } from "../math/spectrumMaxHold.js";
import { deriveStereoMapRow } from "../math/stereoMapMath.js";
import {
  atOrBeforeTimestampIndex,
  nearestTimestampIndex,
  resolveSnapshot,
  resolveKeyedVisualIndex,
} from "../lib/snapshotResolve.js";
import { frozenPlaybackMax } from "../lib/levelMeterPlaybackMax.js";
import { historyTimestampAt, latestHistoryTimestampMs } from "../lib/historyTimestamps.js";
import { rowAt } from "../lib/historyRow.js";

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

function snapshotRows(view) {
  if (!view) return [];
  if (typeof view.toArray === "function") return view.toArray();
  return Array.from(view);
}

function freezeSnapshot(intake, liveAudioFallback) {
  const scalar = intake.snapshotScalarHistory?.() ?? null;
  return {
    details: intake.snapshotMeterDetails?.(),
    playback: intake.snapshotPlaybackHistory?.(),
    loudness: scalar?.loudness ?? snapshotRows(intake.getLoudnessHistory()),
    loudnessDisplayIndex:
      scalar?.loudnessDisplayIndex ?? intake.snapshotLoudnessDisplayIndex?.() ?? null,
    waveformHistoryIndex:
      scalar?.waveformHistoryIndex ?? intake.snapshotWaveformHistoryIndex?.() ?? null,
    waveformBlocks: intake.getWaveformBlocks?.()?.freeze() ?? null,
    visualWaveform:
      intake.getVisualWaveformHist?.()?.freeze?.() ??
      snapshotRows(intake.getVisualWaveformHist?.()),
    corr: scalar?.correlation ?? snapshotRows(intake.getCorrSnap()),
    audio: scalar?.audio ?? snapshotRows(intake.getAudioSnap()),
    channelMetadata: scalar?.channelMetadata ?? snapshotRows(intake.getChannelMetadataSnap?.()),
    frequencyMarkerIndex:
      scalar?.frequencyMarkerIndex ?? intake.snapshotSparseFrequencyChannelMarkers?.() ?? null,
    spectrumByKey: intake.snapshotVisualSpectrumByKey?.() ?? {},
    vectorscopeByKey: intake.snapshotVisualVectorscopeByKey?.() ?? {},
    stereoMapByKey: intake.snapshotVisualStereoMapByKey?.() ?? {},
    liveAudioFallback,
  };
}

function releaseSnapshot(snapshot) {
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

export function useSnapshot({
  selectedOffset,
  sampleSec,
  intake,
  audio,
  isFile = false,
  requestedTimestampMs = null,
  snapshotBaseElapsedMs = null,
  historyAxis = null,
}) {
  const isSnapshotSelected = selectedOffset >= 0;
  // Freeze the live rings once on entering snapshot mode; scrubbing within resolves against
  // the frozen copy so ongoing live pushes don't move the displayed point.
  const snapSource = useMemo(
    () => {
      if (!isSnapshotSelected) return null;
      const source = freezeSnapshot(intake, audio);
      if (source.details) {
        source.audio.details = source.details;
        if (source.playback) source.playback.details = source.details;
      }
      return source;
    },
    // `audio` is intentionally captured only when the snapshot session/source changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [intake, isSnapshotSelected]
  );

  const meterVersion = useHistoryColumns(snapSource?.details);
  const committedSnapshotRef = useRef(null);
  useLayoutEffect(() => {
    // React can retain old event handlers and props after a clear. Retire their backing
    // storage when the committed view changes, after the new render has read its own view.
    const previous = committedSnapshotRef.current;
    if (previous && previous !== snapSource) releaseSnapshot(previous);
    committedSnapshotRef.current = snapSource;
  }, [snapSource]);

  const displayHistory = intake.displayHistory ?? intake;
  const histSourceList = snapSource ? snapSource.loudness : displayHistory.getLoudnessHistory();
  const loudnessDisplayIndex = snapSource
    ? snapSource.loudnessDisplayIndex
    : (displayHistory.getLoudnessDisplayIndex?.() ?? null);
  const waveformHistoryIndex = snapSource
    ? snapSource.waveformHistoryIndex
    : (displayHistory.getWaveformHistoryIndex?.() ?? null);
  const waveformBlocks = snapSource
    ? snapSource.waveformBlocks
    : (displayHistory.getWaveformBlocks?.() ?? null);
  const visualWaveformHist = snapSource
    ? snapSource.visualWaveform
    : (displayHistory.getVisualWaveformHist?.() ?? []);
  // Offset-only snapshots with no audio rows retain the original fallback.
  // An explicit chart target with missing coverage never uses that fallback.
  const resolveLiveAudio = snapSource ? snapSource.liveAudioFallback : audio;
  const resolved = useMemo(
    () =>
      resolveSnapshot({
        selectedOffset,
        sampleSec,
        histSourceList,
        audioList: snapSource ? snapSource.audio : intake.getAudioSnap(),
        corrList: snapSource ? snapSource.corr : intake.getCorrSnap(),
        channelMetadataList: snapSource
          ? snapSource.channelMetadata
          : (intake.getChannelMetadataSnap?.() ?? []),
        liveAudio: resolveLiveAudio,
        requestedTimestampMs: isFile ? null : requestedTimestampMs,
        waveformBlocks: snapSource?.waveformBlocks,
        fileVisualCheckpoints: isFile ? snapSource?.visualWaveform : null,
      }),
    // Old meter details arrive on the same immutable cut.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      selectedOffset,
      sampleSec,
      histSourceList,
      meterVersion,
      snapSource,
      resolveLiveAudio,
      intake,
      isFile,
      requestedTimestampMs,
    ]
  );

  // The session clock and capture timestamps have different origins. Measure every
  // Live target from the same frozen edge, including waveform samples past the last row.
  let selectedSnapshotTimeMs = null;
  if (snapSource && Number.isFinite(snapshotBaseElapsedMs)) {
    let ageMs = selectedOffset * 1000;
    if (!isFile && Number.isFinite(resolved.targetTimestampMs)) {
      const edgeMs = Math.max(
        latestHistoryTimestampMs(histSourceList) ?? -Infinity,
        waveformBlocks?.length ? waveformBlocks.latestMs : -Infinity
      );
      if (Number.isFinite(edgeMs)) ageMs = Math.max(0, edgeMs - resolved.targetTimestampMs);
    }
    selectedSnapshotTimeMs = Math.max(0, snapshotBaseElapsedMs - ageMs);
  }

  // Sample the nearest meter observation independently of loudness. A cumulative
  // readout has a separate cutoff and must never include a later observation.
  const meterRows = snapSource?.playback;
  const meterIndex = nearestTimestampIndex(meterRows, resolved.targetTimestampMs);
  const meterCovered =
    meterIndex >= 0 &&
    Math.abs(resolved.targetTimestampMs - historyTimestampAt(meterRows, meterIndex)) <=
      sampleSec * 1000;
  const displayAudio = useMemo(() => {
    if (!meterCovered) return resolved.displayAudio;
    return { ...resolved.displayAudio, ...rowAt(meterRows, meterIndex) };
  }, [resolved.displayAudio, meterRows, meterIndex, meterCovered]);

  // File Result and scrubbing share the same media-clock playback rules.
  // The append-only File history belongs to this intake, never to the view.
  const fileAudio = isFile && !snapSource ? intake.getAudioSnap() : null;
  const playback = useMemo(() => {
    if (snapSource)
      return frozenPlaybackMax(
        snapSource.playback ?? snapSource.loudness,
        snapSource.playback ?? snapSource.audio
      );
    return fileAudio ? frozenPlaybackMax(histSourceList, fileAudio) : null;
  }, [snapSource, fileAudio, histSourceList]);
  const resultEnd = fileAudio ? histSourceList.length - 1 : null;
  const snapshotPlaybackMax = useMemo(() => {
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
  }, [
    playback,
    resultEnd,
    meterRows,
    meterCovered,
    histSourceList,
    resolved.snapIdx,
    resolved.targetTimestampMs,
    displayAudio,
  ]);

  // Per-request-key snapshot resolution: each Spectrum/Spectrogram/Vectorscope panel derives its
  // own request key and looks up history for that key at the selected timestamp. A request that did
  // not exist at the selected time resolves to { missing: true } so the panel can show an empty
  // state instead of another request's data.
  const { visualTimestampMs } = resolved;
  // File curves sample the nearest checkpoint. Only EOF includes the final partial block.
  const prefixMs = isFile && selectedOffset === 0 ? visualTimestampMs : resolved.targetTimestampMs;
  const prefixIndex = useCallback(
    (entries, index) =>
      Number.isFinite(prefixMs) ? atOrBeforeTimestampIndex(entries, prefixMs) : index,
    [prefixMs]
  );
  // Every key in a visual tick shares the tick timestamp. If the nearest
  // tick omitted this key, a neighbouring tick must not fill in the hole.
  const visualRows = snapSource?.visualWaveform;
  const matchTimeMs = useMemo(() => {
    if (isFile || !visualRows?.length || !Number.isFinite(visualTimestampMs))
      return visualTimestampMs;
    const match = resolveKeyedVisualIndex(
      visualRows,
      visualTimestampMs,
      VISUAL_HIST_SAMPLE_SEC * 1000
    );
    return historyTimestampAt(visualRows, match.index) ?? visualTimestampMs;
  }, [isFile, visualRows, visualTimestampMs]);
  const keyToleranceMs = isFile || visualRows?.length ? 0 : VISUAL_HIST_SAMPLE_SEC * 1000;
  const snapshotSpectrumByKey = snapSource?.spectrumByKey ?? null;
  const keyedResultCache = useMemo(
    () => ({
      spectrum: new Map(),
      vectorscope: new Map(),
      stereoMap: new Map(),
      stereoMapMaxHold: new Map(),
    }),
    // Discard cached projections when the frozen view, selected row, or matching rule changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapSource, visualTimestampMs, prefixMs, keyToleranceMs]
  );
  // Cache the Max hold prefix table per frozen vectorscope view. The frozen view is stable for the
  // whole snapshot session, so the O(samples) table build runs once per key; scrubbing then costs a
  // single lookup. Keyed by the view object so a new snapshot session drops the old table via GC.
  const maxHoldTableCacheRef = useRef(new WeakMap());
  const spectrumMaxHoldTableCacheRef = useRef(new WeakMap());
  // Spectrum Max Hold in snapshot mode folds the frozen history up to the selected row (see
  // spectrumMaxHold). One bucket per 40 s of rows: the table stays small enough to keep while a
  // query replays at most a bucket. Built only when a panel with Max Hold on asks, so scrubbing
  // without the feature never pays for it.
  const spectrumMaxHoldFor = useCallback((entries, /** @type {number} */ index) => {
    if (!entries || index < 0) return null;
    if (entries.columns) return entries.maxHoldAt(index);
    const cache = spectrumMaxHoldTableCacheRef.current;
    let table = cache.get(entries);
    if (!table) {
      table = buildSpectrumMaxHoldTable(entries, SPECTRUM_MAX_HOLD_BUCKET_ROWS);
      cache.set(entries, table);
    }
    return spectrumMaxHoldAt(table, index);
  }, []);
  const resolveSpectrumSnapshotForKey = useCallback(
    (key, { withMaxHold = false, decay = false } = {}) => {
      const entries = snapSource?.spectrumByKey?.[key];
      const targetCache = snapSource
        ? resultCacheForKey(keyedResultCache.spectrum, key, entries)
        : null;
      let optionCache = targetCache?.get(visualTimestampMs);
      const option = decay ? "decay" : withMaxHold;
      if (optionCache?.has(option)) return optionCache.get(option);

      const { index, missing } = resolveKeyedVisualIndex(entries, matchTimeMs, keyToleranceMs);
      let result;
      if (missing) {
        result = { missing: true, data: null, maxHold: null };
      } else {
        const through = decay || withMaxHold ? prefixIndex(entries, index) : -1;
        const snap = entries.rowAt(index);
        // Rows only, no paths: the panel owns the dB→y mapping because it owns the display range
        // and the slope tilt, and it rebuilds the path from these rows either way.
        result = {
          missing: false,
          data: { bands: snap.bands ?? [], dbList: snap.dbList ?? [], dbListB: snap.dbListB ?? [] },
          maxHold:
            through < 0
              ? null
              : decay
                ? spectrumDecayAt(entries, through)
                : withMaxHold
                  ? spectrumMaxHoldFor(entries, through)
                  : null,
        };
      }
      if (targetCache) {
        if (!optionCache) {
          optionCache = new Map();
          targetCache.set(visualTimestampMs, optionCache);
        }
        optionCache.set(option, result);
      }
      return result;
    },
    [
      matchTimeMs,
      prefixIndex,
      keyToleranceMs,
      keyedResultCache.spectrum,
      snapSource,
      spectrumMaxHoldFor,
      visualTimestampMs,
    ]
  );
  const tokenRef = useRef(null);
  const onToken = useCallback((id) => {
    tokenRef.current = id;
  }, []);
  const nativeSource = isTauri() && !isFile ? snapSource : null;
  const spectrumResolver = useSpectrumPages(
    nativeSource,
    matchTimeMs,
    prefixMs,
    resolveSpectrumSnapshotForKey,
    historyAxis,
    sampleSec,
    onToken
  );
  const visualPages = useArchivedVisuals(nativeSource, tokenRef, matchTimeMs, prefixMs);
  // Polar Level Max hold in snapshot mode is reconstructed from the frozen history up to the
  // selected row (see vectorscopePolarMath). Only built when a Polar Level panel with Max hold on
  // asks for it (withMaxHold), so Lissajous/Sample scrubbing never pays for it.
  const maxHoldEnvelopeFor = useCallback((entries, /** @type {number} */ index) => {
    if (!entries || index < 0) return null;
    const cache = maxHoldTableCacheRef.current;
    let table = cache.get(entries);
    if (!table) {
      table = buildPolarLevelMaxHoldTable(entries);
      cache.set(entries, table);
    }
    return polarLevelMaxHoldAt(table, index);
  }, []);
  const resolveVectorscopeSnapshotForKey = useCallback(
    (key, { withMaxHold = false, decay = false } = {}) => {
      const frozen = snapSource?.vectorscopeByKey?.[key];
      const entries = visualPages.get(frozen) ?? frozen;
      if (entries?.readState) return { missing: false, readState: entries.readState };
      const targetCache = snapSource
        ? resultCacheForKey(keyedResultCache.vectorscope, key, entries)
        : null;
      let optionCache = targetCache?.get(visualTimestampMs);
      const option = decay ? "decay" : withMaxHold;
      if (optionCache?.has(option)) return optionCache.get(option);

      const { index, missing } = resolveKeyedVisualIndex(entries, matchTimeMs, keyToleranceMs);
      let result;
      if (missing) {
        result = {
          missing: true,
          path: "",
          pairs: null,
          correlation: -Infinity,
          maxHold: null,
        };
      } else {
        const through = decay || withMaxHold ? prefixIndex(entries, index) : -1;
        const snap = rowAt(entries, index);
        const pairs = snap?.pairs ?? [];
        result = {
          missing: false,
          path: buildVectorscopeSvgFromPairs(pairs),
          pairs,
          maxHold:
            through < 0
              ? null
              : decay
                ? polarDecayAt(entries, through)
                : withMaxHold
                  ? maxHoldEnvelopeFor(entries, through)
                  : null,
          correlation: Number.isFinite(snap?.correlation) ? snap.correlation : -Infinity,
          hasSignal: vectorscopePairsHaveSignal(pairs),
        };
      }
      if (targetCache) {
        if (!optionCache) {
          optionCache = new Map();
          targetCache.set(visualTimestampMs, optionCache);
        }
        optionCache.set(option, result);
      }
      return result;
    },
    [
      matchTimeMs,
      prefixIndex,
      keyToleranceMs,
      visualPages,
      keyedResultCache.vectorscope,
      maxHoldEnvelopeFor,
      snapSource,
      visualTimestampMs,
    ]
  );
  // Stereo Map: select the primitive row for the request key with the same keyed/no-backfill
  // semantics as Spectrum/Vectorscope above, then derive the caller's selected Mode from that one
  // retained row. Mode is a pure frontend projection (see stereoMapMath.js), so switching Mode
  // never changes which row is selected or re-queries history.
  // Hold is reconstructed by walking the retained rows up to the selected one, which is far more
  // expensive than deriving the selected row itself, so it is opt-in (`withHold`) exactly like
  // Polar Level's Max hold above: a panel with Hold switched off must not pay for it on every
  // scrub tick. One summary covers all four Modes and carries no Y range, so it is cached per
  // (key, timestamp) — never per Mode — and two panels differing only in Mode or zoom share it.
  const resolveStereoMapHold = useCallback(
    (key, entries) => {
      if (typeof entries?.holdAtOrBeforeTimestamp !== "function") return null;
      const cache = snapSource
        ? resultCacheForKey(keyedResultCache.stereoMapMaxHold, key, entries)
        : null;
      if (cache?.has(prefixMs)) return cache.get(prefixMs);
      const holdResult = entries.holdAtOrBeforeTimestamp(prefixMs);
      const values = holdResult ? holdResult.values : null;
      cache?.set(prefixMs, values);
      return values;
    },
    [keyedResultCache.stereoMapMaxHold, snapSource, prefixMs]
  );
  const resolveStereoMapSnapshotForKey = useCallback(
    (key, /** @type {string} */ mode, range, { withHold = false, decay = false } = {}) => {
      const frozen = snapSource?.stereoMapByKey?.[key];
      const entries = visualPages.get(frozen) ?? frozen;
      if (entries?.readState) return { missing: false, readState: entries.readState };
      const targetCache = snapSource
        ? resultCacheForKey(keyedResultCache.stereoMap, key, entries)
        : null;
      const modeCacheKey =
        (decay ? "decay:" : "") + `${mode}|${range?.lowerBound}|${range?.upperBound}`;
      let optionCache = targetCache?.get(visualTimestampMs);
      let base = optionCache?.get(modeCacheKey);
      if (!base) {
        const { index, missing } = resolveKeyedVisualIndex(entries, matchTimeMs, keyToleranceMs);
        if (missing) {
          base = { missing: true, mode, bandCentersHz: null, derived: null };
        } else {
          const through = decay ? prefixIndex(entries, index) : -1;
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
                ...(decay
                  ? { hold: through < 0 ? null : stereoDecayAt(entries, through, mode, range) }
                  : {}),
              }
            : { missing: true, mode, bandCentersHz: null, derived: null };
        }
        if (targetCache) {
          if (!optionCache) {
            optionCache = new Map();
            targetCache.set(visualTimestampMs, optionCache);
          }
          optionCache.set(modeCacheKey, base);
        }
      }

      if (decay) return base;
      const holdValues = withHold && !base.missing ? resolveStereoMapHold(key, entries) : null;
      return { ...base, hold: holdValues ? (holdValues[mode] ?? null) : null };
    },
    [
      matchTimeMs,
      prefixIndex,
      keyToleranceMs,
      visualPages,
      keyedResultCache.stereoMap,
      resolveStereoMapHold,
      snapSource,
      visualTimestampMs,
    ]
  );

  return {
    frozenHistorySec:
      !isFile && snapSource?.loudnessDisplayIndex?.capacity
        ? snapSource.loudnessDisplayIndex.capacity * sampleSec
        : null,
    histSourceList,
    loudnessDisplayIndex,
    waveformHistoryIndex,
    waveformBlocks,
    livePeakFrames: intake.livePeakFrames,
    visualWaveformHist,
    frequencyMarkerIndex: snapSource
      ? snapSource.frequencyMarkerIndex
      : (intake.getSparseFrequencyChannelMarkers?.() ?? null),
    displayAudio,
    snapshotPlaybackMax,
    hasHistoryData: resolved.hasHistoryData,
    correlation: resolved.correlation,
    channelMetadata: resolved.channelMetadata,
    selectedSnapshotTimeMs,
    targetTimestampMs: resolved.targetTimestampMs,
    scalarTimestampMs: resolved.scalarTimestampMs,
    visualTimestampMs,
    snapshotSpectrumByKey,
    resolveSpectrumSnapshotForKey: spectrumResolver,
    resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey,
  };
}

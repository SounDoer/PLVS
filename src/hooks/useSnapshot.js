import { spectrumDecayAt } from "../math/spectrumDecay.js";
import { polarDecayAt, stereoDecayAt } from "../math/maxHold.js";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { VISUAL_HIST_SAMPLE_SEC } from "./useLoudnessHistory.js";
import { buildVectorscopeSvgFromPairs } from "../math/vectorscopeMath.js";
import { buildPolarLevelMaxHoldTable, polarLevelMaxHoldAt } from "../math/vectorscopePolarMath.js";
import { buildSpectrumMaxHoldTable, spectrumMaxHoldAt } from "../math/spectrumMaxHold.js";
import { deriveStereoMapRow } from "../math/stereoMapMath.js";
import {
  nearestTimestampIndex,
  resolveSnapshot,
  resolveKeyedVisualIndex,
} from "../lib/snapshotResolve.js";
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

export function useSnapshot({ selectedOffset, sampleSec, intake, audio, isFile = false }) {
  const isSnapshotSelected = selectedOffset >= 0;
  // Freeze the live rings once on entering snapshot mode; scrubbing within resolves against
  // the frozen copy so ongoing live pushes don't move the displayed point.
  const snapSource = useMemo(
    () => (isSnapshotSelected ? freezeSnapshot(intake, audio) : null),
    // `audio` is intentionally captured only when the snapshot session/source changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [intake, isSnapshotSelected]
  );

  const committedSnapshotRef = useRef(null);
  useLayoutEffect(() => {
    // React can retain old event handlers and props after a clear. Retire their backing
    // storage when the committed view changes, after the new render has read its own view.
    const previous = committedSnapshotRef.current;
    if (previous && previous !== snapSource) releaseSnapshot(previous);
    committedSnapshotRef.current = snapSource;
  }, [snapSource]);

  const histSourceList = snapSource ? snapSource.loudness : intake.getLoudnessHistory();
  const loudnessDisplayIndex = snapSource
    ? snapSource.loudnessDisplayIndex
    : (intake.getLoudnessDisplayIndex?.() ?? null);
  const waveformHistoryIndex = snapSource
    ? snapSource.waveformHistoryIndex
    : (intake.getWaveformHistoryIndex?.() ?? null);
  const waveformBlocks = snapSource
    ? snapSource.waveformBlocks
    : (intake.getWaveformBlocks?.() ?? null);
  const visualWaveformHist = snapSource
    ? snapSource.visualWaveform
    : (intake.getVisualWaveformHist?.() ?? []);
  // In snapshot mode the live snap captured at freeze time is the fallback, and it is reached only
  // when the frozen audio history holds no row at all: resolveSnapshot clamps the selected index
  // into the frozen list, so a non-empty list always resolves to a retained row. Reading the newest
  // retained row here would therefore be unreachable either way, and worse when it did run -- a
  // retained row is AudioSnapHistorySlab's Float32 projection, the live snap is the full-precision
  // object. (The former `.at(-1)` never ran at all: frozen history views reject a negative index
  // instead of implementing Array.prototype.at's wrap-around.)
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
      }),
    [selectedOffset, sampleSec, histSourceList, snapSource, resolveLiveAudio, intake]
  );

  // Per-request-key snapshot resolution: each Spectrum/Spectrogram/Vectorscope panel derives its
  // own request key and looks up history for that key at the selected timestamp. A request that did
  // not exist at the selected time resolves to { missing: true } so the panel can show an empty
  // state instead of another request's data.
  // File checkpoints are shared across keys and can be coarser than the Live tolerance.
  // Select the checkpoint first so a missing key there cannot borrow data from another time.
  const fileVisualCheckpoints = isFile ? snapSource?.visualWaveform : null;
  const visualTimestampMs = useMemo(() => {
    const target = resolved.targetTimestampMs;
    if (!fileVisualCheckpoints) return target;
    // Zero marks the end of the file. A final partial chunk can have a visual row
    // after the last complete loudness block, which still anchors the scrub offsets.
    if (selectedOffset === 0) return latestHistoryTimestampMs(fileVisualCheckpoints) ?? target;
    if (!Number.isFinite(target)) return target;
    return (
      historyTimestampAt(
        fileVisualCheckpoints,
        nearestTimestampIndex(fileVisualCheckpoints, target)
      ) ?? target
    );
  }, [fileVisualCheckpoints, resolved.targetTimestampMs, selectedOffset]);
  const keyToleranceMs = isFile ? 0 : VISUAL_HIST_SAMPLE_SEC * 1000;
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
    [snapSource, visualTimestampMs, keyToleranceMs]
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

      const { index, missing } = resolveKeyedVisualIndex(
        entries,
        visualTimestampMs,
        keyToleranceMs
      );
      let result;
      if (missing) {
        result = { missing: true, data: null, maxHold: null };
      } else {
        const snap = entries.rowAt(index);
        // Rows only, no paths: the panel owns the dB→y mapping because it owns the display range
        // and the slope tilt, and it rebuilds the path from these rows either way.
        result = {
          missing: false,
          data: { bands: snap.bands ?? [], dbList: snap.dbList ?? [], dbListB: snap.dbListB ?? [] },
          maxHold: decay
            ? spectrumDecayAt(entries, index)
            : withMaxHold
              ? spectrumMaxHoldFor(entries, index)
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
    [keyToleranceMs, keyedResultCache.spectrum, snapSource, spectrumMaxHoldFor, visualTimestampMs]
  );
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
      const entries = snapSource?.vectorscopeByKey?.[key];
      const targetCache = snapSource
        ? resultCacheForKey(keyedResultCache.vectorscope, key, entries)
        : null;
      let optionCache = targetCache?.get(visualTimestampMs);
      const option = decay ? "decay" : withMaxHold;
      if (optionCache?.has(option)) return optionCache.get(option);

      const { index, missing } = resolveKeyedVisualIndex(
        entries,
        visualTimestampMs,
        keyToleranceMs
      );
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
        const snap = rowAt(entries, index);
        const pairs = snap?.pairs ?? [];
        result = {
          missing: false,
          path: buildVectorscopeSvgFromPairs(pairs),
          pairs,
          maxHold: decay
            ? polarDecayAt(entries, index)
            : withMaxHold
              ? maxHoldEnvelopeFor(entries, index)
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
      keyToleranceMs,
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
      if (cache?.has(visualTimestampMs)) return cache.get(visualTimestampMs);
      const holdResult = entries.holdAtOrBeforeTimestamp(visualTimestampMs);
      const values = holdResult ? holdResult.values : null;
      cache?.set(visualTimestampMs, values);
      return values;
    },
    [keyedResultCache.stereoMapMaxHold, snapSource, visualTimestampMs]
  );
  const resolveStereoMapSnapshotForKey = useCallback(
    (key, /** @type {string} */ mode, range, { withHold = false, decay = false } = {}) => {
      const entries = snapSource?.stereoMapByKey?.[key];
      const targetCache = snapSource
        ? resultCacheForKey(keyedResultCache.stereoMap, key, entries)
        : null;
      const modeCacheKey =
        (decay ? "decay:" : "") + `${mode}|${range?.lowerBound}|${range?.upperBound}`;
      let optionCache = targetCache?.get(visualTimestampMs);
      let base = optionCache?.get(modeCacheKey);
      if (!base) {
        const { index, missing } = resolveKeyedVisualIndex(
          entries,
          visualTimestampMs,
          keyToleranceMs
        );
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
                ...(decay ? { hold: stereoDecayAt(entries, index, mode, range) } : {}),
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
      keyToleranceMs,
      keyedResultCache.stereoMap,
      resolveStereoMapHold,
      snapSource,
      visualTimestampMs,
    ]
  );

  return {
    histSourceList,
    loudnessDisplayIndex,
    waveformHistoryIndex,
    waveformBlocks,
    livePeakFrames: intake.livePeakFrames,
    visualWaveformHist,
    frequencyMarkerIndex: snapSource
      ? snapSource.frequencyMarkerIndex
      : (intake.getSparseFrequencyChannelMarkers?.() ?? null),
    displayAudio: resolved.displayAudio,
    hasHistoryData: resolved.hasHistoryData,
    correlation: resolved.correlation,
    channelMetadata: resolved.channelMetadata,
    targetTimestampMs: resolved.targetTimestampMs,
    visualTimestampMs,
    snapshotSpectrumByKey,
    resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey,
  };
}

import { freezeSnapshot } from "../lib/freezeSnapshot.js";
import { useHistoryColumns } from "./useHistoryColumns.js";
import { isTauri } from "../ipc/env.js";
import { useArchivedVisuals } from "./useArchivedVisuals.js";
import { useSpectrumPages } from "./useSpectrumPages.js";
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { VISUAL_HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { resolveSnapshot } from "../lib/snapshotResolve.js";
import { frozenPlaybackMax } from "../lib/levelMeterPlaybackMax.js";
import { latestHistoryTimestampMs } from "../lib/historyTimestamps.js";
import {
  bindSnapshot,
  releaseSnapshot,
  snapshotMeter,
  snapshotPlayback,
  matchVisualTime,
  createSnapshotTables,
  snapshotVisuals,
} from "../lib/snapshotView.js";

const noKeys = () => null;
const noSubscription = () => () => {};

export function useSnapshot({
  selectedOffset,
  sampleSec,
  intake,
  audio,
  isFile = false,
  requestedTimestampMs = null,
  snapshotToken = null,
  acceptedSource = null,
  demandIntake = intake,
  snapshotBaseElapsedMs = null,
  historyAxis = null,
}) {
  const isSnapshotSelected = selectedOffset >= 0;
  // Freeze the live rings once on entering snapshot mode; scrubbing within resolves against
  // the frozen copy so ongoing live pushes don't move the displayed point.
  const snapSource = useMemo(
    () => {
      if (!isSnapshotSelected) return null;
      return bindSnapshot(acceptedSource ?? freezeSnapshot(intake, audio), snapshotToken);
    },
    // `audio` is intentionally captured only when the snapshot session/source changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [intake, isSnapshotSelected, snapshotToken, acceptedSource]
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

  const meterRows = snapSource?.playback;
  const { displayAudio, meterCovered } = useMemo(
    () => snapshotMeter(snapSource, resolved, sampleSec),
    [snapSource, resolved, sampleSec]
  );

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
  const snapshotPlaybackMax = useMemo(
    () =>
      snapshotPlayback(
        playback,
        resultEnd,
        meterRows,
        meterCovered,
        histSourceList,
        resolved,
        displayAudio
      ),
    [playback, resultEnd, meterRows, meterCovered, histSourceList, resolved, displayAudio]
  );

  // Per-request-key snapshot resolution: each Spectrum/Spectrogram/Vectorscope panel derives its
  // own request key and looks up history for that key at the selected timestamp. A request that did
  // not exist at the selected time resolves to { missing: true } so the panel can show an empty
  // state instead of another request's data.
  const { visualTimestampMs } = resolved;
  // File curves sample the nearest checkpoint. Only EOF includes the final partial block.
  const prefixMs = isFile && selectedOffset === 0 ? visualTimestampMs : resolved.targetTimestampMs;
  const matchTimeMs = useMemo(
    () => matchVisualTime(snapSource, visualTimestampMs, isFile),
    [snapSource, visualTimestampMs, isFile]
  );
  const keyToleranceMs =
    isFile || snapSource?.visualWaveform?.length ? 0 : VISUAL_HIST_SAMPLE_SEC * 1000;
  const snapshotSpectrumByKey = snapSource?.spectrumByKey ?? null;
  const tables = useMemo(() => createSnapshotTables(), []);
  const local = useMemo(
    () => snapshotVisuals(snapSource, matchTimeMs, prefixMs, keyToleranceMs, tables),
    [snapSource, matchTimeMs, prefixMs, keyToleranceMs, tables]
  );
  const tokenRef = useRef(null);
  const onToken = useCallback((id) => {
    tokenRef.current = id;
  }, []);
  const nativeSource = isTauri() && !isFile && snapshotToken != null ? snapSource : null;
  const keys = useSyncExternalStore(
    (nativeSource && demandIntake.subscribeSpectrumKeys) || noSubscription,
    (nativeSource && demandIntake.spectrumKeys) || noKeys
  );
  const spectrumResolver = useSpectrumPages(
    nativeSource,
    matchTimeMs,
    prefixMs,
    local.resolveSpectrumSnapshotForKey,
    historyAxis,
    sampleSec,
    onToken,
    keys
  );
  const visualPages = useArchivedVisuals(nativeSource, tokenRef, matchTimeMs, prefixMs);
  const { resolveVectorscopeSnapshotForKey, resolveStereoMapSnapshotForKey } = useMemo(
    () =>
      visualPages.size
        ? snapshotVisuals(snapSource, matchTimeMs, prefixMs, keyToleranceMs, tables, visualPages)
        : local,
    [local, snapSource, matchTimeMs, prefixMs, keyToleranceMs, tables, visualPages]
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
      : (displayHistory.getSparseFrequencyChannelMarkers?.() ?? null),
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

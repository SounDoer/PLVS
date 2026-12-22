import { liveChannelTopology } from "./displayConfig.js";
import { HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { liveSnapshotTime } from "../lib/historyTimestamps.js";

// Adapt a reader's own history, time and channel metadata for consumers.
// A pending cursor deliberately has no live fallback.
const emptyView = { selectedOffset: -1, histSourceList: [] };
export function liveDisplayView(view, overrides) {
  if (!view) return emptyView;
  const { snapshot, intake, displayAudio, measurementTimeMs, boundary } = view;
  const history = intake.displayHistory ?? intake;
  const source = snapshot?.source;
  const position = snapshot?.position;
  const selectedOffset = position ? Math.max(0, position.endMs - position.targetMs) / 1000 : -1;
  const histSourceList = snapshot ? (source?.loudness ?? []) : history.getLoudnessHistory();
  const waveformBlocks = snapshot ? source?.waveformBlocks : history.getWaveformBlocks();
  const topology =
    snapshot && displayAudio?.peakDb?.length
      ? liveChannelTopology(
          {
            channelCount: displayAudio.peakDb.length,
            autoChannelRoles: displayAudio.autoChannelRoles,
          },
          overrides
        )
      : view.display.topology;
  return {
    ...topology,
    intake,
    displayAudio,
    measurementResetEpoch: boundary.measurementId,
    getElapsedMs: () => measurementTimeMs ?? 0,
    selectedOffset,
    selectedSnapshotTimeMs: position
      ? liveSnapshotTime(
          position.endMs,
          selectedOffset,
          snapshot.targetTimestampMs,
          histSourceList,
          waveformBlocks
        )
      : null,
    frozenHistorySec: source?.loudnessDisplayIndex?.capacity
      ? source.loudnessDisplayIndex.capacity * HIST_SAMPLE_SEC
      : null,
    histSourceList,
    waveformBlocks,
    visualWaveformHist: snapshot ? source?.visualWaveform : history.getVisualWaveformHist(),
    targetTimestampMs: snapshot?.targetTimestampMs,
    visualTimestampMs: snapshot?.visualTimestampMs,
    snapshotPlaybackMax: snapshot?.snapshotPlaybackMax,
    snapshotSpectrumByKey: source?.spectrumByKey,
    resolveSpectrumSnapshotForKey: snapshot?.resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey: snapshot?.resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey: snapshot?.resolveStereoMapSnapshotForKey,
  };
}

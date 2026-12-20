function snapshotRows(view) {
  if (!view) return [];
  if (typeof view.toArray === "function") return view.toArray();
  return Array.from(view);
}

export function freezeSnapshot(intake, liveAudioFallback) {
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

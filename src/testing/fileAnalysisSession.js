// The export hook also handles completed analyses without dialogue measurements.
export function completedFileSession() {
  return {
    state: "complete",
    path: "C:\\mixes\\final_mix.wav",
    fileName: "final_mix.wav",
    metadata: {
      container: "wav",
      durationMs: 10_000,
      selectedTrack: {
        index: 0,
        codec: "pcm_s16le",
        sampleRateHz: 48_000,
        channels: 2,
        language: "eng",
      },
    },
    summary: {
      durationMs: 10_000,
      sampleRateHz: 48_000,
      channels: 2,
      integratedLufs: -23.1,
      lra: 4.2,
      mMaxLufs: -18.5,
      stMaxLufs: -20.2,
      truePeakMaxDbtp: -1.0,
    },
    analyzedAt: Date.UTC(2026, 6, 6, 12, 0, 0),
    decodedFrames: 480_000,
  };
}

export function measuredFileSession() {
  const session = completedFileSession();
  return {
    ...session,
    summary: {
      ...session.summary,
      samplePeakMaxLDb: -2.4,
      samplePeakMaxRDb: -2.1,
      dialogueIntegrated: -24.0,
      dialogueLra: 2.5,
      dialoguePercent: 62.5,
    },
    analysisSettings: { dialogue: { enabled: true, engine: "firered" } },
  };
}

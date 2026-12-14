import { VISUAL_HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { resolveKeyedVisualIndex } from "../lib/snapshotResolve.js";
import { buildStatsMetrics } from "../lib/statsCatalog.js";
import { peakDbFromWaveformExtents } from "../math/peakChannelMath.js";
import { spectrumDecayAt } from "../math/spectrumDecay.js";
import { buildSpectrumMaxHoldTable, spectrumMaxHoldAt } from "../math/spectrumMaxHold.js";
import { deriveStereoMapRow } from "../math/stereoMapMath.js";

const noop = () => {};

function indexedView(rows) {
  return {
    length: rows.length,
    version: 1,
    frozenPreview: true,
    rowAt: (index) => rows[index],
    timestampAt: (index) => rows[index]?.timestampMs ?? Number.NaN,
  };
}

function vectorscopeHistory(rows) {
  return indexedView(
    rows.map(({ atMs, pairs }) => ({
      timestampMs: atMs,
      pairs: Float32Array.from(pairs),
    }))
  );
}

/**
 * `snapshot` selects the Snapshot at the final frame. `snapshotOffsetSec` (seconds back from the
 * final frame) selects a Snapshot anywhere in the window and resolves keyed Spectrum rows at that
 * time, as `useSnapshot` does. Scalar readings exist only for the final frame, so callers must not
 * show meters, Stats, Vectorscope or Stereo Map at a non-zero offset.
 */
export function buildSharesetsPreviewFixtureValues(
  fixture,
  { snapshot = false, snapshotOffsetSec = undefined } = {}
) {
  const offsetSelected = snapshotOffsetSec !== undefined;
  if (offsetSelected && !(Number.isFinite(snapshotOffsetSec) && snapshotOffsetSec >= 0)) {
    throw new Error("snapshotOffsetSec must be a finite, non-negative number of seconds.");
  }
  const frame = fixture.measurementFrame;
  const bands = fixture.visuals.bandCentersHz.map((fCenter) => ({ fCenter }));
  const spectrumResultsByKey = Object.fromEntries(
    Object.entries(fixture.visuals.spectrumResultsByKey).map(([key, result]) => [
      key,
      { bandCentersHz: fixture.visuals.bandCentersHz, ...result },
    ])
  );
  const vectorscopeResultsByKey = {};
  const vectorscopeHistoryByKey = {};
  for (const [key, result] of Object.entries(fixture.visuals.vectorscopeResultsByKey)) {
    const history = vectorscopeHistory(result.history);
    vectorscopeResultsByKey[key] = {
      path: result.path,
      correlation: result.correlation,
      sideToMidDb: result.sideToMidDb,
      pairX: result.pairX,
      pairY: result.pairY,
      // The real live panel accumulates this outline frame by frame. A frozen preview mounts only
      // once at the final frame, so seed that same runtime state from the measured history.
      initialMaxHold: result.maxHold?.length ? Float64Array.from(result.maxHold) : null,
    };
    vectorscopeHistoryByKey[key] = history;
  }
  const spectrogramByKey = Object.fromEntries(
    Object.entries(fixture.visuals.spectrogramByKey).map(([key, rows]) => [
      key,
      indexedView(
        rows.map(({ atMs, db, dbB }) => ({
          bands,
          dbList: db,
          ...(dbB ? { dbListB: dbB } : {}),
          timestampMs: atMs,
        }))
      ),
    ])
  );
  // A frozen preview has no live accumulator. Recover each channel's maximum over the clip.
  const samplePeakMaxByChannel = [...frame.peaksDbfs];
  for (const { waveformMin, waveformMax } of fixture.loudnessHistory) {
    const peaks = peakDbFromWaveformExtents(waveformMin, waveformMax);
    for (let i = 0; i < samplePeakMaxByChannel.length; i++) {
      samplePeakMaxByChannel[i] = Math.max(samplePeakMaxByChannel[i], peaks[i] ?? -Infinity);
    }
  }
  const displayAudio = {
    peakDb: frame.peaksDbfs,
    samplePeakMaxByChannel,
    truePeakMaxByChannel: frame.truePeakMaxByChannel,
    rmsDb: frame.rmsDbfs,
    momentary: frame.loudness.momentaryLufs,
    shortTerm: frame.loudness.shortTermLufs,
    integrated: frame.loudness.integratedLufs,
    mMax: frame.mMaxLufs,
    stMax: frame.stMaxLufs,
    lra: frame.loudness.rangeLu,
    tpMax: frame.loudness.truePeakDbtp,
    correlation: frame.correlation,
    sideToMidDb: frame.sideToMidDb,
    dialogueIntegrated: frame.dialogue?.integratedLufs ?? -Infinity,
    dialogueLra: frame.dialogue?.rangeLu ?? -Infinity,
    dialoguePercent: frame.dialogue?.coveragePercent ?? null,
    dialogueActiveNow: frame.dialogue?.activeNow ?? false,
    loudnessLayoutKnown: true,
    spectrumResultsByKey,
    vectorscopeResultsByKey,
    stereoMapResultsByKey: fixture.visuals.stereoMapResultsByKey,
  };
  const histSourceList = fixture.loudnessHistory.map((row) => ({
    timestampMs: row.atMs,
    m: row.momentaryLufs,
    st: row.shortTermLufs,
    min: row.waveformMin,
    max: row.waveformMax,
    waveformMin: row.waveformMin,
    waveformMax: row.waveformMax,
    waveformSubPairs: Float32Array.from(row.waveformSubPairs ?? []),
    waveformSubCount: row.waveformSubCount ?? 0,
  }));
  const visualWaveformHist = fixture.visuals.waveform.map((row) => ({
    timestampMs: row.atMs,
    waveformMin: row.min,
    waveformMax: row.max,
    dominantFrequencyHz: row.dominantFrequencyHz,
    spectralCentroidHz: row.spectralCentroidHz,
    tonality: row.tonality,
    spatialBands: row.spatialBands,
  }));
  const totalSamples = histSourceList.length;
  const lastHistoryMs = histSourceList.at(-1)?.timestampMs ?? fixture.clock.durationMs;
  const targetTimestampMs = offsetSelected
    ? Math.max(histSourceList[0]?.timestampMs ?? 0, lastHistoryMs - snapshotOffsetSec * 1000)
    : null;
  // Each fixture view is frozen at one timestamp. Reuse the reconstruction across paints.
  const spectrumSnapshots = new Map();
  const resolveSpectrumSnapshotForKey = (key, { decay = false, withMaxHold = false } = {}) => {
    const cacheKey = key + (decay ? ":decay" : withMaxHold ? ":hold" : ":off");
    if (spectrumSnapshots.has(cacheKey)) return spectrumSnapshots.get(cacheKey);
    const rows = spectrogramByKey[key];
    const { index, missing } = resolveKeyedVisualIndex(
      rows,
      targetTimestampMs ?? lastHistoryMs,
      VISUAL_HIST_SAMPLE_SEC * 1000
    );
    if (missing) return { missing: true, data: null, maxHold: null };
    const row = rows.rowAt(index);
    const result = {
      missing: false,
      data: { bands, dbList: row.dbList, dbListB: row.dbListB ?? [] },
      maxHold: decay
        ? spectrumDecayAt(rows, index)
        : withMaxHold
          ? spectrumMaxHoldAt(buildSpectrumMaxHoldTable(rows, 1000), index)
          : null,
    };
    spectrumSnapshots.set(cacheKey, result);
    return result;
  };
  const resolveVectorscopeSnapshotForKey = (key, { withMaxHold = false } = {}) => {
    const result = vectorscopeResultsByKey[key];
    const history = vectorscopeHistoryByKey[key];
    const lastIndex = (history?.length ?? 0) - 1;
    const pairs = lastIndex >= 0 ? history.rowAt(lastIndex)?.pairs : null;
    if (!result || !pairs?.length) {
      return { missing: true, path: "", pairs: null, correlation: -Infinity, maxHold: null };
    }
    return {
      missing: false,
      ...result,
      pairs,
      hasSignal: pairs.some(
        (sample) => Number.isFinite(sample) && Math.abs(sample) > 10 ** (-90 / 20)
      ),
      maxHold: withMaxHold && result.initialMaxHold ? result.initialMaxHold : null,
    };
  };
  const resolveStereoMapSnapshotForKey = (key, mode, range) => {
    const row = fixture.visuals.stereoMapResultsByKey[key];
    const derived = row ? deriveStereoMapRow(mode, row, range) : null;
    return derived
      ? { missing: false, mode, bandCentersHz: row.bandCentersHz, derived, hold: null }
      : { missing: true, mode, bandCentersHz: null, derived: null, hold: null };
  };
  return {
    frameData: {
      displayAudio,
      channelCount: frame.channelCount,
      peakLabelContext: { overrideLabels: fixture.audio.channelLabels },
      hasTpMaxValue: true,
      onResetTpMax: noop,
      onResetSamplePeakMax: noop,
      correlation: displayAudio.correlation,
      vectorscopePairX: fixture.analysisRequests.vectorscope[0]?.x ?? 0,
      vectorscopePairY: fixture.analysisRequests.vectorscope[0]?.y ?? 1,
      spectrumChannelOptions: fixture.audio.channelLabels.map((label, value) => ({ label, value })),
    },
    metricsData: {
      statsMetrics: buildStatsMetrics(displayAudio),
      dialogueActiveNow: displayAudio.dialogueActiveNow,
    },
    historyData: {
      hasHistoryData: true,
      historyChartInteractive: false,
      running: true,
      selectedOffset: offsetSelected ? snapshotOffsetSec : snapshot ? 0 : -1,
      setSelectedOffset: noop,
      holdHistoryHud: noop,
      showHistoryHud: noop,
      onHistoryWheel: noop,
      onHistoryPointerDown: noop,
      onHistoryPointerMove: noop,
      onHistoryPointerUp: noop,
      historyTimeAxisHandlers: {},
      historyTimeAxisActive: false,
      showSelLine: false,
      selectionEdge: null,
      selLineX: null,
      historyTimeTicks: [],
      effectiveOffsetSec: 0,
      histSourceList,
      loudnessDisplayIndex: null,
      effectiveOffsetSamples: 0,
      visibleSamples: totalSamples,
      totalSamples,
      referenceLufs: null,
      momentaryRules: [],
      shortTermRules: [],
      sourceMode: "live",
      frequencyMarkerIndex: null,
      getSpectrogramSnapsForKey: (key) => spectrogramByKey[key] ?? indexedView([]),
      snapshotSpectrumByKey: snapshot || offsetSelected ? spectrogramByKey : {},
      resolveSpectrumSnapshotForKey,
      resolveVectorscopeSnapshotForKey,
      resolveStereoMapSnapshotForKey,
      getVectorscopeHistoryForKey: (key) => vectorscopeHistoryByKey[key] ?? indexedView([]),
      getStereoMapHistoryForKey: () => null,
      captureCurrentSnapshot: noop,
      visualWaveformHist,
      waveformHistoryIndex: null,
    },
  };
}

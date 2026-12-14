import { liveSpectrumDecay } from "../math/spectrumDecay.js";
import { describe, expect, it } from "vitest";
import {
  selectPolarWindow,
  aggregatePolarLevel,
  buildPolarLevelMaxHoldTable,
  polarLevelMaxHoldAt,
} from "../math/vectorscopePolarMath.js";
import { SHARESETS_PREVIEW_STEREO_V1 } from "../transfer/fixtures/sharesetsPreviewStereoV1.js";
import { SHARESETS_PREVIEW_MULTICHANNEL_V1 } from "../transfer/fixtures/sharesetsPreviewMultichannelV1.js";
import { SHARESETS_PREVIEW_DIALOGUE_STEREO_V1 } from "../transfer/fixtures/sharesetsPreviewDialogueStereoV1.js";
import { SHARESETS_PREVIEW_DIALOGUE_MULTICHANNEL_V1 } from "../transfer/fixtures/sharesetsPreviewDialogueMultichannelV1.js";
import { HOMEPAGE_STEREO_V1 } from "../transfer/fixtures/homepageStereoV1.js";
import { HOMEPAGE_MULTICHANNEL_714_V1 } from "../transfer/fixtures/homepageMultichannel714V1.js";
import { buildDefaultSharesetsPreviewAnalysisRequests } from "./defaultAnalysisRequests.js";
import { buildSharesetsPreviewFixtureValues } from "./fixture.js";
import { SPATIAL_BAND_COUNT } from "../lib/WaveformVisualHistorySlab.js";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { peakDbFromWaveformExtents } from "../math/peakChannelMath.js";

const defaultRequests = buildDefaultSharesetsPreviewAnalysisRequests();
const vectorscopeKey = defaultRequests.vectorscope[0].key;
const combinedKey = defaultRequests.spectrum.find(({ view }) => view === "combined").key;
const msKey = defaultRequests.spectrum.find(({ view }) => view === "ms").key;

it.each([
  SHARESETS_PREVIEW_STEREO_V1,
  SHARESETS_PREVIEW_MULTICHANNEL_V1,
  SHARESETS_PREVIEW_DIALOGUE_STEREO_V1,
  SHARESETS_PREVIEW_DIALOGUE_MULTICHANNEL_V1,
  HOMEPAGE_STEREO_V1,
  HOMEPAGE_MULTICHANNEL_714_V1,
])("includes measured True Peak Max readings for every channel of $id", (fixture) => {
  const { displayAudio, channelCount } = buildSharesetsPreviewFixtureValues(fixture).frameData;
  const final = fixture.loudnessHistory.at(-1);
  const peaks = peakDbFromWaveformExtents(
    final.waveformMin.map(Math.fround),
    final.waveformMax.map(Math.fround)
  );
  expect(final.atMs).toBeLessThanOrEqual(fixture.clock.durationMs);
  expect(peaks).toHaveLength(channelCount);
  peaks.forEach((peak, i) => expect(displayAudio.peakDb[i]).toBeCloseTo(peak, 10));
  expect(displayAudio.samplePeakMaxByChannel).toHaveLength(channelCount);
  peaks.forEach((peak, i) =>
    expect(displayAudio.samplePeakMaxByChannel[i]).toBeGreaterThanOrEqual(peak - 1e-5)
  );
  expect(displayAudio.truePeakMaxByChannel).toHaveLength(channelCount);
  expect(Math.max(...displayAudio.truePeakMaxByChannel)).toBeCloseTo(displayAudio.tpMax, 6);
  expect(new Set(displayAudio.truePeakMaxByChannel).size).toBeGreaterThan(1);
});

it.each([undefined, 0, 1])(
  "reconstructs both Spectrum planes only up to offset %s",
  (snapshotOffsetSec) => {
    const fixture = SHARESETS_PREVIEW_STEREO_V1;
    const rows = [0, 1000, 2000].map((atMs, i) => ({
      atMs,
      db: [[-20], [-60], [-5]][i],
      dbB: [[-30], [-70], [-80]][i],
    }));
    const { historyData } = buildSharesetsPreviewFixtureValues(
      {
        ...fixture,
        loudnessHistory: [
          { ...fixture.loudnessHistory[0], atMs: 0 },
          { ...fixture.loudnessHistory.at(-1), atMs: 2000 },
        ],
        visuals: { ...fixture.visuals, spectrogramByKey: { [msKey]: rows } },
      },
      { snapshot: true, snapshotOffsetSec }
    );
    const resolve = historyData.resolveSpectrumSnapshotForKey;
    expect(resolve(msKey).maxHold).toBeNull();
    const held = resolve(msKey, { withMaxHold: true }).maxHold;
    expect(held.dbList[0]).toBe(snapshotOffsetSec === 1 ? -20 : -5);
    expect(held.dbListB[0]).toBe(-30);
    const decay = resolve(msKey, { decay: true }).maxHold;
    expect(decay.dbList[0]).toBe(snapshotOffsetSec === 1 ? -20 : -5);
    expect(decay.dbListB[0]).toBeCloseTo(
      snapshotOffsetSec === 1 ? -30 : -30 - 9 * Math.log(Math.cosh(2))
    );
  }
);

it("keeps per-channel Sample Peak Max separate from the final frame and True Peak", () => {
  const fixture = SHARESETS_PREVIEW_STEREO_V1;
  const { displayAudio } = buildSharesetsPreviewFixtureValues({
    ...fixture,
    measurementFrame: {
      ...fixture.measurementFrame,
      peaksDbfs: [-30, -2],
      samplePeakMaxByChannel: [-1, -1.5],
    },
    loudnessHistory: [
      { ...fixture.loudnessHistory[0], waveformMin: [-0.5, -0.1], waveformMax: [0.2, 0.4] },
      { ...fixture.loudnessHistory.at(-1), waveformMin: [0, 0], waveformMax: [0.03, 0.1] },
    ],
  }).frameData;
  expect(displayAudio.samplePeakMaxByChannel).toEqual([-1, -1.5]);
  expect(displayAudio.peakDb).toEqual([-30, -2]);
  expect(displayAudio.tpMax).toBe(fixture.measurementFrame.loudness.truePeakDbtp);
});

describe("Sharesets Vectorscope preview data", () => {
  it("supplies deterministic non-silent stereo history for Polar Sample and Polar Level", () => {
    const build = () => buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1);
    const history = build().historyData.getVectorscopeHistoryForKey(vectorscopeKey);
    const rows = selectPolarWindow(history, 400);
    expect(rows).toHaveLength(5);
    expect(rows.at(-1).timestampMs).toBe(SHARESETS_PREVIEW_STEREO_V1.clock.durationMs);
    expect(rows.every(({ pairs }) => pairs.length === 200 && pairs.every(Number.isFinite))).toBe(
      true
    );
    expect(rows.some(({ pairs }) => pairs.some((value) => Math.abs(value) > 0.1))).toBe(true);
    expect(aggregatePolarLevel(rows).some((value) => value > 0)).toBe(true);
    const initialMaxHold =
      build().frameData.displayAudio.vectorscopeResultsByKey[vectorscopeKey].initialMaxHold;
    expect(initialMaxHold).toHaveLength(64);
    expect(initialMaxHold.some((value) => value > 0)).toBe(true);
    const recentOnlyMaxHold = polarLevelMaxHoldAt(
      buildPolarLevelMaxHoldTable(history),
      history.length - 1
    );
    expect(initialMaxHold.some((value, index) => value > recentOnlyMaxHold[index])).toBe(true);
    expect(history.rowAt(0).pairs).toEqual(
      build().historyData.getVectorscopeHistoryForKey(vectorscopeKey).rowAt(0).pairs
    );
    expect(history.rowAt(0).pairs[2]).not.toBe(history.rowAt(0).pairs[3]);
  });

  it("uses measured Full Band Crescendo data instead of interpolated display curves", () => {
    const values = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1);
    expect(SHARESETS_PREVIEW_STEREO_V1.source).toMatchObject({
      fileName: "full-band-crescendo-arranged.wav",
      windowStartMs: 15000,
      windowEndMs: 75000,
      frequencyBinStride: 4,
    });
    expect(values.historyData.histSourceList).toHaveLength(601);
    expect(values.historyData.visualWaveformHist).toHaveLength(601);
    expect(
      values.frameData.displayAudio.spectrumResultsByKey[combinedKey].bandCentersHz.length
    ).toBeGreaterThan(200);
    const spectrogram = values.historyData.getSpectrogramSnapsForKey(combinedKey);
    expect(spectrogram.length).toBe(601);
    expect(
      Array.from(
        { length: spectrogram.length - 1 },
        (_, index) =>
          spectrogram.rowAt(index + 1).timestampMs - spectrogram.rowAt(index).timestampMs
      ).every((spacingMs) => spacingMs === 100)
    ).toBe(true);
    expect(values.historyData).toMatchObject({ sourceMode: "live", running: true });
  });

  it("derives and stores only the analysis requests used by the real PLVS Default Preset", () => {
    expect(SHARESETS_PREVIEW_STEREO_V1.analysisRequests).toEqual(defaultRequests);
    const values = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1);
    const results = values.frameData.displayAudio.spectrumResultsByKey;
    const combined = results[combinedKey];
    const ms = results[msKey];

    expect(combined.smoothDb).toHaveLength(combined.bandCentersHz.length);
    expect(combined.smoothDbB).toHaveLength(0);
    expect(ms.smoothDbB).toHaveLength(ms.bandCentersHz.length);
    expect(ms.smoothDbB).not.toEqual(ms.smoothDb);
    expect(results["spectrum:pair:0:1:lr:sp25:smoff"]).toBeUndefined();
    expect(
      values.historyData.getSpectrogramSnapsForKey("spectrum:pair:0:1:lr:sp25:smoff")
    ).toHaveLength(0);
  });

  it("carries every stateful first-run visual with its production Default setting", () => {
    const controls = DEFAULT_WORKSPACE_STATE.panelControlsById;
    const values = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1);
    const spectrum = values.frameData.displayAudio.spectrumResultsByKey[msKey];

    expect(controls.vectorscope).toMatchObject({
      vectorscopeMode: "polarLevel",
      vectorscopePolarLevelMaxHold: "hold",
    });
    expect(controls.spectrum.spectrumMaxHold).toBe("decay");
    expect(spectrum.peakDb).toHaveLength(spectrum.smoothDb.length);
    expect(spectrum.peakDbB).toHaveLength(spectrum.smoothDbB.length);
    expect(spectrum.peakDb).not.toEqual(spectrum.smoothDb);
    expect(controls.levelMeter.levelMeterTpMaxMarker).toBe(true);
    expect(values.frameData.hasTpMaxValue).toBe(true);
    expect(values.frameData.displayAudio.tpMax).toBe(
      SHARESETS_PREVIEW_STEREO_V1.measurementFrame.loudness.truePeakDbtp
    );
    expect(controls["stereo-map"].stereoMapMaxHold).toBe("off");
  });

  it.each([SHARESETS_PREVIEW_STEREO_V1, SHARESETS_PREVIEW_MULTICHANNEL_V1])(
    "carries measured Spatial Scope bands for $id",
    (fixture) => {
      expect(fixture.analysisRequests).toEqual(defaultRequests);
      const { historyData, frameData } = buildSharesetsPreviewFixtureValues(fixture);
      const bands = historyData.visualWaveformHist.at(-1).spatialBands;
      expect(bands).toHaveLength(frameData.channelCount * SPATIAL_BAND_COUNT);
      expect(bands.some((band) => band > 0)).toBe(true);
    }
  );

  it("freezes the measured final frame for the Snapshot workspace", () => {
    const values = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1, {
      snapshot: true,
    });
    expect(values.historyData.selectedOffset).toBe(0);
    expect(values.historyData.snapshotSpectrumByKey[combinedKey].length).toBe(601);
    expect(values.historyData.resolveSpectrumSnapshotForKey(msKey)).toMatchObject({
      missing: false,
    });
    const vectorscope = values.historyData.resolveVectorscopeSnapshotForKey(vectorscopeKey, {
      withMaxHold: true,
    });
    expect(vectorscope).toMatchObject({ missing: false, hasSignal: true });
    expect(vectorscope.pairs).toHaveLength(200);
    expect(vectorscope.maxHold).toHaveLength(64);
    expect(vectorscope.maxHold.some((value) => value > 0)).toBe(true);
  });
});

describe("Sharesets Dialogue preview data", () => {
  it("carries measured Dialogue metrics and the speaking-now state into Stats", () => {
    const values = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_DIALOGUE_STEREO_V1);
    const audio = values.frameData.displayAudio;
    const metrics = new Map(values.metricsData.statsMetrics.map((metric) => [metric.id, metric]));

    expect(audio).toMatchObject({
      dialogueIntegrated: expect.any(Number),
      dialogueLra: expect.any(Number),
      dialoguePercent: expect.any(Number),
      dialogueActiveNow: true,
    });
    expect(metrics.get("dialogueIntegrated").value).not.toBe("-");
    expect(metrics.get("loudnessToDialogueRatio").value).not.toBe("-");
    expect(metrics.get("dialogueCoverage").value).not.toBe("-");
    expect(metrics.get("dialogueRange").value).not.toBe("-");
    expect(values.metricsData.dialogueActiveNow).toBe(true);
    expect(values.historyData.histSourceList[0].waveformSubCount).toBeGreaterThan(1);
    expect(values.historyData.histSourceList[0].waveformSubPairs.length).toBeGreaterThan(0);
  });

  it("uses the documented LFE-attenuated derivative for the 5.1 catalogue preview", () => {
    expect(SHARESETS_PREVIEW_DIALOGUE_MULTICHANNEL_V1.source.derivation).toMatchObject({
      sourceFileName: "surround-dialogue.wav",
      recipe: "plvs-sharesets-dialogue-preview-lfe-minus-18db",
    });
    expect(SHARESETS_PREVIEW_DIALOGUE_MULTICHANNEL_V1.measurementFrame.peaksDbfs[3]).toBeLessThan(
      -18
    );
  });
});

describe("Snapshot at an offset", () => {
  const stripFunctions = (value) =>
    JSON.parse(JSON.stringify(value, (_, inner) => (typeof inner === "function" ? "fn" : inner)));

  it("leaves the default values unchanged when no offset is given", () => {
    for (const snapshot of [false, true]) {
      const before = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1, { snapshot });
      const after = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1, {
        snapshot,
        snapshotOffsetSec: undefined,
      });
      expect(stripFunctions(after)).toEqual(stripFunctions(before));
      expect(after.historyData.resolveSpectrumSnapshotForKey(msKey)).toEqual(
        before.historyData.resolveSpectrumSnapshotForKey(msKey)
      );
    }
  });

  it("selects the offset and resolves both Spectrum curves from the row at that time", () => {
    const values = buildSharesetsPreviewFixtureValues(HOMEPAGE_STEREO_V1, {
      snapshotOffsetSec: 22,
    });
    expect(values.historyData.selectedOffset).toBe(22);
    const rows = HOMEPAGE_STEREO_V1.visuals.spectrogramByKey[msKey];
    const expected = rows.find(({ atMs }) => atMs === 60_000 - 22_000);
    const resolved = values.historyData.resolveSpectrumSnapshotForKey(msKey);
    expect(resolved.missing).toBe(false);
    expect(resolved.data.dbList).toEqual(expected.db);
    expect(resolved.data.dbListB).toEqual(expected.dbB);
    expect(resolved.data.dbList).not.toEqual(rows.at(-1).db);
    expect(values.historyData.snapshotSpectrumByKey[msKey].length).toBe(rows.length);
  });

  it("resolves offset 0 to the final row and reports keys without history as missing", () => {
    const values = buildSharesetsPreviewFixtureValues(HOMEPAGE_STEREO_V1, {
      snapshotOffsetSec: 0,
    });
    const rows = HOMEPAGE_STEREO_V1.visuals.spectrogramByKey[combinedKey];
    expect(values.historyData.resolveSpectrumSnapshotForKey(combinedKey).data.dbList).toEqual(
      rows.at(-1).db
    );
    expect(values.historyData.resolveSpectrumSnapshotForKey(combinedKey).data.dbListB).toEqual([]);
    expect(
      values.historyData.resolveSpectrumSnapshotForKey("spectrum:pair:0:1:lr:sp25:smoff")
    ).toMatchObject({ missing: true });
  });

  it("clamps an offset beyond the window to the first row and rejects invalid offsets", () => {
    const values = buildSharesetsPreviewFixtureValues(HOMEPAGE_STEREO_V1, {
      snapshotOffsetSec: 600,
    });
    expect(values.historyData.resolveSpectrumSnapshotForKey(combinedKey).data.dbList).toEqual(
      HOMEPAGE_STEREO_V1.visuals.spectrogramByKey[combinedKey][0].db
    );
    for (const snapshotOffsetSec of [-1, Number.NaN, Infinity]) {
      expect(() =>
        buildSharesetsPreviewFixtureValues(HOMEPAGE_STEREO_V1, { snapshotOffsetSec })
      ).toThrow(/snapshotOffsetSec/);
    }
  });
});

it("seeds a frozen live Spectrum from both measured planes without reviving regular Live history", () => {
  const fixture = SHARESETS_PREVIEW_STEREO_V1;
  const rows = [
    { atMs: 0, db: [-5], dbB: [-8] },
    { atMs: 100, db: [-60], dbB: [-70] },
  ];
  const { historyData } = buildSharesetsPreviewFixtureValues({
    ...fixture,
    visuals: { ...fixture.visuals, spectrogramByKey: { [msKey]: rows } },
  });
  const history = historyData.getSpectrogramSnapsForKey(msKey);
  const read = (h) => liveSpectrumDecay(null, msKey, h, { smoothDb: [-60], smoothDbB: [-70] }, 100);
  expect(read(history).a.values[0]).toBe(-5);
  expect(read(history).b.values[0]).toBe(-8);
  expect(read({ ...history, frozenPreview: false }).a.values[0]).toBe(-60);
});

it("retains the Side curve and Polar Decay in actual stereo Snapshot previews", () => {
  const { historyData } = buildSharesetsPreviewFixtureValues(SHARESETS_PREVIEW_STEREO_V1, {
    snapshot: true,
  });
  for (const options of [{ decay: true }, { withMaxHold: true }]) {
    const spectrum = historyData.resolveSpectrumSnapshotForKey(msKey, options);
    expect(spectrum.data.dbListB.length).toBeGreaterThan(0);
    expect(spectrum.maxHold.dbListB).toHaveLength(spectrum.data.dbList.length);
  }
  const polar = historyData.resolveVectorscopeSnapshotForKey(vectorscopeKey, {
    decay: true,
    withMaxHold: false,
  });
  expect(polar.maxHold).toHaveLength(64);
  expect(Math.max(...polar.maxHold)).toBeGreaterThan(0);
});

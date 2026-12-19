/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useSnapshot } from "./useSnapshot.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { getPeakChannels } from "../math/peakChannelMath.js";
import { levelMeterChannelReadouts } from "../lib/levelMeterReadouts.js";
import { SpectrumHistorySlab } from "../lib/SpectrumHistorySlab.js";
import { VectorscopeHistorySlab } from "../lib/VectorscopeHistorySlab.js";

const emptyHist = { toArray: () => [] };

/** @param {Partial<import("../ipc/types.js").MeterHistoryEntry>} fields */
function historyTick(fields) {
  return /** @type {import("../ipc/types.js").MeterHistoryEntry} */ (fields);
}

function createIntake(samples) {
  return {
    getLoudnessHistory: () => samples.loudness,
    getCorrSnap: () => samples.corr,
    getAudioSnap: () => samples.audio,
    getVisualWaveformHist: () => emptyHist,
  };
}

it("uses the active File history for Result and never carries a previous file maximum", () => {
  const file = (value) =>
    createIntake({
      loudness: [{ timestampMs: 100 }, { timestampMs: 200 }],
      audio: [value, -42].map((momentary) => ({ momentary, peakDb: [-12] })),
      corr: [],
    });
  const first = file(-5);
  const second = file(-26);
  const props = { selectedOffset: -1, sampleSec: 0.1, intake: first, audio: {}, isFile: true };
  const { result, rerender } = renderHook(useSnapshot, { initialProps: props });
  const read = () => result.current.snapshotPlaybackMax?.("momentary");
  expect(read()).toBe(-5);
  rerender({ ...props, intake: second });
  expect(read()).toBe(-26);
  rerender({ ...props, intake: second, selectedOffset: 0 });
  expect(read()).toBe(-26);
  rerender({ ...props, intake: second });
  expect(read()).toBe(-26);
  rerender(props);
  expect(read()).toBe(-5);
});

function countingTimestampRows(timestamps) {
  let reads = 0;
  return {
    rows: timestamps.map((timestampMs) => ({
      get timestampMs() {
        reads += 1;
        return timestampMs;
      },
    })),
    reads: () => reads,
  };
}

function countingVisualView(rows) {
  let timestampReads = 0;
  let rowReads = 0;
  return {
    view: {
      length: rows.length,
      timestampAt(index) {
        timestampReads += 1;
        return rows[index]?.timestampMs ?? NaN;
      },
      rowAt(index) {
        rowReads += 1;
        return rows[index];
      },
    },
    timestampReads: () => timestampReads,
    rowReads: () => rowReads,
  };
}

describe("useSnapshot", () => {
  it("retains all six Live channels at the selected emit even with empty tick extrema", () => {
    const intake = new FrameIntake({ live: true });
    const push = (timestampMs, db) => {
      const peakDb = Array.from({ length: 6 }, (_, i) => db - i);
      const loudnessHistTick = historyTick({
        timestampMs,
        waveformMin: [],
        waveformMax: [],
        samplePeakMaxByChannel: peakDb.map((value) => value + 4),
        truePeakMaxByChannel: peakDb.map((value) => value + 5),
      });
      intake.pushFrame({ timestampMs, peakDb, loudnessHistTick }, 8, 48000);
    };
    push(100, -20);
    push(200, -10);
    const { result, rerender } = renderHook(
      (selectedOffset) => useSnapshot({ selectedOffset, sampleSec: 0.1, intake, audio: {} }),
      { initialProps: 0 }
    );
    expect(result.current.displayAudio.peakDb).toEqual([-10, -11, -12, -13, -14, -15]);
    push(300, -6);
    rerender(0.1);
    const audio = result.current.displayAudio;
    const channels = getPeakChannels(audio);
    const read = (choice) =>
      levelMeterChannelReadouts(
        choice,
        channels,
        [],
        audio.truePeakMaxByChannel,
        audio.samplePeakMaxByChannel
      );
    expect(read("live")).toEqual([-20, -21, -22, -23, -24, -25]);
    expect(read("samplePeakMax")).toEqual([-16, -17, -18, -19, -20, -21]);
    expect(read("truePeakMax")).toEqual([-15, -16, -17, -18, -19, -20]);
  });

  it("keeps File peaks local to each checkpoint in the same frame", () => {
    const intake = new FrameIntake();
    const loudnessHistBatch = [0.5, 0.25].map((value, i) =>
      historyTick({
        timestampMs: 100 * (i + 1),
        waveformMin: [-value],
        waveformMax: [0],
      })
    );
    intake.pushFrame({ peakDb: [0, 0], loudnessHistBatch }, 8, 48000);
    expect(intake.livePeakFrames).toBeNull();
    expect(intake.getAudioSnap().rowAt(0).peakDb).toEqual([Math.fround(20 * Math.log10(0.5))]);
    expect(intake.getAudioSnap().rowAt(1).peakDb).toEqual([Math.fround(20 * Math.log10(0.25))]);
  });

  it.each([100, 300])("selects the nearest File checkpoint at %i ms cadence", (cadenceMs) => {
    const intake = new FrameIntake();
    for (let index = 0; index < 3; index += 1) {
      const timestampMs = 1000 + index * cadenceMs;
      intake.pushHistRow({ timestampMs }, 8);
      intake.pushVisualHistRow(
        {
          timestampMs,
          waveformMin: [-0.5],
          waveformMax: [0.5],
          ...(index === 1
            ? {}
            : {
                spectrumByKey: { spectrum: { bandCentersHz: [1000], smoothDb: [-30 + index] } },
                vectorscopeByKey: { vector: { pairs: [0.5, 0.25] } },
              }),
        },
        8,
        48000
      );
    }
    const props = { selectedOffset: (cadenceMs / 2 - 5) / 1000, sampleSec: 0.1, intake, audio: {} };
    const { result, rerender } = renderHook((current) => useSnapshot(current), {
      initialProps: { ...props, isFile: true },
    });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").data.dbList[0]).toBe(-28);
    expect(result.current.resolveVectorscopeSnapshotForKey("vector").pairs[0]).toBeCloseTo(0.5);

    const hold = () =>
      result.current.resolveSpectrumSnapshotForKey("spectrum", { withMaxHold: true }).maxHold
        .dbList[0];
    expect(hold()).toBe(-30);
    rerender({ ...props, isFile: true, selectedOffset: 0 });
    expect(hold()).toBe(-28);
    rerender({ ...props, isFile: true, selectedOffset: (cadenceMs / 2 + 5) / 1000 });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").missing).toBe(true);
    expect(result.current.resolveVectorscopeSnapshotForKey("vector").missing).toBe(true);

    rerender({ ...props, isFile: false });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").missing).toBe(true);
    expect(result.current.resolveVectorscopeSnapshotForKey("vector").missing).toBe(true);
  });

  it("shows the final partial File checkpoint at the end of the timeline", () => {
    const intake = new FrameIntake();
    intake.pushHistRow({ timestampMs: 2000 }, 8);
    for (const [timestampMs, db] of [
      [2000, -24],
      [2050, -12],
    ]) {
      intake.pushVisualHistRow(
        {
          timestampMs,
          spectrumByKey: { spectrum: { bandCentersHz: [1000], smoothDb: [db] } },
        },
        8,
        48000
      );
    }
    const props = { selectedOffset: 0, sampleSec: 0.1, intake, audio: {} };
    const { result, rerender } = renderHook((current) => useSnapshot(current), {
      initialProps: { ...props, isFile: true },
    });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").data.dbList[0]).toBe(-12);

    rerender({ ...props, isFile: true, selectedOffset: 0.01 });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").data.dbList[0]).toBe(-24);

    rerender({ ...props, isFile: true });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").data.dbList[0]).toBe(-12);

    rerender({ ...props, isFile: false });
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum").data.dbList[0]).toBe(-24);
  });

  it.each(["exit snapshot", "change source"])(
    "releases retired views still referenced by the UI when you %s",
    (operation) => {
      const intake = new FrameIntake();
      const row = {
        timestampMs: 1000,
        lufsMomentary: -23,
        lufsShortTerm: -24,
        waveformMin: [-0.5],
        waveformMax: [0.5],
        spectrumByKey: { spectrum: { bandCentersHz: [100], smoothDb: [-20] } },
        stereoMapByKey: { stereo: { bandCentersHz: [100], pl: [1], pr: [0.5], c: [0.5] } },
      };
      intake.pushHistRow(row, 8);
      intake.pushVisualHistRow(row, 8, 48000);
      intake.pushWaveformBlocks({ startMs: 995, blockMs: 5, channels: 1, pairs: [-0.5, 0.5] }, 8);
      const props = { selectedOffset: 0, sampleSec: 0.1, intake, audio: {} };
      const { result, rerender } = renderHook((current) => useSnapshot(current), {
        initialProps: props,
        reactStrictMode: true,
      });
      const retired = result.current;
      const frozenSpectrum = retired.snapshotSpectrumByKey.spectrum;
      expect(retired.histSourceList.length).toBe(1);
      expect(retired.visualWaveformHist.length).toBe(1);
      expect(retired.waveformBlocks.queryRange(995, 1000)?.maxes).toEqual([0.5]);
      expect(frozenSpectrum.length).toBe(1);
      expect(
        retired.resolveStereoMapSnapshotForKey("stereo", "position", {
          lowerBound: -1,
          upperBound: 1,
        }).missing
      ).toBe(false);

      rerender(
        operation === "exit snapshot"
          ? { ...props, selectedOffset: -1 }
          : { ...props, intake: new FrameIntake() }
      );

      expect(retired.histSourceList.length).toBe(0);
      expect(retired.visualWaveformHist.length).toBe(0);
      expect(retired.waveformBlocks.length).toBe(0);
      expect(intake.getWaveformBlocks().length).toBe(1);
      expect(frozenSpectrum.storageStats().chunkCount).toBe(0);
      expect(retired.loudnessDisplayIndex.storageStats().levels).toEqual([]);
      expect(retired.waveformHistoryIndex.storageStats().rawRows.chunkCount).toBe(0);
      expect(intake.getLoudnessHistory().length).toBe(1);
      expect(intake.getVisualSpectrumHistByKey("spectrum").rowAt(0).dbList[0]).toBe(-20);
    }
  );

  it("freezes the atomic scalar bundle once per snapshot session", () => {
    let freezes = 0;
    const frozenBundle = {
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1100 }],
      audio: [{ correlation: 0.1 }, { correlation: 0.2 }],
      correlation: [0.1, 0.2],
      channelMetadata: [
        { frequencyLabel: "L/R", vectorscopePairLabel: "L/R" },
        { frequencyLabel: "C", vectorscopePairLabel: "L/C" },
      ],
      loudnessDisplayIndex: { source: "frozen-loudness-index" },
      waveformHistoryIndex: { source: "frozen-waveform-index" },
      frequencyMarkerIndex: { source: "frozen-markers" },
    };
    const intake = {
      getLoudnessHistory: () => [{ timestampMs: 1200 }],
      getAudioSnap: () => [{ correlation: 0.3 }],
      getCorrSnap: () => [0.3],
      getVisualWaveformHist: () => emptyHist,
      snapshotScalarHistory: () => {
        freezes += 1;
        return frozenBundle;
      },
      snapshotLoudnessDisplayIndex: () => {
        throw new Error("legacy scalar freeze should not run");
      },
    };
    const baseProps = { sampleSec: 0.1, intake, audio: { correlation: 0.3 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, selectedOffset: -1 },
    });

    rerender({ ...baseProps, selectedOffset: 0 });
    expect(freezes).toBe(1);
    expect(result.current.channelMetadata).toEqual({
      frequencyLabel: "C",
      vectorscopePairLabel: "L/C",
    });
    expect(result.current.loudnessDisplayIndex).toBe(frozenBundle.loudnessDisplayIndex);

    rerender({ ...baseProps, selectedOffset: 0.1 });
    expect(freezes).toBe(1);

    rerender({ ...baseProps, selectedOffset: -1 });
    rerender({ ...baseProps, selectedOffset: 0 });
    expect(freezes).toBe(2);
  });

  it("freezes history data while scrubbing and returns to live data afterward", () => {
    const samples = {
      loudness: [{ lufs: -20 }, { lufs: -18 }],
      corr: [0.1, 0.7],
      audio: [
        { peak: -6, correlation: 0.1 },
        { peak: -3, correlation: 0.7 },
      ],
    };
    const intake = createIntake(samples);
    const liveAudio = { peak: -1, correlation: 0.9 };
    const baseProps = { selectedOffset: -1, sampleSec: 1, intake, audio: liveAudio };

    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: baseProps,
    });

    expect(result.current.displayAudio).toBe(liveAudio);

    rerender({ ...baseProps, selectedOffset: 0 });
    expect(result.current.displayAudio).toEqual({ peak: -3, correlation: 0.7 });

    samples.audio.push({ peak: -99, correlation: -1 });
    rerender({ ...baseProps, selectedOffset: 1 });
    expect(result.current.displayAudio).toEqual({ peak: -6, correlation: 0.1 });

    rerender(baseProps);
    expect(result.current.displayAudio).toBe(liveAudio);
  });

  it("returns a sparse frequency marker index from the matching live or frozen source", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.1],
      audio: [{ correlation: 0.1 }],
    };
    const intake = createIntake(samples);
    const liveMarkers = { source: "live" };
    const frozenMarkers = { source: "frozen" };
    intake.getSparseFrequencyChannelMarkers = () => liveMarkers;
    intake.snapshotSparseFrequencyChannelMarkers = () => frozenMarkers;
    const baseProps = { sampleSec: 0.1, intake, audio: { correlation: 0.1 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, selectedOffset: -1 },
    });

    expect(result.current.frequencyMarkerIndex).toBe(liveMarkers);

    const rollingMarkers = { source: "rolling" };
    intake.displayHistory = { ...intake, getSparseFrequencyChannelMarkers: () => rollingMarkers };
    rerender({ ...baseProps, selectedOffset: -1 });
    expect(result.current.frequencyMarkerIndex).toBe(rollingMarkers);

    rerender({ ...baseProps, selectedOffset: 0 });
    expect(result.current.frequencyMarkerIndex).toBe(frozenMarkers);

    delete intake.displayHistory;
    rerender({ ...baseProps, selectedOffset: -1 });
    expect(result.current.frequencyMarkerIndex).toBe(liveMarkers);
  });

  it("returns the source-matched loudness index and keeps the frozen index stable", () => {
    const samples = {
      loudness: [{ m: -20, st: -21, timestampMs: 1000 }],
      corr: [0.1],
      audio: [{ correlation: 0.1 }],
    };
    const intake = createIntake(samples);
    const liveIndex = { source: "live", retainedEndSequence: 1 };
    const frozenIndex = { source: "frozen", retainedEndSequence: 1 };
    intake.getLoudnessDisplayIndex = () => liveIndex;
    intake.snapshotLoudnessDisplayIndex = () => frozenIndex;
    const baseProps = { sampleSec: 0.1, intake, audio: { correlation: 0.1 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, selectedOffset: -1 },
    });

    expect(result.current.loudnessDisplayIndex).toBe(liveIndex);

    rerender({ ...baseProps, selectedOffset: 0 });
    expect(result.current.loudnessDisplayIndex).toBe(frozenIndex);

    liveIndex.retainedEndSequence = 2;
    samples.loudness.push({ m: -10, st: -11, timestampMs: 1100 });
    rerender({ ...baseProps, selectedOffset: 0.1 });
    expect(result.current.loudnessDisplayIndex).toBe(frozenIndex);
    expect(result.current.loudnessDisplayIndex.retainedEndSequence).toBe(1);

    rerender({ ...baseProps, selectedOffset: -1 });
    expect(result.current.loudnessDisplayIndex).toBe(liveIndex);
    expect(result.current.loudnessDisplayIndex.retainedEndSequence).toBe(2);
  });

  it("returns the waveform index from the matching live or frozen history source", () => {
    const samples = {
      loudness: [{ waveformMin: [-0.2], waveformMax: [0.3], timestampMs: 1000 }],
      corr: [0.1],
      audio: [{ correlation: 0.1 }],
    };
    const intake = createIntake(samples);
    const liveIndex = { source: "live" };
    const frozenIndex = { source: "frozen" };
    intake.getWaveformHistoryIndex = () => liveIndex;
    intake.snapshotWaveformHistoryIndex = () => frozenIndex;
    const baseProps = { sampleSec: 0.1, intake, audio: { correlation: 0.1 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, selectedOffset: -1 },
    });

    expect(result.current.waveformHistoryIndex).toBe(liveIndex);
    rerender({ ...baseProps, selectedOffset: 0 });
    expect(result.current.waveformHistoryIndex).toBe(frozenIndex);
    rerender({ ...baseProps, selectedOffset: -1 });
    expect(result.current.waveformHistoryIndex).toBe(liveIndex);
  });

  it("returns channel metadata for the selected snapshot tick", () => {
    const intake = {
      getLoudnessHistory: () => [
        { m: -20, st: -18 },
        { m: -21, st: -19 },
      ],
      getCorrSnap: () => [0.1, 0.2],
      getAudioSnap: () => [{ correlation: 0.1 }, { correlation: 0.2 }],
      getChannelMetadataSnap: () => [
        { frequencyLabel: "L/R", vectorscopePairLabel: "L/R" },
        { frequencyLabel: "C", vectorscopePairLabel: "L/C" },
      ],
      getVisualWaveformHist: () => emptyHist,
    };

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    expect(result.current.channelMetadata).toEqual({
      frequencyLabel: "C",
      vectorscopePairLabel: "L/C",
    });
  });

  it("marks a per-key spectrum snapshot missing after that request stopped collecting", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1200 }],
      corr: [0.1, 0.2],
      audio: [{ correlation: 0.1 }, { correlation: 0.2 }],
    };
    const intake = createIntake(samples);
    intake.snapshotVisualSpectrumByKey = () => ({
      "spectrum:single:2:combined": [
        {
          timestampMs: 1040,
          bands: [{ fCenter: 100 }],
          dbList: [-30],
        },
        {
          timestampMs: 1080,
          bands: [{ fCenter: 100 }],
          dbList: [-24],
        },
      ],
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    expect(result.current.resolveSpectrumSnapshotForKey("spectrum:single:2:combined")).toEqual({
      missing: true,
      data: null,
      maxHold: null,
    });
  });

  it("reconstructs the spectrum Max Hold at the selected row", () => {
    const rows = [
      { timestampMs: 1000, bands: [{ fCenter: 100 }, { fCenter: 1000 }], dbList: [-30, -50] },
      { timestampMs: 1100, bands: [{ fCenter: 100 }, { fCenter: 1000 }], dbList: [-40, -20] },
      { timestampMs: 1200, bands: [{ fCenter: 100 }, { fCenter: 1000 }], dbList: [-35, -60] },
    ];
    const samples = {
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1100 }, { timestampMs: 1200 }],
      corr: [0.1, 0.2, 0.3],
      audio: [{ correlation: 0.1 }, { correlation: 0.2 }, { correlation: 0.3 }],
    };
    const intake = createIntake(samples);
    intake.snapshotVisualSpectrumByKey = () => ({
      "spectrum:single:2:combined": {
        length: rows.length,
        timestampAt: (index) => rows[index].timestampMs,
        rowAt: (index) => rows[index],
      },
    });

    // selectedOffset is seconds back from live, so one sample back selects the middle row.
    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0.1, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const withoutHold = result.current.resolveSpectrumSnapshotForKey("spectrum:single:2:combined");
    expect(withoutHold.maxHold).toBeNull();

    const withHold = result.current.resolveSpectrumSnapshotForKey("spectrum:single:2:combined", {
      withMaxHold: true,
    });
    expect(Array.from(withHold.maxHold.dbList)).toEqual([-30, -20]);
  });

  it("returns vectorscope snapshot signal presence from stored pairs", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    intake.snapshotVisualVectorscopeByKey = () => ({
      "vectorscope:pair:0:1": {
        length: 1,
        timestampAt: () => 1000,
        rowAt: () => ({
          timestampMs: 1000,
          pairs: new Float32Array([0.25, -0.25]),
          correlation: 0.5,
        }),
      },
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const snap = result.current.resolveVectorscopeSnapshotForKey("vectorscope:pair:0:1");
    expect(snap.missing).toBe(false);
    expect(snap.hasSignal).toBe(true);
    expect(snap.correlation).toBe(0.5);
    expect(snap.pairs).toBeInstanceOf(Float32Array);
    expect([...snap.pairs]).toEqual([0.25, -0.25]);
  });

  it("returns no vectorscope pairs when the selected request snapshot is missing", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    intake.snapshotVisualVectorscopeByKey = () => ({});

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    expect(result.current.resolveVectorscopeSnapshotForKey("vectorscope:pair:0:1")).toEqual({
      missing: true,
      path: "",
      pairs: null,
      correlation: -Infinity,
      maxHold: null,
    });
  });

  it("reconstructs Polar Level max hold after entering history in another mode", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    intake.snapshotVisualVectorscopeByKey = () => ({
      "vectorscope:pair:0:1": {
        length: 1,
        timestampAt: () => 1000,
        rowAt: () => ({ timestampMs: 1000, pairs: new Float32Array([1, 1]), correlation: 0.5 }),
      },
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    // Entering history in Lissajous/Polar Sample resolves the frozen pairs without building a hold.
    const withoutHold = result.current.resolveVectorscopeSnapshotForKey("vectorscope:pair:0:1");
    expect(withoutHold.maxHold).toBeNull();

    // Switching the already-frozen history view to Polar Level + Max hold reconstructs it lazily.
    const withHold = result.current.resolveVectorscopeSnapshotForKey("vectorscope:pair:0:1", {
      withMaxHold: true,
    });
    expect(withHold.maxHold).toBeInstanceOf(Float64Array);
    expect(withHold.maxHold).toHaveLength(64);
    // Full-scale mono reaches the arc-scale extent (sqrt(2)); reconstruction reflects the row.
    expect(Math.max(...withHold.maxHold)).toBeCloseTo(Math.SQRT2, 5);
  });

  it("resolves a per-key Stereo Map row and derives the selected Mode", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    const key = "stereoMap:pair:0:1:sp50:sm12";
    intake.snapshotVisualStereoMapByKey = () => ({
      [key]: {
        length: 1,
        timestampAt: () => 1000,
        rowAt: () => ({
          timestampMs: 1000,
          bandCentersHz: [100],
          pl: [1],
          pr: [0.25],
          c: [0],
        }),
        holdAtOrBeforeTimestamp: () => ({
          values: { position: { minimum: [0.1], maximum: [0.9] } },
        }),
      },
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const range = { lowerBound: -1, upperBound: 1 };
    const snap = result.current.resolveStereoMapSnapshotForKey(key, "position", range, {
      withHold: true,
    });
    expect(snap.missing).toBe(false);
    expect(snap.mode).toBe("position");
    expect(snap.bandCentersHz).toEqual([100]);
    // Position = (pl - pr) / (pl + pr) = (1 - 0.25) / 1.25 = 0.6
    expect(snap.derived.values[0]).toBeCloseTo(0.6);
    expect(snap.hold).toEqual({ minimum: [0.1], maximum: [0.9] });
  });

  it("does not reconstruct Stereo Map Hold when the panel is not showing it", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    const key = "stereoMap:pair:0:1:sp50:sm12";
    let holdCalls = 0;
    intake.snapshotVisualStereoMapByKey = () => ({
      [key]: {
        length: 1,
        timestampAt: () => 1000,
        rowAt: () => ({ timestampMs: 1000, bandCentersHz: [100], pl: [1], pr: [0.25], c: [0] }),
        holdAtOrBeforeTimestamp: () => {
          holdCalls += 1;
          return { values: { position: { minimum: [0.1], maximum: [0.9] } } };
        },
      },
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const range = { lowerBound: -1, upperBound: 1 };
    const snap = result.current.resolveStereoMapSnapshotForKey(key, "position", range);

    // Rebuilding Hold walks retained rows; the curve itself does not. With Hold hidden that walk
    // is pure waste, and it happens on every scrub tick.
    expect(holdCalls).toBe(0);
    expect(snap.hold).toBeNull();
    expect(snap.derived.values[0]).toBeCloseTo(0.6);
  });

  it("reconstructs Stereo Map Hold once per timestamp, not once per Mode", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    const key = "stereoMap:pair:0:1:sp50:sm12";
    let holdCalls = 0;
    intake.snapshotVisualStereoMapByKey = () => ({
      [key]: {
        length: 1,
        timestampAt: () => 1000,
        rowAt: () => ({ timestampMs: 1000, bandCentersHz: [100], pl: [1], pr: [0.25], c: [0] }),
        holdAtOrBeforeTimestamp: () => {
          holdCalls += 1;
          return {
            values: {
              position: { minimum: [0.1], maximum: [0.9] },
              correlation: { minimum: [-0.3], maximum: [0.2] },
            },
          };
        },
      },
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const range = { lowerBound: -1, upperBound: 1 };
    const options = { withHold: true };
    const position = result.current.resolveStereoMapSnapshotForKey(key, "position", range, options);
    const correlation = result.current.resolveStereoMapSnapshotForKey(
      key,
      "correlation",
      range,
      options
    );
    // Same key, same timestamp, different Y zoom: still the same Hold summary underneath.
    const zoomed = result.current.resolveStereoMapSnapshotForKey(
      key,
      "position",
      { lowerBound: -0.5, upperBound: 0.5 },
      options
    );

    // A Hold summary covers every Mode at once, so Mode and range must not key its cache.
    expect(holdCalls).toBe(1);
    expect(position.hold).toEqual({ minimum: [0.1], maximum: [0.9] });
    expect(correlation.hold).toEqual({ minimum: [-0.3], maximum: [0.2] });
    expect(zoomed.hold).toEqual({ minimum: [0.1], maximum: [0.9] });
  });

  it("reconstructs a different Mode from the same retained Stereo Map row without re-selecting it", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    const key = "stereoMap:pair:0:1:sp50:sm12";
    let rowAtCalls = 0;
    intake.snapshotVisualStereoMapByKey = () => ({
      [key]: {
        length: 1,
        timestampAt: () => 1000,
        rowAt: () => {
          rowAtCalls += 1;
          return { timestampMs: 1000, bandCentersHz: [100], pl: [1], pr: [0.25], c: [0] };
        },
      },
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const positionRange = { lowerBound: -1, upperBound: 1 };
    const correlationRange = { lowerBound: -1, upperBound: 1 };
    const positionSnap = result.current.resolveStereoMapSnapshotForKey(
      key,
      "position",
      positionRange
    );
    const correlationSnap = result.current.resolveStereoMapSnapshotForKey(
      key,
      "correlation",
      correlationRange
    );

    expect(positionSnap.bandCentersHz).toEqual(correlationSnap.bandCentersHz);
    expect(positionSnap.derived.values[0]).not.toBeCloseTo(correlationSnap.derived.values[0]);
    // Mode switching selects another derivation of the same retained row (same key, same
    // timestamp), never a different index/row.
    expect(rowAtCalls).toBe(2);
  });

  it("marks a per-key Stereo Map snapshot missing after that request stopped collecting", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1200 }],
      corr: [0.1, 0.2],
      audio: [{ correlation: 0.1 }, { correlation: 0.2 }],
    };
    const intake = createIntake(samples);
    intake.snapshotVisualStereoMapByKey = () => ({
      "stereoMap:pair:2:3:sp50:sm12": [
        { timestampMs: 1040, bandCentersHz: [100], pl: [1], pr: [1], c: [0] },
        { timestampMs: 1080, bandCentersHz: [100], pl: [1], pr: [1], c: [0] },
      ],
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    expect(
      result.current.resolveStereoMapSnapshotForKey("stereoMap:pair:2:3:sp50:sm12", "position", {
        lowerBound: -1,
        upperBound: 1,
      })
    ).toEqual({ missing: true, mode: "position", bandCentersHz: null, derived: null, hold: null });
  });

  it("resolves an interior Analysis Key gap to Missing rather than the nearest unrelated row", () => {
    const samples = {
      loudness: [{ timestampMs: 1500 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    };
    const intake = createIntake(samples);
    const key = "stereoMap:pair:0:1:sp50:sm12";
    // Retained rows at 1000 and 2000 with an inactive gap between them (the key stopped and later
    // reactivated); the selected snapshot time (1500, via loudness history above) sits in that gap.
    intake.snapshotVisualStereoMapByKey = () => ({
      [key]: [
        { timestampMs: 1000, bandCentersHz: [100], pl: [1], pr: [1], c: [0] },
        { timestampMs: 2000, bandCentersHz: [100], pl: [1], pr: [1], c: [0] },
      ],
    });

    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    expect(
      result.current.resolveStereoMapSnapshotForKey(key, "position", {
        lowerBound: -1,
        upperBound: 1,
      })
    ).toEqual({ missing: true, mode: "position", bandCentersHz: null, derived: null, hold: null });
  });

  it("memoizes main snapshot resolution across live audio rerenders", () => {
    const loudness = countingTimestampRows([1000, 1100]);
    const intake = createIntake({
      loudness: loudness.rows,
      corr: [0.1, 0.2],
      audio: [{ correlation: 0.1 }, { correlation: 0.2 }],
    });
    const baseProps = { selectedOffset: 0, sampleSec: 0.1, intake };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, audio: { correlation: 0.8 } },
    });
    const readsAfterResolve = loudness.reads();
    const spectrumResolver = result.current.resolveSpectrumSnapshotForKey;
    const vectorscopeResolver = result.current.resolveVectorscopeSnapshotForKey;

    rerender({ ...baseProps, audio: { correlation: -0.8 } });

    expect(loudness.reads()).toBe(readsAfterResolve);
    expect(result.current.resolveSpectrumSnapshotForKey).toBe(spectrumResolver);
    expect(result.current.resolveVectorscopeSnapshotForKey).toBe(vectorscopeResolver);

    rerender({ ...baseProps, selectedOffset: 0.1, audio: { correlation: 0.4 } });
    expect(loudness.reads()).toBeGreaterThan(readsAfterResolve);
  });

  it("memoizes Spectrum results per key and target without refreezing while scrubbing", () => {
    const spectrum = countingVisualView([
      {
        timestampMs: 1000,
        bands: [{ fCenter: 100 }, { fCenter: 1000 }],
        dbList: [-30, -20],
      },
      {
        timestampMs: 1100,
        bands: [{ fCenter: 100 }, { fCenter: 1000 }],
        dbList: [-24, -18],
      },
    ]);
    let freezes = 0;
    const intake = createIntake({
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1100 }],
      corr: [0.1, 0.2],
      audio: [{ correlation: 0.1 }, { correlation: 0.2 }],
    });
    intake.snapshotVisualSpectrumByKey = () => {
      freezes += 1;
      return { spectrum: spectrum.view };
    };
    const baseProps = { selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0.8 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: baseProps,
    });

    const first = result.current.resolveSpectrumSnapshotForKey("spectrum");
    const readsAfterFirst = spectrum.timestampReads();
    const rowReadsAfterFirst = spectrum.rowReads();
    const second = result.current.resolveSpectrumSnapshotForKey("spectrum");

    expect(second).toBe(first);
    expect(spectrum.timestampReads()).toBe(readsAfterFirst);
    expect(spectrum.rowReads()).toBe(rowReadsAfterFirst);

    rerender({ ...baseProps, selectedOffset: 0.1 });
    const atEarlierTarget = result.current.resolveSpectrumSnapshotForKey("spectrum");
    expect(atEarlierTarget).not.toBe(first);
    expect(spectrum.timestampReads()).toBeGreaterThan(readsAfterFirst);
    expect(freezes).toBe(1);
  });

  it("freezes visual slabs once per snapshot session and resolves their typed row views", () => {
    const bands = [{ fCenter: 100 }, { fCenter: 1000 }];
    const spectrumSlab = new SpectrumHistorySlab(4, bands);
    const vectorscopeSlab = new VectorscopeHistorySlab(4, 2);
    for (const [index, timestampMs] of [1000, 1100].entries()) {
      spectrumSlab.push({
        bands,
        dbList: [-30 + index, -20 + index],
        timestampMs,
      });
      vectorscopeSlab.push({
        pairs: [0.25 + index, -0.25 - index],
        correlation: 0.5,
        timestampMs,
      });
    }

    let spectrumFreezes = 0;
    let vectorscopeFreezes = 0;
    /** @type {import("../lib/SpectrumHistorySlab.js").FrozenSpectrumHistory} */
    let frozenSpectrum;
    /** @type {import("../lib/VectorscopeHistorySlab.js").FrozenVectorscopeHistory} */
    let frozenVectorscope;
    const intake = createIntake({
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1100 }],
      corr: [0.5, 0.5],
      audio: [{ correlation: 0.5 }, { correlation: 0.5 }],
    });
    intake.snapshotVisualSpectrumByKey = () => {
      spectrumFreezes += 1;
      frozenSpectrum = spectrumSlab.freeze();
      return { spectrum: frozenSpectrum };
    };
    intake.snapshotVisualVectorscopeByKey = () => {
      vectorscopeFreezes += 1;
      frozenVectorscope = vectorscopeSlab.freeze();
      return { vectorscope: frozenVectorscope };
    };
    const baseProps = { sampleSec: 0.1, intake, audio: { correlation: 0.8 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, selectedOffset: -1 },
    });

    rerender({ ...baseProps, selectedOffset: 0 });
    const spectrum = result.current.resolveSpectrumSnapshotForKey("spectrum");
    const vectorscope = result.current.resolveVectorscopeSnapshotForKey("vectorscope");

    expect(spectrumFreezes).toBe(1);
    expect(vectorscopeFreezes).toBe(1);
    expect(result.current.snapshotSpectrumByKey.spectrum).toBe(frozenSpectrum);
    expect(frozenSpectrum.length).toBe(2);
    expect(frozenSpectrum.timestampAt(1)).toBe(1100);
    expect(frozenSpectrum.rowAt(1).dbList).toBeInstanceOf(Float32Array);
    expect(frozenVectorscope.length).toBe(2);
    expect(frozenVectorscope.timestampAt(1)).toBe(1100);
    expect(frozenVectorscope.rowAt(1).pairs).toBeInstanceOf(Float32Array);
    expect(spectrum.data.dbList).toBeInstanceOf(Float32Array);
    expect(Array.from(spectrum.data.dbList)).toEqual(Array.from(frozenSpectrum.rowAt(1).dbList));
    expect(vectorscope.pairs).toBeInstanceOf(Float32Array);
    expect(Array.from(vectorscope.pairs)).toEqual(Array.from(frozenVectorscope.rowAt(1).pairs));
    expect(vectorscope).not.toHaveProperty("sideToMidDb");
    expect(vectorscope).not.toHaveProperty("midEnergy");
    expect(vectorscope).not.toHaveProperty("sideEnergy");

    spectrumSlab.push({ bands, dbList: [-10, -5], timestampMs: 1200 });
    vectorscopeSlab.push({
      pairs: [0.75, -0.75],
      correlation: 0.25,
      timestampMs: 1200,
    });
    rerender({ ...baseProps, selectedOffset: 0.1 });
    result.current.resolveSpectrumSnapshotForKey("spectrum");
    result.current.resolveVectorscopeSnapshotForKey("vectorscope");
    expect(spectrumFreezes).toBe(1);
    expect(vectorscopeFreezes).toBe(1);
    expect(frozenSpectrum.length).toBe(2);
    expect(frozenSpectrum.timestampAt(1)).toBe(1100);
    expect(frozenSpectrum.timestampAt(2)).toBeNaN();
    expect(frozenVectorscope.length).toBe(2);
    expect(frozenVectorscope.timestampAt(1)).toBe(1100);
    expect(frozenVectorscope.timestampAt(2)).toBeNaN();
  });

  it("separates Vectorscope result caches by max-hold mode", () => {
    const vectorscope = countingVisualView([
      {
        timestampMs: 1000,
        pairs: new Float32Array([0.25, 0.25]),
        correlation: 0.5,
      },
    ]);
    const intake = createIntake({
      loudness: [{ timestampMs: 1000 }],
      corr: [0.5],
      audio: [{ correlation: 0.5 }],
    });
    intake.snapshotVisualVectorscopeByKey = () => ({ vectorscope: vectorscope.view });
    const { result } = renderHook(() =>
      useSnapshot({ selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0 } })
    );

    const withoutHold = result.current.resolveVectorscopeSnapshotForKey("vectorscope");
    const readsWithoutHold = vectorscope.timestampReads();
    expect(result.current.resolveVectorscopeSnapshotForKey("vectorscope")).toBe(withoutHold);
    expect(vectorscope.timestampReads()).toBe(readsWithoutHold);

    const withHold = result.current.resolveVectorscopeSnapshotForKey("vectorscope", {
      withMaxHold: true,
    });
    const readsWithHold = vectorscope.timestampReads();
    expect(withHold).not.toBe(withoutHold);
    expect(withHold.maxHold).toBeInstanceOf(Float64Array);
    expect(
      result.current.resolveVectorscopeSnapshotForKey("vectorscope", { withMaxHold: true })
    ).toBe(withHold);
    expect(vectorscope.timestampReads()).toBe(readsWithHold);
  });

  it("starts fresh keyed caches for a new snapshot session and caches missing results", () => {
    const spectrum = countingVisualView([
      {
        timestampMs: 1000,
        bands: [{ fCenter: 100 }],
        dbList: [-30],
      },
    ]);
    const intake = createIntake({
      loudness: [{ timestampMs: 1000 }],
      corr: [0.1],
      audio: [{ correlation: 0.1 }],
    });
    intake.snapshotVisualSpectrumByKey = () => ({ spectrum: spectrum.view });
    const baseProps = { selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0.8 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: baseProps,
    });

    const first = result.current.resolveSpectrumSnapshotForKey("spectrum");
    const readsAfterFirstSession = spectrum.timestampReads();
    const missing = result.current.resolveSpectrumSnapshotForKey("missing");
    expect(result.current.resolveSpectrumSnapshotForKey("missing")).toBe(missing);

    rerender({ ...baseProps, selectedOffset: -1 });
    rerender(baseProps);
    const nextSession = result.current.resolveSpectrumSnapshotForKey("spectrum");

    expect(nextSession).not.toBe(first);
    expect(spectrum.timestampReads()).toBeGreaterThan(readsAfterFirstSession);
  });

  it("retains keyed results only for the current snapshot target", () => {
    const rows = Array.from({ length: 32 }, (_, index) => ({
      timestampMs: 1000 + index * 100,
    }));
    const spectrum = countingVisualView(
      rows.map(({ timestampMs }, index) => ({
        timestampMs,
        bands: [{ fCenter: 100 }],
        dbList: [-30 + index],
      }))
    );
    const vectorscope = countingVisualView(
      rows.map(({ timestampMs }, index) => ({
        timestampMs,
        pairs: new Float32Array([index / 32, index / 32]),
        correlation: 0.5,
      }))
    );
    const intake = createIntake({
      loudness: rows,
      corr: rows.map(() => 0.5),
      audio: rows.map(() => ({ correlation: 0.5 })),
    });
    intake.snapshotVisualSpectrumByKey = () => ({ spectrum: spectrum.view });
    intake.snapshotVisualVectorscopeByKey = () => ({ vectorscope: vectorscope.view });
    const baseProps = { selectedOffset: 0, sampleSec: 0.1, intake, audio: { correlation: 0.8 } };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: baseProps,
    });

    const firstSpectrum = result.current.resolveSpectrumSnapshotForKey("spectrum");
    const firstVectorscope = result.current.resolveVectorscopeSnapshotForKey("vectorscope");
    const readsAtFirstTarget = {
      spectrum: spectrum.timestampReads(),
      vectorscope: vectorscope.timestampReads(),
    };
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum")).toBe(firstSpectrum);
    expect(result.current.resolveVectorscopeSnapshotForKey("vectorscope")).toBe(firstVectorscope);
    expect(spectrum.timestampReads()).toBe(readsAtFirstTarget.spectrum);
    expect(vectorscope.timestampReads()).toBe(readsAtFirstTarget.vectorscope);

    for (let index = 1; index <= 24; index += 1) {
      rerender({ ...baseProps, selectedOffset: index * 0.1 });
      result.current.resolveSpectrumSnapshotForKey("spectrum");
      result.current.resolveVectorscopeSnapshotForKey("vectorscope");
    }
    const readsBeforeReturning = {
      spectrum: spectrum.timestampReads(),
      vectorscope: vectorscope.timestampReads(),
    };

    rerender(baseProps);
    const returnedSpectrum = result.current.resolveSpectrumSnapshotForKey("spectrum");
    const returnedVectorscope = result.current.resolveVectorscopeSnapshotForKey("vectorscope");

    expect(returnedSpectrum).not.toBe(firstSpectrum);
    expect(returnedVectorscope).not.toBe(firstVectorscope);
    expect(spectrum.timestampReads()).toBeGreaterThan(readsBeforeReturning.spectrum);
    expect(vectorscope.timestampReads()).toBeGreaterThan(readsBeforeReturning.vectorscope);

    const readsAfterReturning = {
      spectrum: spectrum.timestampReads(),
      vectorscope: vectorscope.timestampReads(),
    };
    expect(result.current.resolveSpectrumSnapshotForKey("spectrum")).toBe(returnedSpectrum);
    expect(result.current.resolveVectorscopeSnapshotForKey("vectorscope")).toBe(
      returnedVectorscope
    );
    expect(spectrum.timestampReads()).toBe(readsAfterReturning.spectrum);
    expect(vectorscope.timestampReads()).toBe(readsAfterReturning.vectorscope);
  });

  it("falls back to the live snap frozen with the session when no audio row is retained", () => {
    const samples = {
      loudness: [{ timestampMs: 1000 }, { timestampMs: 1100 }],
      corr: [],
      audio: [],
    };
    const intake = createIntake(samples);
    const audioAtFreeze = { peak: -1, correlation: 0.9 };
    const baseProps = { selectedOffset: 0, sampleSec: 0.1, intake };

    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, audio: audioAtFreeze },
    });

    expect(result.current.displayAudio).toBe(audioAtFreeze);

    // Scrubbing on: the fallback stays the snap captured when the session was frozen, so a live
    // audio frame arriving mid-scrub does not move the displayed point.
    rerender({ ...baseProps, selectedOffset: 0.1, audio: { peak: -30, correlation: -0.5 } });
    expect(result.current.displayAudio).toBe(audioAtFreeze);
  });

  it("updates displayAudio on every live-mode audio rerender", () => {
    const intake = createIntake({ loudness: [], corr: [], audio: [] });
    const firstAudio = { correlation: 0.2 };
    const nextAudio = { correlation: 0.9 };
    const baseProps = { selectedOffset: -1, sampleSec: 0.1, intake };
    const { result, rerender } = renderHook((props) => useSnapshot(props), {
      initialProps: { ...baseProps, audio: firstAudio },
    });

    rerender({ ...baseProps, audio: nextAudio });

    expect(result.current.displayAudio).toBe(nextAudio);
  });
});

it("scrubs the frozen waveform tail without snapping the cursor to the last loudness row", () => {
  const intake = new FrameIntake({ live: true });
  const push = (timestampMs, scalar) =>
    intake.pushFrame(
      {
        timestampMs,
        peakDb: [-6],
        ...(scalar ? { loudnessHistTick: historyTick({ timestampMs, lufsMomentary: -20 }) } : {}),
        visualHistTick: {
          timestampMs,
          waveformMin: [],
          waveformMax: [],
          dominantFrequencyHz: [],
          spectralCentroidHz: [],
          tonality: [],
          correlation: 0,
          sideToMidDb: 0,
          vectorscopeByKey: {},
          stereoMapByKey: {},
          spectrumByKey: {
            key: { bandCentersHz: [100, 200], smoothDb: [scalar ? -30 : -6, -42], smoothDbB: [] },
          },
        },
        waveformBlocks: [
          { startMs: timestampMs - 20, blockMs: 10, channels: 1, pairs: [-0.5, 0.5, -1, 1] },
        ],
      },
      10,
      48000,
      false,
      25
    );
  push(1000, true);
  push(1060, false);
  const props = {
    selectedOffset: 0,
    sampleSec: 0.1,
    intake,
    audio: {},
    requestedTimestampMs: 1020,
  };
  const { result, rerender } = renderHook(useSnapshot, { initialProps: props });
  const frozen = result.current.waveformBlocks;
  expect(result.current.targetTimestampMs).toBe(1020);
  expect(result.current.scalarTimestampMs).toBe(1000);
  expect(result.current.visualTimestampMs).toBe(1020);
  expect(result.current.resolveSpectrumSnapshotForKey("key").data.dbList[0]).toBe(-30);
  push(1100, true);
  rerender({ ...props, requestedTimestampMs: 1050 });
  expect(result.current.waveformBlocks).toBe(frozen);
  expect(frozen.latestMs).toBe(1060);
  expect(result.current.targetTimestampMs).toBe(1050);
  expect(result.current.scalarTimestampMs).toBe(1000);
  expect(result.current.visualTimestampMs).toBe(1050);
  expect(result.current.resolveSpectrumSnapshotForKey("key").data.dbList[0]).toBe(-6);
  expect(result.current.resolveSpectrumSnapshotForKey("key").maxHold).toBeNull();
  expect(
    result.current.resolveSpectrumSnapshotForKey("key", { withMaxHold: true }).maxHold.dbList[0]
  ).toBe(-30);
  rerender({ ...props, selectedOffset: -1 });
  expect(result.current.targetTimestampMs).toBeNull();
  expect(result.current.waveformBlocks.latestMs).toBe(1100);
});

it("preserves missing keys even one tick away and excludes late Live packets", () => {
  const intake = new FrameIntake({ live: true });
  const push = (timestampMs, db) => {
    intake.pushHistRow({ timestampMs, integrated: db }, 8);
    intake.pushVisualHistRow(
      {
        timestampMs,
        spectrumByKey: db == null ? {} : { key: { bandCentersHz: [100], smoothDb: [db] } },
      },
      8,
      48000
    );
  };
  push(1000, -30);
  push(1040, null);
  push(1080, -20);
  push(1080, -12);
  push(20, 0);
  const props = {
    intake,
    audio: {},
    selectedOffset: 0,
    sampleSec: 0.1,
    requestedTimestampMs: 1040,
  };
  const { result, rerender } = renderHook(useSnapshot, { initialProps: props });
  expect(result.current.resolveSpectrumSnapshotForKey("key").missing).toBe(true);
  expect(result.current.histSourceList.length).toBe(4);
  rerender({ ...props, requestedTimestampMs: 1080 });
  expect(result.current.displayAudio.integrated).toBe(-12);
  expect(result.current.resolveSpectrumSnapshotForKey("key").data.dbList[0]).toBe(-12);
  intake.beginCaptureSession();
  push(20, -4);
  rerender({ ...props, selectedOffset: -1 });
  expect(result.current.histSourceList.timestampAt(4)).toBeGreaterThan(1080);
});

it("includes between-tick peaks only after their meter timestamp, even after a rewind", () => {
  const intake = new FrameIntake({ live: true });
  const push = (timestampMs, peak, tick = false) =>
    intake.pushFrame(
      {
        timestampMs,
        peakDb: [peak],
        rmsDb: [peak - 3],
        lufsMomentary: peak - 6,
        ...(tick ? { loudnessHistTick: historyTick({ timestampMs, rmsDb: [peak - 3] }) } : {}),
      },
      10
    );
  push(20, -20);
  push(100, -30, true);
  push(140, -2);
  push(200, -25, true);
  const { result, rerender } = renderHook(
    (requestedTimestampMs) =>
      useSnapshot({ intake, audio: {}, selectedOffset: 0, sampleSec: 0.1, requestedTimestampMs }),
    { initialProps: 200 }
  );
  expect(result.current.snapshotPlaybackMax("peak")).toEqual([-2]);
  push(220, -1);
  rerender(139);
  expect(result.current.snapshotPlaybackMax("peak")).toEqual([-20]);
  rerender(140);
  expect(result.current.displayAudio.peakDb).toEqual([-2]);
  expect(result.current.snapshotPlaybackMax("rms")).toEqual([-5]);
  expect(result.current.snapshotPlaybackMax("momentary")).toBe(-8);
});

it("reconstructs File Playback Max from the selected prefix on backward seeks", () => {
  const intake = new FrameIntake();
  for (const [timestampMs, peak] of [
    [100, 0.125],
    [200, 1],
  ])
    intake.pushHistRow(historyTick({ timestampMs, waveformMin: [-peak], waveformMax: [peak] }), 5);
  const { result, rerender } = renderHook(
    (selectedOffset) =>
      useSnapshot({ intake, audio: {}, selectedOffset, sampleSec: 0.1, isFile: true }),
    { initialProps: 0 }
  );
  expect(result.current.snapshotPlaybackMax("peak")).toEqual([0]);
  rerender(0.1);
  expect(result.current.snapshotPlaybackMax("peak")[0]).toBeCloseTo(-18.06, 2);
});

it("resolves meter coverage before any scalar tick and releases retired playback storage", () => {
  const intake = new FrameIntake({ live: true });
  intake.pushFrame({ timestampMs: 20, peakDb: [-12] }, 5);
  intake.pushFrame({ timestampMs: 40, peakDb: [-22] }, 5);
  const freeze = vi.spyOn(intake, "snapshotPlaybackHistory");
  const { result, rerender } = renderHook(
    (selectedOffset) =>
      useSnapshot({ selectedOffset, sampleSec: 0.1, requestedTimestampMs: 42, intake, audio: {} }),
    { initialProps: 0 }
  );
  expect(result.current.displayAudio.peakDb).toEqual([-22]);
  expect(result.current.snapshotPlaybackMax("peak")).toEqual([-12]);
  const retained = freeze.mock.results[0].value;
  expect(retained.length).toBe(2);
  rerender(-1);
  expect(retained.length).toBe(0);
});

it.each([
  [1040, -12],
  [1050, -Infinity],
])(
  "uses captured coverage for delayed loudness checkpoints with the next block at %i",
  (startMs, expected) => {
    const intake = new FrameIntake({ live: true });
    for (const [timestampMs, truePeakMaxDbtp] of [
      [1000, -12],
      [1120, -1],
    ])
      intake.pushHistRow({ timestampMs, truePeakMaxDbtp }, 8);
    const blocks = (startMs, count) =>
      intake.pushWaveformBlocks(
        { startMs, blockMs: 10, channels: 1, pairs: Array(count).fill([-0.5, 0.5]).flat() },
        20
      );
    blocks(1000, 4);
    blocks(startMs, 8);
    const { result, rerender } = renderHook(
      (requestedTimestampMs) =>
        useSnapshot({
          selectedOffset: 0.01,
          requestedTimestampMs,
          sampleSec: 0.1,
          intake,
          audio: {},
        }),
      { initialProps: 1110 }
    );
    expect(result.current.displayAudio.tpMax).toBe(expected);
    for (let ms = 1000; ms <= 1120; ms++) {
      rerender(ms);
      expect(result.current.displayAudio.tpMax).toBe(
        ms === 1120 ? -1 : ms <= 1040 ? -12 : expected
      );
    }
  }
);

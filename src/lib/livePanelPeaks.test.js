import { createFileViewInstruments } from "../runtime/fileViewInstruments.js";
import { expect, it } from "vitest";
import { FrameIntake } from "./FrameIntake.js";
import { normalizePanelControls } from "./panelControls.js";
import { deriveAnalysisRequests, livePanelSubscriptions } from "../analysis/analysisRequests.js";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";

it("subscribes inactive tabs by effective request without opening duplicate analyses", () => {
  const base = DEFAULT_WORKSPACE_STATE;
  const ids = ["spectrum", "levelMeter", "vectorscope", "stereo-map", "second"];
  /** @type {import("../workspace/types.js").WorkspaceState} */
  const state = {
    ...base,
    tree: { type: "leaf", tabs: ids, activeTab: "spectrum" },
    panelOrder: ids,
    panelsById: { ...base.panelsById, second: { id: "second", moduleId: "stereo-map" } },
    panelControlsById: {
      ...base.panelControlsById,
      spectrum: normalizePanelControls({ spectrumPeakMarkers: true, spectrumMaxHold: "off" }),
      "stereo-map": normalizePanelControls({ stereoMapMaxHold: "hold" }),
      second: normalizePanelControls({ stereoMapMaxHold: "decay" }),
    },
  };
  const requests = deriveAnalysisRequests(state);
  const { peaks, levels } = livePanelSubscriptions(state, requests);
  expect(requests.stereoMapRequests).toHaveLength(1);
  expect(peaks.map((p) => p.panelId).sort()).toEqual([
    "second",
    "spectrum",
    "stereo-map",
    "vectorscope",
  ]);
  expect(levels.map((p) => p.panelId)).toEqual(["levelMeter"]);
});

it("keeps Level Decay through unmount and frozen views, follows engine Hold and retires on close", () => {
  const intake = new FrameIntake({ live: true });
  const peakRuntime = intake.peakRuntime;
  const a = { panelId: "a", release: "medium", hold: "decay" };
  const b = { ...a, panelId: "b", hold: "hold" };
  peakRuntime.reconcile([a, b], 0);
  const first = peakRuntime.attach("a");
  first.detach();
  const push = (timestampMs, value, max) =>
    intake.pushFrame({ timestampMs, peakDb: [value], samplePeakMaxByChannel: [max] }, 20);
  push(0, -3, -1);
  push(20, -32, -1);
  peakRuntime.reconcile([b, a], 0);
  const again = peakRuntime.attach("a");
  expect(again.panel).toBe(first.panel);
  expect(again.panel.envelope.sample(performance.now())[0].held).toBe(-3);
  const second = peakRuntime.attach("b");
  expect(second.panel.envelope.sample(performance.now())[0].line).toBe(-1);
  push(40, -22, -22);
  expect(second.panel.envelope.sample(performance.now())[0].line).toBe(-22);
  again.detach();
  peakRuntime.reconcile([b], 0);
  peakRuntime.reconcile([a, b], 0);
  expect(peakRuntime.attach("a").panel.envelope.sample(0)).toEqual([]);
  intake.reset();
  expect(second.panel.envelope.sample(0)).toEqual([]);
});

it("keeps Stereo Map extremes independent across reorder, clear, mode and key changes", () => {
  const peaks = new FrameIntake({ live: true }).livePanelPeaks;
  const a = { panelId: "a", key: "pair", kind: "stereo", mode: "correlation", choice: "hold" };
  const b = { ...a, panelId: "b" };
  peaks.reconcile([a, b]);
  const push = (time, c) =>
    peaks.ingest(
      { stereoMapResultsByKey: { pair: { bandCentersHz: [1000], pl: [1], pr: [1], c: [c] } } },
      time
    );
  push(0, 1);
  peaks.reconcile([b, a]);
  peaks.clear("a", "pair");
  push(40, 0.25);
  const maximum = (id) => peaks.read(id, "pair").peaks.values.maximum[0];
  expect(maximum("a")).toBe(0.25);
  expect(maximum("b")).toBe(1);
  peaks.reconcile([
    { ...a, mode: "position" },
    { ...b, choice: "decay" },
  ]);
  expect(peaks.read("a", "pair").peaks).toBeNull();
  expect(peaks.read("b", "pair").peaks).toBeNull();
  push(100, 1);
  push(2200, 0);
  expect(maximum("b")).toBeLessThan(1);
  peaks.reconcile([{ ...b, key: "other" }]);
  expect(peaks.read("b", "pair")).toBeNull();
  expect(peaks.read("b", "other").peaks).toBeNull();
});

it("updates Polar Level on every history tick without a mounted canvas", () => {
  const intake = new FrameIntake({ live: true });
  const peaks = intake.livePanelPeaks;
  const a = { panelId: "a", kind: "polar", key: "xy", choice: "hold" };
  const b = { ...a, panelId: "b" };
  const d = { ...a, panelId: "d", choice: "decay" };
  peaks.reconcile([a, b, d]);
  const push = (timestampMs, value) =>
    intake.pushVisualHistRow(
      { timestampMs, vectorscopeByKey: { xy: { pairs: [value, value], correlation: 1 } } },
      3,
      48000
    );
  push(0, 0.75);
  const max = (id) => Math.max(...peaks.read(id, "xy").held);
  const held = max("a");
  expect(held).toBeGreaterThan(0);
  push(2500, 0);
  peaks.clear("a", "xy");
  expect(peaks.read("a", "xy").held).toBeNull();
  push(3000, 0);
  expect(max("b")).toBe(held);
  expect(max("a")).toBeLessThan(held);
  expect(max("d")).toBeLessThan(held);
  intake.reset();
  expect(peaks.read("b", "xy").held).toBeNull();
});

it("tracks markers without painting and forgets peaks outside a new viewport", () => {
  const peaks = new FrameIntake({ live: true }).livePanelPeaks;
  const a = { panelId: "a", kind: "markers", key: "f", min: 20, max: 20000, tilt: 0 };
  peaks.reconcile([a]);
  const push = (db) =>
    peaks.ingest(
      {
        spectrumResultsByKey: {
          f: { bandCentersHz: [100, 200, 400, 800, 1600], smoothDb: [-60, -60, db, -60, -60] },
        },
      },
      10
    );
  push(-10);
  push(-60);
  expect(peaks.read("a", "f").tracker.peaks[0].freq).toBeCloseTo(400);
  peaks.reconcile([{ ...a, min: 500 }]);
  push(-10);
  expect(peaks.read("a", "f").tracker.peaks).toEqual([]);
});

it.each(["peak", "rms", "momentary", "shortTerm"])(
  "tracks hidden %s Playback Max across silence and resets",
  (mode) => {
    const intake = new FrameIntake({ live: true });
    const peaks = intake.livePanelPeaks;
    const value = () => peaks.playbackMax(mode);
    const push = (timestampMs, level) =>
      intake.pushFrame(
        {
          timestampMs,
          peakDb: [level],
          rmsDb: [level - 1],
          lufsMomentary: level - 2,
          lufsShortTerm: level - 3,
        },
        20
      );
    const expected = (level) =>
      ({ peak: [level], rms: [level - 1], momentary: level - 2, shortTerm: level - 3 })[mode];
    push(0, -10);
    peaks.reconcile([]);
    push(100, -100);
    push(449, -30);
    expect(value()).toEqual(expected(-10));
    push(500, -100);
    push(850, -40);
    expect(value()).toEqual(expected(-40));
    intake.reset();
    expect(value()).toEqual(mode === "peak" || mode === "rms" ? [] : -Infinity);
  }
);

it("shares playback maxima across readout changes with history off and no panel mounted", () => {
  const intake = new FrameIntake({ live: true });
  const { playbackMax } = intake.livePanelPeaks;
  const push = (timestampMs, v) =>
    intake.pushFrame(
      {
        timestampMs,
        peakDb: [v, v - 1],
        rmsDb: [v - 2, v - 3],
        lufsMomentary: v - 4,
        lufsShortTerm: v - 5,
      },
      0,
      48000,
      false,
      0
    );
  push(0, -10);
  intake.livePanelPeaks.reconcile([]);
  push(100, -2);
  push(200, -20);
  expect(playbackMax("peak")).toEqual([-2, -3]);
  expect(playbackMax("rms")).toEqual([-4, -5]);
  expect(playbackMax("momentary")).toBe(-6);
  expect(playbackMax("shortTerm")).toBe(-7);
  expect(intake.snapshotPlaybackHistory()).toBeNull();
});

it("folds File holds and correlation from visual rows before either display mounts", () => {
  const intake = new FrameIntake();
  const instruments = createFileViewInstruments(intake, {
    peaks: [
      { panelId: "map", key: "pair", kind: "stereo", mode: "correlation", choice: "hold" },
      { panelId: "fan", key: "pair", kind: "polar", choice: "hold" },
    ],
    holds: [{ panelId: "spec", key: "fft", mode: "hold" }],
  });
  const peaks = instruments.livePanelPeaks;
  const row = (timestampMs, c, db) => ({
    timestampMs,
    waveformMin: [],
    waveformMax: [],
    dominantFrequencyHz: [],
    spectralCentroidHz: [],
    tonality: [],
    correlation: c,
    sideToMidDb: 0,
    stereoMapByKey: { pair: { bandCentersHz: [1000], pl: [1], pr: [1], c: [c] } },
    vectorscopeByKey: {
      pair: { pairs: [1, 1], correlation: c, sideToMidDb: 0, midEnergy: 1, sideEnergy: 0 },
    },
    spectrumByKey: { fft: { bandCentersHz: [1000], smoothDb: [db], smoothDbB: [] } },
  });
  intake.pushFrame(
    { timestampMs: 80, visualHistBatch: [row(40, 1, -5), row(80, 0, -30)] },
    10,
    48000,
    false,
    10
  );
  instruments.advance();
  expect(peaks.read("map", "pair").peaks.values.maximum[0]).toBe(1);
  expect(peaks.read("fan", "pair").held).toBeTruthy();
  expect(instruments.liveSpectrumHolds.read("spec", "fft", "hold").primary[0]).toBe(-5);
  expect(intake.fileCorrelations.get("pair")).toBe(0);
  intake.reset();
  expect(intake.fileCorrelations.size).toBe(0);
  expect(peaks.read("map", "pair").peaks).toBeNull();
});

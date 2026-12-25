import { createSnapshotTables, snapshotVisuals } from "./snapshotView.js";
import { createFileViewInstruments } from "../runtime/fileViewInstruments.js";
import { expect, it, vi } from "vitest";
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

it("keeps independent Stereo Map Holds across shared modes, quiet bands and restarted clocks", () => {
  const peaks = new FrameIntake({ live: true }).livePanelPeaks;
  const config = { kind: "stereo", choice: "hold", key: "lr", mode: "msRatioDb" };
  peaks.reconcile([
    { ...config, panelId: "a" },
    { ...config, panelId: "b", mode: "correlation" },
    { ...config, panelId: "c", key: "rl" },
  ]);
  const row = (sign) => ({
    bandCentersHz: [100, 200, 300],
    pl: [1, 1e-5, 0],
    pr: [1, 1e-5, 0],
    c: [sign, 0, 0],
  });
  const push = (time) => peaks.ingest({ stereoMapResultsByKey: { lr: row(1), rl: row(-1) } }, time);
  push(100);
  const values = (id, key = "lr") => peaks.read(id, key).peaks.values;
  expect(values("a").minimum[0]).toBe(-Infinity);
  expect(values("c", "rl").maximum[0]).toBe(Infinity);
  expect(values("b").maximum).toEqual([1, null, null]);
  peaks.reset();
  push(0);
  expect(values("b").maximum).toEqual([1, null, null]);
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

it("keeps the full directional peak through attack, but never revives it from the fan after Clear", () => {
  const intake = new FrameIntake({ live: true });
  const peaks = intake.livePanelPeaks;
  const config = { panelId: "scope", key: "xy", kind: "polar", choice: "hold" };
  peaks.reconcile([config]);
  const push = (timestampMs, value) =>
    intake.pushVisualHistRow(
      { timestampMs, vectorscopeByKey: { xy: { pairs: [value, value], correlation: 1 } } },
      100,
      48000
    );
  const fan = () => peaks.read("scope", "xy");
  push(0, 0);
  push(40, 1);
  expect(Math.max(...fan().envelope)).toBeCloseTo(Math.SQRT2 * (1 - Math.exp(-2)), 12);
  expect(Math.max(...fan().held)).toBeCloseTo(Math.SQRT2, 12);
  const saved = peaks.saveHolds();
  peaks.clear("scope", "xy");
  push(80, 0);
  expect(Math.max(...fan().envelope)).toBeGreaterThan(1);
  expect(Math.max(...fan().held)).toBe(0);
  peaks.restoreHolds(saved);
  expect(Math.max(...fan().held)).toBeCloseTo(Math.SQRT2, 12);
});

it("restores File attack and release at the cursor without borrowing the next row or moving Result", () => {
  const intake = new FrameIntake();
  const config = { panelId: "scope", key: "xy", kind: "polar", choice: "hold" };
  const instruments = createFileViewInstruments(intake, { peaks: [config], holds: [] });
  const read = () => instruments.livePanelPeaks.read("scope", "xy");
  const frames = new Map();
  for (const [timestampMs, pairs] of [
    [0, [0, 0]],
    [40, [1, 1]],
    [220, [0, 0]],
    [260, [0, 0]],
    [300, [0, 1]],
  ]) {
    intake.pushVisualHistRow(
      { timestampMs, vectorscopeByKey: { xy: { pairs, correlation: 0.25 } } },
      100,
      48000
    );
    instruments.advance();
    frames.set(timestampMs, { envelope: read().envelope, maxHold: read().held });
  }
  const view = intake.getVisualVectorscopeHistByKey("xy").freeze();
  const source = { vectorscopeByKey: { xy: view } };
  const at = (match, time, hold = true) =>
    snapshotVisuals(
      source,
      match,
      time,
      0,
      createSnapshotTables()
    ).resolveVectorscopeSnapshotForKey("xy", { withPolarLevel: true, withMaxHold: hold });
  for (const t of [300, 40, 260, 220]) {
    const snap = at(t, t);
    expect(snap.envelope).toEqual(frames.get(t).envelope);
    expect(snap.maxHold).toEqual(frames.get(t).maxHold);
  }
  expect(at(300, 295).envelope).toEqual(frames.get(260).envelope);
  expect(at(300, 295).maxHold).toEqual(frames.get(260).maxHold);
  expect(at(260, 260, false).envelope).toEqual(frames.get(260).envelope);
  expect(at(260, 260, false).maxHold).toBeNull();
  expect(read().held).toEqual(frames.get(300).maxHold);
  expect(read().envelope).toEqual(frames.get(300).envelope);
});

it("recovers a late File fan from recent rows, keeping the first peak and resuming on append", () => {
  const intake = new FrameIntake();
  const add = (i) =>
    intake.pushVisualHistRow(
      {
        timestampMs: i * 100,
        vectorscopeByKey: { xy: { pairs: i === 0 ? [1, 1] : [0.125, 0] } },
      },
      1100,
      48000
    );
  for (let i = 0; i < 1000; i++) add(i);
  const rows = intake.getVisualVectorscopeHistByKey("xy");
  const reads = vi.spyOn(rows, "rowAt");
  const holds = vi.spyOn(rows, "polarMaxHoldAt");
  const open = (choice) => {
    const instruments = createFileViewInstruments(intake, {
      peaks: [{ kind: "polar", panelId: "scope", key: "xy", choice }],
      holds: [],
    });
    return () => {
      instruments.advance();
      return instruments.livePanelPeaks.read("scope", "xy");
    };
  };
  const moving = open("off")();
  expect(Math.max(...moving.envelope)).toBeCloseTo(0.125);
  expect(holds).not.toHaveBeenCalled();
  expect(reads.mock.calls.length).toBeLessThan(100);
  reads.mockClear();
  const held = open("hold");
  expect(Math.max(...held().held)).toBeCloseTo(Math.SQRT2);
  expect(held().envelope).toEqual(moving.envelope);
  expect(holds).toHaveBeenCalledTimes(1);
  expect(reads).not.toHaveBeenCalled();
  add(1000);
  expect(held().envelope).toEqual(moving.envelope);
  expect(reads.mock.calls.length).toBeLessThan(4);
});

it("keeps File markers identical to uninterrupted tracking through eviction and history rollover", () => {
  const intake = new FrameIntake();
  const bandCentersHz = [100, 200, 400, 800, 1600];
  const config = { panelId: "s", kind: "markers", key: "f", min: 20, max: 20000, tilt: 3 };
  const open = (options = {}) =>
    createFileViewInstruments(intake, { peaks: [{ ...config, ...options }], holds: [] });
  const tracker = (owner) => {
    owner.advance();
    return owner.livePanelPeaks.read("s", "f").tracker;
  };
  function append(i) {
    const smoothDb = [-80, -65, i < 6 ? -14.27 : -60, i < 6 ? -70 : -10.39, -80];
    intake.pushVisualHistRow(
      { timestampMs: i * 100, spectrumByKey: { f: { bandCentersHz, smoothDb } } },
      8,
      48000
    );
  }
  function reference() {
    const live = new FrameIntake({ live: true }).livePanelPeaks;
    live.reconcile([config]);
    for (let i = 0; i < rows.length; i++) {
      const { dbList, timestampMs } = rows.rowAt(i);
      live.ingest(
        { spectrumResultsByKey: { f: { bandCentersHz, smoothDb: dbList } } },
        timestampMs
      );
    }
    return live.read("s", "f").tracker;
  }
  for (let i = 0; i < 6; i++) append(i);
  const rows = intake.getSpectrogramSnapsForKey("f");
  const original = open();
  const first = tracker(original);
  const other = tracker(open());
  append(6);
  append(7);
  expect(tracker(original)).toEqual(reference());
  expect(other.detectDb).not.toEqual(first.detectDb);
  const reads = vi.spyOn(rows, "rowAt");
  for (let i = 0; i < 8; i++) tracker(open({ min: 30 + i }));
  reads.mockClear();
  expect(tracker(open())).toEqual(first);
  expect(reads).toHaveBeenCalledTimes(8);
  append(8);
  expect(tracker(original)).toEqual(reference());
  expect(tracker(open())).toEqual(reference());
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

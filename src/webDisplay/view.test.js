/** @vitest-environment jsdom */
import { render, renderHook, cleanup } from "@testing-library/react";
import { createElement } from "react";
import { HistoryDataProvider } from "../workspace/AudioDataContext.jsx";
import { usePanelHistoryData } from "../hooks/usePanelHistoryData.js";
import { LoudnessHistorySlab } from "../lib/LoudnessHistorySlab.js";
import { expect, it, vi, afterEach } from "vitest";
import { displayLayout } from "../workspace/displayLayout.js";
import { DisplayWorkspace } from "../workspace/DisplayWorkspace.jsx";
import { panelHistoryWindow } from "../math/historyMath.js";
import { projectConfig, projectView } from "./projectView.js";
import { historyPage } from "./visibleHistory.js";
import { createViewReceiver } from "./receiveView.js";
import { encodePacket, decodePacket } from "./wire.js";
import { createPublisher } from "./publisher.js";

function fixture(modules = ["loudness"], length = 1000) {
  const tabs = modules.map((_, i) => "tab" + i);
  const workspace = {
    tree: { type: "leaf", tabs, activeTab: tabs[0] },
    panelOrder: tabs,
    panelsById: Object.fromEntries(tabs.map((id, i) => [id, { id, moduleId: modules[i] }])),
    panelControlsById: Object.fromEntries(
      tabs.map((id, i) => [
        id,
        { historyWindowSec: 10, historyOffsetSec: i * 40, linkTimeViewport: false },
      ])
    ),
    secrets: "private",
  };
  const state = displayLayout(workspace, { width: 800, height: 600, dividerPx: 4 });
  const rows = Array.from({ length }, (_, i) => ({
    timestampMs: 100 * i,
    m: i,
    st: -Infinity,
    raw: "private",
  }));
  const data = {
    panelChromeData: {},
    metricsData: {},
    profile: { name: "private", rules: [], referenceLufs: -23 },
    frameData: {
      measurementResetEpoch: 1,
      peakLabelContext: { source: "private" },
      channelCount: 2,
      spectrumChannelOptions: [],
      displayAudio: {
        integrated: -21,
        deviceId: "private",
        spectrumResultsByKey: { closed: "private" },
      },
    },
    historyData: {
      histSourceList: rows,
      selectedOffset: -1,
      sourceMode: "live",
      historyMaxWindowSec: 600,
      running: true,
    },
  };
  const setup = projectConfig(state, data, {});
  return { data, state, rows, setup };
}
function publish({ data, setup }, cursor, generation = 1) {
  const { frame, history } = projectView(setup, data);
  const page = historyPage(history, cursor ?? new Map());
  const text = encodePacket({
    generation,
    config: cursor ? undefined : setup.config,
    frame,
    ...page.packet,
  });
  expect(text).not.toContain("private");
  return { ...page, wire: decodePacket(text) };
}
it("preserves the earliest Live viewport across a gap without sending hidden rows", () => {
  const f = fixture();
  f.state.panelControlsById.tab0.historyOffsetSec = 99;
  f.setup = projectConfig(f.state, f.data, {});
  for (const row of f.rows.slice(10)) row.timestampMs += 20000;
  const list = createViewReceiver()(publish(f).wire).historyData.histSourceList;
  const windowFor = (rows) =>
    panelHistoryWindow("loudness", rows, null, { windowSec: 10, offsetSec: 99 }, false).viewport;
  expect(list.timestampAt(99)).toBeUndefined();
  expect(windowFor(list).effectiveOffsetSamples).toBe(990);
  expect(windowFor(list)).toEqual(windowFor(f.rows));
});

it("sends disjoint visible intervals, no intervening or unrelated data, and only new rows on rollover", () => {
  const f = fixture(["loudness", "loudness"]);
  const receive = createViewReceiver();
  const first = publish(f);
  const view = receive(first.wire);
  expect(first.wire.pages.map((page) => page.changes.map(([, r]) => r.m))).toEqual(
    [900, 500].map((n) => Array.from({ length: 100 }, (_, i) => i + n))
  );
  const list = view.historyData.histSourceList;
  expect(list.rowAt(899).m).toBeUndefined();
  expect(list.rowAt(599).st).toBe(-Infinity);
  f.rows.shift();
  Object.assign(f.rows, { retainedStartSequence: 1 });
  f.rows.push({ ...f.rows[0], m: 1000, timestampMs: 100000 });
  const next = publish(f, first.next);
  expect(next.wire.pages.map((p) => p.changes.length)).toEqual([1, 1]);
  const after = receive(next.wire).historyData.histSourceList;
  expect(after.rowAt(899).m).toBeUndefined();
  expect(after.rowAt(999).m).toBe(1000);
});
it("prioritizes fresh values during recovery and rejects old pages after Clear", () => {
  const f = fixture();
  f.state.panelControlsById.tab0.historyWindowSec = 60;
  const receive = createViewReceiver();
  let result = publish(f);
  expect(result.more).toBe(true);
  let view = receive(result.wire);
  expect(view.historyData.histSourceList.rowAt(400).m).toBeUndefined();
  let cursor = result.next;
  f.rows.push({ ...f.rows[0], m: 1000, timestampMs: 100000 });
  f.data.frameData.displayAudio.integrated = -10;
  for (let i = 0; i < 5; i++) {
    result = publish(f, cursor);
    view = receive(result.wire);
    expect(view.frameData.displayAudio.integrated).toBe(-10);
    expect(view.historyData.histSourceList.rowAt(1000).m).toBe(1000);
    cursor = result.next;
  }
  expect(result.more).toBe(false);
  expect(view.historyData.histSourceList.rowAt(401).m).toBe(401);
  f.rows.length = 0;
  expect(receive(publish(f, null, 2).wire).historyData.histSourceList.length).toBe(0);
  expect(receive(result.wire)).toBeNull();
});
it("selects only the current spectral window and uses the host's Snapshot, including Hold", () => {
  const f = fixture(["spectrogram", "spectrum"]);
  const slab = {
    length: 2500,
    timestampAt: (i) => i * 40,
    bands: [100],
    rowAt: (i) => ({ timestampMs: i * 40, dbList: [i], raw: "private" }),
  };
  const [spec, curve] = f.setup.panels;
  const h = f.data.historyData;
  h.selectedOffset = 3;
  h.snapshotSpectrumByKey = { [spec.key]: slab };
  h.resolveSpectrumSnapshotForKey = vi.fn(() => ({
    data: { dbList: [-43] },
    maxHold: { dbList: [-7] },
  }));
  curve.controls.spectrumMaxHold = "hold";
  const { wire } = publish(f);
  const view = createViewReceiver()(wire);
  // The 10-second view starts at 89.9 s, including visual frames before the first scalar point.
  expect(wire.pages[0].first).toBe(2248);
  expect(wire.pages[0].last).toBe(2497);
  expect(h.resolveSpectrumSnapshotForKey).toHaveBeenCalledWith(curve.key, { withMaxHold: true });
  expect(
    view.historyData.resolveSpectrumSnapshotForKey(curve.key, { withMaxHold: true }).maxHold.dbList
  ).toEqual([-7]);
  expect(view.historyData.snapshotSpectrumByKey[spec.key].rowAt(0).bands).toEqual([100]);
});
it("delivers the historical fan without Hold alongside a Lissajous panel for the same pair", () => {
  const f = fixture(["vectorscope", "vectorscope"]);
  const [level, path] = f.setup.panels;
  expect(level.key).toBeTruthy();
  expect(path.key).toBe(level.key);
  level.controls.vectorscopeMode = "polarLevel";
  level.controls.vectorscopePolarLevelMaxHold = "off";
  path.controls.vectorscopeMode = "lissajous";
  const h = f.data.historyData;
  h.selectedOffset = 1;
  h.resolveVectorscopeSnapshotForKey = (_key, { withPolarLevel, withMaxHold }) => ({
    correlation: 0.25,
    pairs: [0, 0],
    envelope: withPolarLevel ? new Float64Array(64).fill(0.75) : null,
    maxHold: withMaxHold ? [1] : null,
  });
  const { wire } = publish(f);
  const resolve = createViewReceiver()(wire).historyData.resolveVectorscopeSnapshotForKey;
  const fan = resolve(level.key, { withPolarLevel: true });
  expect(Array.from(fan.envelope)).toEqual(Array(64).fill(0.75));
  expect(fan.correlation).toBe(0.25);
  expect(fan.maxHold).toBeNull();
  expect(resolve(path.key).envelope).toBeNull();
});
it("clips block queries to the waveform viewport", () => {
  const f = fixture(["waveform"]);
  const queryRange = vi.fn((start, end) => (end > start ? { mins: [-1], maxes: [1] } : null));
  f.data.historyData.waveformBlocks = {
    length: 1000,
    firstMs: 0,
    latestMs: 100000,
    period: 100,
    channels: 1,
    queryRange,
  };
  const v = createViewReceiver()(publish(f).wire);
  expect(queryRange.mock.calls[0][0]).toBe(90000);
  expect(queryRange.mock.calls.at(-1)[1]).toBe(100000);
  expect(v.historyData.getWaveformView("tab0").waveformBlocks.queryRange(89900, 90000)).toBeNull();
  expect(
    v.historyData.getWaveformView("tab0").waveformBlocks.queryRange(90100, 90200).maxes
  ).toEqual([1]);
});
afterEach(() => vi.useRealTimers());
it("initializes late arrivals separately, publishes silent Hold clears, stops work after disconnect", async () => {
  vi.useFakeTimers();
  const f = fixture(["levelMeter"]);
  let levels = [{ bar: -20, line: -6, until: Infinity }];
  f.data.frameData.peakRuntime = { sample: () => levels };
  let ids = [1];
  const packets = [];
  const send = vi.fn(async (to, text) => {
    if (text) packets.push([to, decodePacket(text)]);
    return ids;
  });
  const publisher = createPublisher(send, () => f.setup);
  publisher.update(f);
  await vi.advanceTimersByTimeAsync(5);
  expect(packets[0][1].frame.meters.tab0[0].line).toBe(-6);
  ids = [1, 2];
  levels = [];
  publisher.update();
  await vi.advanceTimersByTimeAsync(5);
  expect(packets.at(-2)[1].config).toBeUndefined();
  expect(packets.at(-1)[0]).toEqual([2]);
  expect(packets.at(-1)[1].config).toBeTruthy();
  expect(packets.at(-1)[1].frame.meters.tab0).toEqual([]);
  ids = [];
  await vi.advanceTimersByTimeAsync(410);
  const count = packets.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(packets.length).toBe(count);
  publisher.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("revisits cold spectrum columns without freezing readings or leaking History Off rows", () => {
  const f = fixture(["spectrogram"]);
  const h = f.data.historyData;
  const columns = { pending: new Map([[99800, 99800]]) };
  const slab = {
    columns,
    length: 1,
    timestampAt: () => 99800,
    bands: [100],
    rowAt: () => (columns.pending.size ? undefined : { timestampMs: 99800, dbList: [-40] }),
  };
  h.getSpectrogramSnapsForKey = () => slab;
  const receive = createViewReceiver();
  const first = publish(f);
  expect(first.more).toBe(true);
  expect(receive(first.wire).frameData.displayAudio.integrated).toBe(-21);
  columns.pending.clear();
  const second = publish(f, first.next);
  expect(second.more).toBe(false);
  expect(
    receive(second.wire).historyData.getSpectrogramSnapsForKey(f.setup.panels[0].key).rowAt(0)
      .dbList
  ).toEqual([-40]);
  h.historyOff = true;
  expect(publish(f, second.next).wire.pages).toHaveLength(0);
});

it("sends only the selected spatial bands and preserves silence in large analysis vectors", () => {
  const f = fixture(["spatial-scope"]);
  f.setup.panels[0].controls.spatialScopeFrequencyBands = true;
  f.data.frameData.displayAudio.rmsDb = [-20, -30];
  f.data.historyData.visualTimestampMs = 100;
  f.data.historyData.visualWaveformHist = [
    { timestampMs: 100, spatialBands: Array(60).fill(4) },
    { timestampMs: 200, spatialBands: Array(60).fill(8) },
  ];
  const view = createViewReceiver()(publish(f).wire);
  expect(view.historyData.visualWaveformHist).toEqual([
    { timestampMs: 100, spatialBands: Array(60).fill(4) },
  ]);
  const values = new Float32Array(80).fill(-12.25);
  values[5] = -Infinity;
  expect(decodePacket(encodePacket(values.subarray(2, 72)))).toEqual(
    Array.from(values.subarray(2, 72))
  );
});

it("reuses an unchanged Hold, detects an in-place reset and starts a new baseline on Clear", async () => {
  vi.useFakeTimers();
  const f = fixture(["spectrum"]);
  const primary = new Float32Array(100).fill(-12);
  f.data.frameData.liveSpectrumHolds = { read: () => ({ primary }) };
  const receive = createViewReceiver();
  const packets = [];
  const send = async (_ids, body) => {
    if (body) packets.push(decodePacket(body));
    return [7];
  };
  const publisher = createPublisher(send, () => f.setup);
  async function next() {
    publisher.update(f);
    await vi.advanceTimersByTimeAsync(6);
    return receive(packets.at(-1));
  }
  expect((await next()).frameData.liveSpectrumHolds.read("tab0").primary[0]).toBe(-12);
  expect((await next()).frameData.liveSpectrumHolds.read("tab0").primary[0]).toBe(-12);
  expect(packets.at(-1).sections.holds).toBeUndefined();
  primary.fill(-Infinity);
  expect((await next()).frameData.liveSpectrumHolds.read("tab0").primary[0]).toBe(-Infinity);
  f.data.frameData.measurementResetEpoch++;
  await next();
  expect(packets.at(-1).config).toBeTruthy();
  expect(packets.at(-1).sections.holds).toBeDefined();
  publisher.close();
});

it("keeps per-panel waveform resolution and transmits only visible overlay metrics", () => {
  const f = fixture(["waveform", "waveform"]);
  const h = f.data.historyData;
  Object.assign(f.setup.panels[0].controls, { historyWindowSec: 100, historyOffsetSec: 0 });
  Object.assign(f.setup.panels[1].controls, {
    historyWindowSec: 10,
    historyOffsetSec: 0,
    waveformCentroid: true,
  });
  h.waveformBlocks = {
    length: 100000,
    firstMs: 0,
    latestMs: 100000,
    period: 1,
    channels: 1,
    queryRange: (a, b) => ({ mins: [0], maxes: [a <= 99992 && b > 99992 ? 1 : 0] }),
  };
  h.visualWaveformHist = {
    length: 1000,
    timestampAt: (i) => i * 100,
    rowAt: (i) => ({
      timestampMs: i * 100,
      dominantFrequencyHz: [1000],
      spectralCentroidHz: [1200],
      tonality: [0.9],
      unrelated: "private",
    }),
  };
  const view = createViewReceiver()(publish(f).wire);
  const fine = view.historyData.getWaveformView("tab1");
  expect(fine.waveformBlocks.queryRange(99991, 99993).maxes).toEqual([1]);
  expect(fine.waveformBlocks.queryRange(99996, 99998).maxes).toEqual([0]);
  expect(fine.visualWaveformHist.length).toBe(100);
  expect(fine.visualWaveformHist.rowAt(0)).toEqual({
    timestampMs: 90000,
    dominantFrequencyHz: [1000],
    spectralCentroidHz: [1200],
    tonality: [0.9],
  });
});
it("keeps visible Spectrogram channel markers at their original indices on rollover", () => {
  const f = fixture(["spectrogram"]);
  f.data.historyData.frequencyMarkerIndex = {
    query: (from, to) =>
      [899, 905]
        .filter((i) => i >= from && i <= to)
        .map((i) => ({ logicalIndex: i, marker: { from: i === 899 ? "private" : "L", to: "C" } })),
  };
  const receive = createViewReceiver();
  const first = publish(f);
  const view = receive(first.wire);
  expect(view.historyData.frequencyMarkerIndex.query(0, 999)).toEqual([
    { logicalIndex: 905, marker: { from: "L", to: "C" } },
  ]);
  Object.assign(f.rows, { retainedStartSequence: 1 });
  const next = receive(publish(f, first.next).wire);
  expect(next.historyData.frequencyMarkerIndex.query(0, 999)[0].logicalIndex).toBe(904);
});

it("fits a Web Display's Loudness grid to its own labels after receiving the Profile", () => {
  const f = fixture();
  Object.assign(f.state.panelControlsById.tab0, {
    loudnessYMinDb: -36,
    loudnessYMaxDb: -6,
    loudnessGrid: true,
    loudnessHistoryVisibleLayerIds: ["ref"],
  });
  f.data.historyData.referenceLufs = f.data.profile.referenceLufs;
  const receive = createViewReceiver();
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 150));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  try {
    const display = () => createElement(DisplayWorkspace, receive(publish(f).wire));
    const viewer = render(display());
    const grid = () => viewer.container.querySelectorAll("[data-loudness-grid] line");
    expect(viewer.getByText("-23").getAttribute("aria-hidden")).toBeNull();
    expect(viewer.getByText("-24").getAttribute("aria-hidden")).toBe("true");
    expect(grid()).toHaveLength(1);
    f.state.panelControlsById.tab0.loudnessHistoryVisibleLayerIds = ["momentary"];
    viewer.rerender(display());
    expect(viewer.queryByText("-23")).toBeNull();
    expect(viewer.getByText("-24").getAttribute("aria-hidden")).toBeNull();
    expect(grid()).toHaveLength(2);
  } finally {
    cleanup();
    rect.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("places a File cursor between visible timestamps without searching gaps in the guest timeline", () => {
  const f = fixture(["loudness"]);
  Object.assign(f.data.historyData, {
    sourceMode: "file",
    selectedMediaTimestampMs: 95025,
    selectedOffset: 4.875,
    running: false,
    historyWindowSec: 10,
  });
  const guest = createViewReceiver()(publish(f).wire).historyData;
  expect(guest.histSourceList.timestampAt(500)).toBeUndefined();
  const panel = (value) =>
    renderHook(() => usePanelHistoryData("loudness"), {
      wrapper: ({ children }) => createElement(HistoryDataProvider, { value }, children),
    }).result.current;
  const desktop = panel(f.data.historyData);
  const viewer = panel(guest);
  expect(desktop.showSelLine).toBe(true);
  expect(viewer.selLineX).toBeCloseTo(desktop.selLineX);
  expect(viewer.showSelLine).toBe(true);
  cleanup();
});

it("continues each viewer's own recovery until both have caught up", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.state.panelControlsById.tab0.historyWindowSec = 60;
  f.setup = projectConfig(f.state, f.data, {});
  let ids = [1];
  const guests = [null, createViewReceiver(), createViewReceiver()];
  const views = [];
  const publisher = createPublisher(
    async (to, text) => {
      for (const id of to) views[id] = guests[id](decodePacket(text));
      return ids;
    },
    () => f.setup
  );
  publisher.update(f);
  await vi.advanceTimersByTimeAsync(5);
  ids = [1, 2];
  await vi.advanceTimersByTimeAsync(30);
  const row = (id, i) => views[id].historyData.histSourceList.rowAt(i).m;
  expect(row(1, 800)).toBe(800);
  expect(row(2, 800)).toBeUndefined();
  f.rows.push({ ...f.rows[0], m: 1000, timestampMs: 100000 });
  publisher.update(f);
  await vi.advanceTimersByTimeAsync(150);
  for (const id of ids) {
    expect(row(id, 401)).toBe(401);
    expect(row(id, 1000)).toBe(1000);
    expect(row(id, 400)).toBeUndefined();
  }
  publisher.close();
});

it("keeps a late viewer's history aligned when Live rolls over during delivery", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const live = new LoudnessHistorySlab(f.rows.length);
  for (const row of f.rows) live.push(row);
  const data = { ...f.data, historyData: { ...f.data.historyData, histSourceList: live } };
  const guests = new Map([[1, createViewReceiver()]]);
  const views = new Map();
  let lateViewerAnnounced = false;
  const publisher = createPublisher(
    async (ids, text) => {
      for (const id of ids) {
        views.set(id, guests.get(id)(decodePacket(text)).historyData.histSourceList);
      }
      if (lateViewerAnnounced && live.retainedStartSequence === 0) {
        // A new tick expires row zero while the first IPC call is in flight.
        await Promise.resolve();
        live.push({ timestampMs: 100000, m: 1000 });
      }
      lateViewerAnnounced = guests.has(2);
      return [...guests.keys()];
    },
    () => f.setup
  );
  try {
    publisher.update({ data });
    await vi.advanceTimersByTimeAsync(5);
    guests.set(2, createViewReceiver());
    publisher.update();
    await vi.advanceTimersByTimeAsync(5);
    expect(live.retainedStartSequence).toBe(1);
    for (const id of guests.keys()) {
      expect(views.get(id).rowAt(999)).toMatchObject({ timestampMs: 99900, m: 999 });
    }
    publisher.update({ data });
    await vi.advanceTimersByTimeAsync(5);
    for (const id of guests.keys()) {
      const history = views.get(id);
      expect(history.rowAt(899).m).toBeUndefined();
      expect(history.rowAt(900)).toMatchObject({ timestampMs: 90100, m: 901 });
      expect(history.rowAt(998)).toMatchObject({ timestampMs: 99900, m: 999 });
      expect(history.rowAt(999)).toMatchObject({ timestampMs: 100000, m: 1000 });
    }
  } finally {
    publisher.close();
  }
});

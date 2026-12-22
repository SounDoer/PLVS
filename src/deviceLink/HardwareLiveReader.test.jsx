/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { notifyPanelHoldClear } from "../lib/panelHoldClear.js";
import { reconcileLivePanels, resolveDisplayConfig } from "../runtime/displayConfig.js";
import { DeviceLinkBridge } from "./DeviceLinkBridge.jsx";

const host = vi.hoisted(() => ({
  transport: vi.fn(),
  clear: vi.fn(),
  device: vi.fn(),
  attach: vi.fn(),
  listen: vi.fn(),
  sourceMode: "live",
  target: "main",
  retention: 60,
  stopped: false,
  liveIntakeRef: { current: null },
  workspace: null,
  lastFrame: null,
}));
const workspace = {
  tree: {
    type: "split",
    direction: "h",
    sizes: [0.5, 0.5],
    children: ["meter", "graph"].map((id) => ({
      type: "leaf",
      tabs: [id],
      activeTab: id,
    })),
  },
  panelsById: { meter: { moduleId: "levelMeter" }, graph: { moduleId: "loudness" } },
  panelOrder: ["meter", "graph"],
  panelControlsById: { meter: { levelMeterMode: "peak", levelMeterMaxHold: "hold" }, graph: {} },
};
const file = {
  displayAudio: { peakDb: [-42, -43] },
  histSourceList: [],
  channelCount: 2,
  selectedOffset: -1,
  getElapsedMs: () => 789,
};
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/liveReader.js", () => ({ attachLiveReader: host.attach }));
vi.mock("@tauri-apps/api/event", () => ({ listen: host.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.device }));
vi.mock("./hardwareDisplayStore.js", () => ({
  ownWorkspaceId: () => "main",
  rememberDisplayModel: () => true,
}));
vi.mock("./useHardwareDisplay.js", () => ({
  useHardwareDisplaySetting: () => ({
    hardwareDisplay: { enabled: true, workbenchId: host.target, displayId: "usb" },
  }),
}));
vi.mock("../runtime/DisplaySnapshotContext.jsx", () => ({
  useStoppedDisplay: () =>
    host.stopped
      ? { displayAudio: { peakDb: [-12, -13], ...host.lastFrame }, getElapsedMs: () => 3456 }
      : null,
  useFileDisplay: () => (host.sourceMode === "file" ? file : null),
}));
vi.mock("../runtime/MeterRuntimeContext.jsx", () => ({
  useMeterRuntime: () => ({
    sourceMode: host.sourceMode,
    liveIntakeRef: host.liveIntakeRef,
    running: !host.stopped,
    liveLifecycle: host.stopped ? "stopped" : "running",
  }),
}));
vi.mock("../runtime/SourceActionsContext.jsx", () => ({
  useSourceActions: () => ({
    onSourceTransportAction: host.transport,
    clearAll: host.clear,
    canClear: true,
    measurementResetEpoch: 0,
    fileSession: { fileName: "Review.wav", state: "complete" },
    fileImport: {},
  }),
}));
vi.mock("../runtime/AnalysisSessionContext.jsx", () => ({ useAnalysisSession: () => ({}) }));
vi.mock("../hooks/LoudnessProfileContext.jsx", () => ({
  useLoudnessProfile: () => ({ document: null }),
}));
vi.mock("../workspace/WorkspaceContext.jsx", () => ({
  useWorkspaceStore: () => ({ state: host.workspace }),
}));
vi.mock("../hooks/WindowChromeContext.jsx", () => ({ useWindowChrome: () => ({}) }));
vi.mock("../settings/SettingsContext.jsx", () => ({
  useAppSettings: () => ({ historyRetentionSec: host.retention }),
}));
vi.mock("../theme/useResolvedTheme.js", () => ({ useResolvedTheme: () => ({}) }));
vi.mock("./themeColor.js", () => ({ createThemeColorResolver: () => () => 0 }));

let native;
let now;
beforeEach(() => {
  vi.clearAllMocks();
  host.target = "main";
  host.workspace = workspace;
  host.liveIntakeRef.current = null;
  host.lastFrame = null;
  host.sourceMode = "live";
  host.retention = 60;
  host.stopped = false;
  host.device.mockResolvedValue(null);
  host.listen.mockResolvedValue(() => {});
  native = readerSession();
  host.attach.mockImplementation(native.attach);
  now = 100;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const emit = (payload) => act(async () => host.listen.mock.calls[0][1]({ payload }));
const hello = (connectionId = 1) =>
  emit({
    state: "connected",
    connectionId,
    hello: { model: "guition-p4-10", deviceId: "usb" },
  });
const action = (connectionId, name) =>
  emit({ state: "action", connectionId, action: { request: 9, action: name } });
function messages(connectionId = 1) {
  return host.device.mock.calls
    .filter(([name, args]) => name === "device_link_send" && args.connectionId === connectionId)
    .map(([, args]) => args.message);
}
function latest(type, connectionId = 1) {
  return messages(connectionId)
    .reverse()
    .find((message) => message.type === type);
}
async function frame(sequence, extra = {}) {
  now += 50;
  await act(async () => native.clients.at(-1).send(sequence, sequence, extra));
}

it("feeds the real USB sender from a single Follow Desktop registration until disconnect", async () => {
  const mount = render(<DeviceLinkBridge />);
  expect(host.attach).not.toHaveBeenCalled();
  await hello();
  await hello();
  expect(host.attach).toHaveBeenCalledTimes(1);
  const first = native.clients[0];
  expect(first.requests).toBeNull();
  expect(
    messages()
      .slice(0, 2)
      .map(({ type }) => type)
  ).toEqual(["config", "state"]);
  await frame(1, { historyOffsetMs: 5000 });
  expect(latest("state").elapsedMs).toBe(5100);
  expect(first.ack).toHaveBeenCalledWith(1, 1, undefined);
  expect(latest("measure").peak).toEqual([-24, -24]);
  expect(latest("history").momentary).toEqual([-20]);
  expect(latest("panelData").data.peakEnvelope).toEqual([-24, -2, -1, -24, -2, -1]);
  await action(1, "liveStop");
  expect(host.transport).toHaveBeenCalledWith("stopLive");
  expect(latest("actionResult").outcome).toBe(0);
  host.retention = 0;
  await act(async () => mount.rerender(<DeviceLinkBridge />));
  await frame(2, { historyOffsetMs: 5000, peakDb: [-8, -8] });
  expect(latest("measure").peak).toEqual([-8, -8]);
  expect(first.configure).not.toHaveBeenCalled();
  expect(host.attach).toHaveBeenCalledTimes(1);
  await emit({ state: "disconnected" });
  expect(first.detach).toHaveBeenCalledTimes(1);
  const sent = messages().length;
  first.send(3);
  await hello(2);
  await action(1, "liveClear");
  expect(host.clear).not.toHaveBeenCalled();
  await frame(1, { peakDb: [-9, -9] });
  expect(messages()).toHaveLength(sent);
  expect(latest("measure", 2).peak).toEqual([-9, -9]);
  host.target = "closed";
  mount.rerender(<DeviceLinkBridge />);
  expect(native.clients[1].detach).toHaveBeenCalledTimes(1);
  expect(host.device).toHaveBeenCalledWith("device_link_stop");
});

it("joins the frozen cursor, follows File read-only, and returns to the same Live reader", async () => {
  const mount = render(<DeviceLinkBridge />);
  native.record(observation(1, 100, -2), observation(2, 200), observation(4, 800));
  native.select(selection(1, 100));
  await hello();
  expect(latest("state")).toMatchObject({ view: 1, snapshotMs: 100 });
  expect(latest("measure").peak).toEqual([-2, -2]);
  await action(1, "snapshotClear");
  expect(host.transport).toHaveBeenCalledWith("returnToLive");
  await act(async () => native.select(selection(2)));
  await frame(5);
  expect(latest("state").view).toBe(0);
  expect(latest("measure").peak).toEqual([-24, -24]);
  host.sourceMode = "file";
  await act(async () => mount.rerender(<DeviceLinkBridge />));
  await frame(6, { peakDb: [-15, -16] });
  expect(latest("measure").peak).toEqual([-42, -43]);
  expect(latest("state").header).toMatchObject({ file: true, name: "Review.wav" });
  await action(1, "liveClear");
  expect(host.clear).not.toHaveBeenCalled();
  expect(latest("actionResult").outcome).toBe(1);
  host.sourceMode = "live";
  await act(async () => mount.rerender(<DeviceLinkBridge />));
  expect(latest("measure").peak).toEqual([-15, -16]);
  expect(host.attach).toHaveBeenCalledTimes(1);
  mount.unmount();
  expect(native.clients[0].detach).toHaveBeenCalledTimes(1);
});

it("cancels a pending attach without seeding a replacement connection", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  host.attach.mockImplementationOnce(async (...args) => {
    const channel = await native.attach(...args);
    await gate;
    return channel;
  });
  render(<DeviceLinkBridge />);
  await hello();
  expect(messages()).toHaveLength(0);
  await hello(2);
  await frame(1, { peakDb: [-7, -7] });
  await act(async () => release());
  expect(native.clients[0].detach).toHaveBeenCalledTimes(1);
  expect(messages()).toHaveLength(0);
  expect(latest("measure", 2).peak).toEqual([-7, -7]);
});

it("keeps a pending Snapshot off the wire until its own history is available", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  native.record(observation(1, 100, -2), observation(2, 200), observation(4, 800));
  native.select(selection(1, 100));
  host.attach.mockImplementationOnce(async (...args) => {
    const channel = await native.attach(...args);
    const read = channel.readGap;
    channel.readGap = async (request) => {
      await gate;
      return read(request);
    };
    return channel;
  });
  render(<DeviceLinkBridge />);
  await hello();
  await frame(5, { peakDb: [-99, -99] });
  expect(messages()).toHaveLength(0);
  await act(async () => release());
  expect(latest("state")).toMatchObject({ view: 1, snapshotMs: 100 });
  expect(latest("measure").peak).toEqual([-2, -2]);
  now += 50;
  await act(async () => native.select(selection(2, 200)));
  expect(latest("state")).toMatchObject({ view: 1, snapshotMs: 200 });
  expect(latest("measure").peak).toEqual([-24, -24]);
  expect(messages().filter((m) => m.type === "config")).toHaveLength(1);
});

it("sends current rows while joining and replaces them once the archive is complete", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  native.record(observation(1), observation(2), observation(3), observation(4));
  host.attach.mockImplementationOnce(async (...args) => {
    const channel = await native.attach(...args);
    const read = channel.readGap;
    channel.readGap = async (request) => {
      if (request.after > 0) await gate;
      return read(request);
    };
    return channel;
  });
  render(<DeviceLinkBridge />);
  await hello();
  expect(latest("history")).toBeUndefined();
  await frame(5, { loudnessHistTick: { timestampMs: 500, lufsMomentary: -9 } });
  const edge = latest("history");
  expect(edge.momentary).toEqual([-9]);
  await act(async () => release());
  expect(latest("history").momentary).toEqual([-20, -20, -20, -20, -9]);
  expect(latest("history").generation).toBeGreaterThan(edge.generation);
  expect(latest("state").generation).toBe(latest("history").generation);
});

it("restores the Workbench reading and elapsed time on a stopped History Off reconnect", async () => {
  host.stopped = true;
  host.retention = 0;
  native.control({ streamId: null });
  const mount = render(<DeviceLinkBridge />);
  await hello();
  expect(latest("measure").peak).toEqual([-12, -13]);
  expect(latest("state").elapsedMs).toBe(3456);
  await emit({ state: "disconnected" });
  await hello(2);
  expect(latest("measure", 2).peak).toEqual([-12, -13]);
  expect(latest("state", 2).elapsedMs).toBe(3456);
  host.stopped = false;
  mount.rerender(<DeviceLinkBridge />);
  await act(async () => native.control({ streamId: 2 }));
  expect(latest("state", 2).elapsedMs).toBe(3456);
  await frame(1);
  expect(latest("measure", 2).peak).toEqual([-24, -24]);
});

it("sends the stopped Workbench Level Meter checkpoint and its clear without new audio", async () => {
  host.retention = 0;
  host.stopped = true;
  native.control({ streamId: null });
  const intake = new FrameIntake({ live: true });
  host.liveIntakeRef.current = intake;
  reconcileLivePanels(intake, resolveDisplayConfig({ workspace }, { channels: 2 }), 1);
  intake.peakRuntime.ingest([-12, -13], [-4, -5]);
  render(<DeviceLinkBridge />);
  await hello();
  expect(latest("panelData").data.peakEnvelope).toEqual([-12, -4, -1, -13, -5, -1]);
  await act(async () => {
    intake.peakRuntime.clearHold("meter");
    notifyPanelHoldClear("meter");
  });
  expect(latest("panelData").data.peakEnvelope).toEqual([-12, null, 0, -13, null, 0]);
});

function holdPanels() {
  const ids = ["spec", "map", "polar"];
  host.workspace = {
    tree: {
      type: "split",
      direction: "h",
      sizes: [0.3, 0.3, 0.4],
      children: ids.map((id) => ({ type: "leaf", tabs: [id], activeTab: id })),
    },
    panelsById: {
      spec: { moduleId: "spectrum" },
      map: { moduleId: "stereo-map" },
      polar: { moduleId: "vectorscope" },
    },
    panelOrder: ids,
    panelControlsById: {
      spec: {
        spectrumMaxHold: "hold",
        spectrumTiltDbPerOctave: 0,
        spectrumYMinDb: -96,
        spectrumYMaxDb: -12,
      },
      map: { stereoMapMode: "position", stereoMapSpeedPercent: 50, stereoMapMaxHold: "hold" },
      polar: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "hold" },
    },
  };
  const live = resolveDisplayConfig({ workspace: host.workspace }, { channels: 2 });
  const { spectrumRequests, stereoMapRequests, vectorscopeRequests } = live.derived;
  const spec = spectrumRequests[0].key;
  const map = stereoMapRequests[0].key;
  const polar = vectorscopeRequests[0].key;
  const intake = new FrameIntake({ live: true });
  host.liveIntakeRef.current = intake;
  reconcileLivePanels(intake, live, 1);
  const bandCentersHz = [250, 500, 1000, 2000];
  function capture(timestampMs, loud) {
    const bands = (v) => bandCentersHz.map(() => v);
    const pair = { correlation: 1, sideToMidDb: -20, midEnergy: 1, sideEnergy: 0 };
    const data = {
      timestampMs,
      bandGridId: 1,
      bandGridCentersHz: bandCentersHz,
      spectrumResultsByKey: {
        [spec]: {
          bandCentersHz,
          smoothDb: bands(loud ? -15 : -65),
          peakDb: [],
          peakDbB: [],
          smoothDbB: [],
        },
      },
      stereoMapResultsByKey: {
        [map]: { bandCentersHz, pl: bands(1), pr: bands(loud ? 0 : 1), c: bands(0) },
      },
      vectorscopeResultsByKey: { [polar]: { pairX: 0, pairY: 1, path: "", ...pair } },
      visualHistTick: {
        timestampMs,
        waveformMin: [],
        waveformMax: [],
        dominantFrequencyHz: [],
        spectralCentroidHz: [],
        tonality: [],
        correlation: 1,
        sideToMidDb: -20,
        spectrumByKey: {},
        stereoMapByKey: {},
        vectorscopeByKey: { [polar]: { pairs: Array(200).fill(loud ? 1 : 0.125), ...pair } },
      },
    };
    intake.pushFrame(data, host.retention * 10, 48000, false, host.retention * 25);
    return data;
  }
  capture(100, true);
  host.lastFrame = capture(1100, false);
  return { intake, spec, map, polar };
}

function panelCurves(connectionId, field) {
  return messages(connectionId)
    .reverse()
    .find((m) => m.curves?.[field])?.curves;
}

function expectEarlierHolds(id) {
  const spectrum = panelCurves(id, "line");
  expect(spectrum.line).toEqual([94, 94, 94, 94]);
  expect.soft(spectrum.fill).toEqual([245, 245, 245, 245]);
  expect.soft(panelCurves(id, "holdA").holdA).toEqual([254, 254, 254, 254]);
  expect.soft(Math.max(...panelCurves(id, "level").hold)).toBe(254);
}

it("follows pre-attachment Workbench holds and panel clears without another USB frame", async () => {
  host.retention = 0;
  const { intake, spec, map, polar } = holdPanels();
  render(<DeviceLinkBridge />);
  await hello();
  await frame(1, host.lastFrame);
  expectEarlierHolds(1);
  await emit({ state: "disconnected" });
  await hello(2);
  await frame(2, host.lastFrame);
  expectEarlierHolds(2);
  await act(async () => {
    intake.liveSpectrumHolds.read("spec", spec).clear();
    notifyPanelHoldClear("spec");
  });
  expect(panelCurves(2, "line").fill).toBeUndefined();
  expect(panelCurves(2, "holdA").holdA[0]).toBe(254);
  await act(async () => {
    intake.livePanelPeaks.clear("map", map);
    notifyPanelHoldClear("map");
    intake.livePanelPeaks.clear("polar", polar);
    notifyPanelHoldClear("polar");
  });
  expect(panelCurves(2, "holdA").holdA).toEqual([255, 255, 255, 255]);
  expect(panelCurves(2, "level").hold).toBeUndefined();
  await emit({ state: "disconnected" });
  await hello(3);
  await frame(3, host.lastFrame);
  expect(panelCurves(3, "line").fill).toBeUndefined();
  expect(panelCurves(3, "holdA").holdA).toEqual([255, 255, 255, 255]);
  expect(panelCurves(3, "level").hold).toBeUndefined();
});

it.each([0, 60])("restores holds after Stop with History set to %i seconds", async (seconds) => {
  host.retention = seconds;
  host.stopped = true;
  native.control({ streamId: null });
  holdPanels();
  if (seconds) native.record(observation(1, 1100, -20));
  render(<DeviceLinkBridge />);
  await hello();
  expectEarlierHolds(1);
  expect(latest("state").elapsedMs).toBe(seconds ? 1100 : 3456);
});

it("keeps missing Snapshot curves empty and restores the stopped Live holds on return", async () => {
  host.stopped = true;
  native.control({ streamId: null });
  holdPanels();
  native.record(observation(1), observation(2), observation(4, 800));
  native.select(selection(1, 100));
  render(<DeviceLinkBridge />);
  await hello();
  expect(latest("state").view).toBe(1);
  expect(panelCurves(1, "line")).toBeUndefined();
  expect(panelCurves(1, "holdA").holdA).toEqual([]);
  expect(panelCurves(1, "level")).toBeUndefined();
  now += 100;
  await act(async () => native.select(selection(2)));
  expect(latest("state").view).toBe(0);
  expectEarlierHolds(1);
});

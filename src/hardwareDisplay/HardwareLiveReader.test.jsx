/** @vitest-environment jsdom */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { createFileViewInstruments, fileSubscriptions } from "../runtime/fileViewInstruments.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { notifyPanelHoldClear } from "../lib/panelHoldClear.js";
import { reconcileLivePanels, resolveDisplayConfig } from "../runtime/displayConfig.js";
import { selectDisplayPreset } from "../runtime/displayPreset.js";
import { openLiveReader } from "../runtime/liveReader.js";
import { displayReaderInputs } from "../runtime/displayReaderInputs.js";
import { useDisplayLabels } from "../runtime/useDisplayLabels.js";
import { useDisplayData } from "../workspace/useDisplayData.js";
import { displayLayout } from "../workspace/displayLayout.js";
import { projectConfig, projectView } from "../webDisplay/projectView.js";
import { historyPage } from "../webDisplay/visibleHistory.js";
import { encodePacket, decodePacket } from "../webDisplay/wire.js";
import { createViewReceiver } from "../webDisplay/receiveView.js";
import { HardwareDisplayBridge } from "./HardwareDisplayBridge.jsx";
import { STAT_IDS } from "./protocol/content.js";

const host = vi.hoisted(() => ({
  transport: vi.fn(),
  clear: vi.fn(),
  device: vi.fn(),
  attach: vi.fn(),
  listen: vi.fn(),
  sourceMode: "live",
  meter: {},
  resetEpoch: 0,
  requests: {},
  enabled: true,
  target: "main",
  devices: [],
  profiles: [],
  retention: 60,
  stopped: false,
  liveIntakeRef: { current: null },
  workspace: null,
  lastFrame: null,
  file: null,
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
    hardwareDisplay: {
      enabled: host.enabled,
      workbenchId: host.target,
      displayId: "usb",
      devices: host.devices,
    },
  }),
}));
vi.mock("../runtime/DisplaySnapshotContext.jsx", () => ({
  useStoppedDisplay: () =>
    host.stopped
      ? { displayAudio: { peakDb: [-12, -13], ...host.lastFrame }, getElapsedMs: () => 3456 }
      : null,
  useFileDisplay: () => (host.sourceMode === "file" ? (host.file ?? file) : null),
}));
const selections = { live: { mode: "live" }, file: { mode: "file" } };
vi.mock("../runtime/MeterRuntimeContext.jsx", () => ({
  useMeterRuntime: () => ({
    sourceMode: host.sourceMode,
    liveClearTarget: () => ({ selection: selections[host.sourceMode], meter: host.meter }),
    liveIntakeRef: host.liveIntakeRef,
    running: !host.stopped,
    liveLifecycle: host.stopped ? "stopped" : "running",
  }),
}));
const selectedFile = {
  fileName: "Review.wav",
  analysisSettings: { requests: {} },
  state: "complete",
  path: "private path",
  summary: { durationMs: 42000, integratedLufs: -15 },
};
const currentFileAnalysisSettings = () => ({});
vi.mock("../runtime/SourceActionsContext.jsx", () => ({
  useSourceActions: () => ({
    onSourceTransportAction: host.transport,
    clearAll: host.clear,
    canClear: true,
    measurementResetEpoch: host.resetEpoch,
    displayDialogueDetection: host.sourceMode !== "file",
    fileSession: selectedFile,
    currentFileAnalysisSettings,
    fileImport: {},
  }),
}));
vi.mock("../runtime/AnalysisSessionContext.jsx", () => ({
  useAnalysisSession: () => ({ channelCount: 2, analysisRequests: host.requests }),
}));
vi.mock("../hooks/LoudnessProfileContext.jsx", () => ({
  useLoudnessProfile: () => ({ document: null, profiles: host.profiles }),
}));
vi.mock("../workspace/WorkspaceContext.jsx", () => ({
  useWorkspaceStore: () => ({ state: host.workspace }),
}));
vi.mock("../hooks/WindowChromeContext.jsx", () => ({ useWindowChrome: () => ({}) }));
vi.mock("../settings/SettingsContext.jsx", () => ({
  useAppSettings: () => ({ historyRetentionSec: host.retention }),
}));
vi.mock("../theme/useResolvedTheme.js", () => ({ useResolvedTheme: () => ({}) }));
vi.mock("./protocol/themeColor.js", async (load) => ({
  ...(await load()),
  createThemeColorResolver: () => () => 0,
}));

let native;
let now;
beforeEach(() => {
  vi.clearAllMocks();
  host.requests = {};
  host.enabled = true;
  host.target = "main";
  host.devices = [];
  host.profiles = [];
  host.workspace = workspace;
  host.liveIntakeRef.current = null;
  host.lastFrame = null;
  host.file = null;
  host.sourceMode = "live";
  host.retention = 60;
  host.meter = {};
  host.resetEpoch = 0;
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
const hello = (connectionId = 1, caps = {}) =>
  emit({
    state: "connected",
    connectionId,
    hello: { model: "guition-jc8012p4a1c-i-w-y-lcd2", deviceId: "usb", ...caps },
  });
const action = (connectionId, name) =>
  emit({ state: "action", connectionId, action: { request: 9, action: name } });
function messages(connectionId = 1) {
  return host.device.mock.calls
    .filter(
      ([name, args]) => name === "hardware_display_send" && args.connectionId === connectionId
    )
    .flatMap(([, args]) => [args.message, ...(args.following ?? [])]);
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

it("checks the accepted Preset against File coverage independently of Live and Desktop", () => {
  host.sourceMode = "file";
  host.requests = { spectrum: [{ key: "desktop" }] };
  const independent = { followDesktop: false, requestedWorkspace: workspace };
  const spectrum = {
    ...independent,
    requestedWorkspace: {
      tree: { type: "leaf", tabs: ["spec"], activeTab: "spec" },
      panelOrder: ["spec"],
      panelsById: { spec: { moduleId: "spectrum" } },
      panelControlsById: { spec: {} },
    },
  };
  const { result, rerender } = renderHook(
    (display) => useDisplayLabels(display, {}, "Output", true),
    { initialProps: /** @type {typeof independent | typeof spectrum} */ (independent) }
  );
  expect(result.current.summary.warnings).toEqual([]);
  rerender(spectrum);
  expect(result.current.summary.warnings[0]).toContain("not computed");
  rerender(independent);
  expect(result.current.summary.warnings).toEqual([]);
  rerender({ ...independent, followDesktop: true });
  expect(result.current.summary.warnings[0]).toContain("not computed");
});

it.each([true, false])(
  "acknowledges a Live Clear only when the Workbench accepts it (%s)",
  async (accepted) => {
    render(<HardwareDisplayBridge />);
    await hello();
    await frame(1);
    host.clear.mockResolvedValueOnce(accepted);
    await action(1, "liveClear");
    expect(host.clear).toHaveBeenCalledTimes(1);
    expect(latest("actionResult").outcome).toBe(accepted ? 0 : 1);
  }
);

const scopedAction = (stateRevision, name = "liveClear") =>
  emit({ state: "action", connectionId: 1, action: { request: 12, action: name, stateRevision } });
const report = (generation, stateRevision, connectionId = 1) =>
  emit({ state: "deviceStatus", connectionId, status: { generation, stateRevision } });

it("binds a Clear to the displayed measurement even when both measurements allow Clear", async () => {
  render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  const before = latest("state");
  expect(before.stateRevision).toBeGreaterThan(0);
  native.replaceArchive();
  await act(async () => native.control({ measurementId: 2, resetVersion: 2 }));
  await frame(2);
  const after = latest("state");
  expect(after.generation).toBeGreaterThan(before.generation);
  await scopedAction(before.stateRevision);
  expect(latest("actionResult")).toMatchObject({ outcome: 1, message: "State Changed" });
  await action(1, "liveClear");
  expect(host.clear).not.toHaveBeenCalled();
  host.clear.mockResolvedValueOnce(true);
  await scopedAction(after.stateRevision);
  expect(host.clear).toHaveBeenCalledTimes(1);
  expect(latest("actionResult").outcome).toBe(0);
});

it("refuses an old Clear as soon as Desktop resets, even before the reader catches up", async () => {
  const mount = render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  const before = latest("state");
  host.resetEpoch++;
  await act(async () => mount.rerender(<HardwareDisplayBridge />));
  expect(latest("state").generation).toBe(before.generation);
  await scopedAction(before.stateRevision);
  expect(host.clear).not.toHaveBeenCalled();
  expect(latest("actionResult")).toMatchObject({ outcome: 1, message: "State Changed" });
});

it("rejects a changed meter before React renders and never replies on a replacement connection", async () => {
  render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  const { stateRevision } = latest("state");
  const meter = host.meter;
  host.meter = {};
  await scopedAction(stateRevision, "liveStop");
  expect(host.transport).not.toHaveBeenCalled();
  expect(latest("actionResult").outcome).toBe(1);
  host.meter = meter;
  let finish;
  host.clear.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await scopedAction(stateRevision);
  expect(host.clear).toHaveBeenCalledTimes(1);
  await emit({ state: "disconnected" });
  await hello(2);
  await act(async () => finish(true));
  expect(messages().filter((m) => m.type === "actionResult")).toHaveLength(1);
  expect(latest("actionResult", 2)).toBeUndefined();
});

it("repairs a lost State in place after two reports and backs off until acknowledged", async () => {
  render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  const { generation, stateRevision } = latest("state");
  const start = messages().length;
  await report(generation, 0, 2);
  await report(generation - 1, 0);
  await report(generation, 0);
  expect(messages()).toHaveLength(start);
  await report(generation, 0);
  expect(messages().slice(start)).toMatchObject([{ type: "state", stateRevision, generation }]);
  for (let i = 0; i < 3; ++i) await report(generation, 0);
  expect(messages()).toHaveLength(start + 1);
  await report(generation, 0);
  expect(messages()).toHaveLength(start + 2);
  for (let i = 0; i < 6; ++i) await report(generation, stateRevision);
  expect(messages()).toHaveLength(start + 2);
});

it("restores a lost return to Live within the same generation without accepting a Snapshot Clear", async () => {
  render(<HardwareDisplayBridge />);
  native.record(observation(1, 100, -2), observation(2, 200), observation(4, 800));
  await hello();
  await frame(5);
  await act(async () => native.select(selection(1, 100)));
  const snapshot = latest("state");
  expect(snapshot.view).toBe(1);
  await act(async () => native.select(selection(2)));
  const live = latest("state");
  expect(live).toMatchObject({ view: 0, generation: snapshot.generation });
  expect(live.stateRevision).not.toBe(snapshot.stateRevision);
  await scopedAction(snapshot.stateRevision);
  expect(host.clear).not.toHaveBeenCalled();
  expect(latest("actionResult").outcome).toBe(1);
  const start = messages().length;
  await report(snapshot.generation, snapshot.stateRevision);
  await report(snapshot.generation, snapshot.stateRevision);
  expect(messages().slice(start)).toMatchObject([
    { type: "state", view: 0, stateRevision: live.stateRevision },
  ]);
});

it("periodically refreshes a legacy Header without replaying history or controls", async () => {
  render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  const start = messages().length;
  for (let i = 0; i < 5; ++i)
    await emit({ state: "deviceStatus", connectionId: 1, status: { staleMeasures: 0 } });
  expect(messages().slice(start)).toMatchObject([{ type: "state" }]);
  await action(1, "liveStop");
  expect(host.transport).toHaveBeenCalledWith("stopLive");
});

it("rejects a late Live Clear after selecting File before the File render", async () => {
  render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  host.sourceMode = "file";
  await action(1, "liveClear");
  expect(host.clear).not.toHaveBeenCalled();
  expect(latest("actionResult").outcome).toBe(1);
});

it("queues new Live history before the next React commit without replaying it on commit", async () => {
  render(<HardwareDisplayBridge />);
  await hello();
  await frame(1);
  const prior = messages().length;
  await act(async () => {
    now += 50;
    native.clients[0].send(2);
    // Let the reader publish and the ordered sender dispatch while React
    // is holding the component update in this act scope.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(latest("history")).toMatchObject({ start: 1, momentary: [-20] });
  });
  expect(
    messages()
      .slice(prior)
      .filter((m) => m.type === "history")
  ).toHaveLength(1);
});

it("feeds the real USB sender from a single Follow Desktop registration until disconnect", async () => {
  const mount = render(<HardwareDisplayBridge />);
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
  await act(async () => mount.rerender(<HardwareDisplayBridge />));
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
  mount.rerender(<HardwareDisplayBridge />);
  expect(native.clients[1].detach).toHaveBeenCalledTimes(1);
  expect(host.device).toHaveBeenCalledWith("hardware_display_stop");
});

it("keeps whole-file labels stable across reader frames and off the legacy wire", async () => {
  host.sourceMode = "file";
  const display = {
    followDesktop: true,
    profileDocument: { name: "private profile" },
    autoHideControls: true,
  };
  const presets = { activeId: "one", list: [{ id: "one", name: "private preset" }] };
  const hook = renderHook(() => useDisplayLabels({ ...display }, presets, "private source", true));
  const labels = hook.result.current;
  expect(labels).toMatchObject({
    autoHideControls: true,
    footer: {
      sourceLabel: "",
      loudnessProfileName: "private profile",
      activePresetName: "private preset",
    },
    summary: { fileName: "Review.wav", metadata: "00:00:42" },
  });
  hook.rerender();
  expect(hook.result.current).toBe(labels);
  render(<HardwareDisplayBridge sourceLabel="private source" presets={presets} showSummary />);
  await hello();
  await frame(1);
  expect(latest("state").header.name).toBe("Review.wav");
  expect(JSON.stringify(messages())).not.toMatch(/private|autoHideControls|"footer"|"summary"/);
});

it.each([false, true])(
  "joins the frozen cursor, follows File read-only, and returns to the same Live reader (dashboard %s)",
  async (dashboard) => {
    const bridge = <HardwareDisplayBridge sourceLabel="Output · USB" showSummary />;
    const mount = render(bridge);
    native.record(observation(1, 100, -2), observation(2, 200), observation(4, 800));
    native.select(selection(1, 100));
    await hello(
      1,
      dashboard
        ? {
            dashboard,
            gap: 4,
            interfaceSizing: true,
            sharedTypography: true,
            body: [1272, 740],
            resolution: [1280, 800],
          }
        : {}
    );
    expect(latest("state")).toMatchObject({ view: 1, snapshotMs: 100 });
    expect(latest("measure").peak).toEqual([-2, -2]);
    await action(1, "liveStop");
    expect(latest("actionResult").outcome).toBe(1);
    expect(host.transport).not.toHaveBeenCalled();
    await action(1, "snapshotClear");
    expect(host.transport).toHaveBeenCalledWith("returnToLive");
    await act(async () => native.select(selection(2)));
    await frame(5);
    expect(latest("state").view).toBe(0);
    expect(latest("measure").peak).toEqual([-24, -24]);
    host.sourceMode = "file";
    await act(async () =>
      mount.rerender(<HardwareDisplayBridge sourceLabel="Output · USB" showSummary />)
    );
    await frame(6, { peakDb: [-15, -16] });
    expect(latest("measure").peak).toEqual([-42, -43]);
    expect(latest("measure")).toHaveProperty("dialogueOff", true);
    if (dashboard) {
      const { rows, labels } = latest("config").dashboard;
      expect(rows.slice(0, 3)).toEqual([2, 34, 56]);
      expect(labels.slice(0, 5)).toEqual(["", "", "", "Review.wav", "00:00:42"]);
      expect(latest("state").header).toMatchObject({
        file: true,
        name: "",
        status: "00:00:42",
        canClear: false,
      });
      expect(JSON.stringify(messages())).not.toContain("private path");
    } else {
      expect(latest("state").header).toMatchObject({ file: true, name: "Review.wav" });
    }
    for (const command of ["liveClear", "liveStart", "liveStop", "snapshotClear"]) {
      await action(1, command);
      expect(latest("actionResult").outcome).toBe(1);
    }
    expect(host.transport).toHaveBeenCalledTimes(1);
    expect(host.clear).not.toHaveBeenCalled();
    expect(latest("actionResult").outcome).toBe(1);
    host.sourceMode = "live";
    await act(async () =>
      mount.rerender(<HardwareDisplayBridge sourceLabel="Output · USB" showSummary />)
    );
    if (dashboard) {
      expect(latest("config").dashboard.rows.slice(0, 3)).toEqual([0, 34, 0]);
      expect(latest("config").dashboard.labels[0]).toBe("Output · USB");
    }
    expect(latest("measure").peak).toEqual([-15, -16]);
    expect(latest("measure")).not.toHaveProperty("dialogueOff");
    expect(host.attach).toHaveBeenCalledTimes(1);
    mount.unmount();
    expect(native.clients[0].detach).toHaveBeenCalledTimes(1);
  }
);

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
  render(<HardwareDisplayBridge />);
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
  render(<HardwareDisplayBridge />);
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
  render(<HardwareDisplayBridge />);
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

it.each([false, true])(
  "keeps USB panels visible across Stop and resume (independent %s)",
  async (independent) => {
    const channel = await native.attach(null, vi.fn(), vi.fn());
    const { intake, loudFrame, spec } = holdPanels(channel.readGap);
    const presets = independent ? chooseScreenPreset(host.workspace) : undefined;
    const mount = render(<HardwareDisplayBridge presets={presets} />);
    await hello();
    for (const [index, data] of [
      [1, loudFrame],
      [2, host.lastFrame],
    ]) {
      native.record(observation(index, data.timestampMs));
      await frame(index, data);
    }
    await intake.restoreStoppedHistory(10, 48000, 600, 1500);
    expect(intake.getLoudnessHistory().length).toBe(2);
    expectEarlierHolds(1);
    const before = latest("state").generation;
    const count = messages().length;
    for (const streamId of [null, 2]) {
      host.stopped = streamId == null;
      native.state({ resumed: !host.stopped });
      now += 50;
      await act(async () => mount.rerender(<HardwareDisplayBridge presets={presets} />));
      await act(async () => native.control({ streamId }));
      expect(latest("state").running).toBe(!host.stopped);
      expectEarlierHolds(1);
    }
    const transition = messages().slice(count);
    const states = transition.filter((m) => m.type === "state");
    expect(new Set(states.map((m) => m.generation))).toEqual(new Set([before]));
    expect(transition.filter((m) => m.type === "history")).toHaveLength(0);
    // The first PCM batches resume levels before the spectral window fills.
    const initial = messages().length;
    await frame(3, {
      timestampMs: 20,
      historyOffsetMs: 1100,
      peakDb: [-8, -9],
      bandGridId: 1,
      spectrumResultsByKey: { [spec]: { smoothDb: [] } },
      stereoMapResultsByKey: {},
    });
    expect(latest("measure").peak).toEqual([-8, -9]);
    const first = messages().slice(initial);
    expect.soft(first.some((m) => m.curves?.line?.[0] === 94)).toBe(true);
    expect.soft(first.some((m) => m.curves?.value?.length)).toBe(true);
    await frame(4, { ...loudFrame, historyOffsetMs: 1100 });
    expect(panelCurves(1, "line").line[0]).toBe(245);
    native.replaceArchive();
    await act(async () => native.control({ measurementId: 2, resetVersion: 2 }));
    expect(latest("state").generation).toBeGreaterThan(before);
  }
);

it("sends stopped multichannel levels and the final loudness window before USB archive replay", async () => {
  host.stopped = true;
  const peakDb = [-12, -13, -18, -20, -21, -22, -23, -24];
  host.lastFrame = { peakDb };
  native.state({ format: { channels: 8, sampleRate: 192000 } });
  native.control({ streamId: null });
  native.record(observation(1), observation(2), observation(3, 3456));
  const channel = await native.attach(null, vi.fn(), vi.fn());
  const desktop = new FrameIntake({ live: true, readGap: channel.readGap });
  await desktop.restoreStoppedHistory(10, 192000, 600, 1500);
  host.liveIntakeRef.current = desktop;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  host.attach.mockImplementationOnce(async (...args) => {
    const channel = await native.attach(...args);
    const read = channel.readGap;
    channel.readGap = async (request) => {
      if (request.after > 0) await gate;
      return read(request);
    };
    return channel;
  });
  render(<HardwareDisplayBridge presets={chooseScreenPreset(workspace)} />);
  await hello();
  expect.soft(latest("measure").peak).toEqual(peakDb);
  expect.soft(latest("state").elapsedMs).toBe(3456);
  expect.soft(latest("history")?.momentary).toEqual([-20, -20, -20]);
  await act(async () => release());
  expect(latest("state").elapsedMs).toBe(3456);
});

it("restores the Workbench reading and elapsed time on a stopped History Off reconnect", async () => {
  host.stopped = true;
  host.lastFrame = { integrated: -17, precisionLimited: 1 };
  host.retention = 0;
  native.control({ streamId: null });
  const mount = render(<HardwareDisplayBridge />);
  await hello();
  expect(latest("measure").peak).toEqual([-12, -13]);
  expect(latest("state").elapsedMs).toBe(3456);
  await emit({ state: "disconnected" });
  await hello(2);
  expect(latest("measure", 2).peak).toEqual([-12, -13]);
  expect(latest("measure", 2).stats[STAT_IDS.integrated]).toBeNull();
  expect(latest("state", 2).elapsedMs).toBe(3456);
  host.stopped = false;
  mount.rerender(<HardwareDisplayBridge />);
  await act(async () => native.control({ streamId: 2 }));
  expect(latest("state", 2).elapsedMs).toBe(3456);
  await frame(1);
  expect(latest("measure", 2).peak).toEqual([-24, -24]);
  expect(latest("measure", 2).stats[STAT_IDS.integrated]).toBe(-16);
});

it("sends the stopped Workbench Level Meter checkpoint and its clear without new audio", async () => {
  host.retention = 0;
  host.stopped = true;
  native.control({ streamId: null });
  const intake = new FrameIntake({ live: true });
  host.liveIntakeRef.current = intake;
  reconcileLivePanels(intake, resolveDisplayConfig({ workspace }, { channels: 2 }), 1);
  intake.peakRuntime.ingest([-12, -13], [-4, -5]);
  render(<HardwareDisplayBridge />);
  await hello();
  expect(latest("panelData").data.peakEnvelope).toEqual([-12, -4, -1, -13, -5, -1]);
  await act(async () => {
    intake.peakRuntime.clearHold("meter");
    notifyPanelHoldClear("meter");
  });
  expect(latest("panelData").data.peakEnvelope).toEqual([-12, null, 0, -13, null, 0]);
});

function holdPanels(readGap = null) {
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
  const intake = new FrameIntake({ live: true, readGap });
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
  const loudFrame = capture(100, true);
  host.lastFrame = capture(1100, false);
  return { intake, spec, map, polar, loudFrame };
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

it("restores independent File peaks at late USB attachment without borrowing Desktop panel IDs", async () => {
  const { spec, map, polar, loudFrame } = holdPanels();
  const screen = host.workspace;
  Object.assign(screen.panelControlsById.spec, {
    spectrumPeakMarkers: true,
    spectrumXMinFreq: 250,
    spectrumXMaxFreq: 2000,
    linkFrequencyViewport: false,
  });
  const presets = chooseScreenPreset(screen);
  host.workspace = {
    ...screen,
    panelControlsById: {
      spec: { ...screen.panelControlsById.spec, spectrumXMaxFreq: 600, spectrumMaxHold: "off" },
      map: { ...screen.panelControlsById.map, stereoMapMaxHold: "off" },
      polar: { ...screen.panelControlsById.polar, vectorscopePolarLevelMaxHold: "off" },
    },
  };
  const desktop = resolveDisplayConfig({ workspace: host.workspace }, { channels: 2 });
  const intake = new FrameIntake();
  const instruments = createFileViewInstruments(intake, fileSubscriptions(desktop));
  const finalFrame = host.lastFrame;
  for (const frame of [loudFrame, finalFrame]) {
    const spectrum = frame.spectrumResultsByKey[spec];
    spectrum.smoothDb = [-90, -90, frame === loudFrame ? -15 : -65, -90];
    intake.pushVisualHistRow(
      {
        ...frame.visualHistTick,
        spectrumByKey: frame.spectrumResultsByKey,
        stereoMapByKey: frame.stereoMapResultsByKey,
      },
      100,
      48000
    );
  }
  host.sourceMode = "file";
  instruments.advance();
  host.file = {
    ...file,
    intake,
    instruments,
    displayAudio: { ...file.displayAudio, ...finalFrame },
  };
  const mount = render(<HardwareDisplayBridge presets={presets} />);
  await hello();
  const trace = messages()
    .reverse()
    .find((m) => m.curves?.line && m.data?.peakText);
  expect.soft(trace?.data.peakText).toEqual(["1.00 kHz"]);
  expect.soft(panelCurves(1, "fill")?.fill?.[2]).toBe(245);
  expect.soft(panelCurves(1, "holdA")?.holdA).toEqual([254, 254, 254, 254]);
  expect.soft(Math.max(...(panelCurves(1, "level")?.hold ?? []))).toBe(254);
  expect(instruments.livePanelPeaks.read("spec", spec).tracker.peaks).toEqual([]);
  expect(instruments.livePanelPeaks.read("map", map)).toBeNull();
  expect(instruments.livePanelPeaks.read("polar", polar).held).toBeNull();
  expect(instruments.liveSpectrumHolds.read("spec", spec, "hold")).toBeNull();
  await emit({ state: "disconnected" });
  host.devices = [];
  host.workspace = screen;
  const follow = createFileViewInstruments(
    intake,
    fileSubscriptions(resolveDisplayConfig({ workspace: screen }, { channels: 2 }))
  );
  follow.advance();
  host.file = { ...host.file, instruments: follow };
  await act(async () => mount.rerender(<HardwareDisplayBridge presets={presets} />));
  await hello(2);
  expect(panelCurves(2, "fill").fill[2]).toBe(245);
  expect(panelCurves(2, "holdA").holdA[0]).toBe(254);
  expect(Math.max(...panelCurves(2, "level").hold)).toBe(254);
});

it("publishes File Hold settings and completed trackers while analysis keeps appending", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { loudFrame } = holdPanels();
    const intake = new FrameIntake();
    const rows = [];
    host.sourceMode = "file";
    host.file = { ...file, intake, histSourceList: rows, displayAudio: loudFrame };
    const enabled = host.workspace;
    const controls = enabled.panelControlsById;
    host.workspace = {
      ...enabled,
      panelControlsById: {
        ...controls,
        map: { ...controls.map, stereoMapMaxHold: "off" },
      },
    };
    const subscribe = () =>
      createFileViewInstruments(
        intake,
        fileSubscriptions(resolveDisplayConfig({ workspace: host.workspace }, { channels: 2 }))
      );
    host.file.instruments = subscribe();
    const mount = render(<HardwareDisplayBridge />);
    await hello();
    const mapHold = () =>
      latest("config").panels.find((p) => p.module === "stereo-map").controls.hold;
    expect(mapHold()).toBe(false);
    host.workspace = enabled;
    const instruments = subscribe();
    host.file.instruments = instruments;
    const rerender = async (ms) => {
      now += ms;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
        mount.rerender(<HardwareDisplayBridge />);
      });
    };
    for (let i = 0; i < 8; i++) {
      rows.push({ timestampMs: 100 * (i + 1) });
      await rerender(50);
    }
    expect(mapHold()).toBe(true);
    intake.pushVisualHistRow(
      {
        ...loudFrame.visualHistTick,
        spectrumByKey: loudFrame.spectrumResultsByKey,
        stereoMapByKey: loudFrame.stereoMapResultsByKey,
      },
      100,
      48000
    );
    host.file.displayAudio = { ...loudFrame };
    await rerender(50);
    instruments.advance();
    host.file.instruments = { ...instruments };
    await rerender(1);
    await rerender(40);
    expect(panelCurves(1, "line").fill[0]).toBe(245);
    expect(panelCurves(1, "holdA").holdA[0]).toBe(254);
    expect(Math.max(...panelCurves(1, "level").hold)).toBe(254);
  } finally {
    vi.useRealTimers();
  }
});

it("follows pre-attachment Workbench holds and panel clears without another USB frame", async () => {
  host.retention = 0;
  const { intake, spec, map, polar } = holdPanels();
  render(<HardwareDisplayBridge />);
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
  render(<HardwareDisplayBridge />);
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
  render(<HardwareDisplayBridge />);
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

function chooseScreenPreset(layout) {
  const preset = {
    ...layout,
    id: "screen",
    name: "Monitor",
    panelPresentation: { workspace: { hideAxesAndLabels: true } },
    loudnessProfileActive: "profile:reference",
  };
  const presets = { list: [preset], blocked: false };
  host.profiles = [{ id: "reference", referenceLufs: -20, rules: [] }];
  const { presetId, current } = selectDisplayPreset(preset.id, {
    ...presets,
    profiles: host.profiles,
  });
  host.devices = [{ displayId: "usb", view: { presetId, current } }];
  return presets;
}

it("sends the saved active tab, keeps hidden analysis and follows the shared File and Snapshot", async () => {
  const presets = chooseScreenPreset({
    ...workspace,
    tree: { type: "leaf", tabs: ["meter", "spec"], activeTab: "meter" },
    panelOrder: ["meter", "spec"],
    panelsById: { meter: { moduleId: "levelMeter" }, spec: { moduleId: "spectrum" } },
  });
  const mount = render(<HardwareDisplayBridge presets={presets} />);
  native.record(observation(1, 100, -3), observation(2, 200), observation(4, 800));
  native.select(selection(1, 100));
  await hello();
  const client = native.clients[0];
  expect(client.requests.spectrum).toHaveLength(1);
  expect(latest("config").axes).toBe(false);
  expect(latest("config").panels[0].controls.holdNeutral).toBe(true);
  expect(latest("config").panels.map((p) => p.module)).toEqual(["levelMeter"]);
  expect(latest("measure").peak).toEqual([-3, -3]);
  expect(latest("state").snapshotMs).toBe(100);
  await act(async () => native.select(selection(2)));
  host.sourceMode = "file";
  host.workspace = { ...workspace, fullscreenId: "graph" };
  await act(async () => mount.rerender(<HardwareDisplayBridge presets={presets} />));
  expect(latest("config").panels.map((p) => p.module)).toEqual(["levelMeter"]);
  expect(latest("measure").peak).toEqual([-42, -43]);
  await action(1, "liveClear");
  expect(host.clear).not.toHaveBeenCalled();
  host.sourceMode = "live";
  await act(async () => mount.rerender(<HardwareDisplayBridge presets={presets} />));
  await frame(5);
  await action(1, "liveStop");
  expect(host.transport).toHaveBeenCalledWith("stopLive");
  host.devices = [];
  await act(async () => mount.rerender(<HardwareDisplayBridge presets={presets} />));
  expect(client.requests).toBeNull();
  expect(latest("config").axes).toBe(true);
  expect(latest("config").panels.map((p) => p.module)).toEqual(["loudness"]);
  expect(host.attach).toHaveBeenCalledOnce();
});

it("restores an independent board's own Holds without borrowing or clearing Desktop's", async () => {
  host.retention = 0;
  const { loudFrame } = holdPanels();
  const quietFrame = {
    ...host.lastFrame,
    timestampMs: 1,
    visualHistTick: { ...host.lastFrame.visualHistTick, timestampMs: 1 },
  };
  const presets = chooseScreenPreset(host.workspace);
  native.state({ bandGridCentersHz: loudFrame.bandGridCentersHz });
  const mount = render(<HardwareDisplayBridge presets={presets} />);
  async function changeHost(update) {
    Object.assign(host, update);
    await act(async () => mount.rerender(<HardwareDisplayBridge presets={presets} />));
  }
  await hello();
  await frame(1, quietFrame);
  expect(panelCurves(1, "line").fill).toEqual([94, 94, 94, 94]);
  await frame(2, {
    ...loudFrame,
    timestampMs: 900,
    visualHistTick: { ...loudFrame.visualHistTick, timestampMs: 900 },
  });
  await frame(3, host.lastFrame);
  expectEarlierHolds(1);
  await emit({ state: "disconnected" });
  expect(native.clients[0].detach).toHaveBeenCalledOnce();
  await hello(2);
  await frame(4, host.lastFrame);
  expectEarlierHolds(2);
  await act(async () => notifyPanelHoldClear("spec"));
  expectEarlierHolds(2);
  await changeHost({ enabled: false });
  expect(native.clients[1].detach).toHaveBeenCalledOnce();
  await changeHost({ enabled: true });
  await hello(3);
  await frame(5, host.lastFrame);
  expectEarlierHolds(3);
  const fan = panelCurves(3, "level").level;
  expect(Math.max(...fan)).toBeGreaterThan(0);
  await changeHost({ stopped: true });
  await act(async () => native.control({ streamId: null }));
  await changeHost({ enabled: false });
  await changeHost({ enabled: true });
  await hello(4);
  expectEarlierHolds(4);
  expect(panelCurves(4, "level").level).toEqual(fan);
  await emit({ state: "disconnected" });
  await changeHost({ stopped: false });
  native.control({ streamId: 2, measurementId: 2, resetVersion: 2 });
  await hello(5);
  await frame(1, host.lastFrame);
  expect(panelCurves(5, "line").fill).toEqual([94, 94, 94, 94]);
});

it("keeps Desktop and its read-only Web guest together while USB uses another Preset", async () => {
  const presets = chooseScreenPreset({
    ...workspace,
    tree: { type: "leaf", tabs: ["meter", "graph"], activeTab: "meter" },
  });
  const desktop = {
    ...workspace,
    panelsById: {
      meter: { id: "meter", moduleId: "levelMeter" },
      graph: { id: "graph", moduleId: "loudness" },
    },
  };
  const settings = { workspace: desktop, historyRetentionSec: 60, running: true };
  const reader = await openLiveReader({ attach: native.attach, settings, publish: vi.fn() });
  try {
    host.liveIntakeRef.current = reader.read().intake;
    const mount = render(<HardwareDisplayBridge presets={presets} />);
    await hello();
    const first = observation(1, 100, -6);
    first.frame.precisionLimited = 1;
    first.frame.loudnessHistTick.precisionLimited = 1;
    native.record(first, observation(2), observation(3), observation(4, 800, -16));
    native.clients[0].send(1, 4);
    await frame(4);
    const hook = renderHook(() => useDisplayData(displayReaderInputs(reader.read(), settings)));
    const guest = createViewReceiver();
    const state = displayLayout(desktop, { width: 800, height: 480, dividerPx: 4 });
    const readWeb = (generation) => {
      hook.rerender();
      const { data } = hook.result.current;
      const setup = projectConfig(state, data, {});
      const { frame, history } = projectView(setup, data);
      return guest(
        decodePacket(
          encodePacket({
            generation,
            config: setup.config,
            frame,
            ...historyPage(history, new Map()).packet,
          })
        )
      );
    };
    const web = readWeb(1);
    const integrated = (view) =>
      view.metricsData.statsMetrics.find((m) => m.id === "integrated").value;
    expect(integrated(web)).toBe("-16.0");
    expect(web.state.panelOrder).toEqual(["meter", "graph"]);
    expect(web.historyData.selectSnapshot).toBeUndefined();
    expect(web.frameData.displayAudio.peakDb).toEqual([-16, -16]);
    expect(latest("config").panels).toHaveLength(1);
    expect(latest("measure").peak).toEqual(web.frameData.displayAudio.peakDb);
    expect(latest("state").elapsedMs).toBe(800);
    await act(async () => native.select(selection(1, 100)));
    const frozen = readWeb(2);
    expect(frozen.historyData.selectedMediaTimestampMs).toBe(100);
    expect(latest("state").snapshotMs).toBe(100);
    // Seek inside the 14 ms Measure budget. No later Live frame will wake USB.
    await vi.waitFor(() => expect(latest("measure").peak).toEqual([-6, -6]), { timeout: 300 });
    expect(frozen.frameData.displayAudio.peakDb).toEqual([-6, -6]);
    expect(integrated(hook.result.current.data)).toBe("≈-16.0");
    expect(integrated(frozen)).toBe("≈-16.0");
    expect(latest("measure").stats[STAT_IDS.integrated]).toBeNull();
    await act(async () => native.select(selection(2)));
    expect(integrated(readWeb(3))).toBe("-16.0");
    await vi.waitFor(() => expect(latest("measure").stats[STAT_IDS.integrated]).toBe(-16));
    expect(native.clients).toHaveLength(2);
    mount.unmount();
    expect(native.clients[1].detach).toHaveBeenCalledOnce();
    expect(native.clients[0].detach).not.toHaveBeenCalled();
  } finally {
    await reader.detach();
  }
});

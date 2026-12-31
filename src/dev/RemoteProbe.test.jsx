/** @vitest-environment jsdom */
import { act, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DEFAULT_PRESET } from "../lib/defaultPreset.js";
import { readerSession, observation } from "../testing/readerSession.js";
import { createViewReceiver } from "../webDisplay/receiveView.js";
import { decodePacket } from "../webDisplay/wire.js";
import RemoteProbe from "./RemoteProbe.jsx";
import PersonalDisplay from "../remoteDisplay/PersonalDisplay.jsx";
import { normalizePanelPresentation } from "../lib/panelPresentation.js";

const host = vi.hoisted(() => ({
  status: vi.fn(),
  personal: vi.fn(),
  action: vi.fn(),
  attach: vi.fn(),
  connect: vi.fn(),
  liveIntakeRef: { current: null },
  selection: { mode: "live" },
  profiles: [],
  publish: vi.fn(),
}));
vi.mock("../ipc/remoteDisplay.js", () => ({
  observePersonalDisplay: () => {},
  useRemoteStatus: host.status,
  publishPersonalDisplay: host.personal,
  remoteAction: host.action,
}));
vi.mock("../components/RemoteDisplaySharing.jsx", () => ({ CableApproval: () => null }));
vi.mock("../ipc/liveReader.js", () => ({ attachLiveReader: host.attach }));
vi.mock("../ipc/remoteProbe.js", () => ({
  observeRemoteProbe: (update) => {
    host.connect.mockImplementation(update);
  },
  publishRemoteProbe: host.publish,
}));
vi.mock("../theme/customThemesRepo.js", () => ({ listCustomThemes: () => ({}) }));
vi.mock("../theme/themeRuntime.js", () => ({
  themeRuntime: { getSnapshot: () => null, subscribe: () => () => {} },
}));
vi.mock("../runtime/DisplaySnapshotContext.jsx", () => ({
  useStoppedDisplay: () => null,
  useFileDisplay: () => null,
}));
vi.mock("../runtime/MeterRuntimeContext.jsx", () => ({
  useMeterRuntime: () => ({
    sourceMode: "live",
    running: true,
    liveLifecycle: "running",
    liveIntakeRef: host.liveIntakeRef,
    liveClearTarget: () => ({ selection: host.selection }),
  }),
  useMeterDisplayState: () => ({ selectedOffset: -1 }),
}));
vi.mock("../runtime/SourceActionsContext.jsx", () => ({
  useSourceActions: () => ({ canClear: true, fileImport: { importBusy: false } }),
}));
vi.mock("../runtime/AnalysisSessionContext.jsx", () => ({ useAnalysisSession: () => ({}) }));
vi.mock("../hooks/LoudnessProfileContext.jsx", () => ({
  useLoudnessProfile: () => ({ profiles: host.profiles, document: null }),
}));
vi.mock("../settings/SettingsContext.jsx", () => ({
  useAppSettings: () => ({ historyRetentionSec: 60, interfaceSize: "default" }),
}));

it("subscribes to a saved Spectrum without borrowing a desktop panel or restarting the baseline on each reading", async () => {
  const session = readerSession();
  host.attach.mockImplementation(session.attach);
  const receive = createViewReceiver();
  const packets = [];
  let view;
  host.publish.mockImplementation(async (_, packet) => {
    if (packet) {
      const decoded = decodePacket(packet);
      packets.push(decoded);
      view = receive(decoded);
    }
    return [1];
  });
  const preset = {
    ...DEFAULT_PRESET,
    name: "Extra panel",
    tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
    panelOrder: ["spectrum"],
    panelsById: { spectrum: DEFAULT_PRESET.panelsById.spectrum },
  };
  const list = [preset];
  const ui = render(<RemoteProbe presets={{ list }} />);
  try {
    act(() => host.connect("Missing"));
    expect(host.attach).not.toHaveBeenCalled();
    ui.rerender(<RemoteProbe presets={{ list, blocked: true }} />);
    act(() => host.connect(preset.name));
    expect(host.attach).not.toHaveBeenCalled();
    ui.rerender(<RemoteProbe presets={{ list: [preset, { ...preset, id: "other" }] }} />);
    expect(host.attach).not.toHaveBeenCalled();
    ui.rerender(<RemoteProbe presets={{ list }} />);
    await waitFor(() => expect(session.clients).toHaveLength(1));
    const client = session.clients[0];
    expect(client.requests.spectrum).toHaveLength(1);
    for (const i of [1, 2]) {
      session.record(observation(i, i * 100, -10 - i));
      await act(async () => client.send(i));
      await waitFor(() => expect(view?.frameData.displayAudio.peakDb[0]).toBe(-10 - i));
    }
    expect(view.state.panelOrder).toEqual(["spectrum"]);
    expect(packets.filter((p) => p.config)).toHaveLength(1);
    expect(session.attach).toHaveBeenCalledTimes(1);
    act(() => host.connect(null));
    await waitFor(() => expect(client.detach).toHaveBeenCalledTimes(1));
  } finally {
    ui.unmount();
  }
});

it("keeps one reader while a paired display switches between a private Preset and the desktop", async () => {
  const session = readerSession();
  host.attach.mockImplementation(session.attach);
  host.action.mockResolvedValue(null);
  const setups = [];
  host.personal.mockImplementation(async (revision, _, packet) => {
    const decoded = packet && decodePacket(packet);
    if (decoded?.config)
      setups.push({ revision, setup: decoded.config, dashboard: decoded.dashboard });
    return [1];
  });
  function single(moduleId) {
    return {
      ...DEFAULT_PRESET,
      id: moduleId,
      name: "Private " + moduleId,
      tree: { type: "leaf", tabs: [moduleId], activeTab: moduleId },
      panelOrder: [moduleId],
      panelsById: { [moduleId]: DEFAULT_PRESET.panelsById[moduleId] },
    };
  }
  const workspace = single("loudness");
  const list = [single("spectrum")];
  const presentation = normalizePanelPresentation(null);
  const first = {
    connection: "first",
    revision: "a",
    path: "USB",
    selected: null,
    paired: true,
    controls: { ticket: "test" },
  };
  function scene(status, blocked = false, library = list) {
    host.status.mockReturnValue({
      running: true,
      devices: [{ generation: "first", assigned: true, display: status }],
    });
    return (
      <PersonalDisplay
        sourceLabel="Studio"
        showSummary={false}
        presets={{ list: library, blocked }}
        workspace={workspace}
        panelPresentation={presentation}
      />
    );
  }
  const ui = render(scene(first));
  try {
    await waitFor(() => expect(session.clients).toHaveLength(1));
    const reader = session.clients[0];
    async function frame(n) {
      session.record(observation(n));
      await act(async () => reader.send(n));
    }
    await frame(1);
    await waitFor(() => expect(setups.at(-1)?.setup.state.panelOrder).toEqual(["loudness"]));
    expect(setups.at(-1).dashboard).toMatchObject({
      labels: { footer: { sourceLabel: "Studio" }, summary: null },
      ticket: "test",
      transport: { canClear: true, state: { actionKind: "stopLive" } },
    });
    expect(setups.at(-1).setup.remote.choices).toEqual([
      { id: "spectrum", name: "Private spectrum" },
    ]);
    const request = { token: "req", preset: "spectrum" };
    ui.rerender(scene({ ...first, request }, true));
    expect(host.action).toHaveBeenLastCalledWith("reject", "req");
    expect(reader.requests).toBeNull();
    ui.rerender(scene({ ...first, request: { token: "allowed", preset: "spectrum" } }));
    expect(host.action).toHaveBeenLastCalledWith("accept", "allowed");
    const changed = { ...first, revision: "b", selected: "spectrum" };
    ui.rerender(scene(changed));
    await waitFor(() => expect(reader.requests.spectrum).toHaveLength(1));
    await frame(2);
    await waitFor(() => expect(setups.at(-1)?.setup.state.panelOrder).toEqual(["spectrum"]));
    expect(setups.at(-1).dashboard.labels.footer.activePresetName).toBe("Private spectrum");
    expect(
      setups
        .filter((item) => item.revision === "b")
        .every(
          (item) =>
            item.setup.remote.selected === "spectrum" &&
            item.setup.state.panelOrder[0] === "spectrum"
        )
    ).toBe(true);
    ui.rerender(scene({ ...changed, path: "Wi-Fi" }, false, []));
    await waitFor(() => expect(setups.at(-1)?.setup.remote.detached).toBe(true));
    expect(setups.at(-1).setup.state.panelOrder).toEqual(["spectrum"]);
    ui.rerender(scene({ ...first, revision: "c" }));
    await waitFor(() => expect(reader.requests).toBeNull());
    await frame(3);
    await waitFor(() => expect(setups.at(-1)?.setup.state.panelOrder).toEqual(["loudness"]));
    expect(workspace).toEqual(single("loudness"));
    expect(session.attach).toHaveBeenCalledTimes(1);
    ui.rerender(scene({ ...first, path: null }));
    await waitFor(() => expect(reader.detach).toHaveBeenCalledTimes(1));
    ui.rerender(scene(changed, false, []));
    expect(host.action).toHaveBeenLastCalledWith("fallback", "b");

    const both = scene(first);
    const tablet = {
      generation: "tablet",
      assigned: true,
      display: { ...first, connection: "tablet" },
    };
    const phone = {
      generation: "phone",
      assigned: true,
      display: { ...changed, connection: "phone" },
    };
    host.status.mockReturnValue({ running: true, devices: [tablet, phone] });
    ui.rerender(both);
    await waitFor(() => expect(session.clients).toHaveLength(3));
    const [, follow, privateView] = session.clients;
    expect(follow.requests).toBeNull();
    expect(privateView.requests.spectrum).toHaveLength(1);
    const one = scene(changed);
    host.status.mockReturnValue({ running: true, devices: [phone] });
    ui.rerender(one);
    await waitFor(() => expect(follow.detach).toHaveBeenCalledTimes(1));
    expect(privateView.detach).not.toHaveBeenCalled();

    // The saved view is not in memory on a fresh connection during a draft.
    const reconnect = { ...changed, connection: "reconnected", revision: "reconnect" };
    host.action.mockClear();
    ui.rerender(scene(reconnect, true, []));
    await waitFor(() => expect(session.clients).toHaveLength(4));
    const resumed = session.clients[3];
    expect(resumed.requests).toBeNull();
    session.record(observation(4));
    await act(async () => resumed.send(4));
    await waitFor(() => expect(setups.at(-1)?.revision).toBe("reconnect"));
    expect(setups.at(-1).setup.state.panelOrder).toEqual(["loudness"]);
    expect(setups.at(-1).setup.remote).toMatchObject({ blocked: true, selected: null });
    expect(host.action).not.toHaveBeenCalled();
    ui.rerender(scene(reconnect));
    await waitFor(() => expect(resumed.requests.spectrum).toHaveLength(1));
    session.record(observation(5));
    await act(async () => resumed.send(5));
    await waitFor(() => expect(setups.at(-1).setup.remote.selected).toBe("spectrum"));
    expect(setups.at(-1).setup.state.panelOrder).toEqual(["spectrum"]);
    expect(host.action).not.toHaveBeenCalled();
    expect(workspace).toEqual(single("loudness"));
    expect(resumed.detach).not.toHaveBeenCalled();
  } finally {
    ui.unmount();
  }
});

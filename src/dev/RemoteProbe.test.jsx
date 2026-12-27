/** @vitest-environment jsdom */
import { act, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DEFAULT_PRESET } from "../lib/defaultPreset.js";
import { readerSession, observation } from "../testing/readerSession.js";
import { createViewReceiver } from "../webDisplay/receiveView.js";
import { decodePacket } from "../webDisplay/wire.js";
import RemoteProbe from "./RemoteProbe.jsx";

const host = vi.hoisted(() => ({
  attach: vi.fn(),
  connect: vi.fn(),
  liveIntakeRef: { current: null },
  profiles: [],
  publish: vi.fn(),
}));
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
  useMeterRuntime: () => ({ sourceMode: "live", running: true, liveIntakeRef: host.liveIntakeRef }),
}));
vi.mock("../runtime/SourceActionsContext.jsx", () => ({ useSourceActions: () => ({}) }));
vi.mock("../runtime/AnalysisSessionContext.jsx", () => ({ useAnalysisSession: () => ({}) }));
vi.mock("../hooks/LoudnessProfileContext.jsx", () => ({
  useLoudnessProfile: () => ({ profiles: host.profiles }),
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

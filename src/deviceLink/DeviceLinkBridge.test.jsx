/** @vitest-environment jsdom */
import { act, render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DeviceLinkBridge } from "./DeviceLinkBridge.jsx";

const link = vi.hoisted(() => ({
  listen: vi.fn(async (_handler) => () => {}),
  adopt: vi.fn(),
  send: vi.fn(),
}));

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/deviceLink.js", () => ({
  onDeviceLinkEvent: link.listen,
  startDeviceLink: async () => {},
  stopDeviceLink: async () => {},
  createDeviceLinkSender: (id) => async (message) => link.send(id, message),
}));
vi.mock("./hardwareDisplayStore.js", () => ({
  ownWorkspaceId: () => "main",
  rememberDisplayTrial: link.adopt,
  rememberDisplayModel: () => true,
}));
vi.mock("./useHardwareDisplay.js", () => ({
  useHardwareDisplaySetting: () => ({
    hardwareDisplay: { enabled: true, workbenchId: "main", displayId: null, trialId: "trial" },
  }),
  useRuntimeInstances: () => [],
}));
vi.mock("../lib/runtimeRole.js", () => ({ useCoordinatorRole: () => true }));

// A stopped workbench with an empty layout still sends a Config on connection.
vi.mock("../runtime/DisplaySnapshotContext.jsx", () => ({
  useDisplaySnapshot: () => ({ histSourceList: [] }),
}));
vi.mock("../runtime/MeterRuntimeContext.jsx", () => ({
  useMeterRuntimeAssembly: () => ({
    display: { clock: { getElapsedMs: () => 0 } },
    routing: { intakeRef: { current: null } },
  }),
  useMeterRuntime: () => ({ running: false, sourceMode: "live" }),
  useMeterDisplayState: () => ({ selectedOffset: -1 }),
}));
vi.mock("../runtime/SourceActionsContext.jsx", () => ({
  useSourceActions: () => ({ fileImport: { importBusy: false } }),
}));
vi.mock("../workspace/WorkspaceContext.jsx", () => ({
  useWorkspaceStore: () => ({ state: { tree: null, panelsById: {}, panelControlsById: {} } }),
}));
vi.mock("../hooks/LoudnessProfileContext.jsx", () => ({ useLoudnessProfile: () => ({}) }));
vi.mock("../hooks/WindowChromeContext.jsx", () => ({ useWindowChrome: () => ({}) }));
vi.mock("../runtime/AnalysisSessionContext.jsx", () => ({ useAnalysisSession: () => ({}) }));
vi.mock("../settings/SettingsContext.jsx", () => ({ useAppSettings: () => ({}) }));
vi.mock("../theme/useResolvedTheme.js", () => ({ useResolvedTheme: () => ({}) }));

beforeEach(() => {
  vi.clearAllMocks();
});

function pendingTrial() {
  let confirm;
  const adoption = new Promise((resolve) => {
    confirm = () => resolve(true);
  });
  link.adopt.mockReturnValueOnce(adoption);
  render(<DeviceLinkBridge />);
  const receive = link.listen.mock.lastCall[0];
  const connected = { state: "connected", hello: { deviceId: "display" } };
  receive({ ...connected, connectionId: 1, trialId: "trial" });
  expect(link.adopt).toHaveBeenCalledWith("trial", 1);
  return {
    confirm: () =>
      act(async () => {
        confirm();
      }),
    clear: () => receive({ state: "action", action: { request: 7, action: "liveClear" } }),
    disconnect: () => receive({ state: "disconnected" }),
    reconnect: () => receive({ ...connected, connectionId: 2 }),
  };
}

it("starts delivery after the current display trial succeeds", async () => {
  const trial = pendingTrial();
  expect(link.send).not.toHaveBeenCalled();
  await trial.confirm();
  expect(link.send).toHaveBeenCalledWith(1, expect.objectContaining({ type: "config" }));
});

it("ignores a delayed trial confirmation after disconnect and accepts a fresh connection", async () => {
  const trial = pendingTrial();
  trial.disconnect();
  await trial.confirm();
  expect(link.send).not.toHaveBeenCalled();
  trial.reconnect();
  expect(link.send).toHaveBeenCalledWith(2, expect.objectContaining({ type: "config" }));
});

it("keeps the newer connection when the first trial resolves last", async () => {
  const trial = pendingTrial();
  trial.reconnect();
  await trial.confirm();
  expect(link.send).toHaveBeenCalledWith(2, expect.objectContaining({ type: "config" }));
  expect(link.send).not.toHaveBeenCalledWith(1, expect.anything());
  trial.clear();
  expect(link.send).toHaveBeenCalledWith(
    2,
    expect.objectContaining({
      type: "actionResult",
      request: 7,
      outcome: 1,
      message: "Nothing to clear",
    })
  );
});

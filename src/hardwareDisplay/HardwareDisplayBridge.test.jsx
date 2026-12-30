/** @vitest-environment jsdom */
import { StrictMode } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { readerSession } from "../testing/readerSession.js";
import { HardwareDisplayBridge } from "./HardwareDisplayBridge.jsx";

const settings = vi.hoisted(() => ({ historyRetentionSec: 60, interfaceSize: "default" }));

const link = vi.hoisted(() => ({
  attach: vi.fn(),
  start: vi.fn(async () => {}),
  listen: vi.fn(async (_handler) => () => {}),
  adopt: vi.fn(),
  switchDisplay: vi.fn(),
  send: vi.fn(),
}));

vi.mock("../ipc/liveReader.js", () => ({ attachLiveReader: link.attach }));
vi.mock("./protocol/themeColor.js", async (load) => ({
  ...(await load()),
  createThemeColorResolver: () => () => 0,
}));
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/hardwareDisplay.js", () => ({
  onHardwareDisplayEvent: link.listen,
  startHardwareDisplay: link.start,
  stopHardwareDisplay: async () => {},
  createHardwareDisplaySender: (id) => async (message) => link.send(id, message),
}));
vi.mock("./hardwareDisplayStore.js", () => ({
  ownWorkspaceId: () => "main",
  rememberDisplayTrial: link.adopt,
  rememberDisplayModel: () => true,
  switchToRememberedDisplay: link.switchDisplay,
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
  useStoppedDisplay: () => null,
  useFileDisplay: () => null,
}));
vi.mock("../runtime/MeterRuntimeContext.jsx", () => {
  const liveIntakeRef = { current: null };
  const selection = { mode: "live" };
  return {
    useMeterRuntime: () => ({
      running: false,
      sourceMode: "live",
      liveIntakeRef,
      liveClearTarget: () => ({ selection }),
    }),
  };
});
vi.mock("../runtime/SourceActionsContext.jsx", () => ({
  useSourceActions: () => ({ fileImport: { importBusy: false } }),
}));
const workspace = { tree: null, panelsById: {}, panelControlsById: {}, panelOrder: [] };
vi.mock("../workspace/WorkspaceContext.jsx", () => ({
  useWorkspaceStore: () => ({ state: workspace }),
}));
vi.mock("../hooks/LoudnessProfileContext.jsx", () => ({ useLoudnessProfile: () => ({}) }));
vi.mock("../hooks/WindowChromeContext.jsx", () => ({ useWindowChrome: () => ({}) }));
vi.mock("../runtime/AnalysisSessionContext.jsx", () => ({ useAnalysisSession: () => ({}) }));
vi.mock("../settings/SettingsContext.jsx", () => ({
  useAppSettings: () => settings,
}));
vi.mock("../theme/useResolvedTheme.js", () => ({ useResolvedTheme: () => ({}) }));

beforeEach(() => {
  vi.clearAllMocks();
  settings.interfaceSize = "default";
  link.attach.mockImplementation(readerSession().attach);
});

function pendingTrial(extra = {}) {
  let confirm;
  const adoption = new Promise((resolve) => {
    confirm = () => resolve(true);
  });
  link.adopt.mockReturnValueOnce(adoption);
  render(<HardwareDisplayBridge />);
  const receive = link.listen.mock.lastCall[0];
  const connected = { state: "connected", hello: { deviceId: "display", ...extra } };
  receive({ ...connected, connectionId: 1, trialId: "trial" });
  expect(link.adopt).toHaveBeenCalledWith("trial", 1);
  return {
    confirm: () =>
      act(async () => {
        confirm();
      }),
    clear: () =>
      receive({ state: "action", connectionId: 2, action: { request: 7, action: "liveClear" } }),
    disconnect: () => receive({ state: "disconnected" }),
    reconnect: () => receive({ ...connected, connectionId: 2 }),
  };
}

it("negotiates the dashboard only on the adopted connection", async () => {
  const trial = pendingTrial({
    dashboard: true,
    sharedTypography: true,
    interfaceSizing: true,
    body: [1016, 540],
    resolution: [1024, 600],
    gap: 4,
  });
  expect(link.send).not.toHaveBeenCalled();
  await trial.confirm();
  expect(link.send).toHaveBeenCalledWith(
    1,
    expect.objectContaining({
      type: "config",
      dashboard: { rows: [0, 34, 0, 1], labels: expect.any(Array) },
      theme: expect.objectContaining({ readyBorder: 0, liveSurface: 0, snapshotBorder: 0 }),
    })
  );
});

it.each([
  [false, [15, 15, 17, 18, 17, 24, 32]],
  [true, [15, 15, 18, 18, 18, 24, 32]],
])(
  "sends an accepted Extra Large size tuple with dashboard support %s",
  async (dashboard, sizes) => {
    settings.interfaceSize = "extra-large";
    const trial = pendingTrial({
      ...(dashboard && { dashboard }),
      sharedTypography: true,
      interfaceSizing: true,
      body: [1016, 540],
      resolution: [1024, 600],
      gap: 4,
    });
    await trial.confirm();
    expect(link.send).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: "config", interfaceSizes: sizes })
    );
  }
);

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
  await act(async () => trial.reconnect());
  expect(link.send).toHaveBeenCalledWith(2, expect.objectContaining({ type: "config" }));
});

it("keeps the newer connection when the first trial resolves last", async () => {
  const trial = pendingTrial();
  await act(async () => trial.reconnect());
  await trial.confirm();
  expect(link.send).toHaveBeenCalledWith(2, expect.objectContaining({ type: "config" }));
  expect(link.send).not.toHaveBeenCalledWith(1, expect.anything());
  await act(async () => trial.clear());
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

it("withdraws a pending automatic switch when the original display reconnects", async () => {
  const mounted = render(<HardwareDisplayBridge />);
  const receive = link.listen.mock.lastCall[0];
  const replacement = { missing: "original", candidate: "remembered" };
  await act(async () => receive({ state: "searching", code: "notFound", replacement }));
  const [hint, stillSearching] = link.switchDisplay.mock.lastCall;
  expect(hint).toEqual(replacement);
  expect(stillSearching()).toBe(true);
  await act(async () =>
    receive({ state: "connected", connectionId: 4, hello: { deviceId: "original" } })
  );
  expect(stillSearching()).toBe(false);
  expect(link.send).toHaveBeenCalledWith(4, expect.objectContaining({ type: "config" }));
  mounted.unmount();
});

it("starts the link only once after the surviving Strict Mode listener is ready", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const retired = vi.fn();
  const current = vi.fn();
  link.listen
    .mockImplementationOnce(async () => retired)
    .mockImplementationOnce(async () => {
      await pending;
      return current;
    });
  const mounted = render(
    <StrictMode>
      <HardwareDisplayBridge />
    </StrictMode>
  );
  await act(async () => {});
  expect(retired).toHaveBeenCalledOnce();
  expect(link.start).not.toHaveBeenCalled();
  await act(async () => release());
  expect(link.start).toHaveBeenCalledOnce();
  mounted.unmount();
  expect(current).toHaveBeenCalledOnce();
});

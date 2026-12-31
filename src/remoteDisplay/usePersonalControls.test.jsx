/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, it, expect, vi } from "vitest";
import { remoteAction } from "../ipc/remoteDisplay.js";
import { usePersonalControls } from "./usePersonalControls.js";

const model = vi.hoisted(() => ({
  selection: { mode: "live" },
  meter: {},
  liveClearTarget: vi.fn(),
  measurementResetEpoch: 1,
  sourceMode: "live",
  canClear: true,
  onSourceTransportAction: vi.fn(),
  clearAll: vi.fn(),
}));
vi.mock("../ipc/remoteDisplay.js", () => ({ remoteAction: vi.fn() }));
vi.mock("../runtime/MeterRuntimeContext.jsx", () => ({
  useMeterRuntime: () => model,
  useMeterDisplayState: () => model,
}));
vi.mock("../runtime/SourceActionsContext.jsx", () => ({ useSourceActions: () => model }));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(model, {
    sourceMode: "live",
    liveLifecycle: "running",
    liveDeviceTransition: null,
    selectedOffset: -1,
    canClear: true,
    measurementResetEpoch: 1,
  });
  model.selection = { mode: "live" };
  model.liveClearTarget.mockImplementation(() => ({
    selection: model.selection,
    meter: model.meter,
  }));
  model.clearAll.mockResolvedValue(true);
  vi.mocked(remoteAction).mockResolvedValue(true);
});

function mount() {
  const status = { paired: true, path: "USB", revision: "view", controls: { ticket: "one" } };
  const hook = renderHook(() => usePersonalControls(status));
  const request = (action) => {
    status.controls.pending = { token: "request", scope: hook.result.current.scope, action };
    hook.rerender();
  };
  return { ...hook, status, request };
}

it.each([
  ["running", -1, "stopLive"],
  ["stopped", -1, "startLive"],
  ["running", 1, "returnToLive"],
  ["stopped", 1, "clear"],
])(
  "dispatches exactly once for %s at offset %i with %s",
  async (liveLifecycle, selectedOffset, action) => {
    Object.assign(model, { liveLifecycle, selectedOffset });
    const { request, rerender } = mount();
    await act(async () => request(action));
    rerender();
    expect(remoteAction).toHaveBeenNthCalledWith(1, "claimLive", "request");
    expect(remoteAction).toHaveBeenLastCalledWith("liveAccepted", "request");
    if (action === "clear") expect(model.clearAll).toHaveBeenCalledTimes(1);
    else {
      expect(model.onSourceTransportAction).toHaveBeenCalledTimes(1);
      expect(model.onSourceTransportAction).toHaveBeenCalledWith(action);
    }
  }
);

it.each([
  ["file", "running", -1, "clear"],
  ["file", "stopped", -1, "startLive"],
  ["live", "running", -1, "startLive"],
  ["live", "stopped", -1, "stopLive"],
  ["live", "stopping", -1, "clear"],
  ["live", "starting", -1, "stopLive"],
  ["live", "running", 2, "stopLive"],
  ["live", "running", -1, "returnToLive"],
  ["live", "running", -1, "chooseFile"],
])(
  "refuses %s %s at offset %i for %s",
  async (sourceMode, liveLifecycle, selectedOffset, action) => {
    Object.assign(model, { sourceMode, liveLifecycle, selectedOffset });
    const { request } = mount();
    await act(async () => request(action));
    expect(remoteAction).toHaveBeenLastCalledWith("liveRefused", "request");
    expect(model.onSourceTransportAction).not.toHaveBeenCalled();
    expect(model.clearAll).not.toHaveBeenCalled();
  }
);

it.each([
  "unmount",
  "reset",
  "revoke",
  "file",
  "clear disabled",
  "File before React",
  "new meter",
  "device change",
])("checks again after a native claim during %s", async (change) => {
  let resume;
  vi.mocked(remoteAction).mockReturnValueOnce(
    new Promise((resolve) => {
      resume = resolve;
    })
  );
  const { request, status, rerender, unmount } = mount();
  request("clear");
  if (change === "revoke") status.paired = false;
  if (change === "reset") model.measurementResetEpoch++;
  if (change === "file") model.sourceMode = "file";
  if (change === "clear disabled") model.canClear = false;
  if (change === "unmount") unmount();
  else rerender();
  if (change === "File before React") model.selection = { mode: "file" };
  if (change === "new meter") model.meter = {};
  if (change === "device change") {
    Object.assign(model, { liveDeviceTransition: "changing" });
    rerender();
  }
  await act(async () => resume(true));
  expect(model.clearAll).not.toHaveBeenCalled();
  expect(remoteAction).toHaveBeenLastCalledWith("liveRefused", "request");
});

it("leaves the Workbench untouched when the sharing session ended before claim", async () => {
  vi.mocked(remoteAction).mockResolvedValueOnce(false);
  const { request } = mount();
  await act(async () => request("clear"));
  expect(model.clearAll).not.toHaveBeenCalled();
  expect(remoteAction).toHaveBeenCalledTimes(1);
});

it("reports a failed reset without retrying it", async () => {
  model.clearAll.mockResolvedValueOnce(false);
  const { request } = mount();
  await act(async () => request("clear"));
  expect(model.clearAll).toHaveBeenCalledTimes(1);
  expect(remoteAction).toHaveBeenLastCalledWith("liveRefused", "request");
});

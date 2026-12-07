/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { listRuntimeInstances } from "../ipc/commands.js";
import {
  clearRetiredDisplayWorkbench,
  getDeviceLinkInfo,
  onDeviceLinkEvent,
} from "../ipc/deviceLink.js";
import { ownsCoordinatorResources } from "../lib/runtimeRole.js";
import { readHardwareDisplay } from "./hardwareDisplayStore.js";
import {
  useDeviceLinkInfo,
  useHardwareDisplayOverview,
  useRuntimeInstances,
} from "./useHardwareDisplay.js";

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/commands.js", () => ({ listRuntimeInstances: vi.fn() }));
vi.mock("../ipc/deviceLink.js", () => ({
  clearRetiredDisplayWorkbench: vi.fn(),
  getDeviceLinkInfo: vi.fn(),
  onDeviceLinkEvent: vi.fn(),
}));
vi.mock("../lib/runtimeRole.js", () => ({ ownsCoordinatorResources: vi.fn() }));
vi.mock("../persistence/index.js", () => ({ settingsStore: {} }));
vi.mock("./hardwareDisplayStore.js", () => ({ readHardwareDisplay: vi.fn() }));

it("asks the runtime to reconcile a missing choice only from the Main Workbench", async () => {
  vi.mocked(readHardwareDisplay).mockReturnValue({
    enabled: true,
    workbenchId: "original",
    workbenchName: null,
    displayId: null,
    displayModel: null,
  });
  vi.mocked(clearRetiredDisplayWorkbench).mockResolvedValue(undefined);
  const selected = { workspaceId: "original", displayName: "Playback (2)" };
  const replacement = { workspaceId: "new-id", displayName: "Playback (2)" };
  const main = { workspaceId: "default", displayName: "Playback" };
  vi.mocked(ownsCoordinatorResources).mockReturnValue(true);
  vi.mocked(listRuntimeInstances).mockResolvedValue([main, selected]);
  const { result, rerender } = renderHook((active) => useRuntimeInstances(active), {
    initialProps: true,
  });
  await waitFor(() => expect(result.current).toEqual([main, selected]));
  expect(clearRetiredDisplayWorkbench).not.toHaveBeenCalled();

  rerender(false);
  vi.mocked(listRuntimeInstances).mockResolvedValue([main, replacement]);
  vi.mocked(ownsCoordinatorResources).mockReturnValue(false);
  rerender(true);
  await waitFor(() => expect(result.current).toEqual([main, replacement]));
  expect(clearRetiredDisplayWorkbench).not.toHaveBeenCalled();

  rerender(false);
  vi.mocked(ownsCoordinatorResources).mockReturnValue(true);
  rerender(true);
  await waitFor(() =>
    expect(clearRetiredDisplayWorkbench).toHaveBeenCalledExactlyOnceWith("original")
  );

  rerender(false);
  vi.mocked(listRuntimeInstances).mockRejectedValue(new Error("Runtime inventory unavailable"));
  await act(async () => rerender(true));
  expect(result.current).toBeNull();
  expect(clearRetiredDisplayWorkbench).toHaveBeenCalledTimes(1);
});

it("recovers a missed Connected event and follows the board's reported screen state", async () => {
  let emit;
  vi.mocked(onDeviceLinkEvent).mockImplementation(async (listener) => {
    emit = listener;
    return () => {};
  });
  let info = {
    displayId: "board",
    running: true,
    status: { state: "opened", connectionId: undefined },
    screenOn: null,
  };
  vi.mocked(getDeviceLinkInfo).mockImplementation(async () => info);
  const { result } = renderHook(() => useDeviceLinkInfo(null));
  await waitFor(() => expect(result.current?.status.state).toBe("opened"));

  // A DeviceStatus heartbeat recovers the connection even if the UI missed Connected.
  info = { ...info, status: { state: "connected", connectionId: 10 }, screenOn: false };
  await act(async () =>
    emit({ state: "deviceStatus", connectionId: 10, status: { screenOn: false } })
  );
  expect(result.current.screenOn).toBe(false);

  // A delayed event from an earlier connection reads the current state, not the event's state.
  await act(async () =>
    emit({ state: "deviceStatus", connectionId: 9, status: { screenOn: true } })
  );
  expect(result.current.screenOn).toBe(false);
  info = { ...info, screenOn: true };
  await act(async () =>
    emit({ state: "deviceStatus", connectionId: 10, status: { screenOn: true } })
  );
  expect(result.current.screenOn).toBe(true);
});

it("leaves a saved choice alone in a build without Hardware Display", async () => {
  window.__PLVS_INITIAL_STATE__ = { hardwareDisplayAvailable: false };
  try {
    vi.mocked(listRuntimeInstances).mockClear();
    vi.mocked(clearRetiredDisplayWorkbench).mockClear();
    vi.mocked(ownsCoordinatorResources).mockReturnValue(true);
    const setting = {
      enabled: true,
      workbenchId: "retired",
      workbenchName: null,
      displayId: null,
      displayModel: null,
    };
    const { result } = renderHook(() => useHardwareDisplayOverview(setting));
    await act(async () => {});
    expect(result.current.instances).toBeNull();
    expect(listRuntimeInstances).not.toHaveBeenCalled();
    expect(clearRetiredDisplayWorkbench).not.toHaveBeenCalled();
  } finally {
    delete window.__PLVS_INITIAL_STATE__;
  }
});

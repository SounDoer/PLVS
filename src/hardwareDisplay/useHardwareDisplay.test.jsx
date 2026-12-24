/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { listRuntimeInstances } from "../ipc/commands.js";
import { getHardwareDisplayInfo, onHardwareDisplayEvent } from "../ipc/hardwareDisplay.js";
import { useHardwareDisplayInfo, useHardwareDisplayOverview } from "./useHardwareDisplay.js";

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/commands.js", () => ({ listRuntimeInstances: vi.fn() }));
vi.mock("../ipc/hardwareDisplay.js", () => ({
  getHardwareDisplayInfo: vi.fn(),
  onHardwareDisplayEvent: vi.fn(),
}));
vi.mock("../persistence/index.js", () => ({ settingsStore: {} }));
vi.mock("./hardwareDisplayStore.js", () => ({ readHardwareDisplay: vi.fn() }));

it("does not substitute a same-name Workbench when a selected ID disappears", async () => {
  const selected = { workspaceId: "original", displayName: "Playback (2)" };
  const replacement = { workspaceId: "new-id", displayName: "Playback (2)" };
  const main = { workspaceId: "default", displayName: "Playback" };
  vi.mocked(listRuntimeInstances).mockResolvedValue([main, selected]);
  const setting = {
    workbenchId: "original",
    workbenchName: "Playback (2)",
    displayId: null,
    displayModel: null,
  };
  const { result, rerender } = renderHook(
    (enabled) => useHardwareDisplayOverview({ ...setting, enabled }),
    {
      initialProps: true,
    }
  );
  await waitFor(() => expect(result.current.instances).toEqual([main, selected]));

  rerender(false);
  vi.mocked(listRuntimeInstances).mockResolvedValue([main, replacement]);
  rerender(true);
  await waitFor(() => expect(result.current.instances).toEqual([main, replacement]));
  expect(result.current.status.id).toBe("unavailable");
  expect(result.current.drivingWorkbench).toBeNull();

  rerender(false);
  vi.mocked(listRuntimeInstances).mockRejectedValue(new Error("Runtime inventory unavailable"));
  await act(async () => rerender(true));
  expect(result.current.instances).toBeNull();
});

it("recovers a missed Connected event and follows the board's reported screen state", async () => {
  let emit;
  vi.mocked(onHardwareDisplayEvent).mockImplementation(async (listener) => {
    emit = listener;
    return () => {};
  });
  let info = {
    displayId: "board",
    running: true,
    status: { state: "opened", connectionId: undefined },
    screenOn: null,
  };
  vi.mocked(getHardwareDisplayInfo).mockImplementation(async () => info);
  const { result } = renderHook(() => useHardwareDisplayInfo(null));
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
  } finally {
    delete window.__PLVS_INITIAL_STATE__;
  }
});

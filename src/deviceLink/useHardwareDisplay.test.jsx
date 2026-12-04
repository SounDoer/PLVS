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
import { useDeviceLinkInfo, useRuntimeInstances } from "./useHardwareDisplay.js";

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

it("publishes screen wake only for the current connection", async () => {
  let emit;
  vi.mocked(onDeviceLinkEvent).mockImplementation(async (listener) => {
    emit = listener;
    return () => {};
  });
  vi.mocked(getDeviceLinkInfo).mockResolvedValue({
    displayId: "board",
    running: true,
    status: { state: "connected", connectionId: 10 },
    screenOn: false,
  });
  const { result } = renderHook(() => useDeviceLinkInfo(null));
  await waitFor(() => expect(result.current?.screenOn).toBe(false));

  act(() => emit({ state: "deviceStatus", connectionId: 9, status: { screenOn: true } }));
  expect(result.current.screenOn).toBe(false);
  act(() => emit({ state: "deviceStatus", connectionId: 10, status: { screenOn: true } }));
  expect(result.current.screenOn).toBe(true);
  act(() => emit({ state: "connected", connectionId: 11 }));
  expect(result.current.screenOn).toBeNull();
});

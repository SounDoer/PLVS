/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { listRuntimeInstances } from "../ipc/commands.js";
import { clearRetiredDisplayWorkbench } from "../ipc/deviceLink.js";
import { ownsCoordinatorResources } from "../lib/runtimeRole.js";
import { readHardwareDisplay } from "./hardwareDisplayStore.js";
import { useRuntimeInstances } from "./useHardwareDisplay.js";

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/commands.js", () => ({ listRuntimeInstances: vi.fn() }));
vi.mock("../ipc/deviceLink.js", () => ({ clearRetiredDisplayWorkbench: vi.fn() }));
vi.mock("../lib/runtimeRole.js", () => ({ ownsCoordinatorResources: vi.fn() }));
vi.mock("../persistence/index.js", () => ({ settingsStore: {} }));
vi.mock("./hardwareDisplayStore.js", () => ({ readHardwareDisplay: vi.fn() }));

it("asks the runtime to reconcile a missing choice only from the Main Workbench", async () => {
  readHardwareDisplay.mockReturnValue({ enabled: true, workbenchId: "original" });
  clearRetiredDisplayWorkbench.mockResolvedValue(undefined);
  const selected = { workspaceId: "original", displayName: "Playback (2)" };
  const replacement = { workspaceId: "new-id", displayName: "Playback (2)" };
  const main = { workspaceId: "default", displayName: "Playback" };
  ownsCoordinatorResources.mockReturnValue(true);
  listRuntimeInstances.mockResolvedValue([main, selected]);
  const { result, rerender } = renderHook((active) => useRuntimeInstances(active), {
    initialProps: true,
  });
  await waitFor(() => expect(result.current).toEqual([main, selected]));
  expect(clearRetiredDisplayWorkbench).not.toHaveBeenCalled();

  rerender(false);
  listRuntimeInstances.mockResolvedValue([main, replacement]);
  ownsCoordinatorResources.mockReturnValue(false);
  rerender(true);
  await waitFor(() => expect(result.current).toEqual([main, replacement]));
  expect(clearRetiredDisplayWorkbench).not.toHaveBeenCalled();

  rerender(false);
  ownsCoordinatorResources.mockReturnValue(true);
  rerender(true);
  await waitFor(() =>
    expect(clearRetiredDisplayWorkbench).toHaveBeenCalledExactlyOnceWith("original")
  );

  rerender(false);
  listRuntimeInstances.mockRejectedValue(new Error("Runtime inventory unavailable"));
  await act(async () => rerender(true));
  expect(result.current).toBeNull();
  expect(clearRetiredDisplayWorkbench).toHaveBeenCalledTimes(1);
});

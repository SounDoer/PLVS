/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enterDock: vi.fn(async () => {}),
  exitDock: vi.fn(async () => {}),
  getDockState: vi.fn(async () => undefined),
  setDockReserveSpace: vi.fn(async () => {}),
  setDockAboveFullScreen: vi.fn(async () => {}),
  setDockHeight: vi.fn(async ({ height }) => height),
  setDockSuspended: vi.fn(async () => {}),
  isTauri: vi.fn(() => true),
  onGeometry: vi.fn(async (_callback) => () => {}),
}));

vi.mock("../ipc/commands.js", () => ({
  enterDock: mocks.enterDock,
  exitDock: mocks.exitDock,
  getDockState: mocks.getDockState,
  setDockReserveSpace: mocks.setDockReserveSpace,
  setDockAboveFullScreen: mocks.setDockAboveFullScreen,
  setDockHeight: mocks.setDockHeight,
  setDockSuspended: mocks.setDockSuspended,
}));
vi.mock("../ipc/env.js", () => ({ isTauri: mocks.isTauri }));
vi.mock("../ipc/events.js", () => ({ onDockNativeGeometryChanged: mocks.onGeometry }));
import { createElement } from "react";
import { settingsStore } from "../persistence/index.js";
import { LoudnessProfileProvider, useLoudnessProfile } from "./LoudnessProfileContext.jsx";
import { profileSelectionId } from "../lib/loudnessProfileCatalog.js";
import { useDockMode } from "./useDockMode.js";
import {
  BlockingEditorsProvider,
  useBlockingEditor,
  useBlockingEditors,
} from "./BlockingEditorsContext.jsx";

import { standIn } from "../testing/standIn.js";
const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [
    { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
    { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    { metricId: "truePeak", op: ">", value: -1, severity: "fail" },
  ],
};

describe("useDockMode", () => {
  beforeEach(() => {
    mocks.enterDock.mockClear();
    mocks.exitDock.mockClear();
    mocks.getDockState.mockReset().mockResolvedValue(undefined);
    mocks.setDockReserveSpace.mockReset().mockResolvedValue(undefined);
    mocks.setDockAboveFullScreen.mockReset().mockResolvedValue(undefined);
    mocks.setDockHeight.mockReset().mockImplementation(async ({ height }) => height);
    mocks.setDockSuspended.mockReset().mockResolvedValue(undefined);
    mocks.isTauri.mockReturnValue(true);
    mocks.onGeometry.mockClear();
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    delete window.__PLVS_INITIAL_STATE__;
  });

  it("disables stored Dock state and refuses entry on unsupported Linux", async () => {
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    const { result } = renderHook(() => useDockMode());

    expect(result.current.dockEnabled).toBe(false);
    await act(async () => {
      await expect(result.current.enterDockMode("top")).rejects.toThrow(
        "Dock is unavailable on this platform."
      );
    });
    expect(mocks.enterDock).not.toHaveBeenCalled();
  });

  it("starts macOS in overlay mode and preserves it when Accessibility permission is refused", async () => {
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    mocks.setDockReserveSpace.mockRejectedValueOnce(new Error("Enable PLVS in Accessibility"));
    const { result } = renderHook(() => useDockMode());
    expect(result.current.reserveSpace).toBe(false);
    await act(async () => {
      await expect(result.current.setReserveSpace(true)).rejects.toThrow("Accessibility");
    });
    expect(result.current.reserveSpace).toBe(false);
  });

  it("enables Linux Dock only with native backend capability and exposes reservation", async () => {
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
    window.__PLVS_INITIAL_STATE__ = {
      agentControl: {
        dockCapabilities: { supported: true, reserveSpace: true, aboveFullScreen: false },
      },
      dockState: { enabled: true, edge: "bottom", reserveSpace: true, aboveFullScreen: true },
    };
    const { result } = renderHook(() => useDockMode());
    expect(result.current.dockEnabled).toBe(true);
    expect(result.current.reserveSpace).toBe(true);
    expect(result.current.aboveFullScreen).toBe(false);
    await act(async () => {
      await result.current.setReserveSpace(false);
    });
    expect(mocks.setDockReserveSpace).toHaveBeenCalledWith({ enabled: false, edge: "bottom" });
    expect(result.current.reserveSpace).toBe(false);
  });

  it("normalizes a missing aboveFullScreen to true", () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    const { result } = renderHook(() => useDockMode());
    expect(result.current.aboveFullScreen).toBe(true);
  });

  it("reconciles Linux monitor and fitted height after native display changes", async () => {
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
    window.__PLVS_INITIAL_STATE__ = {
      agentControl: { dockCapabilities: { supported: true } },
      dockState: { enabled: true, edge: "bottom", height: 150, monitor: "removed" },
    };
    const { result } = renderHook(() => useDockMode());
    await waitFor(() => expect(mocks.onGeometry).toHaveBeenCalledOnce());
    mocks.getDockState.mockResolvedValue({
      ready: true,
      state: {
        enabled: true,
        edge: "bottom",
        height: 90,
        monitor: "replacement",
        reserveSpace: false,
      },
    });
    await act(async () => {
      mocks.onGeometry.mock.calls[0][0]();
    });
    await waitFor(() => expect(result.current.dockMonitor).toBe("replacement"));
    expect(result.current.dockHeight).toBe(90);
    expect(result.current.reserveSpace).toBe(false);
  });

  it("keeps a stored aboveFullScreen false", () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", aboveFullScreen: false },
    };
    const { result } = renderHook(() => useDockMode());
    expect(result.current.aboveFullScreen).toBe(false);
  });

  it("toggleAboveFullScreen invokes set_dock_above_full_screen with the inverse", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.toggleAboveFullScreen());
    expect(mocks.setDockAboveFullScreen).toHaveBeenCalledWith({ enabled: false });
    expect(result.current.aboveFullScreen).toBe(false);
  });

  it("reads the current value for each queued Above Full Screen toggle", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    const { result } = renderHook(() => useDockMode());
    await act(async () => {
      await Promise.all([
        result.current.toggleAboveFullScreen(),
        result.current.toggleAboveFullScreen(),
      ]);
    });
    expect(mocks.setDockAboveFullScreen.mock.calls).toEqual([
      [{ enabled: false }],
      [{ enabled: true }],
    ]);
    expect(result.current.aboveFullScreen).toBe(true);
  });

  it("ignores a native response requested before entering Dock", async () => {
    let finishRead;
    mocks.getDockState.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        })
    );
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.enterDockMode("bottom"));
    await act(async () => finishRead({ ready: true, state: { enabled: false, edge: "top" } }));
    expect(result.current.dockEnabled).toBe(true);
    expect(result.current.dockEdge).toBe("bottom");
  });

  it("recovers macOS Dock sync without republishing unchanged polling snapshots", async () => {
    vi.useFakeTimers();
    const state = (monitor) => ({ ready: true, state: { enabled: true, edge: "top", monitor } });
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    mocks.getDockState
      .mockResolvedValueOnce(state("original"))
      .mockRejectedValueOnce(new Error("temporary read failure"))
      .mockResolvedValue(state("new"));
    const { result, unmount } = renderHook(() => useDockMode());
    try {
      await act(async () => {});
      expect(result.current.dockMonitor).toBe("original");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_500);
      });
      expect(result.current.dockMonitor).toBe("new");
      const settled = result.current;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(result.current).toBe(settled);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("keeps the native height visible when saving that height fails", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top", height: 56 } };
    mocks.getDockState.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
      ready: true,
      state: { enabled: true, edge: "top", height: 78 },
    });
    const failure = "Could not save applied Dock settings: disk full";
    mocks.setDockHeight.mockRejectedValueOnce(failure);
    const { result } = renderHook(() => useDockMode());
    await act(async () => {
      await expect(result.current.resizeDockHeight(78)).rejects.toBe(failure);
    });
    expect(result.current.dockHeight).toBe(78);
    expect(result.current.dockPreviewHeight).toBeNull();
  });

  it("passes an aboveFullScreen override to enterDock", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: false, edge: "top" } };
    const { result } = renderHook(() => useDockMode());
    await act(() =>
      result.current.enterDockMode("top", undefined, undefined, undefined, undefined, false)
    );
    expect(mocks.enterDock).toHaveBeenCalledWith(
      "top",
      undefined,
      undefined,
      undefined,
      undefined,
      false
    );
    expect(result.current.aboveFullScreen).toBe(false);
  });

  it("toggles reserve-space through IPC using the current edge", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", reserveSpace: false },
    };
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.setReserveSpace(true));
    expect(mocks.setDockReserveSpace).toHaveBeenCalledWith({ enabled: true, edge: "top" });
    expect(result.current.reserveSpace).toBe(true);
  });

  it("uses an explicit edge while applying preset reserve-space", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    const { result } = renderHook(() => useDockMode());

    await act(() => result.current.setReserveSpace(true, "top"));

    expect(mocks.setDockReserveSpace).toHaveBeenCalledWith({ enabled: true, edge: "top" });
    expect(result.current).toMatchObject({ dockEdge: "top", reserveSpace: true });
  });

  it("keeps reserve-space enabled when moving to the other edge", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", reserveSpace: true },
    };
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.enterDockMode("bottom"));
    expect(result.current).toMatchObject({ dockEdge: "bottom", reserveSpace: true });
  });

  it("applies a preset edge and reserve-space target in one dock transition", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    const { result } = renderHook(() => useDockMode());

    await act(() => result.current.enterDockMode("top", true));

    expect(mocks.enterDock).toHaveBeenCalledWith("top", true, undefined, undefined);
    expect(mocks.setDockReserveSpace).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ dockEdge: "top", reserveSpace: true });
  });

  it("returns the native Dock form after a reservation fallback", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: false, edge: "top", reserveSpace: true, height: 68 },
    };
    mocks.enterDock.mockResolvedValueOnce(
      standIn({
        enabled: true,
        edge: "top",
        monitor: "monitor-1",
        reserveSpace: false,
        height: 68,
      })
    );
    const { result } = renderHook(() => useDockMode());

    let effective;
    await act(async () => {
      effective = await result.current.enterDockMode("top", true, "monitor-1", 68);
    });

    expect(effective).toMatchObject({
      enabled: true,
      edge: "top",
      monitor: "monitor-1",
      reserveSpace: false,
      height: 68,
    });
    expect(result.current.reserveSpace).toBe(false);
  });

  it("serializes rapid reserve toggles and computes each from the latest state", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    let releaseFirst;
    mocks.setDockReserveSpace.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirst = resolve))
    );
    const { result } = renderHook(() => useDockMode());

    let first;
    let second;
    await act(async () => {
      first = result.current.toggleReserveSpace();
      second = result.current.toggleReserveSpace();
      await Promise.resolve();
    });

    expect(mocks.setDockReserveSpace).toHaveBeenCalledTimes(1);
    expect(mocks.setDockReserveSpace).toHaveBeenLastCalledWith({
      enabled: true,
      edge: "bottom",
    });

    await act(async () => {
      releaseFirst();
      await Promise.all([first, second]);
    });

    expect(mocks.setDockReserveSpace.mock.calls).toEqual([
      [{ enabled: true, edge: "bottom" }],
      [{ enabled: false, edge: "bottom" }],
    ]);
    expect(result.current.reserveSpace).toBe(false);
  });

  it("refuses queued entry when an unsupported editor opens before execution", async () => {
    let release;
    mocks.setDockReserveSpace.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const { result, rerender } = renderHook(
      ({ blocked }) => {
        useBlockingEditor("unsupported", blocked);
        const { assertSceneOperationAllowed } = useBlockingEditors();
        return useDockMode({ assertSceneOperationAllowed });
      },
      { initialProps: { blocked: false }, wrapper: BlockingEditorsProvider }
    );
    let reservation;
    let entering;
    await act(async () => {
      reservation = result.current.setReserveSpace(false);
      entering = result.current.enterDockMode("bottom");
      entering.catch(() => {});
    });
    rerender({ blocked: true });
    await act(async () => {
      release();
      await reservation;
      await expect(entering).rejects.toMatchObject({ code: "editorActive" });
    });
    expect(mocks.enterDock).not.toHaveBeenCalled();
    expect(result.current.dockEnabled).toBe(false);
    expect(result.current.dockEdge).toBe("top");
  });

  it("starts disabled without injected state", () => {
    const { result } = renderHook(() => useDockMode());
    expect(result.current.dockEnabled).toBe(false);
    expect(result.current.dockEdge).toBe("top");
    expect(result.current.dockHeight).toBe(150);
    expect(result.current.reserveSpace).toBe(true);
  });

  it("keeps a stored bottom edge and height instead of the first-run defaults", () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: false, edge: "bottom", reserveSpace: true, height: 72 },
    };
    const { result } = renderHook(() => useDockMode());
    expect(result.current.dockEdge).toBe("bottom");
    expect(result.current.dockHeight).toBe(72);
  });

  it("starts docked from injected boot state", () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", monitor: "\\\\.\\DISPLAY2" },
    };
    const { result } = renderHook(() => useDockMode());
    expect(result.current.dockEnabled).toBe(true);
    expect(result.current.dockEdge).toBe("top");
    expect(result.current.dockMonitor).toBe("\\\\.\\DISPLAY2");
    expect(result.current.reserveSpace).toBe(true);
  });

  it("restores macOS reservation and forwards explicit changes to the native permission guard", async () => {
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", reserveSpace: true },
    };
    const { result } = renderHook(() => useDockMode());

    expect(result.current.dockEnabled).toBe(true);
    expect(result.current.reserveSpace).toBe(true);
    await act(() => result.current.enterDockMode("bottom", true));
    expect(mocks.enterDock).toHaveBeenCalledWith("bottom", true, undefined, undefined);
    expect(result.current.dockEdge).toBe("bottom");
    await act(() => result.current.setReserveSpace(true));
    expect(mocks.setDockReserveSpace).toHaveBeenCalledWith({ enabled: true, edge: "bottom" });
    expect(result.current.reserveSpace).toBe(true);
  });

  it("reconciles a failed native boot restore instead of trusting stale injected state", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    mocks.getDockState.mockResolvedValueOnce({
      ready: true,
      state: { enabled: false, edge: "top", reserveSpace: false },
    });
    const { result } = renderHook(() => useDockMode());

    await waitFor(() => expect(result.current.dockEnabled).toBe(false));
    expect(result.current.reserveSpace).toBe(false);
  });

  it("waits for native Dock boot readiness before reconciling", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    mocks.getDockState.mockResolvedValueOnce({ ready: false, state: null }).mockResolvedValueOnce({
      ready: true,
      state: { enabled: true, edge: "top", reserveSpace: true },
    });
    const { result } = renderHook(() => useDockMode());

    await waitFor(() => expect(mocks.getDockState).toHaveBeenCalledTimes(2));
    expect(result.current.dockEnabled).toBe(true);
  });

  it("enterDockMode invokes IPC and flips state", async () => {
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.enterDockMode("top"));
    expect(mocks.enterDock).toHaveBeenCalledWith("top", undefined, undefined, undefined);
    expect(result.current.dockEnabled).toBe(true);
    expect(result.current.dockEdge).toBe("top");
  });

  it("stores the monitor resolved by the dock IPC call", async () => {
    mocks.enterDock.mockResolvedValueOnce(
      standIn({
        enabled: true,
        edge: "top",
        monitor: "\\\\.\\DISPLAY2",
        reserveSpace: true,
      })
    );
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.enterDockMode("top", true, "\\\\.\\DISPLAY2"));
    expect(mocks.enterDock).toHaveBeenCalledWith("top", true, "\\\\.\\DISPLAY2", undefined);
    expect(result.current).toMatchObject({ dockMonitor: "\\\\.\\DISPLAY2" });
  });

  it("exitDockMode passes restore attributes through", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "bottom" } };
    const { result } = renderHook(() => useDockMode());
    const bounds = { x: 10, y: 20, width: 800, height: 600, isMaximized: false };
    await act(() => result.current.exitDockMode({ decorations: true, alwaysOnTop: false, bounds }));
    expect(mocks.exitDock).toHaveBeenCalledWith({
      decorations: true,
      alwaysOnTop: false,
      bounds,
    });
    expect(result.current.dockEnabled).toBe(false);
    expect(result.current.reserveSpace).toBe(true);
  });

  it("resizes and persists dock height through IPC", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", height: 72 },
    };
    const { result } = renderHook(() => useDockMode());

    await act(() => result.current.resizeDockHeight(110, { persist: true }));

    expect(mocks.setDockHeight).toHaveBeenCalledWith({ height: 110, persist: true });
    expect(result.current.dockHeight).toBe(110);
  });

  it("clamps legacy and requested dock heights", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", height: 10 },
    };
    const { result } = renderHook(() => useDockMode());
    expect(result.current.dockHeight).toBe(68);

    await act(() => result.current.resizeDockHeight(999, { persist: false }));
    expect(mocks.setDockHeight).toHaveBeenCalledWith({ height: 999, persist: false });
    expect(result.current.dockHeight).toBe(68);
  });

  it("exposes a render-only preview height until the resize is committed", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", height: 72 },
    };
    const { result } = renderHook(() => useDockMode());

    await act(() => result.current.resizeDockHeight(124, { persist: false }));
    expect(result.current.dockPreviewHeight).toBe(124);
    expect(result.current.dockHeight).toBe(72);

    await act(() => result.current.resizeDockHeight(124, { persist: true }));
    expect(result.current.dockPreviewHeight).toBeNull();
    expect(result.current.dockHeight).toBe(124);
  });

  it("is inert outside Tauri", async () => {
    mocks.isTauri.mockReturnValue(false);
    const { result } = renderHook(() => useDockMode());
    await act(() => result.current.enterDockMode("top"));
    expect(mocks.enterDock).not.toHaveBeenCalled();
    expect(result.current.dockEnabled).toBe(false);
  });

  it("suspends and resumes the native Dock without exiting it", async () => {
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "bottom" } };
    const { result } = renderHook(() => useDockMode());

    await act(() => result.current.suspendDockMode());
    expect(mocks.setDockSuspended).toHaveBeenCalledWith(true);
    expect(result.current).toMatchObject({ dockEnabled: true, dockSuspended: true });

    await act(() => result.current.resumeDockMode());
    expect(mocks.setDockSuspended).toHaveBeenLastCalledWith(false);
    expect(result.current).toMatchObject({ dockEnabled: true, dockSuspended: false });
  });

  it("enterDockMode leaves state unchanged when the IPC call rejects", async () => {
    mocks.enterDock.mockRejectedValueOnce(new Error("apply_dock_form failed"));
    const { result } = renderHook(() => useDockMode());
    await expect(act(() => result.current.enterDockMode("top"))).rejects.toThrow();
    expect(result.current.dockEnabled).toBe(false);
  });
});

// Shared Profile drafts migrate between hosts; unknown editors remain protected.
describe("useDockMode preserves transferable drafts and refuses unsupported editors", () => {
  beforeEach(() => {
    mocks.enterDock.mockClear().mockResolvedValue(undefined);
    mocks.getDockState.mockReset().mockResolvedValue(undefined);
    mocks.isTauri.mockReturnValue(true);
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    delete window.__PLVS_INITIAL_STATE__;
    settingsStore.reset();
  });

  function renderDockWithProfile() {
    return renderHook(
      () => {
        const profile = useLoudnessProfile();
        const { assertSceneOperationAllowed } = useBlockingEditors();
        const dock = useDockMode({ assertSceneOperationAllowed });
        return { profile, dock };
      },
      {
        wrapper: ({ children }) =>
          createElement(
            BlockingEditorsProvider,
            null,
            createElement(LoudnessProfileProvider, null, children)
          ),
      }
    );
  }

  it("enters and exits Dock with the same dirty draft and preview", async () => {
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] } });
    const { result } = renderDockWithProfile();
    act(() => result.current.profile.select(profileSelectionId(TEST_PROFILE.id)));
    act(() => result.current.profile.beginCreate());
    act(() => result.current.profile.editDraft((d) => ({ ...d, referenceLufs: -16 })));
    const draft = result.current.profile.draft;
    await act(() => result.current.dock.enterDockMode("bottom"));
    expect(mocks.enterDock).toHaveBeenCalledOnce();
    expect(result.current.dock.dockEnabled).toBe(true);
    expect(result.current.profile.draft).toBe(draft);
    expect(result.current.profile.referenceLufs).toBe(-16);
    await act(() =>
      result.current.dock.exitDockMode({ decorations: true, alwaysOnTop: false, bounds: null })
    );
    expect(result.current.dock.dockEnabled).toBe(false);
    expect(result.current.profile.draft).toBe(draft);
  });

  it("keeps clean Profile drafts open on entry too", async () => {
    const { result } = renderDockWithProfile();
    act(() => result.current.profile.beginCreate());
    const draft = result.current.profile.draft;
    await act(() => result.current.dock.enterDockMode("bottom"));
    expect(result.current.profile.draft).toBe(draft);
    expect(result.current.dock.dockEnabled).toBe(true);
  });

  it("refuses entry before mutation for an editor without a Dock presentation", () => {
    const { result } = renderHook(
      () => {
        useBlockingEditor("unsupported-editor", true);
        const { assertSceneOperationAllowed } = useBlockingEditors();
        return useDockMode({ assertSceneOperationAllowed });
      },
      {
        wrapper: ({ children }) => createElement(BlockingEditorsProvider, null, children),
      }
    );

    /** @type {any} */
    let thrown = null;
    act(() => {
      try {
        result.current.enterDockMode("bottom");
      } catch (error) {
        thrown = error;
      }
    });

    expect(thrown?.editors).toEqual(["unsupported-editor"]);
    expect(mocks.enterDock).not.toHaveBeenCalled();
    expect(result.current.dockEnabled).toBe(false);
  });

  it("enters once the draft is cancelled", async () => {
    const { result } = renderDockWithProfile();
    act(() => result.current.profile.beginCreate());
    act(() => result.current.profile.cancelDraft());

    await act(() => result.current.dock.enterDockMode("bottom"));

    expect(mocks.enterDock).toHaveBeenCalledTimes(1);
    expect(result.current.dock.dockEnabled).toBe(true);
  });
});

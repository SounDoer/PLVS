/** @vitest-environment jsdom */
import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  destroyDockAccessories,
  prepareDockAccessories,
  setDockAccessories,
} from "../ipc/commands.js";
import {
  DOCK_ACCESSORY_IDLE_RETIRE_MS,
  createLatestDockAccessoryUpdater,
  setDockAccessoriesWhenReady,
  useDockAccessoryVisibility,
} from "./useDockAccessoryVisibility.js";

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
/** @type {null | (() => void)} */
let interactionElsewhere = null;
let nativeGeometryChanged = null;
vi.mock("../ipc/events.js", () => ({
  onDockNativeGeometryChanged: vi.fn(async (handler) => {
    nativeGeometryChanged = handler;
    return () => {
      nativeGeometryChanged = null;
    };
  }),
  onDockInteractionElsewhere: vi.fn(async (handler) => {
    interactionElsewhere = handler;
    return () => {
      interactionElsewhere = null;
    };
  }),
}));
vi.mock("../ipc/commands.js", () => ({
  setDockAccessories: vi.fn().mockResolvedValue(undefined),
  prepareDockAccessories: vi.fn().mockResolvedValue(undefined),
  destroyDockAccessories: vi.fn().mockResolvedValue(true),
}));

function renderVisibility(initialProps = {}) {
  return renderHook(
    (props) =>
      useDockAccessoryVisibility({
        active: true,
        edge: "bottom",
        geometryVersion: undefined,
        onError: undefined,
        ...props,
      }),
    { initialProps }
  );
}

it("preserves an existing editor while update details takes focus, but allows explicit dismissal", () => {
  const { result, rerender } = renderVisibility({ preserveOnBlur: false });
  act(() => result.current.openEditor("module:level"));
  act(() => result.current.resizeEditor({ view: "module:level", width: 400, height: 400 }));
  rerender({ preserveOnBlur: true });
  act(() => result.current.closeEditor("module:level", "blur"));
  expect(result.current.editorView).toBe("module:level");
  act(() => result.current.closeEditor("module:level", "close"));
  expect(result.current.editorView).toBeNull();
});

const blurStrip = () => act(() => void window.dispatchEvent(new Event("blur")));
const focusStrip = () => act(() => void window.dispatchEvent(new Event("focus")));

describe("useDockAccessoryVisibility", () => {
  it("remeasures visible accessories when native Space geometry changes", async () => {
    const { unmount } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "bottom",
        geometryVersion: 150,
        onError: vi.fn(),
      })
    );
    await act(async () => {});
    vi.mocked(setDockAccessories).mockClear();
    await act(async () => {
      nativeGeometryChanged?.();
    });
    expect(setDockAccessories).toHaveBeenCalled();
    unmount();
    expect(nativeGeometryChanged).toBeNull();
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([false, true])(
    "restores the toolbar's prior open state after Snapshot (%s)",
    (wasOpen) => {
      const { result, rerender } = renderVisibility({ snapshotActive: false });
      if (wasOpen) act(() => result.current.toggleToolbar());
      rerender({ snapshotActive: true });
      expect(result.current.headerVisible).toBe(true);
      rerender({ snapshotActive: false });
      expect(result.current.headerVisible).toBe(wasOpen);
    }
  );

  it("allows dismissing Snapshot's toolbar and reveals it again only on the next snapshot", () => {
    const { result, rerender } = renderVisibility({ snapshotActive: true });
    expect(result.current.headerVisible).toBe(true);
    act(() => result.current.toggleToolbar());
    expect(result.current.headerVisible).toBe(false);
    rerender({ snapshotActive: true });
    expect(result.current.headerVisible).toBe(false);
    rerender({ snapshotActive: false });
    rerender({ snapshotActive: true });
    expect(result.current.headerVisible).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(result.current.headerVisible).toBe(false);
  });

  it("does not pin the toolbar when it is reopened repeatedly during Snapshot", () => {
    const { result, rerender } = renderVisibility({ snapshotActive: false });
    for (let cycle = 0; cycle < 5; cycle++) {
      rerender({ snapshotActive: true });
      act(() => result.current.toggleToolbar());
      act(() => result.current.toggleToolbar());
      expect(result.current.headerVisible).toBe(true);
      rerender({ snapshotActive: false });
      expect(result.current.headerVisible).toBe(false);
    }
  });

  it("waits for the current header render and ignores late acknowledgements", async () => {
    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };
    const { result, rerender } = renderVisibility({
      snapshotActive: false,
      waitForHeaderReady: true,
    });
    rerender({ snapshotActive: true, waitForHeaderReady: true });
    const first = result.current.headerPresentationId;
    await flush();
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: false })
    );
    act(() => result.current.confirmHeaderReady(first));
    await flush();
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: true })
    );
    rerender({ snapshotActive: false, waitForHeaderReady: true });
    await flush();
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: false })
    );
    rerender({ snapshotActive: true, waitForHeaderReady: true });
    act(() => result.current.confirmHeaderReady(first));
    await flush();
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: false })
    );
    act(() => result.current.confirmHeaderReady(result.current.headerPresentationId));
    await flush();
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: true })
    );
    act(() => result.current.confirmHeaderReady(first));
    await flush();
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: true })
    );
  });

  it("keeps a pinned toolbar on screen while Snapshot starts and ends", async () => {
    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };
    const { result, rerender } = renderVisibility({
      snapshotActive: false,
      waitForHeaderReady: true,
    });
    act(() => result.current.toggleToolbar());
    act(() => result.current.confirmHeaderReady(result.current.headerPresentationId));
    await flush();
    vi.mocked(setDockAccessories).mockClear();
    rerender({ snapshotActive: true, waitForHeaderReady: true });
    await flush();
    rerender({ snapshotActive: false, waitForHeaderReady: true });
    await flush();
    expect(setDockAccessories).not.toHaveBeenCalledWith(
      expect.objectContaining({ headerVisible: false })
    );
  });

  it("stays closed until the entry is toggled, and publishes the change", async () => {
    const { result } = renderVisibility();
    expect(result.current.headerVisible).toBe(false);

    act(() => result.current.toggleToolbar());
    expect(result.current.headerVisible).toBe(true);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ headerVisible: true })
    );

    act(() => result.current.toggleToolbar());
    expect(result.current.headerVisible).toBe(false);
  });

  it("closes the editor and the toolbar together when the entry is toggled", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    act(() => result.current.openEditor("modules"));

    act(() => result.current.toggleToolbar());

    expect(result.current.editorView).toBeNull();
    expect(result.current.headerVisible).toBe(false);
  });

  it("closes the editor on the first Escape and the toolbar on the second", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    act(() => result.current.openEditor("modules"));

    fireEvent.keyDown(window, { key: "Escape" });
    expect(result.current.editorView).toBeNull();
    expect(result.current.headerVisible).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(result.current.headerVisible).toBe(false);
  });

  it("ignores a held Escape, so one long press cannot close the editor and the toolbar", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    act(() => result.current.openEditor("modules"));

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape", repeat: true });

    expect(result.current.editorView).toBeNull();
    expect(result.current.headerVisible).toBe(true);
  });

  it("leaves an Escape that something else already handled", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    const consume = (event) => event.preventDefault();
    document.addEventListener("keydown", consume, true);

    fireEvent.keyDown(document.body, { key: "Escape" });
    document.removeEventListener("keydown", consume, true);

    expect(result.current.headerVisible).toBe(true);
  });

  it("knows the strip already has focus when Dock becomes active", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());

    // No strip focus event ever fired; a header blur alone must not read as leaving PLVS.
    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: false }));
    act(() => vi.advanceTimersByTime(150));

    expect(result.current.headerVisible).toBe(true);
    hasFocus.mockRestore();
  });

  it("closes once focus has left every Dock window for the grace period", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());

    blurStrip();
    act(() => vi.advanceTimersByTime(149));
    expect(result.current.headerVisible).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.headerVisible).toBe(false);
  });

  it("closes when the user goes to another application while no Dock window has focus", async () => {
    // Over a full-screen window the strip refuses activation, so the toolbar opens without focus
    // and no blur will ever close it.
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { result } = renderVisibility();
    await act(async () => {});
    act(() => result.current.toggleToolbar());

    act(() => interactionElsewhere?.());

    expect(result.current.headerVisible).toBe(false);
    hasFocus.mockRestore();
  });

  it("closes even while a Dock page still reports focus", async () => {
    // WebView2 can report focus in a window that was never activated, and a window that refuses
    // activation never sees the blur that would clear it.
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { result } = renderVisibility();
    await act(async () => {});
    act(() => result.current.toggleToolbar());

    act(() => interactionElsewhere?.());

    expect(result.current.headerVisible).toBe(false);
    hasFocus.mockRestore();
  });

  it("stays open while focus moves between Dock windows", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());

    blurStrip();
    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: true }));
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.headerVisible).toBe(true);

    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: false }));
    focusStrip();
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.headerVisible).toBe(true);

    blurStrip();
    act(() => vi.advanceTimersByTime(150));
    expect(result.current.headerVisible).toBe(false);
  });

  it("closes an editor switched from the toolbar once focus leaves every Dock window", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    act(() => result.current.openEditor("modules"));
    act(() => result.current.onAccessoryFocus({ surface: "dock-editor", focused: true }));
    // Another toolbar entry takes focus and swaps the editor's content; the editor window is
    // never focused again, so it has no blur of its own left to close it.
    act(() => result.current.onAccessoryFocus({ surface: "dock-editor", focused: false }));
    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: true }));
    act(() => result.current.openEditor("presets"));
    act(() => result.current.resizeEditor({ view: "presets", width: 240, height: 560 }));
    blurStrip();

    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: false }));
    act(() => vi.advanceTimersByTime(150));

    expect(result.current.editorView).toBeNull();
    expect(result.current.headerVisible).toBe(false);
  });

  it("closes an open editor too when the user goes to another application", async () => {
    const { result } = renderVisibility();
    await act(async () => {});
    act(() => result.current.toggleToolbar());
    act(() => result.current.openEditor("presets"));
    act(() => result.current.resizeEditor({ view: "presets", width: 240, height: 560 }));

    act(() => interactionElsewhere?.());

    expect(result.current.editorView).toBeNull();
    expect(result.current.headerVisible).toBe(false);
  });

  it("keeps an editor that is preserved on blur when the user goes elsewhere", async () => {
    const { result } = renderVisibility({ preserveOnBlur: true });
    await act(async () => {});
    act(() => result.current.openEditor("presets"));
    act(() => result.current.resizeEditor({ view: "presets", width: 240, height: 560 }));

    act(() => interactionElsewhere?.());

    expect(result.current.editorView).toBe("presets");
  });

  it("forgets an accessory's focus once the toolbar has closed", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    // The header is hidden while it still claims focus and never reports the blur.
    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: true }));
    act(() => result.current.toggleToolbar());

    act(() => result.current.toggleToolbar());
    blurStrip();
    act(() => vi.advanceTimersByTime(150));

    expect(result.current.headerVisible).toBe(false);
  });

  it("forgets the editor's focus when the editor closes under an open toolbar", () => {
    const { result } = renderVisibility();
    act(() => result.current.toggleToolbar());
    act(() => result.current.openEditor("modules"));
    // The editor is hidden while it still claims focus and never reports the blur.
    act(() => result.current.onAccessoryFocus({ surface: "dock-editor", focused: true }));
    blurStrip();
    act(() => result.current.closeEditor());

    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: true }));
    act(() => result.current.onAccessoryFocus({ surface: "dock-header", focused: false }));
    act(() => vi.advanceTimersByTime(150));

    expect(result.current.headerVisible).toBe(false);
  });

  it("treats an entry click as Hide while an error is what shows the toolbar", () => {
    const { result, rerender } = renderVisibility({ forceHeaderVisible: true });

    act(() => result.current.toggleToolbar());
    expect(result.current.headerVisible).toBe(true);

    rerender({ forceHeaderVisible: false });
    expect(result.current.headerVisible).toBe(false);
  });

  it("cannot be dismissed while an error requires attention", () => {
    const { result, rerender } = renderVisibility({ forceHeaderVisible: true });
    expect(result.current.headerVisible).toBe(true);

    act(() => result.current.dismiss());
    blurStrip();
    act(() => vi.advanceTimersByTime(150));
    expect(result.current.headerVisible).toBe(true);

    rerender({ forceHeaderVisible: false });
    expect(result.current.headerVisible).toBe(false);
  });

  it("shows the header for an editor opened without the toolbar and hides it afterwards", () => {
    const { result } = renderVisibility();
    act(() => result.current.openEditor("module:spectrogram"));
    expect(result.current.headerVisible).toBe(true);

    act(() => result.current.closeEditor());
    expect(result.current.headerVisible).toBe(false);
  });

  it("creates the accessory windows only once Dock is active, and only once", async () => {
    const { rerender } = renderVisibility({ active: false });
    expect(prepareDockAccessories).not.toHaveBeenCalled();

    rerender({ active: true });
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    rerender({ active: true });
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenCalledTimes(1);
  });

  it("prepares only the toolbar on entry and creates the panel host on first use", async () => {
    const { result } = renderVisibility();
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenLastCalledWith({ editor: false });
    act(() => result.current.openEditor("device"));
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenLastCalledWith({ editor: true });
    act(() => result.current.closeEditor());
    act(() => result.current.openEditor("views"));
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenCalledTimes(2);
  });

  it("reclaims idle accessories after leaving Dock and prepares them again on re-entry", async () => {
    const { rerender } = renderVisibility();
    await act(async () => {});
    rerender({ active: false });
    await act(async () => vi.advanceTimersByTimeAsync(DOCK_ACCESSORY_IDLE_RETIRE_MS - 1));
    expect(destroyDockAccessories).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(destroyDockAccessories).toHaveBeenCalledOnce();
    rerender({ active: true });
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenCalledTimes(2);
  });

  it("preserves a panel request made while toolbar creation is still in flight", async () => {
    let finish;
    vi.mocked(prepareDockAccessories).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const { result } = renderVisibility();
    act(() => result.current.openEditor("device"));
    expect(prepareDockAccessories).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(prepareDockAccessories).toHaveBeenCalledTimes(2);
    expect(prepareDockAccessories).toHaveBeenLastCalledWith({ editor: true });
  });

  it("cancels idle retirement when Dock is re-entered during its warm interval", async () => {
    const { rerender } = renderVisibility();
    await act(async () => {});
    rerender({ active: false });
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    rerender({ active: true });
    await act(async () => vi.advanceTimersByTimeAsync(DOCK_ACCESSORY_IDLE_RETIRE_MS));
    expect(destroyDockAccessories).not.toHaveBeenCalled();
    expect(prepareDockAccessories).toHaveBeenCalledOnce();
  });

  it("recreates accessories if re-entry overlaps an already started retirement", async () => {
    let finish;
    vi.mocked(destroyDockAccessories).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const { rerender } = renderVisibility();
    await act(async () => {});
    rerender({ active: false });
    await act(async () => vi.advanceTimersByTimeAsync(DOCK_ACCESSORY_IDLE_RETIRE_MS));
    rerender({ active: true });
    expect(prepareDockAccessories).toHaveBeenCalledOnce();
    await act(async () => finish(true));
    expect(prepareDockAccessories).toHaveBeenCalledTimes(2);
  });

  it("honors the native refusal to retire after a form change", async () => {
    vi.mocked(destroyDockAccessories).mockResolvedValueOnce(false);
    const { rerender } = renderVisibility();
    await act(async () => {});
    rerender({ active: false });
    await act(async () => vi.advanceTimersByTimeAsync(DOCK_ACCESSORY_IDLE_RETIRE_MS));
    rerender({ active: true });
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenCalledOnce();
  });

  it("reports a failed creation and tries again on the next activation", async () => {
    const onError = vi.fn();
    const failure = new Error("WebView unavailable");
    vi.mocked(prepareDockAccessories).mockRejectedValueOnce(failure);
    const { rerender } = renderVisibility({ onError });
    await act(async () => {});
    expect(onError).toHaveBeenCalledWith(failure);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(prepareDockAccessories).toHaveBeenCalledTimes(1);

    rerender({ onError, active: false });
    rerender({ onError, active: true });
    await act(async () => {});
    expect(prepareDockAccessories).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("starts closed again after Dock was inactive", () => {
    const { result, rerender } = renderVisibility();
    act(() => result.current.toggleToolbar());

    rerender({ active: false });
    expect(result.current.headerVisible).toBe(false);
    act(() => vi.advanceTimersByTime(0));
    rerender({ active: true });

    expect(result.current.headerVisible).toBe(false);
  });

  it("keeps header and editor visible until the editor closes", () => {
    const { result } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "top",
        geometryVersion: undefined,
        onError: undefined,
      })
    );
    act(() => result.current.openEditor("modules"));
    expect(result.current.editorView).toBe("modules");
    expect(result.current.headerVisible).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.headerVisible).toBe(true);
    act(() => result.current.closeEditor());
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.editorView).toBeNull();
    expect(result.current.headerVisible).toBe(false);
  });

  it("keeps the header visible while an error requires attention", async () => {
    const { result, rerender } = renderHook(
      ({ forceHeaderVisible }) =>
        useDockAccessoryVisibility({
          active: true,
          edge: "bottom",
          forceHeaderVisible,
          geometryVersion: undefined,
          onError: undefined,
        }),
      { initialProps: { forceHeaderVisible: false } }
    );

    rerender({ forceHeaderVisible: true });
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.headerVisible).toBe(true);

    rerender({ forceHeaderVisible: false });
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.headerVisible).toBe(false);
  });

  it("ignores a delayed blur close from the editor that was just replaced", () => {
    const { result } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "top",
        geometryVersion: undefined,
        onError: undefined,
      })
    );

    act(() => result.current.openEditor("modules"));
    act(() => result.current.openEditor("presets", 480));
    act(() => result.current.closeEditor("modules"));

    expect(result.current.editorView).toBe("presets");
  });

  it("retries while accessory windows are still registering", async () => {
    const command = vi
      .fn()
      .mockRejectedValueOnce(new Error("dock editor window unavailable"))
      .mockResolvedValue(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);
    const options = {
      edge: "bottom",
      headerVisible: false,
      editorVisible: false,
      editorWidth: 400,
      editorHeight: 480,
    };

    await expect(setDockAccessoriesWhenReady(options, { command, wait })).resolves.toBeUndefined();

    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenNthCalledWith(1, options);
    expect(command).toHaveBeenNthCalledWith(2, options);
    expect(wait).toHaveBeenCalledWith(50);
  });

  it("does not retry unrelated native failures", async () => {
    const error = new Error("dock editor position: access denied");
    const command = vi.fn().mockRejectedValue(error);
    const wait = vi.fn();

    await expect(
      setDockAccessoriesWhenReady(
        {
          edge: "top",
          headerVisible: true,
          editorVisible: true,
          editorWidth: 400,
          editorHeight: 480,
        },
        { command, wait }
      )
    ).rejects.toBe(error);

    expect(command).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });

  it("coalesces rapid accessory updates to the latest state", async () => {
    /** @type {(value?: unknown) => void} */
    let resolveFirst;
    const command = vi
      .fn()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
      )
      .mockResolvedValue(undefined);
    const updater = createLatestDockAccessoryUpdater({ command });

    updater.update({ headerVisible: false });
    updater.update({ headerVisible: true });
    updater.update({ headerVisible: false });
    updater.update({ headerVisible: true });

    expect(command).toHaveBeenCalledOnce();
    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();

    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenLastCalledWith({ headerVisible: true });
  });

  it("keeps the editor hidden until its intrinsic dimensions are measured", async () => {
    const { result } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "top",
        geometryVersion: undefined,
        onError: undefined,
      })
    );
    act(() => result.current.openEditor("presets", 480));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ editorVisible: false, editorAnchorX: 480 })
    );

    act(() => result.current.resizeEditor({ view: "presets", width: 238.2, height: 146.4 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({
        editorVisible: true,
        editorWidth: 239,
        editorHeight: 147,
        editorAnchorX: 480,
      })
    );
  });

  it("keeps a measured editor visible while an internal replacement is measured", async () => {
    const { result } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "top",
        geometryVersion: undefined,
        onError: undefined,
      })
    );
    act(() => result.current.openEditor("modules"));
    act(() => result.current.resizeEditor({ view: "modules", width: 188, height: 386 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => result.current.openEditor("module:spectrogram"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({
        editorVisible: true,
        editorWidth: 188,
        editorHeight: 386,
      })
    );
  });

  it("ignores a stale measurement from the editor that was just replaced", async () => {
    const { result } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "top",
        geometryVersion: undefined,
        onError: undefined,
      })
    );
    act(() => result.current.openEditor("modules"));
    act(() => result.current.openEditor("presets"));
    act(() => result.current.resizeEditor({ view: "modules", width: 320, height: 240 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setDockAccessories).toHaveBeenLastCalledWith(
      expect.objectContaining({ editorVisible: false })
    );
  });

  it("ignores blur while an internal replacement is being measured", () => {
    const { result } = renderHook(() =>
      useDockAccessoryVisibility({
        active: true,
        edge: "top",
        geometryVersion: undefined,
        onError: undefined,
      })
    );
    act(() => result.current.openEditor("modules"));
    act(() => result.current.resizeEditor({ view: "modules", width: 188, height: 386 }));
    act(() => result.current.openEditor("module:spectrogram"));
    act(() => result.current.closeEditor("module:spectrogram", "blur"));

    expect(result.current.editorView).toBe("module:spectrogram");

    act(() => result.current.resizeEditor({ view: "module:spectrogram", width: 280, height: 180 }));
    act(() => result.current.closeEditor("module:spectrogram", "blur"));

    expect(result.current.editorView).toBeNull();
  });
  it("settles while inactive instead of rescheduling its own reset", async () => {
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useDockAccessoryVisibility({
        active: false,
        edge: "bottom",
        geometryVersion: undefined,
        onError: undefined,
      });
    });

    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(0);
        await Promise.resolve();
      });
    }
    const settledRenders = renders;

    await act(async () => {
      vi.advanceTimersByTime(0);
      await Promise.resolve();
    });

    expect(renders).toBe(settledRenders);
    expect(vi.getTimerCount()).toBe(0);
  });
});

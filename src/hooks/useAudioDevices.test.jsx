/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listAudioDevices: vi.fn(),
  listCaptureApplications: vi.fn(),
  migrateCaptureDeviceId: vi.fn(),
  previewAudioDevice: vi.fn(),
  loadCaptureDeviceId: vi.fn(),
  readCaptureDeviceIdFromLocalStorage: vi.fn(),
  saveCaptureDeviceId: vi.fn(),
  onDeviceListChanged: vi.fn(),
  deviceListHandler: null,
  unlisten: vi.fn(),
}));

vi.mock("../ipc/commands.js", () => ({
  listAudioDevices: mocks.listAudioDevices,
  listCaptureApplications: mocks.listCaptureApplications,
  migrateCaptureDeviceId: mocks.migrateCaptureDeviceId,
  previewAudioDevice: mocks.previewAudioDevice,
}));
vi.mock("../ipc/capturePrefs.js", () => ({
  loadCaptureDeviceId: mocks.loadCaptureDeviceId,
  readCaptureDeviceIdFromLocalStorage: mocks.readCaptureDeviceIdFromLocalStorage,
  saveCaptureDeviceId: mocks.saveCaptureDeviceId,
}));
vi.mock("../ipc/events.js", () => ({
  onDeviceListChanged: mocks.onDeviceListChanged,
}));
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));

import { useAudioDevices } from "./useAudioDevices.js";
import * as platform from "../lib/platform.js";
import { sourceMixesStore } from "../persistence/index.js";

const LB = "lb-0123456789abcdef0123456789abcdef";
const CAP = "cap-fedcba9876543210fedcba9876543210";
const APP = "app-00112233445566778899aabbccddeeff";

function device(id, label, output = false) {
  return {
    id,
    label,
    isSystemOutputMonitor: output,
    isLoopback: output,
    defaultSampleRate: 48_000,
    channels: 2,
  };
}

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve;
  /** @type {(reason?: any) => void} */
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  delete window.__PLVS_INITIAL_STATE__;
  mocks.deviceListHandler = null;
  mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue("default");
  mocks.loadCaptureDeviceId.mockResolvedValue("default");
  mocks.listAudioDevices.mockResolvedValue([device(LB, "Speakers", true), device(CAP, "Mic")]);
  mocks.listCaptureApplications.mockResolvedValue([]);
  mocks.previewAudioDevice.mockResolvedValue({
    label: "Speakers",
    sampleRateHz: 48_000,
    channels: 2,
  });
  mocks.saveCaptureDeviceId.mockResolvedValue(undefined);
  mocks.migrateCaptureDeviceId.mockResolvedValue(null);
  mocks.onDeviceListChanged.mockImplementation(async (handler) => {
    mocks.deviceListHandler = handler;
    return mocks.unlisten;
  });
});

describe("useAudioDevices", () => {
  it.each([false, true])(
    "gives Mix Save priority, and retries device migration if Save fails: %s",
    async (saveFails) => {
      const id = "mix-00000000-0000-0000-0000-000000000001";
      const readMixes = vi.spyOn(sourceMixesStore, "read").mockReturnValue({
        list: [{ id, name: "Mix", members: [{ id: APP, label: "Player" }] }],
      });
      try {
        mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue(CAP);
        mocks.loadCaptureDeviceId.mockResolvedValue(CAP);
        const save = deferred();
        mocks.saveCaptureDeviceId.mockReturnValueOnce(save.promise);
        const { result } = renderHook(() => useAudioDevices());
        await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
        let selection;
        await act(async () => {
          selection = result.current.selectCaptureDevice(id, { persistBeforePublish: true });
        });
        expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(id);
        await expect(result.current.selectCaptureDevice("default")).rejects.toMatchObject({
          code: "transitionInProgress",
        });
        await expect(result.current.commitCaptureDevice("default")).rejects.toMatchObject({
          code: "transitionInProgress",
        });
        mocks.migrateCaptureDeviceId.mockResolvedValue(LB);
        await act(async () => mocks.deviceListHandler([device(LB, "Speakers", true)]));
        await waitFor(() => expect(mocks.migrateCaptureDeviceId).toHaveBeenCalledWith(CAP));
        expect(result.current.captureDeviceId).toBe(CAP);
        if (saveFails) {
          await act(async () => {
            save.reject(new Error("disk full"));
            await expect(selection).rejects.toThrow("disk full");
          });
          await waitFor(() => expect(result.current.captureDeviceId).toBe(LB));
          expect(mocks.saveCaptureDeviceId.mock.calls).toEqual([[id], [LB]]);
          return;
        }
        await act(async () => {
          save.resolve();
          await selection;
        });
        expect(result.current.captureDeviceId).toBe(id);
        expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(id);
      } finally {
        readMixes.mockRestore();
      }
    }
  );

  it("keeps the previous Source if persisting a previewing Mix fails, then selects on retry", async () => {
    const id = "mix-00000000-0000-0000-0000-000000000001";
    const readMixes = vi.spyOn(sourceMixesStore, "read").mockReturnValue({
      list: [{ id, name: "Mix", members: [{ id: APP, label: "Player" }] }],
    });
    try {
      const beginDeviceRestartForControl = vi.fn();
      const { result } = renderHook(() =>
        useAudioDevices({ liveLifecycle: "running", beginDeviceRestartForControl })
      );
      await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
      mocks.saveCaptureDeviceId.mockRejectedValueOnce(new Error("disk full"));
      await act(async () => {
        await expect(
          result.current.selectCaptureDevice(id, { persistBeforePublish: true })
        ).rejects.toMatchObject({ message: "disk full", stateCommitted: false });
      });
      expect(result.current.captureDeviceId).toBe("default");
      await act(async () => {
        await result.current.selectCaptureDevice(id, { persistBeforePublish: true });
      });
      expect(result.current.captureDeviceId).toBe(id);
      expect(mocks.saveCaptureDeviceId.mock.calls).toEqual([[id], [id]]);
      expect(beginDeviceRestartForControl).not.toHaveBeenCalled();
    } finally {
      readMixes.mockRestore();
    }
  });

  it("normalizes an unexpected null Source to Automatic", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      captureDeviceId: null,
      multiInstancePersistence: { itemRevisions: {}, collectionRevisions: {} },
    };
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue(null);
    mocks.loadCaptureDeviceId.mockResolvedValue(null);
    const { result } = renderHook(() => useAudioDevices());

    expect(result.current.captureDeviceId).toBe("default");
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));

    expect(result.current.captureDeviceId).toBe("default");
    expect(result.current.safeAudioDeviceId).toBe("default");
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();
  });

  it("publishes one coherent inventory snapshot and awaits selection persistence", async () => {
    const save = deferred();
    mocks.saveCaptureDeviceId.mockReturnValueOnce(save.promise);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    expect(result.current.snapshot).toMatchObject({
      generation: 1,
      requestedId: "default",
      automatic: { available: true, resolved: { label: "Speakers" } },
    });
    expect(result.current.audioDevices.map(({ id }) => id)).toEqual([LB, CAP]);

    let settled = false;
    let selection;
    act(() => {
      selection = result.current.selectCaptureDevice(CAP).then(() => (settled = true));
    });
    await waitFor(() => expect(result.current.captureDeviceId).toBe(CAP));
    expect(settled).toBe(false);
    await act(async () => save.resolve());
    await selection;
    expect(settled).toBe(true);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledWith(CAP);
  });

  it("keeps the visible committed selection and reports persistence failure", async () => {
    mocks.saveCaptureDeviceId.mockRejectedValueOnce(new Error("disk full"));
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    let selection;
    act(() => {
      selection = result.current.selectCaptureDevice(CAP);
    });
    await act(async () => {
      await expect(selection).rejects.toMatchObject({ message: "disk full", stateCommitted: true });
    });
    expect(result.current.captureDeviceId).toBe(CAP);
  });

  it("retries writing the visible source without restarting capture", async () => {
    mocks.saveCaptureDeviceId.mockRejectedValueOnce(new Error("disk full"));
    const beginDeviceRestartForControl = vi.fn(async () => {});
    const { result } = renderHook(() =>
      useAudioDevices({ liveLifecycle: "running", beginDeviceRestartForControl })
    );
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    await act(async () => {
      await expect(result.current.selectCaptureDevice(CAP)).rejects.toThrow("disk full");
      await expect(result.current.selectCaptureDevice(CAP)).resolves.toMatchObject({
        changed: false,
      });
      await result.current.selectCaptureDevice(CAP);
    });
    expect(mocks.saveCaptureDeviceId.mock.calls).toEqual([[CAP], [CAP]]);
    expect(beginDeviceRestartForControl).toHaveBeenCalledOnce();
  });

  it.each(["resolves", "rejects"])(
    "ignores an old preview that %s after a newer selection",
    async (outcome) => {
      const preview = deferred();
      const { result } = renderHook(() => useAudioDevices());
      await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
      mocks.previewAudioDevice.mockReturnValueOnce(preview.promise);
      let first;
      act(() => {
        first = result.current.selectCaptureDevice(LB);
      });
      await act(async () => result.current.selectCaptureDevice(CAP));

      await act(async () => {
        if (outcome === "rejects") preview.reject(new Error("old preview failed"));
        else preview.resolve({ label: "Speakers", sampleRateHz: 48000, channels: 2 });
        await expect(first).resolves.toEqual({ changed: false, requestedId: CAP });
      });
      expect(result.current.captureDeviceId).toBe(CAP);
      expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(CAP);
    }
  );

  it("waits for an earlier native preference write before saving the newer source", async () => {
    const save = deferred();
    mocks.saveCaptureDeviceId.mockReturnValueOnce(save.promise);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    let first;
    let second;
    await act(async () => {
      first = result.current.selectCaptureDevice(LB);
    });
    await act(async () => {
      second = result.current.selectCaptureDevice(CAP);
    });
    expect(result.current.captureDeviceId).toBe(CAP);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(LB);

    await act(async () => {
      save.reject(new Error("first write failed"));
      await expect(first).rejects.toThrow("first write failed");
      await second;
    });
    expect(mocks.saveCaptureDeviceId.mock.calls).toEqual([[LB], [CAP]]);
  });

  it("preflights and awaits the normal Live restart around a running selection", async () => {
    const restart = deferred();
    const beginDeviceRestartForControl = vi.fn(() => restart.promise);
    const { result } = renderHook(() =>
      useAudioDevices({ liveLifecycle: "running", beginDeviceRestartForControl })
    );
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    let settled = false;
    let selection;
    act(() => {
      selection = result.current.selectCaptureDevice(CAP).then(() => (settled = true));
    });
    await waitFor(() => expect(beginDeviceRestartForControl).toHaveBeenCalledOnce());
    expect(mocks.previewAudioDevice).toHaveBeenCalledWith(CAP);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledWith(CAP);
    expect(settled).toBe(false);
    await act(async () => restart.resolve());
    await selection;
    expect(settled).toBe(true);
  });

  it.each([
    { linux: false, channels: 6 },
    { linux: true, channels: 2 },
  ])("selects an App using platform capture metadata ($linux)", async ({ linux, channels }) => {
    const linuxPlatform = vi.spyOn(platform, "isLinux").mockReturnValue(linux);
    mocks.previewAudioDevice.mockResolvedValue({
      label: "Surround Output",
      sampleRateHz: 96_000,
      channels: 6,
    });
    mocks.listCaptureApplications.mockResolvedValue([
      {
        id: APP,
        label: "VLC",
        processId: 4321,
        windowTitle: "reference.wav - VLC",
        captureRoles: linux ? ["L", "R"] : undefined,
      },
    ]);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.captureApplications).toHaveLength(1));

    await act(async () => result.current.selectCaptureDevice(APP));

    expect(result.current.captureDeviceId).toBe(APP);
    expect(result.current.safeAudioDeviceId).toBe(APP);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledWith(APP);
    expect(mocks.previewAudioDevice).not.toHaveBeenCalledWith(APP);
    await expect(result.current.previewSelection(APP)).resolves.toEqual({
      label: "VLC",
      sampleRateHz: 96_000,
      channels,
    });
    linuxPlatform.mockRestore();
  });

  it("preserves a saved application identity while the application is not running", async () => {
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue(APP);
    mocks.loadCaptureDeviceId.mockResolvedValue(APP);
    const { result } = renderHook(() => useAudioDevices());

    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    await waitFor(() => expect(result.current.captureDeviceId).toBe(APP));

    expect(result.current.safeAudioDeviceId).toBe(APP);
    expect(mocks.migrateCaptureDeviceId).not.toHaveBeenCalled();
  });

  it("refreshes the current PID behind a stable application identity", async () => {
    mocks.listCaptureApplications.mockResolvedValue([
      { id: APP, label: "VLC", processId: 4321, windowTitle: "first.wav - VLC" },
    ]);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.captureApplications[0]?.processId).toBe(4321));

    mocks.listCaptureApplications.mockResolvedValue([
      { id: APP, label: "VLC", processId: 9876, windowTitle: "second.wav - VLC" },
    ]);
    await act(async () => result.current.refreshCaptureApplications());

    expect(result.current.captureApplications).toEqual([
      {
        id: APP,
        label: "VLC",
        processId: 9876,
        processIds: [9876],
        windowTitle: "second.wav - VLC",
      },
    ]);
    expect(result.current.captureDeviceId).toBe("default");
  });

  it("normalizes the complete process set used to rebind multi-process applications", async () => {
    mocks.listCaptureApplications.mockResolvedValue([
      {
        id: APP,
        label: "Browser",
        processId: 4321,
        processIds: [9000, 4321, 9000, -1],
        windowTitle: "com.example.browser",
      },
    ]);
    const { result } = renderHook(() => useAudioDevices());

    await waitFor(() => expect(result.current.captureApplications).toHaveLength(1));
    expect(result.current.captureApplications[0].processIds).toEqual([4321, 9000]);
  });

  it("polls application inventory while a stable application identity is selected", async () => {
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue(APP);
    mocks.loadCaptureDeviceId.mockResolvedValue(APP);

    const { result, unmount } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.captureDeviceId).toBe(APP));
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 2_000);

    const intervalId = setIntervalSpy.mock.results.at(-1).value;
    unmount();
    expect(clearIntervalSpy).toHaveBeenCalledWith(intervalId);
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });

  it("leaves the current Live session untouched when preflight fails", async () => {
    const beginDeviceRestartForControl = vi.fn();
    const { result } = renderHook(() =>
      useAudioDevices({ liveLifecycle: "running", beginDeviceRestartForControl })
    );
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    mocks.previewAudioDevice.mockRejectedValueOnce(new Error("device vanished"));
    await expect(result.current.selectCaptureDevice(CAP)).rejects.toMatchObject({
      code: "deviceUnavailable",
    });
    expect(beginDeviceRestartForControl).not.toHaveBeenCalled();
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();
    expect(result.current.captureDeviceId).toBe("default");
  });

  it("keeps a committed selection when the normal Live restart fails", async () => {
    const restart = deferred();
    const { result } = renderHook(() =>
      useAudioDevices({
        liveLifecycle: "running",
        beginDeviceRestartForControl: () => restart.promise,
      })
    );
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    const selection = result.current.selectCaptureDevice(CAP);
    const failedSelection = expect(selection).rejects.toThrow("device busy");
    await waitFor(() => expect(result.current.captureDeviceId).toBe(CAP));
    await act(async () => restart.reject(new Error("device busy")));
    await act(async () => {
      await failedSelection;
    });
    expect(result.current.captureDeviceId).toBe(CAP);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledWith(CAP);
  });

  it("advances generation for hotplug without changing the requested selection", async () => {
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.generation).toBe(1));
    await act(async () => mocks.deviceListHandler([device(LB, "Renamed Speakers", true)]));
    await waitFor(() => expect(result.current.snapshot.generation).toBe(2));
    expect(result.current.captureDeviceId).toBe("default");
    expect(result.current.audioDevices.map(({ label }) => label)).toEqual(["Renamed Speakers"]);
  });

  it("changes the Automatic signature when the default output moves to a same-format device", async () => {
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.defaultOutputLabel).toBe("Speakers"));
    const before = result.current.defaultOutputFormatSig;

    mocks.previewAudioDevice.mockResolvedValue({
      label: "Headphones",
      sampleRateHz: 48_000,
      channels: 2,
    });
    await act(async () => mocks.deviceListHandler([device(LB, "Speakers", true)]));

    await waitFor(() => expect(result.current.defaultOutputLabel).toBe("Headphones"));
    expect(result.current.defaultOutputFormatSig).not.toBe(before);
    expect(result.current.captureDeviceId).toBe("default");
  });

  it("keeps a disconnected exact selection through inventory refresh and reconnection", async () => {
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue(CAP);
    mocks.loadCaptureDeviceId.mockResolvedValue(CAP);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.generation).toBe(1));

    await act(async () => mocks.deviceListHandler([device(LB, "Speakers", true)]));
    await waitFor(() => expect(mocks.migrateCaptureDeviceId).toHaveBeenCalledWith(CAP));
    expect(result.current.captureDeviceId).toBe(CAP);
    expect(result.current.safeAudioDeviceId).toBe(CAP);
    expect(result.current.audioDevices.some((entry) => entry.id === CAP)).toBe(false);

    await act(async () =>
      mocks.deviceListHandler([device(LB, "Speakers", true), device(CAP, "Mic")])
    );
    await waitFor(() =>
      expect(result.current.audioDevices.some((entry) => entry.id === CAP)).toBe(true)
    );
    expect(result.current.captureDeviceId).toBe(CAP);
    expect(result.current.snapshot.migrationState).toBeNull();
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();
  });

  it("keeps the last observation when listing devices or previewing Automatic fails", async () => {
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue(CAP);
    mocks.loadCaptureDeviceId.mockResolvedValue(CAP);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() =>
      expect(result.current.audioDevices.some(({ id }) => id === CAP)).toBe(true)
    );
    const generation = result.current.snapshot.generation;
    mocks.listAudioDevices.mockRejectedValueOnce(new Error("Audio service unavailable"));
    await act(async () => result.current.refreshInventory());
    expect(result.current.snapshot.generation).toBe(generation);
    expect(result.current.audioDevices.some(({ id }) => id === CAP)).toBe(true);

    mocks.previewAudioDevice.mockRejectedValueOnce(new Error("Default output query unavailable"));
    await act(async () => mocks.deviceListHandler([device(LB, "Speakers", true)]));
    expect(result.current.audioDevices.some(({ id }) => id === CAP)).toBe(false);
    expect(result.current.defaultOutputLabel).toBe("Speakers");
  });

  it("coalesces overlapping application polls and publishes the completed observation", async () => {
    const app = { id: APP, label: "VLC", processId: 100 };
    mocks.listCaptureApplications.mockResolvedValue([app]);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.captureApplications[0]?.processId).toBe(100));
    const slow = deferred();
    mocks.listCaptureApplications.mockReturnValueOnce(slow.promise);
    const before = mocks.listCaptureApplications.mock.calls.length;
    let first, second, third;
    act(() => {
      first = result.current.refreshCaptureApplications();
      second = result.current.refreshCaptureApplications();
      third = result.current.refreshCaptureApplications();
    });
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(mocks.listCaptureApplications).toHaveBeenCalledTimes(before + 1);
    await act(async () => {
      slow.resolve([{ ...app, processId: 200 }]);
      await Promise.all([first, second, third]);
    });
    expect(result.current.captureApplications[0]?.processId).toBe(200);
    mocks.listCaptureApplications.mockResolvedValueOnce([{ ...app, processId: 300 }]);
    await act(async () => result.current.refreshCaptureApplications());
    expect(result.current.captureApplications[0]?.processId).toBe(300);
  });

  it("keeps the latest application process when an older full refresh returns late", async () => {
    const app = { id: APP, label: "VLC", processId: 100 };
    mocks.listCaptureApplications.mockResolvedValue([app]);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.captureApplications[0]?.processId).toBe(100));
    const slow = deferred();
    mocks.listCaptureApplications.mockReturnValueOnce(slow.promise);
    let pending;
    act(() => {
      pending = result.current.refreshInventory();
    });
    mocks.listCaptureApplications.mockResolvedValueOnce([{ ...app, processId: 200 }]);
    await act(async () => result.current.refreshCaptureApplications());
    await act(async () => {
      slow.resolve([app]);
      await pending;
    });
    expect(result.current.captureApplications[0]?.processId).toBe(200);
  });

  it("detects a new Automatic endpoint with the same label and format", async () => {
    const preview = { label: "Speakers", sampleRateHz: 48_000, channels: 2 };
    mocks.previewAudioDevice.mockResolvedValue({ ...preview, endpointId: "first" });
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.inventoryReady).toBe(true));
    const before = result.current.defaultOutputFormatSig;
    mocks.previewAudioDevice.mockResolvedValue({ ...preview, endpointId: "second" });
    await act(async () => result.current.refreshInventory());
    expect(result.current.defaultOutputFormatSig).not.toBe(before);
    expect(result.current.defaultOutputLabel).toBe("Speakers");
  });

  it("migrates a stored legacy ID when its device becomes available later", async () => {
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue("in:0");
    mocks.loadCaptureDeviceId.mockResolvedValue("in:0");
    mocks.listAudioDevices.mockResolvedValue([device(LB, "Speakers", true)]);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.migrationState?.state).toBe("failed"));
    expect(result.current.captureDeviceId).toBe("in:0");
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();

    mocks.migrateCaptureDeviceId.mockResolvedValue(CAP);
    await act(async () =>
      mocks.deviceListHandler([device(LB, "Speakers", true), device(CAP, "Mic")])
    );
    await waitFor(() => expect(result.current.captureDeviceId).toBe(CAP));
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(CAP);
  });

  it("defers legacy device discovery while a Mix draft is open", async () => {
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue("in:0");
    mocks.loadCaptureDeviceId.mockResolvedValue("in:0");
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.migrationState?.state).toBe("failed"));

    act(() => result.current.setLegacyMigrationPaused(true));
    mocks.migrateCaptureDeviceId.mockResolvedValue(CAP);
    await act(async () => mocks.deviceListHandler([device(CAP, "Recovered Mic")]));
    expect(result.current.captureDeviceId).toBe("in:0");
    expect(mocks.migrateCaptureDeviceId).toHaveBeenCalledTimes(1);
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();

    act(() => result.current.setLegacyMigrationPaused(false));
    await waitFor(() => expect(result.current.captureDeviceId).toBe(CAP));
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(CAP);
  });

  it("discards an in-flight legacy device preview when a Mix draft opens", async () => {
    const preview = deferred();
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue("in:0");
    mocks.loadCaptureDeviceId.mockResolvedValue("in:0");
    mocks.migrateCaptureDeviceId.mockResolvedValue(CAP);
    mocks.previewAudioDevice.mockImplementation(async (id) =>
      id === CAP ? preview.promise : { label: "Speakers", sampleRateHz: 48_000, channels: 2 }
    );
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(mocks.previewAudioDevice).toHaveBeenCalledWith(CAP));

    act(() => result.current.setLegacyMigrationPaused(true));
    await act(async () => preview.resolve({ label: "Mic", sampleRateHz: 48_000, channels: 2 }));
    expect(result.current.captureDeviceId).toBe("in:0");
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();

    act(() => result.current.setLegacyMigrationPaused(false));
    await waitFor(() => expect(result.current.captureDeviceId).toBe(CAP));
    expect(mocks.migrateCaptureDeviceId).toHaveBeenCalledTimes(2);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(CAP);
  });

  it("gives a pending explicit choice priority over legacy migration", async () => {
    const preview = deferred();
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue("in:0");
    mocks.loadCaptureDeviceId.mockResolvedValue("in:0");
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.snapshot.migrationState?.state).toBe("failed"));

    mocks.previewAudioDevice.mockReturnValueOnce(preview.promise);
    let selection;
    act(() => {
      selection = result.current.selectCaptureDevice(CAP);
    });
    mocks.migrateCaptureDeviceId.mockResolvedValue(LB);
    await act(async () =>
      mocks.deviceListHandler([device(LB, "New Speakers", true), device(CAP, "Mic")])
    );
    expect(mocks.migrateCaptureDeviceId).toHaveBeenCalledTimes(2);
    expect(mocks.saveCaptureDeviceId).not.toHaveBeenCalled();

    await act(async () => {
      preview.resolve({ label: "Mic", sampleRateHz: 48000, channels: 2 });
      await selection;
    });
    expect(result.current.captureDeviceId).toBe(CAP);
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledExactlyOnceWith(CAP);
  });

  it("drops a stale Automatic preview instead of overwriting a newer inventory", async () => {
    const firstPreview = deferred();
    const secondPreview = deferred();
    mocks.previewAudioDevice
      .mockReturnValueOnce(firstPreview.promise)
      .mockReturnValueOnce(secondPreview.promise);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(mocks.deviceListHandler).toBeTypeOf("function"));
    act(() => mocks.deviceListHandler([device(CAP, "New Mic")]));
    await act(async () =>
      secondPreview.resolve({ label: "New Default", sampleRateHz: 96_000, channels: 2 })
    );
    await waitFor(() =>
      expect(result.current.snapshot.automatic.resolved?.label).toBe("New Default")
    );
    await act(async () =>
      firstPreview.resolve({ label: "Old Default", sampleRateHz: 44_100, channels: 2 })
    );
    expect(result.current.snapshot.automatic.resolved?.label).toBe("New Default");
    expect(result.current.audioDevices[0].id).toBe(CAP);
  });

  it("migrates an unavailable legacy ID through the same awaited owner", async () => {
    mocks.readCaptureDeviceIdFromLocalStorage.mockReturnValue("out:2");
    mocks.loadCaptureDeviceId.mockResolvedValue("out:2");
    mocks.migrateCaptureDeviceId.mockResolvedValue(CAP);
    const { result } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(result.current.captureDeviceId).toBe(CAP));
    expect(mocks.migrateCaptureDeviceId).toHaveBeenCalledWith("out:2");
    expect(mocks.saveCaptureDeviceId).toHaveBeenCalledWith(CAP);
    expect(result.current.snapshot.migrationState).toBeNull();
  });

  it("cancels pending inventory and migration work on unmount", async () => {
    const preview = deferred();
    mocks.previewAudioDevice.mockReturnValue(preview.promise);
    const { unmount } = renderHook(() => useAudioDevices());
    await waitFor(() => expect(mocks.onDeviceListChanged).toHaveBeenCalled());
    unmount();
    await act(async () => preview.resolve({ label: "Late", sampleRateHz: 48_000, channels: 2 }));
    expect(mocks.unlisten).toHaveBeenCalledOnce();
  });
});

it("changes the capture signature when Stereo moves to another physical pair", async () => {
  mocks.previewAudioDevice.mockResolvedValue({
    label: "Speakers",
    channels: 2,
    sampleRateHz: 48000,
    monitorSignature: "[0,1]:L,R",
  });
  const { result } = renderHook(() => useAudioDevices());
  await waitFor(() => expect(result.current.defaultOutputFormatSig).toContain("[0,1]"));
  const before = result.current.defaultOutputFormatSig;
  mocks.previewAudioDevice.mockResolvedValue({
    label: "Speakers",
    channels: 2,
    sampleRateHz: 48000,
    monitorSignature: "[2,3]:L,R",
  });
  await act(async () =>
    mocks.deviceListHandler([{ ...device(LB, "Speakers", true), monitorSignature: "[2,3]:L,R" }])
  );
  await waitFor(() => expect(result.current.defaultOutputFormatSig).not.toBe(before));
  expect(result.current.audioDevices[0].monitorSignature).toBe("[2,3]:L,R");
});

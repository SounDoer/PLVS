/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useCaptureTransport } from "./useCaptureTransport.js";
import { takeLiveReload } from "../ipc/liveReload.js";

vi.mock("../ipc/liveReload.js", () => ({ takeLiveReload: vi.fn() }));

function setup() {
  const display = {
    clearNotice: vi.fn(),
    raiseNotice: vi.fn(),
    setSelectedOffset: vi.fn(),
    setShowClock: vi.fn(),
    clock: { startTimer: vi.fn(), stopTimer: vi.fn() },
  };
  const intake = { beginCaptureSession: vi.fn(), restoreStoppedHistory: vi.fn(async () => true) };
  const hook = renderHook(() => useCaptureTransport({ display, getLiveIntake: () => intake }));
  return { ...hook, display, intake };
}

describe("useCaptureTransport lifecycle", () => {
  it("restores recorded loss for stopped review even when native carry is unavailable", async () => {
    const attachment = {
      boundary: { streamId: null, droppedChunks: 7, measurementId: 5, possibleInterruptions: 2 },
      continuable: false,
      history: { sampleRate: 48000, generation: 3, retentionSec: 60 },
    };
    vi.mocked(takeLiveReload).mockReturnValueOnce(attachment);
    const { result, intake } = setup();
    await act(async () => {});
    expect(intake.restoreStoppedHistory).toHaveBeenCalledOnce();
    expect(result.current.audioDrop?.chunks).toBe(7);
    expect(result.current.interruption).toEqual({ measurementId: 5, count: 2 });
    expect(result.current.rejoinRef.current).toBeNull();
    expect(result.current.running).toBe(false);
  });

  it("preserves a Snapshot at Stop and reconciles cumulative losses once", async () => {
    const { result, display } = setup();
    let starting, stopping;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStarted();
    });
    await starting;
    const report = result.current.beginAudioDropStream();
    act(() => {
      report.total(3);
      report.total(8);
      report.total(8);
    });
    expect(result.current.audioDrop.chunks).toBe(8);
    act(() => {
      stopping = result.current.stopLiveForControl();
      result.current.markStopped();
    });
    await stopping;
    expect(display.setSelectedOffset).not.toHaveBeenCalled();
    expect(result.current.audioDrop.chunks).toBe(8);
  });

  it("stops a running Live for system sleep like an ordinary Stop and says why", async () => {
    const { result, display } = setup();
    let starting;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStarted();
    });
    await starting;

    let stopped;
    act(() => {
      stopped = result.current.stopLiveForSystemSleep();
    });
    expect(stopped).toBe(true);
    expect(result.current.lifecycle).toBe("stopping");
    expect(result.current.stopReason).toBe("systemSleep");
    expect(display.raiseNotice).toHaveBeenCalledWith(
      "info",
      "Stopped for System Sleep",
      expect.stringContaining("Select Start"),
      { persistent: true }
    );
    act(() => result.current.markStopped());
    expect(result.current.lifecycle).toBe("stopped");
    expect(result.current.lastError).toBeNull();

    // The wake that follows, and Windows' second resume event, find nothing to stop.
    act(() => {
      stopped = result.current.stopLiveForSystemSleep();
    });
    expect(stopped).toBe(false);
    expect(display.raiseNotice).toHaveBeenCalledTimes(1);

    act(() => {
      void result.current.startLiveForControl();
    });
    expect(result.current.stopReason).toBeNull();
  });

  it("stops for a sleep that arrived during a device restart once the restart settles", async () => {
    const { result, display } = setup();
    let starting;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStarted();
    });
    await starting;
    let restarting;
    act(() => {
      restarting = result.current.beginDeviceRestartForControl();
    });
    act(() => {
      result.current.stopLiveForSystemSleep();
    });
    expect(result.current.lifecycle).toBe("running");
    expect(display.raiseNotice).not.toHaveBeenCalled();

    act(() => result.current.markStarted({ resolvedDeviceId: "device-2" }));
    await restarting;
    expect(result.current.lifecycle).toBe("stopping");
    expect(result.current.stopReason).toBe("systemSleep");
    expect(display.raiseNotice).toHaveBeenCalledTimes(1);
  });

  it("does not stop a Live that is already stopping or failed for system sleep", () => {
    const { result, display } = setup();
    act(() => result.current.halt(new Error("Capture stopped")));
    let stopped;
    act(() => {
      stopped = result.current.stopLiveForSystemSleep();
    });
    expect(stopped).toBe(false);
    expect(result.current.stopReason).toBeNull();
    expect(display.raiseNotice).not.toHaveBeenCalled();
  });

  it("settles start only after the engine acknowledges capture", async () => {
    const { result } = setup();
    let settled = false;
    let starting;
    act(() => {
      starting = result.current.startLiveForControl().then(() => (settled = true));
    });
    expect(result.current.lifecycle).toBe("starting");
    expect(settled).toBe(false);
    act(() => result.current.markStarted({ resolvedDeviceId: "device-1" }));
    await starting;
    expect(result.current.lifecycle).toBe("running");
    expect(result.current.resolvedDeviceId).toBe("device-1");
  });

  it.each(["start", "source switch"])(
    "acknowledges %s into a waiting App and allows Stop",
    async (operation) => {
      const { result } = setup();
      let starting;
      act(() => {
        starting = result.current.startLiveForControl();
      });
      let accepted = starting;
      if (operation === "source switch") {
        act(() => result.current.markStarted({ resolvedDeviceId: "previous" }));
        await starting;
        act(() => {
          accepted = result.current.beginDeviceRestartForControl();
        });
        expect(result.current.deviceTransition).toBe("restarting");
      }
      act(() => result.current.markSourceWaiting());
      await accepted;
      expect(result.current.lifecycle).toBe("running");
      expect(result.current.deviceTransition).toBeNull();
      expect(result.current.resolvedDeviceId).toBeNull();
      let stopped;
      act(() => {
        stopped = result.current.stopLiveForControl();
      });
      expect(result.current.lifecycle).toBe("stopping");
      act(() => result.current.markStopped());
      await stopped;
      expect(result.current.lifecycle).toBe("stopped");
    }
  );

  it("settles stop after native shutdown", async () => {
    const { result } = setup();
    let starting;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStarted();
    });
    await starting;

    let stopping;
    act(() => {
      stopping = result.current.stopLiveForControl();
    });
    expect(result.current.lifecycle).toBe("stopping");
    act(() => result.current.markStopped());
    await stopping;
    expect(result.current.lifecycle).toBe("stopped");
  });

  it("settles stop after a capture failure without an engine acknowledgement", async () => {
    // A failure has already halted capture: `running` is false, so the audio engine has nothing to
    // shut down and never calls `markStopped`. Waiting for it left the stop pending forever, and
    // Agent Control's serialized queue -- every later command -- hung behind it.
    const { result } = setup();
    let starting;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStartFailed(new Error("device busy"));
    });
    await expect(starting).rejects.toThrow("device busy");
    expect(result.current.lifecycle).toBe("error");

    let settled = false;
    await act(async () => {
      void result.current.stopLiveForControl().then(() => (settled = true));
    });
    expect(settled).toBe(true);
    expect(result.current.lifecycle).toBe("stopped");
    expect(result.current.running).toBe(false);
  });

  it.each([0, 3])("retains losses on resume with %i early drops", (early) => {
    const { result } = setup();
    const first = result.current.beginAudioDropStream();
    act(() => result.current.markStarted());
    act(() => first(7));
    act(() => result.current.markStopped());
    const resumed = result.current.beginAudioDropStream(true);
    act(() => first(9));
    act(() => resumed(early));
    act(() => result.current.markStarted());
    expect(result.current.audioDrop.chunks).toBe(7 + early);
    act(() => resumed(2));
    expect(result.current.audioDrop.chunks).toBe(9 + early);
    act(() => result.current.clearAudioDrop());
    act(() => resumed(1));
    expect(result.current.audioDrop.chunks).toBe(1);
  });

  it("retires the previous count only when the owning stream rejects continuation", () => {
    const { result } = setup();
    const first = result.current.beginAudioDropStream();
    act(() => first(7));
    const resumed = result.current.beginAudioDropStream(true);
    act(() => result.current.markStarted());
    act(() => first.restart());
    expect(result.current.audioDrop.chunks).toBe(7);
    act(() => resumed.restart());
    expect(result.current.audioDrop).toBeNull();
    act(() => resumed(2));
    expect(result.current.audioDrop.chunks).toBe(2);
  });

  it("accepts final loss totals when Stop confirms a recovered measurement", () => {
    const { result } = setup();
    const recovered = result.current.beginAudioDropStream(false, true);
    act(() => recovered(2));
    act(() => result.current.clearAudioDrop(true));
    act(() => recovered.total(5));
    expect(result.current.audioDrop?.chunks).toBe(5);
  });

  it("shows losses before the first recovery frame and never replays them across Clear", () => {
    const { result } = setup();
    act(() => result.current.markStarted());
    const initial = result.current.beginAudioDropStream();
    act(() => initial(10));
    const failed = result.current.beginAudioDropStream(false, true);
    act(() => failed.total(2));
    act(() => failed.total(2));
    expect(result.current.audioDrop.chunks).toBe(12);
    const recovered = result.current.beginAudioDropStream(false, true);
    act(() => recovered.total(1));
    act(() => recovered.total(4));
    expect(result.current.audioDrop.chunks).toBe(16);
    const dismissed = result.current.audioDrop.version;
    act(() => result.current.markStarted());
    expect(result.current.audioDrop.chunks).toBe(4);
    expect(result.current.audioDrop.version).toBe(dismissed);
    act(() => recovered(1));
    expect(result.current.audioDrop.version).toBeGreaterThan(dismissed);
    const next = result.current.beginAudioDropStream(false, true);
    act(() => next(5));
    act(() => result.current.clearAudioDrop());
    act(() => result.current.markStarted());
    expect(result.current.audioDrop).toBeNull();
    act(() => next(2));
    expect(result.current.audioDrop.chunks).toBe(2);
  });

  it.each(["stopped", "error"])("retires the %s stream on Clear or replacement", (state) => {
    const { result } = setup();
    const first = result.current.beginAudioDropStream();
    act(() => result.current.markStarted());
    act(() => {
      if (state === "error") result.current.halt(new Error("Device lost"));
      else result.current.markStopped();
    });
    expect(result.current.lifecycle).toBe(state);
    act(() => first(7));
    expect(result.current.audioDrop.chunks).toBe(7);
    act(() => result.current.clearAudioDrop());
    act(() => first(9));
    expect(result.current.audioDrop).toBeNull();
    const old = result.current.beginAudioDropStream();
    const current = result.current.beginAudioDropStream();
    act(() => current(3));
    act(() => old(9));
    expect(result.current.audioDrop.chunks).toBe(3);
  });

  it("keeps possible interruptions separate through Stop and rejects stale reports after Clear", () => {
    const { result } = setup();
    const first = result.current.beginAudioDropStream();
    act(() => first.interruptions(1, 4));
    act(() => result.current.markStarted());
    expect(result.current.audioDrop).toBeNull();
    expect(result.current.interruption).toEqual({ count: 1, measurementId: 4 });
    act(() => result.current.markStopped());
    const resumed = result.current.beginAudioDropStream(true);
    act(() => result.current.markStarted());
    act(() => first.interruptions(8, 4));
    expect(result.current.interruption.count).toBe(1);
    act(() => resumed.interruptions(2, 4));
    expect(result.current.interruption.count).toBe(2);
    act(() => result.current.markStopped());
    act(() => result.current.clearAudioDrop());
    act(() => resumed.interruptions(9, 4));
    expect(result.current.interruption).toBeNull();
  });

  it("keeps dropped-audio evidence until a new session starts or Live is cleared", () => {
    const { result } = setup();
    act(() => result.current.recordAudioDrop(0));
    expect(result.current.audioDrop).toBe(null);

    act(() => result.current.recordAudioDrop(3));
    act(() => {
      const displayedKey = String(result.current.audioDrop.version);
      result.current.recordAudioDrop(2);
      expect(result.current.isCurrentAudioDrop(displayedKey)).toBe(false);
    });
    expect(result.current.audioDrop).toEqual({ chunks: 5, since: expect.any(Number), version: 2 });

    act(() => result.current.markStopped());
    expect(result.current.audioDrop?.chunks).toBe(5);

    act(() => result.current.markStarted());
    expect(result.current.audioDrop).toBe(null);

    act(() => result.current.recordAudioDrop(1));
    expect(result.current.audioDrop.version).toBeGreaterThan(2);
    const displayedKey = String(result.current.audioDrop.version);
    expect(result.current.isCurrentAudioDrop(displayedKey)).toBe(true);
    act(() => {
      result.current.clearAudioDrop();
      expect(result.current.isCurrentAudioDrop(displayedKey)).toBe(false);
    });
    expect(result.current.audioDrop).toBe(null);
  });

  it("exposes device restart settlement and blocks overlapping Transport actions", async () => {
    const { result } = setup();
    let starting;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStarted({ resolvedDeviceId: "device-1" });
    });
    await starting;

    let settled = false;
    let restart;
    act(() => {
      restart = result.current.beginDeviceRestartForControl().then(() => (settled = true));
    });
    expect(result.current.lifecycle).toBe("running");
    expect(result.current.deviceTransition).toBe("restarting");
    expect(settled).toBe(false);
    await expect(result.current.stopLiveForControl()).rejects.toMatchObject({
      code: "transitionInProgress",
    });
    act(() => result.current.markStarted({ resolvedDeviceId: "device-2" }));
    await restart;
    expect(settled).toBe(true);
    expect(result.current.deviceTransition).toBeNull();
    expect(result.current.resolvedDeviceId).toBe("device-2");
  });

  it("preserves a failed restart as stopped/error and rejects its settlement", async () => {
    const { result } = setup();
    let starting;
    act(() => {
      starting = result.current.startLiveForControl();
      result.current.markStarted({ resolvedDeviceId: "device-1" });
    });
    await starting;

    let restart;
    act(() => {
      restart = result.current.beginDeviceRestartForControl();
      result.current.markStartFailed(new Error("new device busy"));
    });
    await expect(restart).rejects.toThrow("new device busy");
    expect(result.current.running).toBe(false);
    expect(result.current.lifecycle).toBe("error");
    expect(result.current.deviceTransition).toBeNull();
    expect(result.current.lastError).toEqual({ message: "new device busy" });
  });
});

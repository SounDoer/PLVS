/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useMeterDisplay, INITIAL_METER_AUDIO, CLEARED_METER_AUDIO } from "./useMeterDisplay.js";

describe("useMeterDisplay", () => {
  it("retires stale detector errors without dismissing unrelated notices", () => {
    const { result } = renderHook(() => useMeterDisplay());
    act(() =>
      result.current.raiseNotice("error", "Detector stopped", "", {
        helpTopic: "dialogue-detection",
      })
    );
    act(() => result.current.clearDialogueNotice());
    expect(result.current.notice).toBeNull();
    act(() => result.current.raiseNotice("error", "Device lost"));
    act(() => result.current.clearDialogueNotice());
    expect(result.current.notice.text).toBe("Device lost");
  });

  it("retains a partial Mix after recovery and clears it without accepting a delayed pre-Clear report", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMeterDisplay());
      vi.setSystemTime(100);
      act(() => result.current.beginMixCapture("mix", false));
      act(() =>
        result.current.updateMixCapture("mix", { unavailable: ["player"], partialAt: 150 })
      );
      act(() => result.current.updateMixCapture("mix", { unavailable: [], partialAt: null }));
      expect(result.current.mixCaptureStatus).toEqual({
        sourceId: "mix",
        unavailable: [],
        incomplete: true,
        episode: 2,
        lastPartialAt: 150,
      });
      act(() => result.current.beginMixCapture("mix", true));
      expect(result.current.mixCaptureStatus).toMatchObject({ incomplete: true, episode: 2 });
      act(() =>
        result.current.updateMixCapture("mix", { unavailable: ["player"], partialAt: 175 })
      );
      act(() => result.current.updateMixCapture("mix", { unavailable: [], partialAt: null }));
      expect(result.current.mixCaptureStatus).toMatchObject({ incomplete: true, episode: 5 });
      vi.setSystemTime(200);
      act(() => result.current.clearMixMeasurement());
      act(() =>
        result.current.updateMixCapture("mix", { unavailable: ["player"], partialAt: 150 })
      );
      expect(result.current.mixCaptureStatus).toEqual({
        sourceId: "mix",
        unavailable: ["player"],
        incomplete: false,
        episode: 7,
        lastPartialAt: null,
      });
      act(() =>
        result.current.updateMixCapture("mix", { unavailable: ["player"], partialAt: 210 })
      );
      expect(result.current.mixCaptureStatus).toMatchObject({ incomplete: true, episode: 8 });
      act(() => result.current.updateMixCapture("mix", { unavailable: [], partialAt: 212 }));
      expect(result.current.mixCaptureStatus.episode).toBe(8);
      act(() => result.current.updateMixCapture("mix", { unavailable: [], partialAt: 215 }));
      expect(result.current.mixCaptureStatus.episode).toBe(10);
      act(() => result.current.updateMixCapture("mix", { unavailable: [], partialAt: 215 }));
      expect(result.current.mixCaptureStatus.episode).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });
  it("requires explicit interrupted-work metadata before a notice can force Dock controls open", () => {
    const { result } = renderHook(() => useMeterDisplay());
    act(() => result.current.raiseNotice("error", "Could Not Reserve Space"));
    expect(result.current.notice.requiresAttention).not.toBe(true);
    act(() =>
      result.current.raiseNotice("error", "Capture Stopped", undefined, { requiresAttention: true })
    );
    expect(result.current.notice.requiresAttention).toBe(true);
    act(() => result.current.raiseNotice("info", "Capture Recovered"));
    expect(result.current.notice.requiresAttention).not.toBe(true);
  });
  it("starts with the initial meter snapshot and no transport notice", () => {
    const { result } = renderHook(() => useMeterDisplay());
    expect(result.current.audio).toEqual(INITIAL_METER_AUDIO);
    expect(result.current.latestAudioRef.current).toEqual(INITIAL_METER_AUDIO);
    expect(result.current.selectedOffset).toBe(-1);
    expect(result.current.notice).toBeNull();
    expect(result.current.showClock).toBe(false);
  });

  it("starts without a transport notice", () => {
    const { result } = renderHook(() => useMeterDisplay());

    expect(result.current.notice).toBeNull();
  });

  it("raises and clears a transport notice", () => {
    const { result } = renderHook(() => useMeterDisplay());

    act(() => result.current.raiseNotice("error", "Audio unavailable"));
    expect(result.current.notice).toEqual({ kind: "error", text: "Audio unavailable" });

    act(() => result.current.clearNotice());
    expect(result.current.notice).toBeNull();
  });

  it("dismisses informational notices on their own but keeps errors", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMeterDisplay());

      act(() => result.current.raiseNotice("info", "Measurement Restarted"));
      act(() => vi.advanceTimersByTime(4999));
      expect(result.current.notice?.kind).toBe("info");
      act(() => vi.advanceTimersByTime(1));
      expect(result.current.notice).toBeNull();

      act(() => result.current.raiseNotice("error", "Audio unavailable"));
      act(() => vi.advanceTimersByTime(10_000));
      expect(result.current.notice?.kind).toBe("error");

      act(() =>
        result.current.raiseNotice("info", "Stopped for System Sleep", undefined, {
          persistent: true,
        })
      );
      act(() => vi.advanceTimersByTime(60_000));
      expect(result.current.notice?.text).toBe("Stopped for System Sleep");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps technical notice details separate from user-facing text", () => {
    const { result } = renderHook(() => useMeterDisplay());

    act(() =>
      result.current.raiseNotice(
        "error",
        "Dock Move Failed",
        "Dock failed: unable to resolve appbar monitor"
      )
    );

    expect(result.current.notice).toEqual({
      kind: "error",
      text: "Dock Move Failed",
      details: "Dock failed: unable to resolve appbar monitor",
    });
  });

  it("mirrors selectedOffset into selectedOffsetRef", () => {
    const { result } = renderHook(() => useMeterDisplay());
    act(() => result.current.setSelectedOffset(42));
    expect(result.current.selectedOffsetRef.current).toBe(42);
    expect(result.current.selectedOffset).toBe(42);
  });

  it("supports functional selectedOffset updates", () => {
    const { result } = renderHook(() => useMeterDisplay());
    act(() => result.current.setSelectedOffset(10));
    act(() => result.current.setSelectedOffset((previous) => previous + 5));
    expect(result.current.selectedOffsetRef.current).toBe(15);
    expect(result.current.selectedOffset).toBe(15);
  });

  it("freezes the live snapshot session time while selectedOffset changes, even with animation frames paused", () => {
    // A hidden window pauses requestAnimationFrame; Snapshot selection must still see the real
    // session time, for example when Agent Control selects one while PLVS is in the background.
    let nowMs = 0;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    try {
      const { result } = renderHook(() => useMeterDisplay());
      act(() => result.current.clock.startTimer());
      nowMs = 25 * 60_000;

      act(() => result.current.setSelectedOffset(0));
      expect(result.current.selectedSnapshotTimeMs).toBe(25 * 60_000);

      nowMs = 26 * 60_000;
      act(() => result.current.selectSnapshot(0, { timestampMs: 1020, edgeMs: 1060 }));
      expect(result.current.selectedSnapshotTimeMs).toBe(25 * 60_000 - 40);
      act(() => result.current.selectSnapshot(0, { timestampMs: 1050, edgeMs: 1060 }));
      expect(result.current.selectedSnapshotTimeMs).toBe(25 * 60_000 - 10);
      act(() => result.current.setSelectedOffset(60));
      expect(result.current.selectedSnapshotTimeMs).toBe(24 * 60_000);

      act(() => result.current.setSelectedOffset(-1));
      nowMs = 30 * 60_000;
      act(() => result.current.setSelectedOffset(0));
      expect(result.current.selectedSnapshotTimeMs).toBe(30 * 60_000);
    } finally {
      nowSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it("clearAudio replaces the snapshot with the clear-time literal", () => {
    const { result } = renderHook(() => useMeterDisplay());
    act(() => result.current.setAudio((a) => ({ ...a, momentary: -12 })));
    act(() => result.current.clearAudio());
    // Deliberate full replacement with the (smaller) clear-time shape — see the
    // CLEARED_METER_AUDIO comment in useMeterDisplay.js.
    expect(result.current.audio).toEqual(CLEARED_METER_AUDIO);
    expect(result.current.latestAudioRef.current).toEqual(CLEARED_METER_AUDIO);
  });

  it("reduces batched updater calls against the synchronous latest ref", () => {
    const { result } = renderHook(() => useMeterDisplay());

    act(() => {
      result.current.setAudio((previous) => ({
        ...previous,
        samplePeakMaxL: Math.max(previous.samplePeakMaxL, -8),
      }));
      result.current.setAudio((previous) => ({
        ...previous,
        samplePeakMaxL: Math.max(previous.samplePeakMaxL, -3),
      }));
    });

    expect(result.current.audio.samplePeakMaxL).toBe(-3);
    expect(result.current.latestAudioRef.current.samplePeakMaxL).toBe(-3);
  });

  it("publishes the latest complete audio once when leaving snapshot mode", () => {
    const { result } = renderHook(() => useMeterDisplay());
    const pausedLatest = { ...INITIAL_METER_AUDIO, momentary: -7, samplePeakMaxL: -2 };

    act(() => result.current.setSelectedOffset(0));
    act(() => {
      result.current.latestAudioRef.current = pausedLatest;
      result.current.setSelectedOffset((previous) => previous + 1);
    });
    expect(result.current.audio).toEqual(INITIAL_METER_AUDIO);

    act(() => result.current.setSelectedOffset(-1));
    expect(result.current.audio).toBe(pausedLatest);
  });

  it("returns identity-stable setters and refs across rerenders", () => {
    const { result, rerender } = renderHook(() => useMeterDisplay());
    const first = {
      setAudio: result.current.setAudio,
      setSelectedOffset: result.current.setSelectedOffset,
      latestAudioRef: result.current.latestAudioRef,
      selectedOffsetRef: result.current.selectedOffsetRef,
      frameRef: result.current.frameRef,
    };
    rerender();
    expect(result.current.setAudio).toBe(first.setAudio);
    expect(result.current.setSelectedOffset).toBe(first.setSelectedOffset);
    expect(result.current.latestAudioRef).toBe(first.latestAudioRef);
    expect(result.current.selectedOffsetRef).toBe(first.selectedOffsetRef);
    expect(result.current.frameRef).toBe(first.frameRef);
  });
});

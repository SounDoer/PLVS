/** @vitest-environment jsdom */
import { standIn } from "../testing/standIn.js";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useRef, useState } from "react";
import { FrameIntake } from "../lib/FrameIntake.js";
import { usePeakEnvelope } from "./usePeakEnvelope.js";
import * as platform from "../lib/platform.js";
import { readHistoryGap } from "../ipc/historyGap.js";
import { useAudioEngine } from "./useAudioEngine.js";
import { useRuntimeBackendSync } from "../runtime/useRuntimeBackendSync.js";
import { useCaptureTransport } from "./useCaptureTransport.js";

vi.mock("../ipc/env.js", () => ({
  isTauri: () => true,
}));

const engineEvents = vi.hoisted(() => ({ state: null, mixStatus: null }));

vi.mock("../ipc/events.js", () => ({
  onEngineStateChanged: vi.fn(async (handler) => {
    engineEvents.state = handler;
    return () => {};
  }),
  onMixCaptureStatus: vi.fn(async (handler) => {
    engineEvents.mixStatus = handler;
    return () => {};
  }),
}));

vi.mock("../ipc/historyGap.js", () => ({ readHistoryGap: vi.fn() }));

vi.mock("../ipc/commands.js", () => ({
  listAudioDevices: vi.fn(),
  previewAudioDevice: vi.fn(),
  startAudioCapture: vi.fn(),
  stopAudioCapture: vi.fn(),
  setAnalysisRequests: vi.fn(async () => {}),
  setChannelRoles: vi.fn(),
  setDialogueGating: vi.fn(),
  setDialogueVadEngine: vi.fn(),
}));

import {
  listAudioDevices,
  previewAudioDevice,
  startAudioCapture,
  stopAudioCapture,
  setChannelRoles,
} from "../ipc/commands.js";

/**
 * @param {{
 *   setAudio: (...args: any[]) => any,
 *   setSelectedOffset: (...args: any[]) => any,
 *   raiseNotice: (...args: any[]) => any,
 *   setShowClock: (...args: any[]) => any,
 *   resetTimer: (...args: any[]) => any,
 *   stopTimer?: (...args: any[]) => any,
 *   halt: (...args: any[]) => any,
 *   recordAudioDrop?: (...args: any[]) => any,
 *   histMaxSamples?: number,
 *   visualMaxSamples?: number,
 *   selectedOffset?: number,
 *   [key: string]: any,
 * }} options
 */
function useHarness({
  setAudio,
  setSelectedOffset,
  raiseNotice,
  setShowClock,
  resetTimer,
  stopTimer,
  halt,
  recordAudioDrop,
  histMaxSamples = 10,
  visualMaxSamples = 10,
  selectedOffset = -1,
  ...props
}) {
  const audioRef = useRef(null);
  const frameRef = useRef(0);
  const selectedOffsetRef = useRef(selectedOffset);
  const latestAudioRef = useRef({
    peakDb: [],
    rmsDb: [],
    samplePeakMaxL: -Infinity,
    samplePeakMaxR: -Infinity,
  });
  const channelRolesRef = useRef(null);
  const dialogueGatingRef = useRef(false);
  const dialogueVadEngineRef = useRef("silero");
  const display = {
    frameRef,
    selectedOffsetRef,
    latestAudioRef,
    setAudio,
    setSelectedOffset,
    raiseNotice,
    setShowClock,
    clock: { resetTimer, stopTimer },
  };

  useAudioEngine({
    captureDeviceId: "default",
    histMaxSamples,
    visualMaxSamples,
    audioRef,
    channelRolesRef,
    dialogueGatingRef,
    dialogueVadEngineRef,
    // the engine also reads lifecycle and the mark* callbacks; this harness leaves them out
    transport: standIn({ running: true, halt, beginAudioDropStream: () => recordAudioDrop }),
    display,
    intake: props.intake,
    defaultSampleRateRef: props.defaultSampleRateRef,
    ...props,
  });

  return { audioRef, frameRef, latestAudioRef, selectedOffsetRef };
}

function controlAppRetryClock() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

// A queued frame or readiness notification must not bypass the two-second retry.
async function expectAppRetry(previousStarts) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(startAudioCapture).toHaveBeenCalledTimes(previousStarts);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(startAudioCapture).toHaveBeenCalledTimes(previousStarts + 1);
}

describe("useAudioEngine", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(listAudioDevices).mockResolvedValue([
      {
        id: "lb-main",
        endpointKey: "speakers-endpoint",
        label: "Speakers",
        isSystemOutputMonitor: true,
        defaultSampleRate: 48000,
        channels: 2,
      },
    ]);
    vi.mocked(previewAudioDevice).mockResolvedValue({
      label: "Speakers",
      sampleRateHz: 48000,
      channels: 2,
    });
    vi.mocked(startAudioCapture).mockReset().mockResolvedValue(undefined);
    vi.mocked(stopAudioCapture).mockResolvedValue(undefined);
  });

  it("retires the failed measurement before accepting a fresh Start after reload", async () => {
    const intake = new FrameIntake({
      live: true,
      readGap: vi.fn(async () => ({
        through: 1,
        rows: [{ frame: { timestampMs: 5000, peakDb: [-9] } }],
      })),
    });
    await intake.restoreStoppedHistory(3, 48000, 600, 1500);
    expect(intake.snapshotPlaybackHistory().length).toBe(1);
    const rejoinRef = { current: null };
    renderHook(() =>
      useHarness({
        captureFormatSignature: "2:48000",
        intake,
        transport: { running: true, lifecycle: "starting", rejoinRef, halt: vi.fn() },
        setAudio: vi.fn(),
        setSelectedOffset: vi.fn(),
        setShowClock: vi.fn(),
        resetTimer: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
      })
    );
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    expect(vi.mocked(startAudioCapture).mock.lastCall[0].continueSession).toBe(false);
    expect(intake.historyGeneration).toBeNull();
    intake.pushFrame(
      { timestampMs: 100, peakDb: [-2], historyGeneration: 4, historySequence: 1 },
      600,
      48000,
      false,
      1500
    );
    const rows = intake.snapshotPlaybackHistory();
    expect(rows.length).toBe(1);
    expect(rows.rowAt(0).peakDb).toEqual([-2]);
  });

  it.each([42, null])("reclaims native roles across reload with stream %s", async (streamId) => {
    const resetTimer = vi.fn();
    const stopped = vi.fn(async () => ({ through: 1, rows: [] }));
    const intake = new FrameIntake({ live: true, readGap: stopped });
    const roles = ["R", "L"];
    const channelRolesRef = { current: null };
    const rejoinRef = {
      current: {
        boundary: { streamId },
        continuable: streamId == null,
        channelRoles: roles,
        continuationKey: ["default", "2:48000"],
      },
    };
    renderHook(() =>
      useHarness({
        captureDeviceId: "default",
        captureFormatSignature: "2:48000",
        channelRolesRef,
        intake,
        transport: { running: true, lifecycle: "running", rejoinRef, halt: vi.fn() },
        halt: vi.fn(),
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer,
        setShowClock: vi.fn(),
      })
    );
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    expect(startAudioCapture).toHaveBeenCalledWith(
      expect.objectContaining(streamId == null ? { continueSession: true } : { rejoinId: 42 })
    );
    expect(setChannelRoles).not.toHaveBeenCalled();
    expect(channelRolesRef.current).toEqual(roles);
    const { onFrame, onReader } = vi.mocked(startAudioCapture).mock.lastCall[0];
    vi.mocked(readHistoryGap).mockResolvedValue({ through: 1, rows: [] });
    const release = onReader({
      readerId: 13,
      history: { processedSequence: 1, snapshot: { stamp: { generation: 5 } } },
    });
    if (streamId != null) {
      expect(readHistoryGap).toHaveBeenCalledWith(
        expect.objectContaining({ readerId: 13, generation: 5, before: 2 })
      );
    } else expect(readHistoryGap).not.toHaveBeenCalled();
    release();
    vi.mocked(readHistoryGap).mockResolvedValue({ through: 20, rows: [] });
    const releaseReplacement = onReader(
      {
        readerId: 14,
        history: { processedSequence: 20, snapshot: { stamp: { generation: 5 } } },
      },
      true
    );
    expect(readHistoryGap).toHaveBeenLastCalledWith(
      expect.objectContaining({ readerId: 14, generation: 5, before: 21 })
    );
    releaseReplacement();
    intake.reset();
    await intake.restoreStoppedHistory(5, 48000, 600, 1500);
    expect(stopped).toHaveBeenCalledOnce();
    act(() => onFrame({ seq: 1, timestampMs: 40, historyOffsetMs: 5000, peakDb: [-2] }));
    expect(resetTimer).toHaveBeenCalledWith({ restart: true, elapsedMs: 5040 });
  });

  it.each(["mismatch", "discovery", "channel"])(
    "retires an unclaimed native stream on rejoin failure (%s)",
    async (failure) => {
      if (failure === "discovery")
        vi.mocked(listAudioDevices).mockRejectedValueOnce(new Error("Device lookup failed"));
      if (failure === "channel")
        vi.mocked(startAudioCapture).mockRejectedValueOnce(new Error("Channel unavailable"));
      const rejoinRef = {
        current: {
          boundary: { streamId: 45 },
          continuationKey: [failure === "mismatch" ? "lb-main" : "default", "2:48000"],
        },
      };
      const halt = vi.fn();
      renderHook(() =>
        useHarness({
          captureDeviceId: "default",
          captureFormatSignature: "2:48000",
          transport: { running: true, lifecycle: "starting", rejoinRef, halt },
          halt,
          intake: new FrameIntake({ live: true }),
          setAudio: vi.fn(),
          raiseNotice: vi.fn(),
          setSelectedOffset: vi.fn(),
          resetTimer: vi.fn(),
          setShowClock: vi.fn(),
        })
      );
      await waitFor(() => expect(halt).toHaveBeenCalledOnce());
      expect(stopAudioCapture).toHaveBeenCalledExactlyOnceWith(45, false);
      expect(startAudioCapture).toHaveBeenCalledTimes(failure === "channel" ? 1 : 0);
    }
  );

  it("retains transients across batched frames and Snapshot without publishing frozen audio", async () => {
    const intake = new FrameIntake({ live: true });
    const peakRuntime = intake.peakRuntime;
    peakRuntime.reconcile([{ panelId: "batch", hold: "decay", release: "medium" }], 0);
    const pushFrame = vi.spyOn(intake, "pushFrame");
    const { result } = renderHook(() => {
      const [audio, setAudio] = useState({ peakDb: [-60] });
      const engine = useHarness({
        intake,
        setAudio,
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      });
      const peak = usePeakEnvelope({
        runtime: peakRuntime,
        panelId: "batch",
        epoch: 0,
        enabled: true,
        values: audio.peakDb,
        hold: "decay",
        release: "medium",
        min: -60,
      });
      return { engine, peak, audio };
    });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(1));
    const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
    act(() => {
      onFrame({ seq: 1, timestampMs: 20, peakDb: [-2] });
      onFrame({ seq: 2, timestampMs: 40, peakDb: [-30] });
    });
    expect(result.current.audio.peakDb).toEqual([-30]);
    expect(result.current.peak.levels[0].held).toBe(-2);
    result.current.engine.selectedOffsetRef.current = 0;
    act(() => onFrame({ seq: 3, timestampMs: 60, peakDb: [0] }));
    expect(result.current.audio.peakDb).toEqual([-30]);
    result.current.engine.selectedOffsetRef.current = -1;
    act(() => onFrame({ seq: 4, timestampMs: 80, peakDb: [-40] }));
    expect(result.current.peak.levels[0].held).toBe(0);
    expect(pushFrame).toHaveBeenCalledTimes(4);
  });

  it("reports Automatic as the started Source instead of a fallback device row", async () => {
    vi.mocked(listAudioDevices).mockResolvedValue([
      { id: "lb-other", label: "BlackHole 2ch", isSystemOutputMonitor: true, channels: 2 },
      { id: "lb-main", label: "Speakers", isSystemOutputMonitor: true, channels: 2 },
    ]);
    const transport = {
      running: true,
      lifecycle: "running",
      halt: vi.fn(),
      markStarted: vi.fn(),
      markStopped: vi.fn(),
      markStopFailed: vi.fn(),
    };
    renderHook(() =>
      useHarness({
        captureDeviceId: "default",
        intake: { reset: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: transport.halt,
        transport,
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      })
    );

    await waitFor(() => expect(transport.markStarted).toHaveBeenCalledOnce());
    expect(startAudioCapture).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: "default" })
    );
    expect(transport.markStarted).toHaveBeenCalledWith({ resolvedDeviceId: "default" });
  });

  it("starts process loopback for a stable Windows application selection", async () => {
    vi.spyOn(platform, "isLinux").mockReturnValue(false);
    vi.spyOn(platform, "isMacOS").mockReturnValue(false);
    const applicationId = "app-00112233445566778899aabbccddeeff";
    renderHook(() =>
      useHarness({
        captureDeviceId: applicationId,
        intake: { reset: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      })
    );

    await waitFor(() =>
      expect(startAudioCapture).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: "default", applicationId })
      )
    );
    expect(previewAudioDevice).toHaveBeenCalledWith("default");
  });

  it.each(["isMacOS", "isLinux"])(
    "starts an application independently of output device discovery (%s)",
    async (platformCheck) => {
      const applicationId = "app-00112233445566778899aabbccddeeff";
      if (platformCheck === "isMacOS") vi.spyOn(platform, "isMacOS").mockReturnValue(true);
      else vi.spyOn(platform, "isLinux").mockReturnValue(true);
      vi.mocked(previewAudioDevice).mockRejectedValue(new Error("No default output"));
      vi.mocked(listAudioDevices).mockRejectedValue(new Error("No output inventory"));
      renderHook(() =>
        useHarness({
          captureDeviceId: applicationId,
          intake: { reset: vi.fn() },
          setAudio: vi.fn(),
          raiseNotice: vi.fn(),
          halt: vi.fn(),
          setSelectedOffset: vi.fn(),
          resetTimer: vi.fn(),
          setShowClock: vi.fn(),
        })
      );

      await waitFor(() =>
        expect(startAudioCapture).toHaveBeenCalledWith(
          expect.objectContaining({ deviceId: "default", applicationId })
        )
      );
      expect(previewAudioDevice).not.toHaveBeenCalled();
      expect(listAudioDevices).not.toHaveBeenCalled();
    }
  );

  it("clears local meter state when capture format changes during a running session", async () => {
    const props = {
      captureFormatSignature: "2:48000",
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };

    const { result, rerender } = renderHook((p) => useHarness(p), {
      initialProps: props,
    });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(1));

    result.current.frameRef.current = 27;
    vi.clearAllMocks();

    rerender({ ...props, captureFormatSignature: "6:48000" });

    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(1));
    expect(stopAudioCapture).toHaveBeenCalledTimes(1);
    expect(props.intake.reset).toHaveBeenCalledTimes(1);
    expect(result.current.frameRef.current).toBe(0);
    expect(props.setSelectedOffset).toHaveBeenCalledWith(-1);
    expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
    expect(props.setShowClock).toHaveBeenCalledWith(true);
    expect(props.setAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        peakDb: [],
        momentary: -Infinity,
        shortTerm: -Infinity,
        correlation: -Infinity,
      })
    );
  });

  it("updates frontend history capacity without restarting a running measurement", async () => {
    const props = {
      captureFormatSignature: "2:48000",
      histMaxSamples: 10,
      visualMaxSamples: 10,
      intake: { reset: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };

    const { result, rerender } = renderHook((p) => useHarness(p), {
      initialProps: props,
    });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(1));

    result.current.frameRef.current = 12;
    vi.clearAllMocks();

    rerender({ ...props, histMaxSamples: 20, visualMaxSamples: 20 });

    await act(async () => {});
    expect(startAudioCapture).not.toHaveBeenCalled();
    expect(stopAudioCapture).not.toHaveBeenCalled();
    expect(props.intake.reset).not.toHaveBeenCalled();
    expect(result.current.frameRef.current).toBe(12);
    expect(props.setSelectedOffset).not.toHaveBeenCalled();
    expect(props.resetTimer).not.toHaveBeenCalled();
    expect(props.setShowClock).not.toHaveBeenCalled();
  });

  it("raises a transport notice when native capture cannot start", async () => {
    vi.mocked(listAudioDevices).mockRejectedValue(new Error("Audio unavailable"));
    const props = {
      intake: { reset: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };

    renderHook((p) => useHarness(p), {
      initialProps: props,
    });

    await waitFor(() =>
      expect(props.raiseNotice).toHaveBeenCalledWith(
        "error",
        "Error: Audio unavailable",
        undefined,
        { requiresAttention: true, helpTopic: "audio-capture" }
      )
    );
  });

  it.each([
    [undefined, "audio-capture"],
    ["systemSpeakerLayout", "system-output-speaker-layout"],
    ["outputInUse", "output-in-use"],
  ])("halts LIVE and chooses the help topic for %s", async (failureReason, helpTopic) => {
    const props = {
      intake: { reset: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      stopTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    renderHook((p) => useHarness(p), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(1));

    act(() => engineEvents.state({ state: "running" }));
    act(() => engineEvents.state({ state: "stopped" }));
    expect(props.halt).not.toHaveBeenCalled();

    const reason = "Capture stopped: no audio received for 5 s.";
    act(() => engineEvents.state({ state: "error", error: reason, reason: failureReason }));
    expect(props.halt).toHaveBeenCalledWith(expect.objectContaining({ message: reason }));
    expect(props.stopTimer).toHaveBeenCalled();
    expect(props.setSelectedOffset).toHaveBeenCalledWith(-1);
    expect(props.raiseNotice).toHaveBeenCalledWith("error", `Error: ${reason}`, undefined, {
      requiresAttention: true,
      helpTopic,
    });
  });

  it.each([
    ["default", "deviceDisconnected"],
    ["lb-main", "deviceInvalidated"],
  ])("rebuilds %s once on %s and clears the Live measurement", async (deviceId, reason) => {
    const props = {
      captureDeviceId: deviceId,
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      stopTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    const { result } = renderHook((p) => useHarness(p), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    result.current.frameRef.current = 41;
    vi.clearAllMocks();

    act(() =>
      engineEvents.state({
        state: "error",
        error: "Capture stopped: the audio device is no longer available.",
        reason,
      })
    );

    await waitFor(() =>
      expect(startAudioCapture).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ deviceId })
      )
    );
    expect(stopAudioCapture).toHaveBeenCalledOnce();
    expect(props.halt).not.toHaveBeenCalled();
    expect(props.intake.reset).not.toHaveBeenCalled();
    expect(result.current.frameRef.current).toBe(41);

    const recoveredFrame = vi.mocked(startAudioCapture).mock.calls[0][0].onFrame;
    act(() => recoveredFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
    expect(props.intake.reset).toHaveBeenCalledOnce();
    expect(result.current.frameRef.current).toBe(1);
    expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
    if (deviceId === "default") {
      expect(props.raiseNotice).toHaveBeenCalledWith(
        "info",
        "Measurement Restarted",
        "Audio capture resumed on the current default output."
      );
    } else {
      expect(props.raiseNotice).toHaveBeenCalledWith(
        "info",
        "Measurement Restarted",
        "Audio capture resumed on the same output."
      );
    }
  });

  it.each(["native event", "inventory change", "native enumeration", "recovery enumeration"])(
    "halts an exact capture after a %s reports that its source disconnected",
    async (signal) => {
      const props = {
        captureDeviceId: "lb-main",
        captureFormatSignature: "2:48000",
        intake: { reset: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        stopTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      const { rerender } = renderHook((current) => useHarness(current), { initialProps: props });
      await waitFor(() =>
        expect(startAudioCapture).toHaveBeenCalledWith(
          expect.objectContaining({ deviceId: "lb-main" })
        )
      );
      if (signal === "inventory change") {
        // The device may already be back by the time the engine could enumerate it again.
        rerender({ ...props, captureDeviceUnavailable: true, captureFormatSignature: "" });
      } else if (signal === "native enumeration") {
        vi.mocked(listAudioDevices).mockResolvedValue([{ id: "lb-other" }]);
        rerender({ ...props, captureFormatSignature: "" });
      } else if (signal === "recovery enumeration") {
        vi.mocked(listAudioDevices).mockResolvedValue([{ id: "lb-other" }]);
        act(() => engineEvents.state({ state: "error", reason: "deviceInvalidated" }));
      } else {
        act(() => engineEvents.state({ state: "error", reason: "deviceDisconnected" }));
      }

      await waitFor(
        () => expect(props.halt).toHaveBeenCalledExactlyOnceWith(new Error("Source Disconnected")),
        { timeout: 1800 }
      );
      expect(props.stopTimer).toHaveBeenCalledOnce();
      expect(props.raiseNotice).toHaveBeenCalledExactlyOnceWith(
        "warning",
        "Source Disconnected",
        "Reconnect the device or choose another in Sources, then select Start.",
        { requiresAttention: true, helpTopic: "audio-capture" }
      );
      expect(startAudioCapture).toHaveBeenCalledOnce();
      expect(previewAudioDevice).not.toHaveBeenCalled();
    }
  );

  it.each([
    "native event",
    "generic invalidation",
    "audio service interruption",
    "inventory change",
    "changed endpoint",
    "missing input",
    "open failure",
    "repeated open failure",
    "manual stop",
    "source change",
  ])(
    "handles interruption of the selected input after %s, within the retry budget",
    async (scenario) => {
      const input = {
        id: "cap-loopback",
        endpointKey: "loopback-1",
        label: "Loopback 1/2",
        defaultSampleRate: 48000,
      };
      const otherInput = {
        id: "cap-other",
        endpointKey: "loopback-2",
        label: "Loopback 3/4",
        defaultSampleRate: 48000,
      };
      vi.mocked(listAudioDevices).mockResolvedValue([input, otherInput]);
      const props = {
        captureDeviceId: input.id,
        captureFormatSignature: "2:48000",
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        stopTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      const { rerender } = renderHook((current) => useHarness(current), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      vi.mocked(listAudioDevices).mockClear();
      vi.mocked(startAudioCapture).mockClear();
      if (scenario === "repeated open failure") {
        for (let attempt = 0; attempt < 3; attempt++) {
          vi.mocked(startAudioCapture).mockRejectedValueOnce(
            new Error("The input cannot be opened")
          );
        }
      } else if (scenario === "open failure") {
        vi.mocked(startAudioCapture).mockRejectedValueOnce(
          new Error("Input disappeared during open")
        );
      } else if (scenario === "audio service interruption") {
        vi.mocked(listAudioDevices).mockRejectedValueOnce(new Error("Audio server restarting"));
      } else if (scenario === "changed endpoint") {
        vi.mocked(listAudioDevices).mockResolvedValue([
          { ...input, endpointKey: otherInput.endpointKey },
        ]);
      } else {
        vi.mocked(listAudioDevices).mockResolvedValue([otherInput]);
      }
      if (scenario === "inventory change") {
        rerender({ ...props, captureDeviceUnavailable: true, captureFormatSignature: "" });
      } else {
        act(() =>
          engineEvents.state({
            state: "error",
            reason:
              scenario === "generic invalidation"
                ? "deviceInvalidated"
                : scenario === "audio service interruption"
                  ? "audioServiceInterrupted"
                  : "inputStreamInvalidated",
            error: "The stream was invalidated",
          })
        );
      }
      await waitFor(() => expect(listAudioDevices).toHaveBeenCalledOnce());

      if (scenario === "changed endpoint") {
        await waitFor(() =>
          expect(props.halt).toHaveBeenCalledWith(
            new Error(
              "The selected audio source changed. Select Start to retry. If that fails, reselect it in Source."
            )
          )
        );
        expect(startAudioCapture).not.toHaveBeenCalled();
        expect(props.intake.reset).not.toHaveBeenCalled();
        return;
      }

      if (scenario === "missing input") {
        await waitFor(() => expect(props.halt).toHaveBeenCalledOnce(), { timeout: 1800 });
        expect(listAudioDevices).toHaveBeenCalledTimes(3);
        expect(startAudioCapture).not.toHaveBeenCalled();
        expect(props.raiseNotice).toHaveBeenCalledWith(
          "warning",
          "Source Disconnected",
          expect.any(String),
          expect.objectContaining({ helpTopic: "audio-capture" })
        );
        return;
      }

      if (scenario === "repeated open failure") {
        await waitFor(() => expect(props.halt).toHaveBeenCalledOnce(), { timeout: 1800 });
        expect(startAudioCapture).toHaveBeenCalledTimes(3);
        expect(props.stopTimer).toHaveBeenCalledOnce();
        expect(startAudioCapture).toHaveBeenLastCalledWith(
          expect.objectContaining({ deviceId: input.id })
        );
        expect(props.raiseNotice).toHaveBeenCalledWith(
          "error",
          "Error: The input cannot be opened",
          undefined,
          expect.objectContaining({ helpTopic: "audio-capture" })
        );
        return;
      }

      if (scenario === "source change") {
        rerender({ ...props, captureDeviceId: otherInput.id });
        await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
        expect(startAudioCapture).toHaveBeenCalledWith(
          expect.objectContaining({ deviceId: otherInput.id })
        );
        return;
      }

      if (scenario === "manual stop") {
        rerender({
          ...props,
          transport: standIn({ running: false, halt: props.halt }),
        });
        await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
        expect(startAudioCapture).not.toHaveBeenCalled();
        expect(props.halt).not.toHaveBeenCalled();
        expect(listAudioDevices).toHaveBeenCalledOnce();
        return;
      }

      vi.mocked(listAudioDevices).mockResolvedValue([input, otherInput]);
      if (scenario === "inventory change") rerender(props);
      const expectedStarts = scenario === "open failure" ? 2 : 1;
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(expectedStarts));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({
          deviceId: input.id,
          endpointKey: input.endpointKey,
          continueSession: false,
        })
      );
      const recoveredFrame = vi.mocked(startAudioCapture).mock.lastCall[0].onFrame;
      act(() => recoveredFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.halt).not.toHaveBeenCalled();
      expect(props.raiseNotice).toHaveBeenCalledWith(
        "info",
        "Measurement Restarted",
        "Audio capture resumed on the same input."
      );
    }
  );

  it("starts a fresh measurement on the current endpoint when Start is selected after an input change", async () => {
    const input = {
      id: "cap-loopback",
      endpointKey: "loopback-before",
      label: "Loopback 1/2",
      defaultSampleRate: 48000,
      channels: 2,
    };
    const replacement = { ...input, endpointKey: "loopback-after" };
    vi.mocked(listAudioDevices).mockResolvedValue([input]);
    const intake = { beginCaptureSession: vi.fn(), reset: vi.fn(), pushFrame: vi.fn() };
    const display = {
      clearNotice: vi.fn(),
      setSelectedOffset: vi.fn(),
      setShowClock: vi.fn(),
      clock: { startTimer: vi.fn(), stopTimer: vi.fn(), resetTimer: vi.fn() },
    };
    const props = {
      captureDeviceId: input.id,
      intake,
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      setSelectedOffset: display.setSelectedOffset,
      setShowClock: display.setShowClock,
      resetTimer: display.clock.resetTimer,
      stopTimer: display.clock.stopTimer,
    };
    const { result } = renderHook(() => {
      const transport = useCaptureTransport({ display, getLiveIntake: () => intake });
      useHarness({ ...props, halt: transport.halt, transport });
      return transport;
    });

    act(() => result.current.startLive());
    await waitFor(() => expect(result.current.lifecycle).toBe("running"));
    expect(startAudioCapture).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: input.id, endpointKey: input.endpointKey })
    );

    vi.mocked(listAudioDevices).mockResolvedValue([replacement]);
    act(() =>
      engineEvents.state({
        state: "error",
        reason: "inputStreamInvalidated",
        error: "The stream was invalidated",
      })
    );
    await waitFor(() => expect(result.current.lifecycle).toBe("error"));
    expect(result.current.lastError?.message).toContain("Select Start to retry.");
    expect(startAudioCapture).toHaveBeenCalledOnce();

    act(() => result.current.startLive());
    await waitFor(() => expect(result.current.lifecycle).toBe("running"));
    expect(result.current.lastError).toBeNull();
    expect(result.current.resolvedDeviceId).toBe(input.id);
    expect(startAudioCapture).toHaveBeenCalledTimes(2);
    expect(startAudioCapture).toHaveBeenLastCalledWith(
      expect.objectContaining({
        deviceId: input.id,
        endpointKey: replacement.endpointKey,
        continueSession: false,
      })
    );
    const restartedFrame = vi.mocked(startAudioCapture).mock.lastCall[0].onFrame;
    act(() => restartedFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
    expect(intake.pushFrame).toHaveBeenCalledOnce();
  });

  it.each([
    "recovers",
    "missing input",
    "open failed",
    "backend failed",
    "stalled again",
    "output",
  ])("handles a timeout-only stall when the source %s", async (scenario) => {
    const input = {
      id: "cap-loopback",
      endpointKey: "loopback-1",
      defaultSampleRate: 48000,
      channels: 2,
    };
    if (scenario !== "output") vi.mocked(listAudioDevices).mockResolvedValue([input]);
    const measurementOwner = {
      beginSession: vi.fn(),
      commitSession: vi.fn(),
      capture: vi.fn(),
    };
    const props = {
      captureDeviceId: scenario === "output" ? "lb-main" : input.id,
      measurementOwner,
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      stopTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    renderHook(() => useHarness(props));
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    const timeout = {
      state: "error",
      reason: "inputCallbackStalled",
      error: "Capture stopped: no audio received for 5 s.",
    };
    if (scenario === "missing input")
      vi.mocked(listAudioDevices).mockResolvedValue([{ ...input, id: "cap-other" }]);
    if (scenario === "open failed")
      vi.mocked(startAudioCapture).mockRejectedValueOnce(new Error("Could not reopen input"));
    act(() => engineEvents.state(timeout));

    if (scenario === "missing input" || scenario === "output") {
      await waitFor(() => expect(props.halt).toHaveBeenCalledOnce());
      expect(props.halt).toHaveBeenCalledWith(
        new Error(scenario === "missing input" ? "Source Disconnected" : timeout.error)
      );
      expect(startAudioCapture).toHaveBeenCalledOnce();
      expect(props.intake.reset).not.toHaveBeenCalled();
      return;
    }

    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
    expect(stopAudioCapture).toHaveBeenCalledOnce();
    expect(startAudioCapture).toHaveBeenLastCalledWith(
      expect.objectContaining({ deviceId: input.id, continueSession: false })
    );
    expect(props.intake.reset).not.toHaveBeenCalled();
    expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
    expect(props.raiseNotice).not.toHaveBeenCalledWith(
      "info",
      expect.anything(),
      expect.anything()
    );

    const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
    if (scenario === "recovers") {
      act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.halt).not.toHaveBeenCalled();
      expect(props.intake.reset).toHaveBeenCalledOnce();
      expect(measurementOwner.commitSession).toHaveBeenCalledTimes(2);
      expect(props.raiseNotice).toHaveBeenCalledWith(
        "info",
        "Measurement Restarted",
        "Audio capture resumed on the same input."
      );
      return;
    }
    if (scenario === "stalled again") act(() => engineEvents.state(timeout));
    if (scenario === "backend failed") {
      act(() =>
        engineEvents.state({
          state: "error",
          reason: "inputStreamInvalidated",
          error: "Replacement stream invalidated",
        })
      );
    }
    await waitFor(() => expect(props.halt).toHaveBeenCalledOnce());
    expect(startAudioCapture).toHaveBeenCalledTimes(2);
    expect(props.intake.reset).not.toHaveBeenCalled();
    expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
    expect(props.stopTimer).toHaveBeenCalledOnce();
    expect(props.raiseNotice).toHaveBeenLastCalledWith(
      "error",
      expect.stringMatching(/^Error:/),
      undefined,
      expect.objectContaining({ helpTopic: "audio-capture" })
    );
  });

  it("waits for an active application to return without opening another source", async () => {
    const applicationId = "app-" + "a".repeat(32);
    const transport = standIn({
      running: true,
      halt: vi.fn(),
      markSourceWaiting: vi.fn(),
    });
    const props = {
      captureDeviceId: applicationId,
      captureApplicationUnavailable: false,
      captureFormatSignature: "pid:1",
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: transport.halt,
      transport,
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    const { rerender } = renderHook((current) => useHarness(current), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    rerender({
      ...props,
      captureApplicationUnavailable: true,
      captureFormatSignature: "pid:missing",
    });
    expect(transport.markSourceWaiting).toHaveBeenCalledOnce();
    await waitFor(() => expect(stopAudioCapture).toHaveBeenCalledOnce());
    expect(startAudioCapture).toHaveBeenCalledOnce();
    expect(transport.halt).not.toHaveBeenCalled();
    expect(props.intake.reset).not.toHaveBeenCalled();

    rerender({ ...props, captureFormatSignature: "pid:2" });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
    expect(startAudioCapture).toHaveBeenLastCalledWith(
      expect.objectContaining({ applicationId, continueSession: false })
    );
    expect(props.intake.reset).not.toHaveBeenCalled();
    const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
    act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
    expect(props.intake.reset).toHaveBeenCalledOnce();
    expect(props.raiseNotice).toHaveBeenLastCalledWith(
      "info",
      "Measurement Restarted",
      "Audio capture resumed on the same application."
    );
  });

  it("waits when switching a running source to an already unusable Linux application", async () => {
    vi.spyOn(platform, "isLinux").mockReturnValue(true);
    const applicationId = "app-" + "b".repeat(32);
    const transport = standIn({ running: true, halt: vi.fn(), markSourceWaiting: vi.fn() });
    const props = {
      captureDeviceId: "lb-main",
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: transport.halt,
      transport,
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    const { rerender } = renderHook((current) => useHarness(current), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    const waiting = {
      ...props,
      captureDeviceId: applicationId,
      captureApplicationUnavailable: true,
    };
    rerender(waiting);
    await waitFor(() => expect(stopAudioCapture).toHaveBeenCalledOnce());
    expect(transport.markSourceWaiting).toHaveBeenCalledOnce();
    expect(startAudioCapture).toHaveBeenCalledOnce();
    expect(transport.halt).not.toHaveBeenCalled();
    rerender({ ...waiting, captureApplicationUnavailable: false });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
    expect(startAudioCapture).toHaveBeenLastCalledWith(expect.objectContaining({ applicationId }));
  });

  it.each(["native string", "Error object", "service outage"])(
    "preserves the previous measurement until App recovery (%s)",
    async (kind) => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const unavailable =
        kind === "service outage"
          ? "The application capture service is temporarily unavailable."
          : "The application has no supported capture roles.";
      const applicationId = "app-" + "c".repeat(32);
      const transport = standIn({
        running: true,
        halt: vi.fn(),
        markSourceWaiting: vi.fn(),
        markStarted: vi.fn(),
      });
      const measurementOwner = {
        beginSession: vi.fn(),
        commitSession: vi.fn(),
        abortSession: vi.fn(),
        capture: vi.fn(),
      };
      const props = {
        measurementOwner,
        captureDeviceId: "lb-main",
        captureApplicationUnavailable: false,
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: transport.halt,
        transport,
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      const { rerender } = renderHook((current) => useHarness(current), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      controlAppRetryClock();
      vi.mocked(startAudioCapture).mockRejectedValueOnce(
        kind === "native string" ? unavailable : new Error(unavailable)
      );
      await act(async () => {
        rerender({ ...props, captureDeviceId: applicationId });
      });
      expect(transport.markSourceWaiting).toHaveBeenCalledOnce();
      expect(transport.halt).not.toHaveBeenCalled();
      expect(props.intake.reset).not.toHaveBeenCalled();
      expect(props.resetTimer).not.toHaveBeenCalled();
      expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
      expect(measurementOwner.abortSession).toHaveBeenCalledOnce();
      await expectAppRetry(2);
      expect(props.intake.reset).not.toHaveBeenCalled();
      const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
      act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.intake.reset).toHaveBeenCalledOnce();
      expect(measurementOwner.commitSession).toHaveBeenCalledTimes(2);
      expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
      expect(transport.markStarted).toHaveBeenCalledWith({ resolvedDeviceId: applicationId });
      expect(transport.halt).not.toHaveBeenCalled();
    }
  );

  it.each([true, false])(
    "keeps a replacement App measurement pending until PCM (frame: %s)",
    async (deliversFrame) => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const measurementOwner = {
        beginSession: vi.fn(),
        commitSession: vi.fn(),
        abortSession: vi.fn(),
        capture: vi.fn(),
      };
      const props = {
        captureDeviceId: "lb-main",
        measurementOwner,
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      const { rerender, unmount } = renderHook((current) => useHarness(current), {
        initialProps: props,
      });
      await waitFor(() => expect(measurementOwner.commitSession).toHaveBeenCalledOnce());
      rerender({ ...props, captureDeviceId: "app-" + "e".repeat(32) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
      expect(props.intake.reset).not.toHaveBeenCalled();
      if (deliversFrame) {
        const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
        act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
        expect(measurementOwner.commitSession).toHaveBeenCalledTimes(2);
        expect(props.intake.reset).toHaveBeenCalledOnce();
      }
      unmount();
      if (!deliversFrame) {
        expect(measurementOwner.abortSession).toHaveBeenCalledOnce();
        expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
        expect(props.intake.reset).not.toHaveBeenCalled();
      }
    }
  );

  it.each([false, true])(
    "recovers a standalone worker layout mismatch with unchanged inventory (ready before PCM: %s)",
    async (becomesReady) => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const applicationId = "app-" + "f".repeat(32);
      const transport = standIn({
        running: true,
        halt: vi.fn(),
        markSourceWaiting: vi.fn(),
        markStarted: vi.fn(),
      });
      const props = {
        captureDeviceId: applicationId,
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: transport.halt,
        transport,
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      renderHook(() => useHarness(props));
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      controlAppRetryClock();
      act(() => engineEvents.mixStatus({ unavailable: ["another-app"] }));
      expect(transport.markSourceWaiting).not.toHaveBeenCalled();
      const initialFrame = vi.mocked(startAudioCapture).mock.lastCall[0].onFrame;
      act(() => initialFrame({ seq: 0, peakDb: [-2], rmsDb: [-4] }));
      act(() => engineEvents.mixStatus({ unavailable: [applicationId] }));
      expect(transport.markSourceWaiting).toHaveBeenCalledOnce();
      expect(props.intake.reset).not.toHaveBeenCalled();
      const queuedFrame = vi.mocked(startAudioCapture).mock.lastCall[0].onFrame;
      act(() => queuedFrame({ seq: 0, peakDb: [-2], rmsDb: [-4] }));
      expect(props.intake.pushFrame).toHaveBeenCalledOnce();
      expect(props.intake.reset).not.toHaveBeenCalled();
      if (becomesReady) act(() => engineEvents.mixStatus({ unavailable: [] }));
      await expectAppRetry(1);
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
      const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
      act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.intake.reset).toHaveBeenCalledOnce();
      expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
      expect(transport.markStarted).toHaveBeenLastCalledWith({ resolvedDeviceId: applicationId });
      expect(transport.halt).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    "replaces a failed initial App binding regardless of later readiness (%s)",
    async (ready) => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const id = "app-" + "a".repeat(32);
      const transport = standIn({
        running: true,
        halt: vi.fn(),
        markSourceWaiting: vi.fn(),
        markStarted: vi.fn(),
      });
      const props = {
        captureDeviceId: id,
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: transport.halt,
        transport,
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      renderHook(() => useHarness(props));
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      controlAppRetryClock();
      act(() => engineEvents.mixStatus({ unavailable: [id] }));
      expect(transport.markSourceWaiting).toHaveBeenCalledOnce();
      const queuedFrame = vi.mocked(startAudioCapture).mock.lastCall[0].onFrame;
      act(() => queuedFrame({ seq: 0, peakDb: [-2], rmsDb: [-4] }));
      expect(props.intake.pushFrame).not.toHaveBeenCalled();
      expect(props.intake.reset).not.toHaveBeenCalled();
      if (ready) act(() => engineEvents.mixStatus({ unavailable: [] }));
      await expectAppRetry(1);
      const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
      act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.intake.pushFrame).toHaveBeenCalledOnce();
      expect(transport.halt).not.toHaveBeenCalled();
    }
  );

  it("restarts the clock when switching away from an initial unavailable App wait", async () => {
    vi.spyOn(platform, "isLinux").mockReturnValue(true);
    const transport = standIn({
      running: true,
      halt: vi.fn(),
      markSourceWaiting: vi.fn(),
      markStarted: vi.fn(),
    });
    const props = {
      captureDeviceId: "app-" + "d".repeat(32),
      captureApplicationUnavailable: true,
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: transport.halt,
      transport,
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      stopTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    const { rerender } = renderHook((current) => useHarness(current), { initialProps: props });
    expect(transport.markSourceWaiting).toHaveBeenCalledOnce();
    expect(props.stopTimer).toHaveBeenCalledOnce();
    expect(startAudioCapture).not.toHaveBeenCalled();
    rerender({ ...props, captureDeviceId: "lb-main", captureApplicationUnavailable: false });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
    expect(transport.markStarted).toHaveBeenCalledWith({ resolvedDeviceId: "lb-main" });
    expect(transport.halt).not.toHaveBeenCalled();
  });

  it("ignores errors from an earlier native capture after replacing its stream", async () => {
    const props = {
      captureDeviceId: "lb-main",
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      stopTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    let nextId = 71;
    vi.mocked(startAudioCapture).mockImplementation(async ({ onStreamId }) => {
      onStreamId(nextId++);
      return undefined;
    });
    renderHook(() => useHarness(props));
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    act(() => engineEvents.state({ state: "error", reason: "deviceInvalidated", streamId: 71 }));
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));

    expect(stopAudioCapture).toHaveBeenCalledWith(71, false);
    act(() => engineEvents.state({ state: "error", error: "Old stream failed", streamId: 71 }));
    expect(props.halt).not.toHaveBeenCalled();
    act(() => engineEvents.state({ state: "error", error: "Replacement failed", streamId: 72 }));
    expect(props.halt).toHaveBeenCalledWith(new Error("Replacement failed"));
  });

  it.each(["exhausted", "cancelled"])(
    "bounds rapid invalidation retries when %s",
    async (ending) => {
      const props = {
        captureDeviceId: "lb-main",
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        stopTimer: vi.fn(),
        setShowClock: vi.fn(),
      };
      const { unmount } = renderHook((p) => useHarness(p), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      vi.clearAllMocks();

      const invalidate = () =>
        engineEvents.state({
          state: "error",
          error: "stream invalidated",
          reason: "deviceInvalidated",
        });
      act(invalidate);
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      const recoveredFrame = vi.mocked(startAudioCapture).mock.calls[0][0].onFrame;
      act(() => recoveredFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));

      act(() => {
        invalidate();
        invalidate();
      });
      expect(props.halt).not.toHaveBeenCalled();
      expect(startAudioCapture).toHaveBeenCalledOnce();
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));

      act(invalidate);
      expect(startAudioCapture).toHaveBeenCalledTimes(2);
      if (ending === "cancelled") {
        unmount();
        await act(() => new Promise((resolve) => setTimeout(resolve, 650)));
        expect(startAudioCapture).toHaveBeenCalledTimes(2);
        expect(props.halt).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(3));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ deviceId: "lb-main" })
      );
      expect(props.halt).not.toHaveBeenCalled();

      act(invalidate);
      expect(props.halt).toHaveBeenCalledWith(
        expect.objectContaining({ message: "stream invalidated" })
      );
      expect(startAudioCapture).toHaveBeenCalledTimes(3);
      expect(props.raiseNotice).toHaveBeenCalledWith(
        "error",
        "Error: stream invalidated",
        undefined,
        { requiresAttention: true, helpTopic: "audio-capture" }
      );
    }
  );

  it("records audio the engine dropped before analysis", async () => {
    const props = {
      intake: { reset: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      recordAudioDrop: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    renderHook((p) => useHarness(p), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(1));

    act(() => vi.mocked(startAudioCapture).mock.calls[0][0].onDroppedChunks(35));
    expect(props.recordAudioDrop).toHaveBeenCalledWith(35);
  });

  it("commits a LIVE measurement session only after native start succeeds", async () => {
    const measurementOwner = {
      beginSession: vi.fn(),
      commitSession: vi.fn(),
      abortSession: vi.fn(),
      capture: vi.fn(),
    };
    const props = {
      measurementOwner,
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    renderHook((p) => useHarness(p), { initialProps: props });
    await waitFor(() => expect(measurementOwner.commitSession).toHaveBeenCalledOnce());
    expect(measurementOwner.beginSession).toHaveBeenCalledBefore(measurementOwner.commitSession);
    expect(measurementOwner.abortSession).not.toHaveBeenCalled();

    const onFrame = vi.mocked(startAudioCapture).mock.calls[0][0].onFrame;
    act(() => onFrame({ seq: 1, peakDb: [-4], rmsDb: [-16] }));
    expect(measurementOwner.capture).toHaveBeenCalledWith(
      expect.objectContaining({ seq: 1 }),
      expect.objectContaining({ peakDb: [-4], rmsDb: [-16] }),
      { dialogueActive: false }
    );
  });

  it("aborts a pending LIVE measurement session when native start fails", async () => {
    vi.mocked(startAudioCapture).mockRejectedValueOnce(new Error("start failed"));
    const measurementOwner = {
      beginSession: vi.fn(),
      commitSession: vi.fn(),
      abortSession: vi.fn(),
      capture: vi.fn(),
    };
    renderHook(() =>
      useHarness({
        measurementOwner,
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      })
    );
    await waitFor(() => expect(measurementOwner.abortSession).toHaveBeenCalledOnce());
    expect(measurementOwner.commitSession).not.toHaveBeenCalled();
  });

  it("awaits native shutdown before starting the newly selected running device", async () => {
    let releaseStop;
    vi.mocked(stopAudioCapture).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseStop = resolve;
      })
    );
    const transport = {
      running: true,
      lifecycle: "running",
      halt: vi.fn(),
      markStarted: vi.fn(),
      markStopped: vi.fn(),
      markStopFailed: vi.fn(),
    };
    const props = {
      captureDeviceId: "default",
      captureFormatSignature: "2:48000",
      intake: { reset: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: transport.halt,
      transport,
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
    };
    const { rerender } = renderHook((p) => useHarness(p), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    vi.clearAllMocks();

    rerender({ ...props, captureDeviceId: "lb-main" });
    await waitFor(() => expect(stopAudioCapture).toHaveBeenCalledOnce());
    expect(startAudioCapture).not.toHaveBeenCalled();
    await act(async () => releaseStop());
    await waitFor(() =>
      expect(startAudioCapture).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: "lb-main" })
      )
    );
    expect(props.intake.reset).toHaveBeenCalledOnce();
    expect(transport.markStarted).toHaveBeenCalledWith({ resolvedDeviceId: "lb-main" });
  });

  it("waits for a pending native start and its stop before confirming Stop", async () => {
    let releaseStart;
    let releaseStop;
    vi.mocked(startAudioCapture).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseStart = resolve;
      })
    );
    vi.mocked(stopAudioCapture).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseStop = resolve;
      })
    );
    const transport = {
      running: true,
      lifecycle: "starting",
      halt: vi.fn(),
      markStarted: vi.fn(),
      markStopped: vi.fn(),
      markStopFailed: vi.fn(),
    };
    const props = {
      intake: { reset: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: transport.halt,
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
      transport,
    };
    const { rerender } = renderHook((p) => useHarness(p), { initialProps: props });
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
    rerender({ ...props, transport: { ...transport, running: false, lifecycle: "stopping" } });
    expect(stopAudioCapture).not.toHaveBeenCalled();
    expect(transport.markStopped).not.toHaveBeenCalled();
    await act(async () => releaseStart());
    expect(stopAudioCapture).toHaveBeenCalledOnce();
    expect(transport.markStopped).not.toHaveBeenCalled();
    await act(async () => releaseStop());
    expect(transport.markStopped).toHaveBeenCalledOnce();
    expect(transport.markStarted).not.toHaveBeenCalled();
  });

  describe("Stop and Start of the same Source", () => {
    const transportFor = (running, lifecycle = running ? "running" : "stopped") => ({
      running,
      lifecycle,
      halt: vi.fn(),
      markStarted: vi.fn(),
      markStopped: vi.fn(),
      markStopFailed: vi.fn(),
    });
    const baseProps = (continuationRef) => ({
      continuationRef,
      captureDeviceId: "lb-main",
      captureFormatSignature: "2:48000",
      intake: { reset: vi.fn(), pushFrame: vi.fn() },
      setAudio: vi.fn(),
      raiseNotice: vi.fn(),
      halt: vi.fn(),
      setSelectedOffset: vi.fn(),
      resetTimer: vi.fn(),
      setShowClock: vi.fn(),
      transport: transportFor(true),
    });

    it("restores an archive stopped before the first frame without losing continuation", async () => {
      const props = baseProps({ current: null });
      const history = { generation: 9, sampleRate: 48000 };
      const intake = new FrameIntake({
        live: true,
        readGap: vi.fn(async () => ({
          through: 1,
          rows: [{ frame: { timestampMs: 100, peakDb: [-3] } }],
        })),
      });
      const restoreStoppedHistory = vi.fn(({ generation, sampleRate }) =>
        intake.restoreStoppedHistory(generation, sampleRate, 10, 10)
      );
      vi.mocked(stopAudioCapture).mockResolvedValueOnce({ continuable: true, history });
      const view = renderHook(
        (running) =>
          useHarness({
            ...props,
            intake,
            transport: { ...transportFor(running), restoreStoppedHistory },
          }),
        { initialProps: true }
      );
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      view.rerender(false);
      await waitFor(() => expect(props.continuationRef.current?.continuable).toBe(true));
      expect(restoreStoppedHistory).toHaveBeenCalledOnce();
      expect(intake.snapshotPlaybackHistory().rowAt(0).peakDb).toEqual([-3]);
      view.rerender(true);
      await waitFor(() =>
        expect(startAudioCapture).toHaveBeenLastCalledWith(
          expect.objectContaining({ continueSession: true })
        )
      );
    });

    it.each([true, false])(
      "keeps Desktop curves only for accepted resume (%s)",
      async (accepted) => {
        const props = baseProps({ current: null });
        const view = renderHook((p) => useHarness(p), { initialProps: props });
        await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
        const spectrum = (db) => ({ smoothDb: [db], peakDb: [db], smoothDbB: [], peakDbB: [] });
        const curves = {
          spectrumResultsByKey: { a: spectrum(-22) },
          stereoMapResultsByKey: { b: { pl: [0.2], pr: [0.1], c: [0] } },
        };
        act(() =>
          vi
            .mocked(startAudioCapture)
            .mock.lastCall[0].onFrame({ ...curves, bandGridCentersHz: [1000], timestampMs: 1200 })
        );
        view.rerender({ ...props, transport: transportFor(false) });
        await waitFor(() => expect(props.continuationRef.current?.continuable).toBe(true));
        view.rerender({ ...props, transport: transportFor(true) });
        await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
        const resume = vi.mocked(startAudioCapture).mock.lastCall[0];
        expect(resume.continueSession).toBe(true);
        const empty = { spectrumResultsByKey: {}, stereoMapResultsByKey: {} };
        act(() => {
          if (!accepted) resume.onSessionRestarted();
          resume.onFrame({ ...empty, bandGridCentersHz: [1000], timestampMs: 20 });
        });
        const visible = () => props.setAudio.mock.lastCall.at(-1);
        expect(visible().spectrumResultsByKey).toEqual(accepted ? curves.spectrumResultsByKey : {});
        expect(visible().stereoMapResultsByKey).toEqual(
          accepted ? curves.stereoMapResultsByKey : {}
        );
        for (const raw of [
          view.result.current.latestAudioRef.current,
          props.intake.pushFrame.mock.lastCall[0],
        ]) {
          expect(raw.spectrumResultsByKey).toEqual({});
          expect(raw.stereoMapResultsByKey).toEqual({});
        }
        const fresh = { spectrumResultsByKey: { a: spectrum(-90) } };
        act(() => resume.onFrame({ ...empty, ...fresh, timestampMs: 50 }));
        expect(visible()).toMatchObject({ ...(accepted ? curves : empty), ...fresh });
        act(() => resume.onFrame({ ...empty, timestampMs: 1000 }));
        expect(visible().stereoMapResultsByKey).toEqual({});
      }
    );

    async function runThenStop(props, stoppedLifecycle = "stopped") {
      const view = renderHook((p) => useHarness(p), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
      view.rerender({ ...props, transport: transportFor(false, stoppedLifecycle) });
      await waitFor(() => expect(props.continuationRef.current).not.toBeNull());
      return view;
    }

    it.each([true, false])(
      "waits for a File pause and history tail before deciding continuation (%s)",
      async (continuable) => {
        const props = baseProps({ current: null });
        let release;
        const tail = new Promise((resolve) => {
          release = resolve;
        });
        const finishHistory = vi.fn(() => tail);
        const input = { ...props, intake: { ...props.intake, finishHistory } };
        vi.mocked(stopAudioCapture).mockResolvedValueOnce({ continuable });
        const view = renderHook((p) => useHarness(p), { initialProps: input });
        await waitFor(() => expect(props.transport.markStarted).toHaveBeenCalledOnce());
        view.rerender({ ...input, transport: transportFor(false) });
        await waitFor(() => expect(finishHistory).toHaveBeenCalledOnce());
        const file = { mode: "file" };
        view.result.current.audioRef.current = file;
        view.rerender({ ...input, transport: transportFor(true) });
        expect(startAudioCapture).toHaveBeenCalledOnce();
        await act(async () => release());
        await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
        expect(startAudioCapture).toHaveBeenLastCalledWith(
          expect.objectContaining({ continueSession: continuable })
        );
        if (continuable) expect(props.intake.reset).not.toHaveBeenCalled();
      }
    );

    it.each([false, true])("only continues a fresh App after healthy PCM (%s)", async (healthy) => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const continuationRef = { current: null };
      const props = { ...baseProps(continuationRef), captureDeviceId: "app-" + "a".repeat(32) };
      const view = renderHook((current) => useHarness(current), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      if (!healthy) act(() => engineEvents.mixStatus({ unavailable: [props.captureDeviceId] }));
      if (healthy) {
        act(() => engineEvents.mixStatus({ unavailable: [] }));
        act(() =>
          vi
            .mocked(startAudioCapture)
            .mock.lastCall[0].onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] })
        );
      }
      view.rerender({ ...props, transport: transportFor(false) });
      await waitFor(() => expect(continuationRef.current).not.toBeNull());
      expect(continuationRef.current.continuable).toBe(healthy);
      view.rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: healthy })
      );
    });

    it.each([
      [false, false],
      [true, true],
      [true, false],
    ])(
      "retires the old App history when measured (%s), independent of continuation (%s)",
      async (measured, continuable) => {
        vi.spyOn(platform, "isLinux").mockReturnValue(true);
        const props = baseProps({
          current: { deviceId: "lb-main", format: "2:48000", continuable: true },
        });
        const intake = { ...props.intake, historyGeneration: 3 };
        const clearReplacedMeasurement = vi.fn(() => {
          intake.historyGeneration = null;
        });
        const restoreStoppedHistory = vi.fn(({ generation }) => {
          intake.historyGeneration = generation;
        });
        vi.mocked(stopAudioCapture).mockResolvedValueOnce({
          continuable,
          history: measured ? { generation: 5, sampleRate: 48000 } : null,
        });
        const input = {
          ...props,
          captureDeviceId: "app-" + "a".repeat(32),
          intake,
          transport: { ...props.transport, clearReplacedMeasurement, restoreStoppedHistory },
        };
        const view = renderHook((p) => useHarness(p), { initialProps: input });
        await waitFor(() => expect(props.transport.markStarted).toHaveBeenCalledOnce());
        expect(intake.historyGeneration).toBe(3);
        view.rerender({ ...input, transport: { ...input.transport, ...transportFor(false) } });
        await waitFor(() => expect(props.continuationRef.current?.continuable).toBe(continuable));
        expect(intake.historyGeneration).toBe(measured ? 5 : 3);
        expect(clearReplacedMeasurement).toHaveBeenCalledTimes(measured ? 1 : 0);
        expect(restoreStoppedHistory).toHaveBeenCalledTimes(measured ? 1 : 0);
      }
    );

    it.each([false, true])(
      "uses native eligibility when App Stop beats delivery (%s)",
      async (continuable) => {
        vi.spyOn(platform, "isLinux").mockReturnValue(true);
        const props = { ...baseProps({ current: null }), captureDeviceId: "app-" + "a".repeat(32) };
        vi.mocked(stopAudioCapture).mockResolvedValueOnce({ continuable });
        const { rerender } = await runThenStop(props);
        expect(vi.mocked(stopAudioCapture).mock.calls[0][1]).not.toBe(false);
        expect(props.continuationRef.current.continuable).toBe(continuable);
        rerender({ ...props, transport: transportFor(true) });
        await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
        expect(startAudioCapture).toHaveBeenLastCalledWith(
          expect.objectContaining({ continueSession: continuable })
        );
      }
    );

    it.each([false, true])(
      "recovers native replacement before renderer delivery (App rebind: %s)",
      async (rebind) => {
        vi.spyOn(platform, "isLinux").mockReturnValue(true);
        const deviceId = rebind ? "app-" + "c".repeat(32) : "lb-main";
        const props = baseProps({ current: { deviceId, format: "2:48000", continuable: true } });
        const intake = { ...props.intake, historyGeneration: 3 };
        const clearReplacedMeasurement = vi.fn(() => {
          intake.historyGeneration = null;
        });
        const restoreStoppedHistory = vi.fn(({ generation }) => {
          intake.historyGeneration = generation;
        });
        const input = {
          ...props,
          intake,
          captureDeviceId: deviceId,
          transport: { ...props.transport, clearReplacedMeasurement, restoreStoppedHistory },
        };
        vi.mocked(stopAudioCapture).mockResolvedValueOnce({
          continuable: true,
          history: { generation: 5, sampleRate: 48000 },
        });
        let releaseStart;
        if (rebind)
          vi.mocked(startAudioCapture).mockReturnValueOnce(
            new Promise((resolve) => {
              releaseStart = resolve;
            })
          );
        const view = renderHook((p) => useHarness(p), {
          initialProps: { ...input, captureApplicationUnavailable: rebind },
        });
        if (rebind) view.rerender({ ...input, captureApplicationUnavailable: false });
        await waitFor(() =>
          expect(startAudioCapture).toHaveBeenCalledWith(
            expect.objectContaining({ continueSession: !rebind })
          )
        );
        view.rerender({
          ...input,
          transport: { ...input.transport, ...transportFor(false) },
          captureApplicationUnavailable: false,
        });
        if (rebind) await act(async () => releaseStart());
        await waitFor(() => expect(props.continuationRef.current?.continuable).toBe(true));
        expect(vi.mocked(stopAudioCapture).mock.lastCall[1]).not.toBe(false);
        expect(intake.historyGeneration).toBe(5);
        expect(clearReplacedMeasurement).toHaveBeenCalledOnce();
        expect(restoreStoppedHistory).toHaveBeenCalledOnce();
        view.rerender({ ...input, captureApplicationUnavailable: false });
        await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
        const resumed = vi.mocked(startAudioCapture).mock.lastCall[0];
        expect(resumed.continueSession).toBe(true);
        act(() => resumed.onFrame({ seq: 0, timestampMs: 500, peakDb: [-12], rmsDb: [-24] }));
        expect(intake.reset).not.toHaveBeenCalled();
        expect(props.resetTimer).toHaveBeenLastCalledWith({ restart: true, elapsedMs: 500 });
      }
    );

    it("invalidates saved continuation on an inventory-driven App wait", async () => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const applicationId = "app-" + "c".repeat(32);
      const continuationRef = {
        current: { deviceId: applicationId, format: "2:48000", continuable: true },
      };
      const props = {
        ...baseProps(continuationRef),
        captureDeviceId: applicationId,
        captureApplicationUnavailable: true,
      };
      const view = renderHook((current) => useHarness(current), { initialProps: props });
      expect(continuationRef.current).toBeNull();
      expect(startAudioCapture).not.toHaveBeenCalled();
      view.rerender({ ...props, transport: transportFor(false) });
      view.rerender({
        ...props,
        transport: transportFor(true),
        captureApplicationUnavailable: false,
      });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
      expect(props.intake.reset).not.toHaveBeenCalled();
      act(() =>
        vi
          .mocked(startAudioCapture)
          .mock.lastCall[0].onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] })
      );
      expect(props.intake.reset).toHaveBeenCalledOnce();
    });

    it("keeps the published App measurement until resumed capture supplies PCM", async () => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const measurementOwner = {
        beginSession: vi.fn(),
        commitSession: vi.fn(),
        abortSession: vi.fn(),
        capture: vi.fn(),
      };
      const props = {
        ...baseProps({ current: null }),
        captureDeviceId: "app-" + "d".repeat(32),
        measurementOwner,
      };
      const view = renderHook((current) => useHarness(current), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      expect(measurementOwner.commitSession).not.toHaveBeenCalled();
      act(() =>
        vi
          .mocked(startAudioCapture)
          .mock.lastCall[0].onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] })
      );
      expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
      view.rerender({ ...props, transport: transportFor(false) });
      await waitFor(() => expect(props.continuationRef.current).not.toBeNull());
      view.rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: true })
      );
      expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
      act(() => engineEvents.mixStatus({ unavailable: [props.captureDeviceId] }));
      expect(measurementOwner.commitSession).toHaveBeenCalledOnce();
      view.unmount();
      expect(measurementOwner.abortSession).toHaveBeenCalledOnce();
    });

    it("does not continue a fresh App stopped before its first PCM", async () => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const props = { ...baseProps({ current: null }), captureDeviceId: "app-" + "b".repeat(32) };
      const view = await runThenStop(props);
      expect(props.continuationRef.current.continuable).toBe(false);
      view.rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
    });

    it("does not continue a replacement App stopped before its first PCM", async () => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const continuationRef = { current: null };
      const props = baseProps(continuationRef);
      const view = renderHook((current) => useHarness(current), { initialProps: props });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      const appProps = { ...props, captureDeviceId: "app-" + "e".repeat(32) };
      view.rerender(appProps);
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      view.rerender({ ...appProps, transport: transportFor(false, "stopped") });
      await waitFor(() => expect(continuationRef.current).not.toBeNull());
      expect(continuationRef.current.continuable).toBe(false);
      view.rerender({ ...appProps, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(3));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
      expect(props.intake.reset).not.toHaveBeenCalled();
      const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
      act(() => onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.intake.reset).toHaveBeenCalledOnce();
      expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
    });

    it.each([
      ["discovery", "stopping"],
      ["discovery", "stopped"],
      ["swap", "stopping"],
      ["swap", "stopped"],
      ["resume", "stopping"],
      ["linux", "stopping"],
      ["empty", "stopping"],
      ["ordinary", "stopping"],
    ])(
      "cancels reload during %s via %s without losing the paused measurement",
      async (phase, lifecycle) => {
        const props = baseProps({ current: null });
        if (phase === "linux" || phase === "empty") {
          vi.spyOn(platform, "isLinux").mockReturnValue(true);
          props.captureDeviceId = "app-" + "a".repeat(32);
        }
        if (phase === "ordinary")
          props.continuationRef.current = {
            deviceId: props.captureDeviceId,
            format: "2:48000",
            continuable: true,
          };
        const restoreStoppedHistory = vi.fn();
        const history = { generation: 4, sampleRate: 48000, retentionSec: 600 };
        const rejoinRef = {
          current:
            phase === "ordinary"
              ? null
              : {
                  history,
                  boundary: { streamId: phase === "resume" ? null : 42, droppedChunks: 2 },
                  continuable: phase === "resume",
                  continuationKey: [props.captureDeviceId, "2:48000"],
                },
        };
        const total = vi.fn();
        const transport = (running, state) => ({
          ...transportFor(running, state),
          rejoinRef,
          restoreStoppedHistory,
          beginAudioDropStream: () => ({ total }),
        });
        vi.mocked(stopAudioCapture).mockResolvedValueOnce({
          streamId: null,
          droppedChunks: 5,
          continuable: phase !== "empty",
        });
        let release;
        const pending = new Promise((resolve) => {
          release = resolve;
        });
        if (phase === "discovery")
          vi.mocked(listAudioDevices).mockImplementationOnce(async () => {
            await pending;
            return [];
          });
        else
          vi.mocked(startAudioCapture).mockImplementationOnce(async ({ onStreamId }) => {
            onStreamId(42);
            await pending;
            return undefined;
          });
        const view = renderHook((t) => useHarness({ ...props, transport: t }), {
          initialProps: transport(true, "starting"),
        });
        await waitFor(() =>
          expect(
            phase === "discovery" ? listAudioDevices : startAudioCapture
          ).toHaveBeenCalledOnce()
        );
        view.rerender(transport(false, lifecycle));
        await act(async () => release());
        await waitFor(() => expect(stopAudioCapture).toHaveBeenCalledOnce());
        expect(vi.mocked(stopAudioCapture).mock.calls[0][0]).toBe(42);
        expect(vi.mocked(stopAudioCapture).mock.calls[0][1]).not.toBe(false);
        if (phase === "discovery") expect(total).toHaveBeenCalledExactlyOnceWith(5);
        if (phase === "discovery" || phase === "swap")
          expect(restoreStoppedHistory).toHaveBeenCalledExactlyOnceWith(history);
        vi.mocked(startAudioCapture).mockClear();
        view.rerender(transport(true, "starting"));
        await waitFor(() =>
          expect(startAudioCapture).toHaveBeenLastCalledWith(
            expect.objectContaining({ continueSession: phase !== "empty" })
          )
        );
        expect(vi.mocked(startAudioCapture).mock.lastCall[0].rejoinId).toBeUndefined();
        expect(props.intake.reset).not.toHaveBeenCalled();
      }
    );

    it("defers rejected Linux App continuation until a replacement frame arrives", async () => {
      vi.spyOn(platform, "isLinux").mockReturnValue(true);
      const deviceId = "app-" + "c".repeat(32);
      const props = {
        ...baseProps({ current: { deviceId, format: "2:48000", continuable: true } }),
        captureDeviceId: deviceId,
      };
      const restart = vi.fn();
      const beginAudioDropStream = () => Object.assign(vi.fn(), { restart });
      renderHook(() =>
        useHarness({ ...props, transport: { ...props.transport, beginAudioDropStream } })
      );
      await waitFor(() => expect(props.transport.markStarted).toHaveBeenCalledOnce());
      const stream = vi.mocked(startAudioCapture).mock.lastCall[0];
      act(() => stream.onSessionRestarted());
      expect(restart).toHaveBeenCalledOnce();
      expect(props.intake.reset).not.toHaveBeenCalled();
      act(() => stream.onFrame({ seq: 0, peakDb: [-12], rmsDb: [-24] }));
      expect(props.intake.reset).toHaveBeenCalledOnce();
    });

    it("drops local history, selection and elapsed time when native refuses continuation", async () => {
      const props = baseProps({ current: null });
      const view = await runThenStop(props);
      view.rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      act(() => vi.mocked(startAudioCapture).mock.lastCall[0].onSessionRestarted());
      expect(props.intake.reset).toHaveBeenCalledOnce();
      expect(props.setSelectedOffset).toHaveBeenCalledWith(-1);
      expect(props.resetTimer).toHaveBeenCalledWith({ restart: true });
    });

    it("keeps native roles across rejoin, Stop before the first frame, File and ordinary Start", async () => {
      const props = baseProps({ current: null });
      const roles = ["R", "L"];
      const rejoinRef = {
        current: {
          boundary: { streamId: 42 },
          channelRoles: roles,
          continuationKey: ["lb-main", "2:48000"],
        },
      };
      const view = renderHook(
        ({ running, mode }) => {
          const sync = useRuntimeBackendSync({
            analysisRequests: {},
            channelRoles: null,
            channelCount: mode === "file" ? 2 : 0,
            dialogueGating: false,
            dialogueVadEngine: "silero",
            running,
            ready: true,
            liveClearTarget: () => ({ selection: { mode }, meter: null }),
            clearLiveForControl: vi.fn(),
            deferLiveClear: vi.fn(),
            resetLiveDisplayControls: vi.fn(),
            raiseNotice: vi.fn(),
          });
          useHarness({ ...props, ...sync, transport: { ...transportFor(running), rejoinRef } });
          return sync;
        },
        { initialProps: { running: true, mode: "live" } }
      );
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());
      expect(view.result.current.channelRolesRef.current).toEqual(roles);
      view.rerender({ running: false, mode: "live" });
      await waitFor(() => expect(props.continuationRef.current?.continuable).toBe(true));
      view.rerender({ running: false, mode: "file" });
      view.rerender({ running: true, mode: "live" });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(setChannelRoles).toHaveBeenLastCalledWith(roles);
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: true })
      );
    });
    it("continues the measurement and its history", async () => {
      const props = baseProps({ current: null });
      const { rerender } = await runThenStop(props);
      expect(props.continuationRef.current).toEqual({
        deviceId: "lb-main",
        format: "2:48000",
        continuable: true,
      });

      rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ deviceId: "lb-main", continueSession: true })
      );
      expect(props.intake.reset).not.toHaveBeenCalled();
      expect(props.continuationRef.current).toBeNull();
      const { onFrame } = vi.mocked(startAudioCapture).mock.lastCall[0];
      act(() => onFrame({ seq: 1, timestampMs: 20, historyOffsetMs: 6300, peakDb: [-12] }));
      expect(props.resetTimer).toHaveBeenCalledWith({ restart: true, elapsedMs: 6320 });
    });

    it("starts fresh, history included, when the Source changed while stopped", async () => {
      vi.mocked(listAudioDevices).mockResolvedValue([
        { id: "lb-main", label: "Speakers", isSystemOutputMonitor: true, channels: 2 },
        { id: "lb-other", label: "Headphones", isSystemOutputMonitor: true, channels: 2 },
      ]);
      const props = baseProps({ current: null });
      const { rerender } = await runThenStop(props);

      rerender({ ...props, captureDeviceId: "lb-other", transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ deviceId: "lb-other", continueSession: false })
      );
      expect(props.intake.reset).toHaveBeenCalledOnce();
    });

    it("starts fresh after a failure ends the session", async () => {
      const props = baseProps({ current: null });
      vi.mocked(startAudioCapture).mockImplementationOnce(async ({ onStreamId }) => {
        onStreamId(73);
        return undefined;
      });
      const { rerender } = await runThenStop(props, "error");
      expect(stopAudioCapture).toHaveBeenLastCalledWith(73, false);
      expect(props.continuationRef.current?.continuable).toBe(false);

      rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
      expect(props.intake.reset).toHaveBeenCalledOnce();
    });

    it("starts fresh after a Clear while stopped discarded the session", async () => {
      const props = baseProps({ current: null });
      const { rerender } = await runThenStop(props);
      props.continuationRef.current = null;

      rerender({ ...props, transport: transportFor(true) });
      await waitFor(() => expect(startAudioCapture).toHaveBeenCalledTimes(2));
      expect(startAudioCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({ continueSession: false })
      );
    });
  });

  it("does not start capture while Live is stopped", async () => {
    renderHook(() =>
      useHarness({
        transport: {
          running: false,
          lifecycle: "stopped",
          halt: vi.fn(),
          markStarted: vi.fn(),
          markStopped: vi.fn(),
          markStopFailed: vi.fn(),
        },
        intake: { reset: vi.fn(), pushFrame: vi.fn() },
        setAudio: vi.fn(),
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      })
    );
    await Promise.resolve();
    expect(startAudioCapture).not.toHaveBeenCalled();
  });

  it("keeps reducing active live frames without publishing while snapshot is open", async () => {
    const setAudio = vi.fn();
    const intake = { reset: vi.fn(), pushFrame: vi.fn() };
    const { result } = renderHook(() =>
      useHarness({
        selectedOffset: 0,
        intake,
        setAudio,
        raiseNotice: vi.fn(),
        halt: vi.fn(),
        setSelectedOffset: vi.fn(),
        resetTimer: vi.fn(),
        setShowClock: vi.fn(),
      })
    );
    await waitFor(() => expect(startAudioCapture).toHaveBeenCalledOnce());

    const onFrame = vi.mocked(startAudioCapture).mock.calls[0][0].onFrame;
    onFrame({ peakDb: [-6], lufsMomentary: -9 });

    expect(intake.pushFrame).toHaveBeenCalledOnce();
    expect(result.current.latestAudioRef.current).toMatchObject({
      peakDb: [-6],
      momentary: -9,
    });
    expect(setAudio).not.toHaveBeenCalled();
  });
});

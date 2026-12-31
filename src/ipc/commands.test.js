import { beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_WIRE_VERSION } from "./frameWire.js";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage = null;
  },
}));

import {
  agentControlFrontendNotReadyCommand,
  agentControlFrontendReadyCommand,
  agentControlRespondCommand,
  captureVisualScreenshot,
  getUiFrameDiagnostics,
  getVisualCaptureCapabilities,
  listCaptureApplications,
  startFileProbe,
  getDockState,
  setDialogueGating,
  setDialogueVadEngine,
  setDockAccessories,
  setDockHeight,
  setDockSuspended,
  setChannelRoles,
  startAudioCapture,
  stopAudioCapture,
  startVisualRecording,
  inspectVisualRecording,
  updateVisualRecordingGeometry,
  updateVisualRecordingAudioState,
  stopVisualRecording,
  startFileAnalysis,
  stopFileAnalysis,
  recordFrontendCrash,
  logFrontendError,
  readPendingCrashReport,
  discardCrashReport,
  setCrashPromptEnabled,
  readFeedbackDiagnostics,
} from "./commands.js";

beforeEach(() => {
  invoke.mockReset();
});

it("targets the reserved native probe even if cancel is requested immediately", async () => {
  let reserve = (_probeId) => {};
  let finish = () => {};
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      reserve = resolve;
    })
  );
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(null);
    })
  );
  invoke.mockResolvedValueOnce(undefined);
  const probe = startFileProbe("audio.wav");
  let cancelled = false;
  const cancellation = probe.cancel().then(() => {
    cancelled = true;
  });
  expect(invoke.mock.calls).toEqual([["file_analysis_reserve_probe"]]);
  reserve(2);
  await Promise.resolve();
  expect(invoke).toHaveBeenNthCalledWith(2, "file_analysis_probe", {
    path: "audio.wav",
    probeId: 2,
  });
  expect(invoke).toHaveBeenNthCalledWith(3, "file_analysis_cancel_probe", { probeId: 2 });
  expect(cancelled).toBe(false);
  finish();
  await cancellation;
  expect(cancelled).toBe(true);
});

it("cancels a signaled file probe and rejects a late successful result", async () => {
  let finish = (_probe) => {};
  invoke
    .mockResolvedValueOnce(17)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValueOnce(undefined);
  const controller = new AbortController();
  const probe = startFileProbe("slow.wav", { signal: controller.signal });
  const rejected = expect(probe.result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledWith("file_analysis_cancel_probe", { probeId: 17 });
  finish({ path: "slow.wav" });
  await rejected;
});

describe("crash-report command seam", () => {
  it("maps report lifecycle calls to the exact native payloads", async () => {
    const input = {
      name: "TypeError",
      message: "render failed",
      stack: "stack",
      componentStack: "component stack",
    };

    await recordFrontendCrash(input);
    await logFrontendError("ordinary error");
    await readPendingCrashReport();
    await discardCrashReport("20260916T120000Z-01234567");
    await setCrashPromptEnabled(false);
    await readFeedbackDiagnostics();

    expect(invoke).toHaveBeenNthCalledWith(1, "record_frontend_crash", { input });
    expect(invoke).toHaveBeenNthCalledWith(2, "log_frontend_error", {
      message: "ordinary error",
    });
    expect(invoke).toHaveBeenNthCalledWith(3, "read_pending_crash_report");
    expect(invoke).toHaveBeenNthCalledWith(4, "discard_crash_report", {
      id: "20260916T120000Z-01234567",
    });
    expect(invoke).toHaveBeenNthCalledWith(5, "set_crash_prompt_enabled", {
      enabled: false,
    });
    expect(invoke).toHaveBeenNthCalledWith(6, "read_feedback_diagnostics", { frontend: null });
  });
});

describe("audio engine command seam", () => {
  const registration = (boundary = { streamId: null }) => ({
    readerId: 12,
    version: 1,
    lastRequest: 3,
    boundary,
  });
  let input;
  beforeEach(() => {
    invoke.mockImplementation(async (command, args) => {
      if (command === "reserve_audio_stream") return 71;
      if (command === "attach_live_reader") {
        input = args.onFrame;
        return registration();
      }
      if (command === "inspect_live_reader") return registration({ streamId: 71, resetVersion: 1 });
    });
  });
  const send = (message) =>
    input.onmessage({
      readerVersion: 1,
      liveBoundary: { streamId: 71, resetVersion: 1 },
      ...message,
    });

  describe("desktop delivery recovery", () => {
    let dropped;
    let attach;
    let meter;
    let boundary;
    let readers;

    beforeEach(() => {
      vi.useFakeTimers();
      dropped = 0;
      readers = [];
      boundary = { streamId: 71, resetVersion: 1, afterMessages: 0 };
      attach = vi.fn(async () => ({ ...registration(boundary), readerId: readers.length }));
      invoke.mockImplementation(async (command, args) => {
        if (command === "reserve_audio_stream") return 71;
        if (command === "attach_live_reader") {
          readers.push(args.onFrame);
          input = args.onFrame;
          return attach();
        }
        if (command === "get_ui_frame_diagnostics")
          return { sentFrames: 576558, currentInflightFrames: 120, droppedFrames: dropped };
        if (command === "clear_audio_history")
          return { ...boundary, requestId: 1, resetVersion: 2, afterMessages: 120 };
      });
      return () => {
        meter?.closeMeterResets();
        meter = undefined;
        vi.useRealTimers();
      };
    });

    async function stall() {
      await vi.advanceTimersByTimeAsync(6000);
      dropped += 150;
      await vi.advanceTimersByTimeAsync(3000);
    }

    it("rebinds history and resumes increasing sample numbers without touching capture", async () => {
      const onFrame = vi.fn();
      const release = vi.fn();
      const onReader = vi.fn(() => release);
      const onLossTotal = vi.fn();
      const onInterruptionTotal = vi.fn();
      meter = await startAudioCapture({
        deviceId: "default",
        onReader,
        onFrame,
        onLossTotal,
        onInterruptionTotal,
      });
      send({ seq: 576438 });
      send({ seq: 576440 });
      boundary = { ...boundary, measurementId: 1, droppedChunks: 3, possibleInterruptions: 2 };
      await stall();
      expect(onLossTotal).toHaveBeenCalledWith(3);
      expect(onInterruptionTotal).toHaveBeenCalledWith(2, 1);
      expect(release).toHaveBeenCalledOnce();
      expect(onReader).toHaveBeenLastCalledWith(expect.objectContaining({ readerId: 2 }), true);
      readers[0].onmessage({ liveBoundary: boundary, seq: 576441 });
      send({ seq: 1 });
      send({ seq: 6 });
      expect(onFrame.mock.calls.map(([frame]) => frame.seq)).toEqual([
        576438, 576440, 576441, 576446,
      ]);
      expect(invoke).toHaveBeenCalledWith("ack_live_reader", { readerId: 2, streamId: 71, seq: 6 });
      expect(invoke.mock.calls.filter(([name]) => name === "audio_start")).toHaveLength(1);
      expect(invoke.mock.calls.some(([name]) => name === "audio_stop")).toBe(false);
      const record = invoke.mock.calls.find(([name]) => name === "log_frontend_error")[1];
      expect(JSON.parse(record.message.slice("[Live delivery] ".length))).toMatchObject({
        event: "stalled",
        callbacks: 2,
        decoded: 576440,
        applied: 576440,
        ackResolved: 576438,
      });
    });

    it("leaves a quiet source and a recovering inbox alone", async () => {
      meter = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
      await vi.advanceTimersByTimeAsync(30000);
      dropped = 62;
      send({ seq: 1 });
      await vi.advanceTimersByTimeAsync(30000);
      expect(readers).toHaveLength(1);
    });

    it("settles a pending Clear on the new boundary exactly once after a failed attach", async () => {
      meter = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
      const apply = vi.fn();
      const cleared = meter.resetMeter("history", apply);
      boundary = { ...boundary, requestId: 1, resetVersion: 2 };
      attach.mockRejectedValueOnce(new Error("reader unavailable"));
      await stall();
      expect(apply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3000);
      await cleared;
      expect(apply).toHaveBeenCalledExactlyOnceWith(false, boundary);
      expect(invoke.mock.calls.filter(([name]) => name === "clear_audio_history")).toHaveLength(1);
    });

    it("backs off repeated failures and cancels retries when the original reader resumes", async () => {
      meter = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
      attach.mockRejectedValue(new Error("reader unavailable"));
      await stall();
      await vi.advanceTimersByTimeAsync(6000);
      expect(readers).toHaveLength(3);
      readers[0].onmessage({ liveBoundary: boundary, seq: 1 });
      await vi.advanceTimersByTimeAsync(60000);
      expect(readers).toHaveLength(3);
    });

    it("discards a delayed diagnostic reply after delivery resumes", async () => {
      meter = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
      await vi.advanceTimersByTimeAsync(6000);
      let complete;
      invoke.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          })
      );
      await vi.advanceTimersByTimeAsync(3000);
      send({ seq: 1 });
      complete({ sentFrames: 576558, currentInflightFrames: 120, droppedFrames: 150 });
      await vi.advanceTimersByTimeAsync(3000);
      expect(readers).toHaveLength(1);
    });

    it("retires a late replacement when Stop wins the race", async () => {
      const onReader = vi.fn();
      meter = await startAudioCapture({ deviceId: "default", onFrame: vi.fn(), onReader });
      let complete;
      attach.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          })
      );
      await stall();
      meter.beginStop();
      meter.closeMeterResets();
      complete({ ...registration(boundary), readerId: 2 });
      await vi.advanceTimersByTimeAsync(15000);
      expect(onReader).toHaveBeenCalledOnce();
      expect(invoke).toHaveBeenCalledWith("detach_live_reader", { readerId: 2 });
      expect(readers).toHaveLength(2);
    });
  });

  it("rejoins with a new inbox and preserves the Workbench reset counter", async () => {
    invoke.mockImplementation(async (command) => {
      if (command === "attach_live_reader") return registration({ streamId: 42, resetVersion: 8 });
      if (command === "reset_true_peak_max")
        return { streamId: 42, requestId: 4, afterMessages: 0, resetVersion: 9 };
    });
    const meter = await startAudioCapture({ deviceId: "default", rejoinId: 42, onFrame: vi.fn() });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("attach_live_reader", {
      desktopStreamId: 42,
      requests: null,
      onFrame: expect.anything(),
    });
    const apply = vi.fn();
    await meter.resetMeter("truePeakMax", apply);
    expect(apply).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenLastCalledWith("reset_true_peak_max", { streamId: 42, requestId: 4 });
  });

  it("acknowledges pre-Clear rejoin messages without replaying their data or loss", async () => {
    const old = { streamId: 42, resetVersion: 7, measurementId: 2, droppedChunks: 9 };
    const current = { ...old, resetVersion: 8, measurementId: 3, droppedChunks: 0 };
    invoke.mockImplementation(async (command, args) => {
      if (command === "attach_live_reader") {
        args.onFrame.onmessage({ seq: 1, liveBoundary: old });
        args.onFrame.onmessage({ lossSeq: 1, droppedChunks: 9, liveBoundary: old });
        args.onFrame.onmessage({ seq: 2, liveBoundary: current });
        return registration(current);
      }
      if (command === "reset_true_peak_max")
        return { streamId: 42, requestId: 4, afterMessages: 3, resetVersion: 9 };
    });
    const onLossTotal = vi.fn();
    const onFrame = vi.fn();
    const meter = await startAudioCapture({
      deviceId: "default",
      rejoinId: 42,
      onFrame,
      onLossTotal,
    });
    expect(onFrame).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seq: 2 }));
    expect(onLossTotal).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("ack_live_reader", { readerId: 12, streamId: 42, seq: 1 });
    expect(invoke).toHaveBeenCalledWith("ack_live_reader", {
      readerId: 12,
      streamId: 42,
      seq: 0,
      lossSeq: 1,
    });
    const apply = vi.fn();
    await meter.resetMeter("truePeakMax", apply);
    expect(apply).toHaveBeenCalledOnce();
  });

  it("reconciles the final cumulative loss count only once across Clear and delayed reports", async () => {
    const onLossTotal = vi.fn();
    const onInterruptionTotal = vi.fn();
    const meter = await startAudioCapture({
      deviceId: "default",
      onFrame: vi.fn(),
      onLossTotal,
      onInterruptionTotal,
    });
    meter.reconcileLoss({ measurementId: 3, droppedChunks: 0, possibleInterruptions: 1 });
    expect(onLossTotal).not.toHaveBeenCalled();
    for (const [measurementId, droppedChunks] of [
      [3, 4],
      [3, 4],
      [3, 6],
      [4, 0],
      [3, 8],
      [4, 1],
    ]) {
      meter.reconcileLoss({
        measurementId,
        droppedChunks,
        possibleInterruptions: droppedChunks > 0 ? droppedChunks : undefined,
      });
    }
    expect(onLossTotal.mock.calls).toEqual([[4], [6], [1]]);
    expect(onInterruptionTotal.mock.calls).toEqual([
      [1, 3],
      [4, 3],
      [6, 3],
      [1, 4],
    ]);
  });

  it("never opens a stale or invalid reservation", async () => {
    const options = { deviceId: "default", onFrame: vi.fn() };
    await expect(startAudioCapture({ ...options, shouldOpen: () => false })).rejects.toThrow(
      "cancelled"
    );
    invoke.mockResolvedValueOnce(0);
    await expect(startAudioCapture(options)).rejects.toThrow("Invalid native stream");
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "reserve_audio_stream",
      "reserve_audio_stream",
    ]);
  });

  it("releases the reader if the native start fails or is cancelled while attaching", async () => {
    const release = vi.fn();
    const options = { deviceId: "default", onReader: () => release, onFrame: vi.fn() };
    let active = true;
    invoke.mockImplementation(async (command) => {
      if (command === "reserve_audio_stream") return 71;
      if (command === "attach_live_reader") {
        active = false;
        return registration();
      }
      if (command === "audio_start") throw new Error("device unavailable");
    });
    await expect(startAudioCapture({ ...options, shouldOpen: () => active })).rejects.toThrow(
      "cancelled"
    );
    expect(invoke.mock.calls.map(([name]) => name)).toEqual([
      "reserve_audio_stream",
      "attach_live_reader",
      "detach_live_reader",
    ]);
    await expect(startAudioCapture(options)).rejects.toThrow("device unavailable");
    expect(invoke).toHaveBeenLastCalledWith("detach_live_reader", { readerId: 12 });
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("returns the owned stream for a continuable Stop when reload is cancelled during attach", async () => {
    let active = true;
    invoke.mockImplementation(async (command) => {
      if (command === "attach_live_reader") {
        active = false;
        return registration({ streamId: 42, resetVersion: 1 });
      }
    });
    const owner = await startAudioCapture({
      deviceId: "default",
      rejoinId: 42,
      shouldOpen: () => active,
      onFrame: vi.fn(),
    });
    owner.beginStop();
    await stopAudioCapture(owner.streamId);
    owner.closeMeterResets();
    owner.closeMeterResets();
    expect(invoke.mock.calls.map(([name]) => name)).toEqual([
      "attach_live_reader",
      "audio_stop",
      "detach_live_reader",
    ]);
  });

  it("targets the original stream for cleanup and frame credit", async () => {
    const channel = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
    for (let seq = 1; seq <= 12; seq++) send({ seq });
    expect(invoke).toHaveBeenCalledWith("ack_live_reader", { readerId: 12, streamId: 71, seq: 6 });
    await stopAudioCapture(channel.streamId);
    expect(invoke).toHaveBeenCalledWith("ack_live_reader", { readerId: 12, streamId: 71, seq: 12 });
    expect(invoke).toHaveBeenCalledWith("audio_stop", { streamId: 71 });
  });

  it("releases large frame and loss credit independently on the owning stream", async () => {
    await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
    send({ seq: 2, ackRequested: true });
    send({ droppedChunks: 3, lossSeq: 1 });
    expect(invoke).toHaveBeenCalledWith("ack_live_reader", { readerId: 12, streamId: 71, seq: 2 });
    expect(invoke).toHaveBeenCalledWith("ack_live_reader", {
      readerId: 12,
      streamId: 71,
      seq: 0,
      lossSeq: 1,
    });
  });

  it("lists capture applications through the native boundary", async () => {
    await listCaptureApplications();
    expect(invoke).toHaveBeenCalledWith("list_capture_applications");
  });

  it("passes an optional process target through the IPC boundary", async () => {
    const onFrame = vi.fn();
    await startAudioCapture({ deviceId: "default", processId: 4242, onFrame });

    expect(invoke).toHaveBeenCalledWith("audio_start", {
      streamId: 71,
      deviceId: "default",
      processId: 4242,
      applicationId: null,
      continueSession: false,
    });
  });

  it("announces the stream ID before asking native capture to open a pinned endpoint", async () => {
    const onStreamId = vi.fn();
    const channel = await startAudioCapture({
      deviceId: "cap-selected",
      endpointKey: "endpoint",
      recoveryAttempt: 2,
      onStreamId,
      onFrame: vi.fn(),
    });
    expect(channel.streamId).toBe(71);
    expect(onStreamId).toHaveBeenCalledWith(71);
    expect(onStreamId.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(invoke).mock.invocationCallOrder[1]
    );
    expect(invoke).toHaveBeenCalledWith(
      "audio_start",
      expect.objectContaining({ endpointKey: "endpoint", recoveryAttempt: 2 })
    );
  });

  it("passes saved mix application IDs as one Live source", async () => {
    const mixApplicationIds = ["app-" + "1".repeat(32), "app-" + "2".repeat(32)];
    await startAudioCapture({
      deviceId: "default",
      mixApplicationIds,
      onFrame: vi.fn(),
    });
    expect(invoke).toHaveBeenCalledWith("audio_start", {
      streamId: 71,
      deviceId: "default",
      processId: null,
      applicationId: null,
      mixApplicationIds,
      continueSession: false,
    });
  });

  it("starts a saved Mix with one application and the selected input channels", async () => {
    const mixApplicationIds = ["app-" + "1".repeat(32)];
    const mixInput = { id: "cap-" + "2".repeat(32), channels: [1] };
    await startAudioCapture({
      deviceId: "default",
      mixApplicationIds,
      mixInput,
      onFrame: vi.fn(),
    });
    expect(invoke).toHaveBeenCalledWith("audio_start", {
      streamId: 71,
      deviceId: "default",
      processId: null,
      applicationId: null,
      mixApplicationIds,
      mixInput,
      continueSession: false,
    });
  });

  const receipt = (afterMessages = 0) => ({
    streamId: 71,
    requestId: 1,
    resetVersion: 2,
    measurementId: 2,
    afterMessages,
  });

  it.each([true, false])(
    "settles Clear from the final Stop boundary (committed: %s)",
    async (committed) => {
      const apply = vi.fn();
      const onLossTotal = vi.fn();
      const channel = await startAudioCapture({
        deviceId: "default",
        onFrame: vi.fn(),
        onLossTotal,
      });
      let reply;
      invoke.mockReturnValueOnce(
        new Promise((resolve) => {
          reply = resolve;
        })
      );
      const reset = channel.resetMeter("history", apply);
      channel.beginStop();
      const final = {
        ...receipt(5),
        streamId: null,
        requestId: committed ? 1 : 0,
        droppedChunks: 2,
      };
      channel.closeMeterResets(final);
      channel.reconcileLoss(final);
      if (committed) await reset;
      else await expect(reset).rejects.toThrow("stopped");
      reply(receipt(5));
      send({ droppedChunks: 7, liveBoundary: { ...receipt(), measurementId: 1 } });
      await Promise.resolve();
      expect(apply).toHaveBeenCalledTimes(committed ? 1 : 0);
      expect(onLossTotal).toHaveBeenCalledExactlyOnceWith(2);
    }
  );

  it("applies a receipt after outstanding frames and loss reports", async () => {
    const channel = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
    invoke.mockResolvedValueOnce(receipt(2));
    const apply = vi.fn();
    const done = channel.resetMeter("history", apply);
    await Promise.resolve();
    send({ seq: 1 });
    expect(apply).not.toHaveBeenCalled();
    send({ droppedChunks: 3, lossSeq: 1 });
    await done;
    expect(apply).toHaveBeenCalledOnce();
  });

  it("reconciles a lost receipt during silence without issuing a second Clear", async () => {
    const channel = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
    invoke.mockRejectedValueOnce(new Error("lost reply")).mockResolvedValueOnce(receipt());
    const apply = vi.fn();
    await channel.resetMeter("history", apply);
    expect(apply).toHaveBeenCalledOnce();
    expect(invoke.mock.calls.slice(-2).map(([command]) => command)).toEqual([
      "clear_audio_history",
      "inspect_live_boundary",
    ]);
  });

  it("applies a newer frame's boundary even before the invoke reply", async () => {
    const observed = [];
    const channel = await startAudioCapture({
      deviceId: "default",
      onFrame: (frame) => observed.push(frame.seq),
      onDroppedChunks: (count) => observed.push("loss " + count),
    });
    const complete = vi.fn();
    let resolveReply;
    invoke.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReply = resolve;
      })
    );
    const rules = { channelRoles: ["R", "L"], dialogueGating: true, dialogueVadEngine: "silero" };
    const reset = channel.resetMeter("history", () => observed.push("reset"), rules).then(complete);
    await Promise.resolve();
    expect(complete).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenLastCalledWith("clear_audio_history", {
      streamId: 71,
      requestId: 1,
      rules,
    });

    send({ seq: 7 });
    send({ droppedChunks: 5, lossSeq: 1 });
    send({ seq: 8, liveBoundary: receipt(2) });
    resolveReply(receipt(2));
    send({ seq: 7, liveBoundary: { ...receipt(), resetVersion: 1 } });
    send({ droppedChunks: 2, lossSeq: 2, liveBoundary: receipt(2) });
    await reset;

    channel.closeMeterResets();
    send({ droppedChunks: 3, lossSeq: 1 });
    expect(observed).toEqual([7, "loss 5", "reset", 8, "loss 2"]);
    expect(complete).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "orders a rejected continuation before loss reports (resume %s)",
    async (continueSession) => {
      const observed = [];
      await startAudioCapture({
        deviceId: "default",
        continueSession,
        onSessionRestarted: () => observed.push("restart"),
        onDroppedChunks: (n) => observed.push(n),
        onFrame: () => observed.push("frame"),
      });
      input.onmessage({ readerStateChanged: true });
      send({ droppedChunks: 3, lossSeq: 1 });
      await vi.waitFor(() => expect(observed).toEqual(continueSession ? ["restart", 3] : [3]));
    }
  );

  it("resets only Sample Peak Max at the live stream boundary", async () => {
    const apply = vi.fn();
    const channel = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
    invoke.mockResolvedValueOnce(receipt());
    const reset = channel.resetMeter("samplePeakMax", apply);
    expect(invoke).toHaveBeenLastCalledWith("reset_sample_peak_max", {
      streamId: 71,
      requestId: 1,
    });
    expect(apply).not.toHaveBeenCalled();
    await reset;
    expect(apply).toHaveBeenCalledOnce();
  });

  it("does not apply a failed reset or a late marker from a closed stream", async () => {
    const apply = vi.fn();
    const channel = await startAudioCapture({ deviceId: "default", onFrame: vi.fn() });
    invoke.mockRejectedValueOnce(new Error("reset failed"));
    await expect(channel.resetMeter("truePeakMax", apply)).rejects.toThrow("reset failed");
    send({ seq: 1, liveBoundary: receipt() });

    const reset = channel.resetMeter("truePeakMax", apply);
    channel.closeMeterResets();
    await expect(reset).rejects.toThrow("stopped");
    send({ seq: 2, liveBoundary: { ...receipt(), requestId: 2 } });
    expect(apply).not.toHaveBeenCalled();
  });

  it("reads UI frame diagnostics without changing runtime state", async () => {
    await getUiFrameDiagnostics();
    expect(invoke).toHaveBeenCalledWith("get_ui_frame_diagnostics");
  });

  it("maps channel roles and dialogue settings to native commands", async () => {
    await setChannelRoles(["L", "R"]);
    await setDialogueGating(1);
    await setDialogueVadEngine("firered");

    expect(invoke).toHaveBeenNthCalledWith(1, "set_channel_roles", {
      roles: ["L", "R"],
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "set_dialogue_gating", { enabled: true });
    expect(invoke).toHaveBeenNthCalledWith(3, "set_dialogue_vad_engine", {
      engine: "firered",
    });

    await setChannelRoles(null);
    expect(invoke).toHaveBeenNthCalledWith(4, "set_channel_roles", { roles: null });
  });

  it("maps file probing and stopping to native commands", async () => {
    invoke.mockResolvedValueOnce(3);
    await startFileProbe("C:\\audio.wav").result;
    await stopFileAnalysis("file-1:2");

    expect(invoke).toHaveBeenNthCalledWith(1, "file_analysis_reserve_probe");
    expect(invoke).toHaveBeenNthCalledWith(2, "file_analysis_probe", {
      path: "C:\\audio.wav",
      probeId: 3,
    });
    expect(invoke).toHaveBeenNthCalledWith(3, "file_analysis_stop", { runId: "file-1:2" });
  });

  it("bridges file-analysis Channel messages to frame payloads", async () => {
    const onFrame = vi.fn();
    invoke.mockResolvedValue(undefined);

    const channel = await startFileAnalysis({
      runId: "file-1:2",
      path: "C:\\audio.wav",
      probe: { durationMs: 1000 },
      settings: { dialogue: { enabled: false } },
      onFrame,
    });

    expect(invoke).toHaveBeenCalledWith("file_analysis_start", {
      runId: "file-1:2",
      path: "C:\\audio.wav",
      probe: { durationMs: 1000 },
      settings: { dialogue: { enabled: false } },
      onFrame: channel,
    });

    channel.onmessage({ message: { seq: 7 } });
    channel.onmessage({ seq: 8 });
    channel.onmessage("ignored");

    expect(onFrame).toHaveBeenNthCalledWith(1, { seq: 7 });
    expect(onFrame).toHaveBeenNthCalledWith(2, { seq: 8 });
    expect(onFrame).toHaveBeenCalledTimes(2);
  });

  it("decodes a binary channel message into the frame shape the UI already reads", async () => {
    // What Rust actually sends now: the JSON envelope with Spectrum's rows moved into sections
    // behind it. The bridge has to hand `onFrame` the same object shape either way.
    const envelope = new TextEncoder().encode(
      JSON.stringify({
        wireVersion: FRAME_WIRE_VERSION,
        seq: 11,
        spectrumResultsByKey: { k: { smoothDb: { $bin: 0, dtype: "f64", len: 2 } } },
      })
    );
    const sectionStart = Math.ceil((4 + envelope.length) / 8) * 8;
    const message = new ArrayBuffer(sectionStart + 16);
    new DataView(message).setUint32(0, envelope.length, true);
    new Uint8Array(message).set(envelope, 4);
    new Float64Array(message, sectionStart, 2).set([-0.25, -0.5]);

    const onFrame = vi.fn();
    invoke.mockResolvedValue(undefined);
    const channel = await startFileAnalysis({
      runId: "file-1:2",
      path: "C:\\audio.wav",
      onFrame,
      probe: undefined,
      settings: { dialogue: { enabled: false } },
    });

    channel.onmessage({ message });

    const frame = onFrame.mock.calls[0][0];
    expect(frame.seq).toBe(11);
    expect(Array.from(frame.spectrumResultsByKey.k.smoothDb)).toEqual([-0.25, -0.5]);
  });
});

describe("agent-control command seam", () => {
  it("maps lifecycle and response payloads without exposing invoke to callers", async () => {
    const response = { requestId: "req-1", result: { ok: true } };
    await agentControlFrontendReadyCommand();
    await agentControlRespondCommand(response);
    await agentControlFrontendNotReadyCommand();

    expect(invoke).toHaveBeenNthCalledWith(1, "agent_control_frontend_ready");
    expect(invoke).toHaveBeenNthCalledWith(2, "agent_control_respond", { response });
    expect(invoke).toHaveBeenNthCalledWith(3, "agent_control_frontend_not_ready");
  });

  it("queries native visual support and forwards settled geometry without a caller path", async () => {
    const request = {
      windowLabel: "main",
      rect: { x: 10, y: 20, width: 300, height: 200 },
      viewport: { width: 800, height: 600 },
      devicePixelRatio: 1.25,
    };
    await getVisualCaptureCapabilities();
    await captureVisualScreenshot(request);

    expect(invoke).toHaveBeenNthCalledWith(1, "visual_capture_capabilities");
    expect(invoke).toHaveBeenNthCalledWith(2, "visual_capture_screenshot", { request });
    expect(invoke.mock.calls[1][1]).not.toHaveProperty("out");
    expect(invoke.mock.calls[1][1]).not.toHaveProperty("path");
  });

  it("maps the native recording lifecycle and keeps geometry updates private", async () => {
    const request = {
      windowLabel: "main",
      rect: { x: 0, y: 0, width: 640, height: 480 },
      viewport: { width: 800, height: 600 },
      devicePixelRatio: 1.25,
      fps: 30,
      maxDurationSeconds: 60,
    };
    await startVisualRecording(request);
    await inspectVisualRecording("rec-1");
    await updateVisualRecordingGeometry({
      recordingId: "rec-1",
      rect: request.rect,
      viewport: request.viewport,
    });
    await updateVisualRecordingAudioState({ recordingId: "rec-1", state: "liveRestart" });
    await stopVisualRecording("rec-1");

    expect(invoke).toHaveBeenNthCalledWith(1, "visual_recording_start", { request });
    expect(invoke).toHaveBeenNthCalledWith(2, "visual_recording_inspect", {
      request: { recordingId: "rec-1" },
    });
    expect(invoke).toHaveBeenNthCalledWith(3, "visual_recording_update_geometry", {
      request: {
        recordingId: "rec-1",
        rect: request.rect,
        viewport: request.viewport,
      },
    });
    expect(invoke).toHaveBeenNthCalledWith(4, "visual_recording_update_audio_state", {
      request: { recordingId: "rec-1", state: "liveRestart" },
    });
    expect(invoke).toHaveBeenNthCalledWith(5, "visual_recording_stop", {
      request: { recordingId: "rec-1" },
    });
  });
});

describe("dock command seam", () => {
  it("reads the native-authoritative Dock state", async () => {
    await getDockState();
    expect(invoke).toHaveBeenCalledWith("get_dock_state");
  });
  it("passes logical height and persistence intent to Rust", async () => {
    await setDockHeight({ height: 108, persist: false });
    expect(invoke).toHaveBeenCalledWith("set_dock_height", {
      height: 108,
      persist: false,
      cancelled: false,
      origin: "ui",
    });
  });

  it("passes temporary Dock suspension without changing persisted state", async () => {
    await setDockSuspended(true);
    expect(invoke).toHaveBeenCalledWith("set_dock_suspended", {
      suspended: true,
      origin: "lifecycle",
    });
  });

  it("passes the logical editor trigger anchor to Rust", async () => {
    await setDockAccessories({
      edge: "bottom",
      headerVisible: true,
      editorVisible: true,
      editorWidth: 240,
      editorHeight: 320,
      editorAnchorX: 612.5,
      webviewScale: 1.25,
    });
    expect(invoke).toHaveBeenCalledWith("set_dock_accessories", {
      headerHeight: 34,
      edge: "bottom",
      headerVisible: true,
      editorVisible: true,
      editorWidth: 240,
      editorHeight: 320,
      editorAnchorX: 612.5,
      webviewScale: 1.25,
    });
  });

  it("reports devicePixelRatio so Rust never converts with a monitor scale factor", async () => {
    // WebView2 folds Windows text scaling into devicePixelRatio; a monitor's
    // scale factor misses it and undersizes the accessory windows.
    vi.stubGlobal("devicePixelRatio", 1.9125);
    await setDockAccessories({ edge: "top", headerVisible: true });
    expect(invoke).toHaveBeenCalledWith(
      "set_dock_accessories",
      expect.objectContaining({ webviewScale: 1.9125 })
    );
    vi.unstubAllGlobals();
  });
});

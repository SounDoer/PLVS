import { useCallback, useRef, useState, useEffect, useEffectEvent } from "react";
import { HIST_SAMPLE_SEC, VISUAL_HIST_SAMPLE_SEC } from "./useLoudnessHistory.js";
import { takeLiveReload } from "../ipc/liveReload.js";

/**
 * @param {string} lifecycle
 */
function transitionError(lifecycle) {
  const error = /** @type {Error & { code?: string }} */ (
    new Error(`LIVE transport is ${lifecycle}.`)
  );
  error.code = "transitionInProgress";
  return error;
}

/**
 * Owns requested capture state plus the acknowledged LIVE lifecycle. GUI callers may ignore the
 * returned promises; Agent Control awaits them so success means the engine accepted the transition.
 */
export function useCaptureTransport({ display, getLiveIntake }) {
  const [running, setRunning] = useState(false);
  const [lifecycle, setLifecycle] = useState("stopped");
  const [resolvedDeviceId, setResolvedDeviceId] = useState(null);
  const [startedAt, setStartedAt] = useState(null);
  const [lastError, setLastError] = useState(null);
  // Why Live last stopped on its own without failing: "systemSleep", or null. A Start clears it.
  const [stopReason, setStopReason] = useState(null);
  const [deviceTransition, setDeviceTransition] = useState(null);
  // Audio dropped before analysis in the current Live session. It taints the session's accumulated
  // readings, so it stays until a new session starts or Live is cleared, and survives STOP.
  const [audioDrop, setAudioDrop] = useState(null);
  const [interruption, setInterruption] = useState(null);
  const recordInterruption = (count, measurementId) => {
    if (Number.isSafeInteger(count) && count > 0) setInterruption({ count, measurementId });
  };
  const audioDropVersionRef = useRef(0);
  const dropStreamRef = useRef(null);
  const lifecycleRef = useRef("stopped");
  const deviceTransitionRef = useRef(null);
  const pendingStartRef = useRef(null);
  const pendingStopRef = useRef(null);
  const pendingDeviceRestartRef = useRef(null);
  // A sleep that arrived while a device restart was in flight; applied once the restart settles.
  const sleepDuringRestartRef = useRef(false);

  const publishLifecycle = (next) => {
    lifecycleRef.current = next;
    setLifecycle(next);
  };

  const startLiveForControl = () => {
    if (lifecycleRef.current === "running") return Promise.resolve();
    if (
      lifecycleRef.current === "starting" ||
      lifecycleRef.current === "stopping" ||
      deviceTransitionRef.current
    ) {
      return Promise.reject(transitionError(deviceTransitionRef.current ?? lifecycleRef.current));
    }
    display.clearNotice();
    getLiveIntake().beginCaptureSession();
    setLastError(null);
    setStopReason(null);
    publishLifecycle("starting");
    setRunning(true);
    display.clock.startTimer();
    display.setShowClock(true);
    return new Promise((resolve, reject) => {
      pendingStartRef.current = { resolve, reject };
    });
  };

  const rejoinRef = useRef(null);
  const [, refreshHistory] = useState(0);
  const restoreStoppedHistory = (history) => {
    if (history?.sampleRate && history.retentionSec > 0) {
      void getLiveIntake()
        .restoreStoppedHistory(
          history.generation,
          history.sampleRate,
          Math.round(history.retentionSec / HIST_SAMPLE_SEC),
          Math.round(history.retentionSec / VISUAL_HIST_SAMPLE_SEC)
        )
        .then((restored) => {
          if (restored && lifecycleRef.current === "stopped")
            refreshHistory((version) => version + 1);
        });
    }
  };
  const resumeReload = useEffectEvent((attachment) => {
    if (attachment?.error) {
      display.raiseNotice("error", "Live Session Unavailable", attachment.error, {
        requiresAttention: true,
      });
      return;
    }
    if (!attachment?.boundary || lifecycleRef.current !== "stopped" || deviceTransitionRef.current)
      return;
    const { boundary, continuable, history } = attachment;
    if (boundary.streamId == null) {
      recordAudioDrop(boundary.droppedChunks);
      recordInterruption(boundary.possibleInterruptions, boundary.measurementId);
      restoreStoppedHistory(history);
      if (!continuable) return;
    }
    rejoinRef.current = attachment;
    if (boundary.streamId) void startLiveForControl().catch(() => {});
  });
  useEffect(() => {
    // Consume after Strict Mode has discarded its probe mount.
    let active = true;
    queueMicrotask(() => {
      if (active) resumeReload(takeLiveReload());
    });
    return () => {
      active = false;
    };
  }, []);

  const stopLiveForControl = () => {
    if (lifecycleRef.current === "stopped") return Promise.resolve();
    if (
      lifecycleRef.current === "starting" ||
      lifecycleRef.current === "stopping" ||
      deviceTransitionRef.current
    ) {
      return Promise.reject(transitionError(deviceTransitionRef.current ?? lifecycleRef.current));
    }
    display.clearNotice();
    if (lifecycleRef.current === "error") {
      // The failure already halted capture and `running` is false, so the engine has nothing to
      // shut down and will never acknowledge a stop. Waiting for one hangs forever.
      display.clock.stopTimer();
      markStopped();
      return Promise.resolve();
    }
    publishLifecycle("stopping");
    setRunning(false);
    display.clock.stopTimer();
    return new Promise((resolve, reject) => {
      pendingStopRef.current = { resolve, reject };
    });
  };

  const stopLiveForCoordination = () =>
    lifecycleRef.current === "error" ? Promise.resolve() : stopLiveForControl();

  const beginDeviceRestartForControl = () => {
    if (lifecycleRef.current !== "running" || deviceTransitionRef.current) {
      throw transitionError(deviceTransitionRef.current ?? lifecycleRef.current);
    }
    deviceTransitionRef.current = "restarting";
    setDeviceTransition("restarting");
    return new Promise((resolve, reject) => {
      pendingDeviceRestartRef.current = { resolve, reject };
    });
  };

  const recordAudioDrop = (/** @type {number} */ chunks) => {
    if (!(chunks > 0)) return;
    const version = ++audioDropVersionRef.current;
    const since = Date.now();
    setAudioDrop((current) =>
      current
        ? { ...current, chunks: current.chunks + chunks, version }
        : { chunks, since, version }
    );
  };

  // Invalidate a displayed warning immediately, before React commits its next render.
  const isCurrentAudioDrop = useCallback((key) => String(audioDropVersionRef.current) === key, []);
  const resetDropCount = () => {
    ++audioDropVersionRef.current;
    setAudioDrop(null);
    setInterruption(null);
  };
  const clearAudioDrop = (fromStop = false) => {
    if (!running) rejoinRef.current = null;
    if (dropStreamRef.current) {
      dropStreamRef.current.pending = 0;
      dropStreamRef.current.interruption = null;
      if (fromStop) dropStreamRef.current.recovering = false;
    }
    // A Stop receipt can include losses from after a committed Clear.
    if (!fromStop && (lifecycleRef.current === "stopped" || lifecycleRef.current === "error")) {
      dropStreamRef.current = null;
    }
    resetDropCount();
  };

  // The stop command and the frame channel can settle in either order. Keep the
  // stopped stream eligible until Clear or the next stream takes ownership.
  const beginAudioDropStream = (continueSession = false, recovering = false) => {
    const stream = {
      preserveCount: continueSession || recovering,
      preserveInterruption: continueSession && !recovering,
      recovering,
      pending: 0,
      interruption: null,
      since: 0,
    };
    dropStreamRef.current = stream;
    const report = (chunks) => {
      if (dropStreamRef.current !== stream || !(chunks > 0)) return;
      // Until the first usable recovery frame, the previous readings are still visible.
      if (stream.recovering) {
        if (!stream.pending) stream.since = Date.now();
        stream.pending += chunks;
      }
      if (!stream.preserveCount) {
        stream.preserveCount = true;
        setAudioDrop(null);
      }
      recordAudioDrop(chunks);
    };
    // Native totals include observations sent to a previous document and
    // reports coalesced while the reader had no remaining loss credit.
    report.total = (chunks) => {
      if (dropStreamRef.current !== stream || !(chunks > 0)) return;
      if (stream.recovering) {
        // Show new losses immediately, even if this retry never produces PCM.
        report(chunks - stream.pending);
        return;
      }
      const version = ++audioDropVersionRef.current;
      const since = Date.now();
      const preserve = stream.preserveCount;
      stream.preserveCount = true;
      setAudioDrop((previous) => ({
        chunks: Math.max(chunks, preserve ? (previous?.chunks ?? 0) : 0),
        since: preserve ? (previous?.since ?? since) : since,
        version,
      }));
    };
    report.interruptions = (count, measurementId) => {
      if (dropStreamRef.current !== stream || !Number.isSafeInteger(count) || count <= 0) return;
      stream.interruption = { count, measurementId };
      recordInterruption(count, measurementId);
    };
    report.restart = () => {
      if (dropStreamRef.current === stream) {
        stream.interruption = null;
        resetDropCount();
      }
    };
    return report;
  };

  /** @param {{ resolvedDeviceId?: string }} [options] */
  const markStarted = ({ resolvedDeviceId: nextDeviceId = null } = {}) => {
    setResolvedDeviceId(nextDeviceId);
    setStartedAt(Date.now());
    setLastError(null);
    // Recovery can lose every callback before it produces the first usable frame.
    const stream = dropStreamRef.current;
    const replaceInterruption = !stream?.preserveInterruption;
    if (stream?.recovering) {
      stream.recovering = false;
      if (stream.pending) {
        setAudioDrop({
          chunks: stream.pending,
          since: stream.since,
          version: audioDropVersionRef.current,
        });
      } else resetDropCount();
    } else if (!stream?.preserveCount) resetDropCount();
    if (replaceInterruption) setInterruption(stream?.interruption ?? null);
    publishLifecycle("running");
    deviceTransitionRef.current = null;
    setDeviceTransition(null);
    const pending = pendingStartRef.current;
    pendingStartRef.current = null;
    pending?.resolve();
    const pendingRestart = pendingDeviceRestartRef.current;
    pendingDeviceRestartRef.current = null;
    pendingRestart?.resolve();
    if (sleepDuringRestartRef.current) {
      sleepDuringRestartRef.current = false;
      stopLiveForSystemSleep();
    }
  };

  const markSourceWaiting = () => {
    setResolvedDeviceId(null);
    // Waiting is an accepted Live state, including before this App has ever supplied PCM.
    // Settle control operations so Stop or another source selection remains available.
    if (lifecycleRef.current !== "starting" && lifecycleRef.current !== "running") return;
    publishLifecycle("running");
    deviceTransitionRef.current = null;
    setDeviceTransition(null);
    const pending = pendingStartRef.current;
    pendingStartRef.current = null;
    pending?.resolve();
    const pendingRestart = pendingDeviceRestartRef.current;
    pendingDeviceRestartRef.current = null;
    pendingRestart?.resolve();
    if (sleepDuringRestartRef.current) {
      sleepDuringRestartRef.current = false;
      stopLiveForSystemSleep();
    }
  };

  const markStartFailed = (error) => {
    sleepDuringRestartRef.current = false;
    setRunning(false);
    setResolvedDeviceId(null);
    setStartedAt(null);
    setLastError({ message: error?.message || String(error) });
    publishLifecycle("error");
    deviceTransitionRef.current = null;
    setDeviceTransition(null);
    const pending = pendingStartRef.current;
    pendingStartRef.current = null;
    pending?.reject(error);
    const pendingRestart = pendingDeviceRestartRef.current;
    pendingDeviceRestartRef.current = null;
    pendingRestart?.reject(error);
  };

  const markStopped = () => {
    sleepDuringRestartRef.current = false;
    setRunning(false);
    setResolvedDeviceId(null);
    publishLifecycle("stopped");
    deviceTransitionRef.current = null;
    setDeviceTransition(null);
    const pending = pendingStopRef.current;
    pendingStopRef.current = null;
    pending?.resolve();
    const pendingRestart = pendingDeviceRestartRef.current;
    pendingDeviceRestartRef.current = null;
    pendingRestart?.reject(new Error("LIVE capture stopped during device restart."));
  };

  const markStopFailed = (error) => {
    setLastError({ message: error?.message || String(error) });
    publishLifecycle("error");
    deviceTransitionRef.current = null;
    setDeviceTransition(null);
    const pending = pendingStopRef.current;
    pendingStopRef.current = null;
    pending?.reject(error);
    const pendingRestart = pendingDeviceRestartRef.current;
    pendingDeviceRestartRef.current = null;
    pendingRestart?.reject(error);
  };

  const halt = (error) => {
    if (error) markStartFailed(error);
    else markStopped();
  };

  const startLive = () => {
    void startLiveForControl().catch(() => {});
  };

  const stopLive = () => {
    if (lifecycleRef.current === "starting") {
      const pending = pendingStartRef.current;
      pendingStartRef.current = null;
      pending?.reject(transitionError("starting"));
      display.clearNotice();
      publishLifecycle("stopping");
      setRunning(false);
      display.clock.stopTimer();
      return;
    }
    void stopLiveForControl().catch(() => {});
  };

  /**
   * The system is going to sleep or has slept: Live stops as if the user had selected Stop, so the
   * next Start continues the measurement. Returns whether it stopped anything.
   */
  function stopLiveForSystemSleep() {
    const state = lifecycleRef.current;
    if (state !== "running" && state !== "starting") return false;
    if (deviceTransitionRef.current) {
      sleepDuringRestartRef.current = true;
      return true;
    }
    stopLive();
    setStopReason("systemSleep");
    display.raiseNotice(
      "info",
      "Stopped for System Sleep",
      "Live stopped when the computer went to sleep. Select Start to continue the measurement.",
      // Raised as the computer goes to sleep, so it must still be there when the user returns.
      { persistent: true }
    );
    return true;
  }

  return {
    rejoinRef,
    restoreStoppedHistory,
    running,
    lifecycle,
    getResetLifecycle: () => deviceTransitionRef.current ?? lifecycleRef.current,
    deviceTransition,
    resolvedDeviceId,
    startedAt,
    lastError,
    audioDrop,
    interruption,
    isCurrentAudioDrop,
    recordAudioDrop,
    beginAudioDropStream,
    clearAudioDrop,
    halt,
    startLive,
    stopLive,
    stopLiveForSystemSleep,
    stopReason,
    startLiveForControl,
    stopLiveForControl,
    stopLiveForCoordination,
    beginDeviceRestartForControl,
    markStarted,
    markSourceWaiting,
    markStartFailed,
    markStopped,
    markStopFailed,
  };
}

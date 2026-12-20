import { useCallback, useEffect, useRef } from "react";
import { startFileProbe, startFileAnalysis, stopFileAnalysis } from "../ipc/commands.js";
import { errorMessage } from "../lib/errorDetails.js";
import {
  onFileAnalysisCompleted,
  onFileAnalysisError,
  onFileAnalysisProgress,
} from "../ipc/events.js";
import { isTauri } from "../ipc/env.js";
import { buildTauriFrameApply } from "../lib/tauriFrameApply.js";
import { INITIAL_METER_AUDIO } from "./useMeterDisplay.js";
import { resolveFileAnalysisSettings } from "../runtime/appRuntimeDerivations.js";

// File display history is independent of the Live History Length preference. The native worker
// adapts checkpoint cadence to keep the whole known duration inside these fixed four-hour-at-base-
// cadence budgets; longer files retain complete coverage at a coarser display resolution.
export const FILE_LOUDNESS_HISTORY_MAX_SAMPLES = 4 * 60 * 60 * 10;
export const FILE_VISUAL_HISTORY_MAX_SAMPLES = 4 * 60 * 60 * 25;
const FILE_DISPLAY_INTERVAL_MS = 1000 / 30;

/** @param {number | null | undefined} durationMs */
export function fileHistoryCapacities(durationMs) {
  // A missing container duration must not turn into silent front truncation. In that uncommon
  // case the native worker keeps base-cadence checkpoints and the chunked frontend stores grow
  // with the decoded programme; an actual resource failure remains explicit.
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return {
      loudness: Number.MAX_SAFE_INTEGER,
      visual: Number.MAX_SAFE_INTEGER,
    };
  }
  return {
    loudness: FILE_LOUDNESS_HISTORY_MAX_SAMPLES,
    visual: FILE_VISUAL_HISTORY_MAX_SAMPLES,
  };
}

export function useFileAnalysisEngine({
  enabled,
  filePath,
  runId,
  settings,
  requestInputs = null,
  probe = null,
  audioRef,
  defaultSampleRateRef,
  intake,
  sessionId,
  updateFileSession,
  setAnalyzingFileId,
  display,
  shouldDriveDisplay,
  fileAnalysisAcceptanceRef,
}) {
  const { frameRef, selectedOffsetRef, latestAudioRef, setAudio, raiseNotice } = display;
  const activeRunRef = useRef(null);

  const stop = useCallback(
    async (expectedSessionId) => {
      const run = activeRunRef.current;
      if (!run || (expectedSessionId && run.sessionId !== expectedSessionId)) return;
      const canStop = () => activeRunRef.current === run && !run.cancelled && !run.terminal;
      if (!canStop()) return false;
      const markCancelled = () => {
        run.cancelled = true;
        run.cancelDisplay();
        const acceptance = fileAnalysisAcceptanceRef?.current.get(run.sessionId);
        fileAnalysisAcceptanceRef?.current.delete(run.sessionId);
        acceptance?.reject(new Error("File analysis was cancelled before acceptance"));
        return true;
      };
      if (run.probeRequest) {
        run.probeCancellation ??= run.probeRequest
          .cancel()
          .then(markCancelled)
          .finally(() => {
            run.probeCancellation = null;
          });
        return run.probeCancellation;
      }
      if (run.startPromise) {
        try {
          await run.startPromise;
        } catch {
          return false;
        }
        if (!canStop()) return false;
        await stopFileAnalysis(run.token);
        if (!canStop()) return false;
      }
      return markCancelled();
    },
    [fileAnalysisAcceptanceRef]
  );

  useEffect(() => {
    if (!enabled || !sessionId || !filePath || runId <= 0) return;
    if (!isTauri()) {
      raiseNotice("error", "Error: File analysis runs in the desktop app");
      updateFileSession(sessionId, (current) => ({ ...current, state: "empty" }));
      const acceptance = fileAnalysisAcceptanceRef?.current.get(sessionId);
      fileAnalysisAcceptanceRef?.current.delete(sessionId);
      if (acceptance) {
        const error = /** @type {Error & { sessionId?: any, stage?: string }} */ (
          new Error("File analysis runs in the desktop app")
        );
        error.sessionId = sessionId;
        error.stage = "availability";
        acceptance.reject(error);
      }
      return;
    }

    let mounted = true;
    const token = `${sessionId}:${runId}`;
    let pendingDisplayAudio = null;
    let displayTimer = null;
    let nextDisplayAt = -Infinity;
    const cancelDisplay = () => {
      if (displayTimer !== null) clearTimeout(displayTimer);
      displayTimer = null;
      pendingDisplayAudio = null;
    };
    const task = {
      token,
      cancelDisplay,
      cancelled: false,
      terminal: false,
      startPromise: null,
      probeRequest: null,
      probeCancellation: null,
      sessionId,
    };
    activeRunRef.current = task;
    const active = () => mounted && !task.cancelled && activeRunRef.current === task;
    const unsubs = [];
    const attemptAudioRef = { current: { ...INITIAL_METER_AUDIO } };
    let completed = null;
    let receivedSequence = 0;
    const canPublishDisplay = () => shouldDriveDisplay() && selectedOffsetRef.current < 0;
    const publishDisplay = () => {
      const audio = pendingDisplayAudio;
      cancelDisplay();
      if (!audio || !active() || task.terminal || !canPublishDisplay()) return;
      nextDisplayAt = performance.now() + FILE_DISPLAY_INTERVAL_MS;
      setAudio(audio);
    };
    const queueDisplay = (audio) => {
      if (!shouldDriveDisplay()) {
        cancelDisplay();
        return;
      }
      latestAudioRef.current = audio;
      if (selectedOffsetRef.current >= 0) {
        cancelDisplay();
        return;
      }

      // The full frame has already reached the history intake. Only coalesce the screen update.
      pendingDisplayAudio = audio;
      if (displayTimer !== null) return;
      const delay = nextDisplayAt - performance.now();
      if (delay <= 0) publishDisplay();
      else displayTimer = setTimeout(publishDisplay, Math.ceil(delay));
    };
    const publishCompletion = () => {
      if (!active() || task.terminal || !completed) return;
      if (Number.isFinite(completed.finalSequence) && receivedSequence < completed.finalSequence)
        return;
      publishDisplay();
      task.terminal = true;
      const payload = completed;
      updateFileSession(sessionId, (current) => ({
        ...current,
        state: "complete",
        progress: 1,
        decodedFrames: payload.decodedFrames,
        summary: payload.summary,
        audio: attemptAudioRef.current,
        dialogueDetectionError: payload.summary?.dialogueDetectionError,
        analyzedAt: Date.now(),
      }));
      setAnalyzingFileId((current) => (current === sessionId ? null : current));
      const acceptance = fileAnalysisAcceptanceRef?.current.get(sessionId);
      fileAnalysisAcceptanceRef?.current.delete(sessionId);
      acceptance?.resolve(runId);
    };
    const accepts = (payload) =>
      active() && !task.terminal && payload?.runId === token && payload.path === filePath;
    const listen = async (registration) => {
      const unsubscribe = await registration;
      if (active()) unsubs.push(unsubscribe);
      else unsubscribe?.();
    };

    const run = async () => {
      let stage = "probe";
      try {
        intake.reset();
        frameRef.current = 0;
        setAnalyzingFileId(sessionId);
        task.probeRequest = probe ? null : startFileProbe(filePath);
        const metadata =
          probe ??
          (await task.probeRequest.result.finally(() => task.probeCancellation?.catch(() => {})));
        task.probeRequest = null;
        if (!active()) return;
        const runSettings = resolveFileAnalysisSettings(
          settings,
          requestInputs,
          metadata.selectedTrack,
          intake
        );
        defaultSampleRateRef.current = metadata.selectedTrack?.sampleRateHz || 48000;
        updateFileSession(sessionId, (current) => ({
          ...current,
          state: "analyzing",
          path: filePath,
          fileName: metadata.fileName,
          metadata: current.successfulResult ? current.metadata : metadata,
          analysisSettings: current.successfulResult ? current.analysisSettings : runSettings,
          attempt: current.attempt
            ? { ...current.attempt, metadata, analysisSettings: runSettings }
            : current.attempt,
          progress: 0,
          error: undefined,
          dialogueDetectionError: undefined,
          summary: current.successfulResult?.summary,
        }));

        await listen(
          onFileAnalysisProgress((payload) => {
            if (!accepts(payload)) return;
            updateFileSession(sessionId, (current) => ({
              ...current,
              state: "analyzing",
              progress: Number.isFinite(payload.progress) ? payload.progress : current.progress,
            }));
          })
        );
        await listen(
          onFileAnalysisCompleted((payload) => {
            if (!accepts(payload)) return;
            completed = payload;
            publishCompletion();
          })
        );
        await listen(
          onFileAnalysisError((payload) => {
            if (!accepts(payload)) return;
            task.terminal = true;
            cancelDisplay();
            const acceptance = fileAnalysisAcceptanceRef?.current.get(sessionId);
            fileAnalysisAcceptanceRef?.current.delete(sessionId);
            acceptance?.reject(new Error(payload.message));
            updateFileSession(sessionId, (current) => ({
              ...current,
              state: "error",
              error: payload.message,
              analyzedAt: Date.now(),
            }));
            setAnalyzingFileId((current) => (current === sessionId ? null : current));
            raiseNotice("error", `Error: ${payload.message}`, undefined, {
              requiresAttention: true,
              helpTopic: "file-open-analysis",
            });
          })
        );
        if (!active()) return;

        const historyCapacities = fileHistoryCapacities(metadata.durationMs);
        const { applyFrame } = buildTauriFrameApply({
          histMaxSamples: historyCapacities.loudness,
          visualMaxSamples: historyCapacities.visual,
          intake,
          frameRef,
          defaultSampleRateRef,
          setAudio: queueDisplay,
          latestAudioRef: attemptAudioRef,
          ackFrames: () => {},
          shouldDriveDisplay: () => true,
          onDialogueDetectionError: (code, message) => {
            updateFileSession(sessionId, (current) => ({
              ...current,
              dialogueDetectionError: code,
            }));
            raiseNotice("error", `Error: ${message}`, code, {
              requiresAttention: true,
              helpTopic: "dialogue-detection",
            });
          },
        });
        stage = "start";
        task.startPromise = startFileAnalysis({
          path: filePath,
          probe: metadata,
          runId: token,
          settings: runSettings,
          onFrame: (frame) => {
            if (!active() || task.terminal) return;
            applyFrame(frame);
            if (Number.isFinite(frame.seq))
              receivedSequence = Math.max(receivedSequence, frame.seq);
            publishCompletion();
          },
        });
        const channel = await task.startPromise;
        if (!active()) return;
        audioRef.current = { mode: "file", channel, unsubs };
        const acceptance = fileAnalysisAcceptanceRef?.current.get(sessionId);
        fileAnalysisAcceptanceRef?.current.delete(sessionId);
        acceptance?.resolve(runId);
      } catch (err) {
        if (!active() || task.terminal) return;
        task.terminal = true;
        cancelDisplay();
        const message = errorMessage(err, "File analysis unavailable");
        updateFileSession(sessionId, (current) => ({
          ...current,
          state: "error",
          path: filePath,
          error: message,
          analyzedAt: Date.now(),
        }));
        setAnalyzingFileId((current) => (current === sessionId ? null : current));
        raiseNotice("error", `Error: ${message}`, undefined, {
          requiresAttention: true,
          helpTopic: "file-open-analysis",
        });
        const acceptance = fileAnalysisAcceptanceRef?.current.get(sessionId);
        fileAnalysisAcceptanceRef?.current.delete(sessionId);
        if (acceptance) {
          const failure = /** @type {Error & { sessionId?: any, stage?: any }} */ (
            err instanceof Error ? err : new Error(message)
          );
          failure.sessionId = sessionId;
          failure.stage = stage;
          acceptance.reject(failure);
        }
      }
    };

    run();
    return () => {
      mounted = false;
      task.cancelled = true;
      cancelDisplay();
      void task.probeRequest?.cancel().catch(() => {});
      if (activeRunRef.current === task) activeRunRef.current = null;
      for (const unsub of unsubs) {
        try {
          unsub?.();
        } catch (_) {}
      }
    };
    // Trigger ONLY on `runId`, which is bumped on an explicit analyze/reanalyze/drop. Keying off
    // `enabled`/`filePath` too would re-run analysis merely because the File source became enabled
    // again after a Live<->File switch. `beginFileAnalysis` sets `filePath` and bumps `runId`
    // together, so the latest path is read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  return { stop };
}

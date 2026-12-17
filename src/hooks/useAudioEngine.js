import { useLayoutEffect, useEffect, useRef, useState } from "react";
import {
  listAudioDevices,
  previewAudioDevice,
  startAudioCapture,
  stopAudioCapture,
  setChannelRoles,
  setDialogueGating,
  setDialogueVadEngine,
} from "../ipc/commands.js";
import { readHistoryGap } from "../ipc/historyGap.js";
import { HIST_SAMPLE_SEC } from "./useLoudnessHistory.js";
import { isMacOS, isLinux } from "../lib/platform.js";
import { isTauri } from "../ipc/env.js";
import { getRemoteDisplayConnection } from "../ipc/remoteDisplayConnection.js";
import { onEngineStateChanged, onMixCaptureStatus } from "../ipc/events.js";
import { buildTauriFrameApply, CLEARED_AUDIO_STATE } from "../lib/tauriFrameApply.js";
import { resolveDevice } from "../lib/audioEngineCommands.js";
import { DEFAULT_DIALOGUE_VAD_ENGINE } from "../settings/defaults.js";

// A cancelled reload is a pause of the original measurement. Preserve the
// original identity for the next Start, but never try to swap a retired channel.
function pausedAttachment(attachment) {
  return { ...attachment, boundary: { ...attachment.boundary, streamId: null }, continuable: true };
}

const CAPTURE_RECOVERY_STABILITY_MS = 2_000;
const CAPTURE_INVALIDATION_RETRY_LIMIT = 3;
const CAPTURE_INVALIDATION_RETRY_STEP_MS = 300;

/**
 * @param {{
 *   captureDeviceId?: string,
 *   captureFormatSignature?: string,
 *   mixApplicationIds?: string[],
 *   mixOutputId?: string,
 *   mixCaptureInputs?: { id: string, channels: number[] }[],
 *   mixRouting?: { roles: string[], routes: Record<string, any>, outputRoles?: string[], applicationChannels?: number, applicationRoles?: Record<string, string[]> },
 *   mixInput?: { id: string, channels: number[] },
 *   captureDeviceUnavailable?: boolean,
 *   captureApplicationUnavailable?: boolean,
 *   histMaxSamples: number,
 *   visualMaxSamples: number,
 *   audioRef: { current: any },
 *   intake: import("../lib/FrameIntake.js").FrameIntake,
 *   channelRolesRef: { current: any },
 *   dialogueGatingRef: { current: any },
 *   dialogueVadEngineRef: { current: any },
 *   transport: {rejoinRef?: {current: any},restoreStoppedHistory?: (history:any)=>void,clearReplacedMeasurement?:()=>void} & Pick<
 *     ReturnType<typeof import("./useCaptureTransport.js").useCaptureTransport>,
 *     "running" | "lifecycle" | "halt" | "markStarted" | "markStopped" | "markStopFailed" | "markSourceWaiting" | "beginAudioDropStream"
 *   >,
 *   display: any,
 *   defaultSampleRateRef: { current: any },
 *   measurementOwner?: any,
 *   continuationRef?: { current: { deviceId: string, format: string, continuable: boolean } | null },
 * }} options
 */
export function useAudioEngine({
  captureDeviceId = "default",
  mixApplicationIds,
  mixInput,
  mixOutputId,
  mixCaptureInputs,
  mixRouting,
  /** When channels/default rate change for the active device, bumps to restart WASAPI/session (e.g. Windows speaker layout). */
  captureFormatSignature = "",
  captureDeviceUnavailable = false,
  captureApplicationUnavailable = false,
  histMaxSamples,
  visualMaxSamples,
  audioRef,
  intake,
  channelRolesRef,
  dialogueGatingRef,
  dialogueVadEngineRef,
  transport,
  display,
  defaultSampleRateRef: externalDefaultSampleRateRef,
  measurementOwner = null,
  continuationRef = null,
}) {
  const {
    running,
    lifecycle,
    halt,
    markStarted,
    markStopped,
    markStopFailed,
    markSourceWaiting,
    beginAudioDropStream,
  } = transport;
  const pauseRef = useRef(/** @type {Promise<void> | null} */ (null));
  const stopInFlightRef = useRef(
    /** @type {Promise<{continuable?: boolean, history?: {generation:number}} | undefined>} */ (
      Promise.resolve(undefined)
    )
  );
  const {
    frameRef,
    selectedOffsetRef,
    latestAudioRef,
    setAudio,
    setSelectedOffset,
    raiseNotice,
    beginMixCapture,
    updateMixCapture,
    setShowClock,
    clock: { resetTimer, stopTimer },
  } = display;
  const internalDefaultSampleRateRef = useRef(48000);
  const defaultSampleRateRef = externalDefaultSampleRateRef ?? internalDefaultSampleRateRef;
  const histMaxSamplesRef = useRef(histMaxSamples);
  const visualMaxSamplesRef = useRef(visualMaxSamples);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const recoveryAttemptsRef = useRef(0);
  const recoveryPendingRef = useRef(false);
  const recoveryRearmAtRef = useRef(0);
  /** @type {{ current: { deviceId: string, endpointKey: string | null, input: boolean } | null }} */
  const activeDeviceRef = useRef(null);
  /** @type {{ current: { deviceId: string, endpointKey: string | null, input: boolean, retryAt: number, started: boolean, reason: string } | null }} */
  const deviceRecoveryRef = useRef(null);
  /** @type {{ current: { id: string, waiting: boolean } | null }} */
  const applicationRef = useRef(null);
  const applicationWaitRef = useRef(false);

  useEffect(() => {
    intake.resizeLiveHistory?.(histMaxSamples, visualMaxSamples);
    histMaxSamplesRef.current = histMaxSamples;
    visualMaxSamplesRef.current = visualMaxSamples;
  }, [intake, histMaxSamples, visualMaxSamples]);

  // A normal transport/device/configuration transition starts a new recovery budget. An automatic
  // recovery changes only `recoveryRevision`. The budget resets after the replacement has delivered
  // healthy frames for a short stability window.
  useEffect(() => {
    if (!running || applicationRef.current?.id !== captureDeviceId) applicationRef.current = null;
    if (activeDeviceRef.current?.deviceId !== captureDeviceId || !running)
      activeDeviceRef.current = null;
    if (running && deviceRecoveryRef.current?.deviceId === captureDeviceId) return;
    recoveryAttemptsRef.current = 0;
    recoveryPendingRef.current = false;
    recoveryRearmAtRef.current = 0;
    deviceRecoveryRef.current = null;
  }, [running, captureDeviceId, captureFormatSignature]);

  const clearLocalMeterStateForRestart = () => {
    applicationWaitRef.current = false;
    intake.reset();
    frameRef.current = 0;
    selectedOffsetRef.current = -1;
    setSelectedOffset(-1);
    setAudio({ ...CLEARED_AUDIO_STATE });
    resetTimer?.({ restart: true });
    setShowClock?.(true);
  };

  const lifecycleRef = useRef(lifecycle);
  useLayoutEffect(() => {
    lifecycleRef.current = lifecycle;
  }, [lifecycle]);

  // Only capture, source, format, and recovery changes should restart the native stream.
  // History capacities and capture settings are read from refs without restarting this effect.
  // `defaultSampleRateRef` may be a ref lifted from the parent (shared with the file-analysis
  // engine); writing its `.current` inside the effect is the intended ref-box mutation, so the
  // immutability rule is disabled here alongside exhaustive-deps.
  /* eslint-disable react-hooks/exhaustive-deps, react-hooks/immutability */
  const syncCapture = () => {
    const restoreAtStop = (boundary, fallback) => {
      const history = boundary?.history;
      transport.restoreStoppedHistory?.(
        history
          ? { ...history, retentionSec: histMaxSamplesRef.current * HIST_SAMPLE_SEC }
          : fallback
      );
    };
    const trackStop = (stopped) => {
      stopInFlightRef.current = stopped;
      const release = () => {
        if (stopInFlightRef.current === stopped)
          stopInFlightRef.current = Promise.resolve(undefined);
      };
      void stopped.then(release, release);
    };
    if (!running) {
      // Stop may cancel a rejoin while discovery is still pending.
      const unclaimed = transport.rejoinRef?.current?.boundary?.streamId;
      if (unclaimed != null) {
        // File switching uses halt(), which publishes stopped directly.
        const inspected = transport.rejoinRef.current;
        const paused = lifecycle === "error" ? null : pausedAttachment(inspected);
        const reporter = beginAudioDropStream?.(true);
        transport.rejoinRef.current = paused;
        trackStop(
          stopAudioCapture(unclaimed, Boolean(paused))
            .then((finalBoundary) => {
              const boundary = finalBoundary ?? inspected.boundary;
              reporter?.total?.(boundary.droppedChunks);
              restoreAtStop(finalBoundary, inspected.history);
              if (finalBoundary?.continuable === false && transport.rejoinRef.current === paused)
                transport.rejoinRef.current = null;
            })
            .catch((error) => {
              if (transport.rejoinRef.current === paused) transport.rejoinRef.current = null;
              throw error;
            })
        );
      }
      const stopResult = stopInFlightRef.current;
      // File navigation publishes stopped immediately. Keep the actual Stop
      // decision alive even if its React effect is superseded by another Start.
      const ended = audioRef.current?.mode === "tauri" ? audioRef.current : null;
      const generation = intake.historyGeneration;
      let mounted = true;
      const pause = stopResult.then((stoppedAt) => {
        // File may already own the display. Native Stop can also confirm a
        // measurement before startup has installed the Live display reference.
        if (ended && audioRef.current === ended) audioRef.current = null;
        if (ended || (unclaimed == null && stoppedAt?.continuable === true)) {
          if (
            continuationRef &&
            (generation === intake.historyGeneration ||
              stoppedAt?.history?.generation === intake.historyGeneration)
          ) {
            continuationRef.current = {
              deviceId: captureDeviceId,
              format: captureFormatSignature,
              continuable:
                lifecycle !== "error" && (stoppedAt?.continuable ?? ended?.continuable !== false),
            };
          }
        }
        if (mounted && lifecycle !== "error" && lifecycle !== "stopped") markStopped?.();
      });
      pauseRef.current = pause;
      const release = () => {
        if (pauseRef.current === pause) pauseRef.current = null;
      };
      void pause.then(release, (error) => {
        release();
        if (mounted) markStopFailed?.(error);
      });
      return () => {
        mounted = false;
      };
    }
    const attachment = transport.rejoinRef?.current;
    const rejoinId = attachment?.boundary?.streamId;
    const [previousDeviceId, previousFormat] = attachment?.continuationKey ?? [];
    const releaseRejoin = () => {
      if (rejoinId == null || transport.rejoinRef.current !== attachment) return;
      transport.rejoinRef.current = null;
      trackStop(stopAudioCapture(rejoinId, false));
    };
    if (
      rejoinId != null &&
      (previousDeviceId !== captureDeviceId ||
        previousFormat !== captureFormatSignature ||
        captureDeviceUnavailable ||
        captureApplicationUnavailable)
    ) {
      // A reloaded document may still be enumerating devices. Never publish
      // the active native stream under a different device or format.
      const rejectRejoin = () => {
        releaseRejoin();
        const message = "The active audio source changed during reload. Select Start to retry.";
        halt(new Error(message));
        stopTimer?.();
        raiseNotice("error", "Live Session Unavailable", message, { requiresAttention: true });
      };
      const timer = window.setTimeout(
        rejectRejoin,
        previousDeviceId === captureDeviceId ? 2500 : 0
      );
      return () => window.clearTimeout(timer);
    }
    const waitForApplication = () => {
      if (continuationRef) continuationRef.current = null;
      applicationWaitRef.current = true;
      applicationRef.current = { id: captureDeviceId, waiting: true };
      if (audioRef.current?.mode === "tauri") audioRef.current.continuable = false;
      stopTimer?.();
      markSourceWaiting?.();
      raiseNotice(
        "info",
        "Selected Application Unavailable",
        "Live is waiting for the selected application to return."
      );
    };
    const application = applicationRef.current;
    const linuxApplication = isTauri() && isLinux() && /^app-[0-9a-f]{32}$/.test(captureDeviceId);
    if (captureApplicationUnavailable && (application || linuxApplication)) {
      waitForApplication();
      return;
    }
    const rebindingApplication = application?.waiting === true;
    if (rebindingApplication) recoveryPendingRef.current = true;
    const continuation =
      continuationRef?.current ??
      (attachment?.continuable
        ? {
            deviceId: previousDeviceId,
            format: previousFormat,
            continuable: true,
          }
        : null);
    const retrying = recoveryPendingRef.current;
    const continueSession =
      !retrying &&
      continuation?.continuable === true &&
      continuation.deviceId === captureDeviceId &&
      continuation.format === captureFormatSignature;
    // Keep compatible continuation metadata until the replacement actually
    // commits. A cancelled discovery or start must leave the next Start usable.
    if (!continueSession && continuationRef) continuationRef.current = null;
    // The first delivered frame owns the clock, even when Stop beat the
    // previous channel's first message and only ordinary carry survived.
    let restoreClock = rejoinId != null || continueSession;
    const clearAfterSourceCheck =
      !retrying &&
      !captureDeviceUnavailable &&
      (applicationWaitRef.current ||
        (isTauri() && audioRef.current?.mode === "tauri") ||
        // Stopped review can survive reload without any native carry.
        // Retire that archive, including a pending read, on a fresh Start.
        (rejoinId == null &&
          !continueSession &&
          (continuation || intake.historyGeneration != null)));
    const deferSourceReset = linuxApplication && clearAfterSourceCheck;
    let pendingSourceReset = deferSourceReset || (linuxApplication && rebindingApplication);
    let pendingApplicationMeasurement = linuxApplication;
    let mounted = true;
    let disconnected = false;
    let recoveryScheduled = false;
    let waitingOnApplicationMember = false;
    let recoveryTimer;
    let streamId;
    let opening = false;
    let nativeStart = null;
    const paused =
      rejoinId != null ? pausedAttachment(attachment) : continueSession ? attachment : null;
    const forgetPause = () => {
      if (continuationRef && continuationRef.current === continuation)
        continuationRef.current = null;
      if (paused && transport.rejoinRef.current === paused) transport.rejoinRef.current = null;
    };
    let meter = null;
    let reportDrop;
    const unsubs = [];
    const liveAudio = {
      mode: "tauri",
      unsubs,
      meter: null,
      // A rejoin may not have delivered any PCM to this document. Native
      // Stop checks the complete worker lifetime, including discovery.
      continuable:
        (!linuxApplication || continueSession || rejoinId != null) &&
        !retrying &&
        !deferSourceReset,
    };
    const releaseListeners = () => {
      for (const unlisten of unsubs.splice(0)) {
        try {
          unlisten();
        } catch (_) {}
      }
    };
    const stopForDisconnectedSource = () => {
      forgetPause();
      releaseRejoin();
      disconnected = true;
      halt(new Error("Source Disconnected"));
      if (!recoveryPendingRef.current) stopTimer?.();
      setSelectedOffset(-1);
      raiseNotice(
        "warning",
        mixRouting === null ? "Mix Routing Needs Attention" : "Source Disconnected",
        mixRouting === null
          ? "Open the Mix editor and choose valid channel routes, then select Start."
          : "Reconnect the device or choose another in Sources, then select Start.",
        { requiresAttention: true, helpTopic: "audio-capture" }
      );
    };
    const stopForCaptureFailure = (message, reason) => {
      forgetPause();
      releaseRejoin();
      disconnected = true;
      halt(new Error(message));
      if (!recoveryPendingRef.current) stopTimer?.();
      setSelectedOffset(-1);
      const details = {
        permissionDenied:
          "Allow PLVS to access this source in your system settings, then select Start.",
        unsupportedFormat:
          "Check the device's sample rate and channel configuration or select another Source.",
        audioServiceInterrupted: "Check that system audio is available again, then select Start.",
      }[reason];
      raiseNotice("error", `Error: ${message}`, details, {
        requiresAttention: true,
        helpTopic:
          reason === "systemSpeakerLayout"
            ? "system-output-speaker-layout"
            : reason === "outputInUse"
              ? "output-in-use"
              : "audio-capture",
      });
    };
    const recoveringDevice = () => deviceRecoveryRef.current?.deviceId === captureDeviceId;
    const recoveringStalledInput = () =>
      recoveringDevice() && deviceRecoveryRef.current?.reason === "inputCallbackStalled";
    const scheduleRecovery = (reason, device = null) => {
      const retryLimit = [
        "inputMissing",
        "inputStreamInvalidated",
        "deviceInvalidated",
        "audioServiceInterrupted",
      ].includes(reason)
        ? CAPTURE_INVALIDATION_RETRY_LIMIT
        : 1;
      if (recoveryAttemptsRef.current >= retryLimit) return false;

      const delay = recoveryAttemptsRef.current * CAPTURE_INVALIDATION_RETRY_STEP_MS;
      recoveryAttemptsRef.current += 1;
      if (!recoveryPendingRef.current) stopTimer?.();
      recoveryPendingRef.current = true;
      recoveryRearmAtRef.current = 0;
      recoveryScheduled = true;
      if (audioRef.current?.mode === "tauri") audioRef.current.continuable = false;
      if (device) {
        deviceRecoveryRef.current = {
          deviceId: device.deviceId,
          endpointKey: device.endpointKey,
          input: device.input,
          retryAt: Date.now() + delay,
          started: false,
          reason,
        };
      }
      const restart = () => setRecoveryRevision((revision) => revision + 1);
      if (delay === 0) restart();
      else recoveryTimer = window.setTimeout(restart, delay);
      return true;
    };
    if (captureDeviceUnavailable && !recoveringDevice()) {
      // Inventory can report loss before the backend error reaches the WebView.
      const device = activeDeviceRef.current;
      if (
        !device?.input ||
        device.deviceId !== captureDeviceId ||
        !scheduleRecovery("inputMissing", device)
      )
        stopForDisconnectedSource();
      return;
    }
    const init = async () => {
      const deviceRecovery = deviceRecoveryRef.current;
      if (deviceRecovery?.deviceId === captureDeviceId) deviceRecovery.started = true;
      let listing = false;
      try {
        await stopInFlightRef.current;
        if (!mounted) return;
        if (isTauri()) {
          const applicationId = /^app-[0-9a-f]{32}$/.test(captureDeviceId) ? captureDeviceId : null;
          // These backends resolve the App stream without consulting the default output.
          const nativeAppFormat = applicationId && (isMacOS() || isLinux());
          listing = true;
          const devices = mixApplicationIds || nativeAppFormat ? [] : await listAudioDevices();
          listing = false;
          if (!mounted) return;
          /** @type {{ device: import("../lib/audioEngineCommands.js").CaptureDevice | null, isAutomatic: boolean }} */
          const resolved =
            applicationId || mixApplicationIds
              ? { device: { id: captureDeviceId, defaultSampleRate: 48_000 }, isAutomatic: false }
              : resolveDevice(devices ?? [], captureDeviceId);
          const { device: resolvedDevice, isAutomatic } = resolved;
          if (!resolvedDevice) {
            if (isAutomatic) throw new Error("No input devices reported by the native engine");
            if (
              !recoveringStalledInput() &&
              deviceRecovery &&
              scheduleRecovery(deviceRecovery.reason, deviceRecovery)
            )
              return;
            stopForDisconnectedSource();
            return;
          }
          const exactDevice =
            !isAutomatic && !applicationId && !mixApplicationIds
              ? {
                  deviceId: captureDeviceId,
                  endpointKey: resolvedDevice.endpointKey ?? null,
                  input: !resolvedDevice.isSystemOutputMonitor,
                }
              : null;
          const previousDevice = deviceRecovery ?? activeDeviceRef.current;
          if (
            exactDevice &&
            previousDevice &&
            (previousDevice.endpointKey !== exactDevice.endpointKey ||
              (deviceRecovery && !exactDevice.endpointKey))
          ) {
            stopForCaptureFailure(
              "The selected audio source changed. Select Start to retry. If that fails, reselect it in Source.",
              undefined
            );
            return;
          }

          let engineDeviceId;
          if (mixApplicationIds || nativeAppFormat) {
            defaultSampleRateRef.current = 48_000;
            engineDeviceId = "default";
          } else if (applicationId) {
            const preview = await previewAudioDevice("default");
            if (!mounted) return;
            defaultSampleRateRef.current = preview.sampleRateHz || 48_000;
            engineDeviceId = "default";
          } else if (isAutomatic) {
            const preview = await previewAudioDevice("default");
            if (!mounted) return;
            defaultSampleRateRef.current = preview.sampleRateHz || 48000;
            engineDeviceId = "default";
          } else {
            defaultSampleRateRef.current = resolvedDevice.defaultSampleRate || 48000;
            engineDeviceId = resolvedDevice.id;
          }
          if (clearAfterSourceCheck && !deferSourceReset) clearLocalMeterStateForRestart();
          // Automatic reports its policy, since the engine opens the OS default itself.
          const publishStarted = () => {
            markStarted?.({
              resolvedDeviceId: isAutomatic ? "default" : (resolvedDevice.id ?? engineDeviceId),
            });
          };

          const { applyFrame: baseApply } = buildTauriFrameApply({
            histMaxSamples: histMaxSamplesRef,
            visualMaxSamples: visualMaxSamplesRef,
            intake,
            frameRef,
            defaultSampleRateRef,
            setAudio,
            latestAudioRef,
            shouldPublishDisplay: () => selectedOffsetRef.current < 0,
            onReducedFrame: (frame, nextAudio) =>
              measurementOwner?.capture(frame, nextAudio, {
                dialogueActive: dialogueGatingRef?.current === true,
              }),
            onDialogueDetectionError: (code, message) =>
              raiseNotice(
                "error",
                `Error: ${message}`,
                `Detector: ${dialogueVadEngineRef?.current ?? DEFAULT_DIALOGUE_VAD_ENGINE}; ${code}`,
                { requiresAttention: true, helpTopic: "dialogue-detection" }
              ),
          });
          const applyFrame = (f) => {
            if (!mounted || disconnected || recoveryScheduled || waitingOnApplicationMember) return;
            if (restoreClock && Number.isFinite(f.timestampMs)) {
              restoreClock = false;
              resetTimer({ restart: true, elapsedMs: f.timestampMs + (f.historyOffsetMs ?? 0) });
            }
            if (linuxApplication) {
              liveAudio.continuable = true;
            }
            const firstFrameAfterRecovery = retrying && recoveryPendingRef.current;
            const firstFrameAfterSourceReset = pendingSourceReset;
            if (firstFrameAfterRecovery || firstFrameAfterSourceReset) {
              // Keep the previous measurement if reopening never produces a frame.
              clearLocalMeterStateForRestart();
              pendingSourceReset = false;
              if (retrying) measurementOwner?.beginSession();
              liveAudio.continuable = true;
            }
            if (recoveryPendingRef.current) {
              recoveryPendingRef.current = false;
              recoveryRearmAtRef.current = Date.now() + CAPTURE_RECOVERY_STABILITY_MS;
              if (rebindingApplication) application.waiting = false;
              if (applicationId) {
                raiseNotice(
                  "info",
                  "Measurement Restarted",
                  "Audio capture resumed on the same application."
                );
              } else if (recoveringDevice()) {
                raiseNotice(
                  "info",
                  "Measurement Restarted",
                  deviceRecovery.input
                    ? "Audio capture resumed on the same input."
                    : "Audio capture resumed on the same output."
                );
              } else {
                raiseNotice(
                  "info",
                  "Measurement Restarted",
                  "Audio capture resumed on the current default output."
                );
              }
            } else if (recoveryRearmAtRef.current > 0 && Date.now() >= recoveryRearmAtRef.current) {
              recoveryAttemptsRef.current = 0;
              recoveryRearmAtRef.current = 0;
              deviceRecoveryRef.current = null;
            }
            baseApply(f);
            if (
              firstFrameAfterRecovery ||
              firstFrameAfterSourceReset ||
              pendingApplicationMeasurement
            ) {
              measurementOwner?.commitSession();
              pendingApplicationMeasurement = false;
              if (firstFrameAfterRecovery) publishStarted();
            }
          };

          if (rejoinId != null || (attachment && continueSession)) {
            // Boot has no channel count yet. A null override here would erase
            // the native measurement before the first topology frame.
            if (channelRolesRef) channelRolesRef.current = attachment.channelRoles ?? null;
          } else {
            await setChannelRoles(channelRolesRef?.current ?? null);
            await setDialogueGating(dialogueGatingRef?.current ?? false);
            await setDialogueVadEngine(
              dialogueVadEngineRef?.current ?? DEFAULT_DIALOGUE_VAD_ENGINE
            );
          }

          if (!mounted || disconnected) return;
          // Subscribed before start: a capture can fail right after `audio_start` returns, or
          // later (stall, device loss). Without this the UI keeps showing LIVE over a frozen meter.
          unsubs.push(
            await onEngineStateChanged((payload) => {
              if (!mounted || disconnected || recoveryScheduled || payload?.state !== "error")
                return;
              if (payload.streamId !== undefined && payload.streamId !== streamId) return;
              meter?.beginStop?.();
              const message = payload.error || "Audio capture stopped";
              if (recoveringStalledInput()) {
                if (payload.reason === "deviceDisconnected") stopForDisconnectedSource();
                else stopForCaptureFailure(message, payload.reason);
                return;
              }
              if (
                payload.reason === "inputCallbackStalled" &&
                exactDevice?.input &&
                scheduleRecovery(payload.reason, exactDevice)
              )
                return;
              if (
                recoveringDevice() &&
                payload.reason === "deviceDisconnected" &&
                scheduleRecovery(deviceRecoveryRef.current.reason, deviceRecoveryRef.current)
              )
                return;
              if (payload.reason === "deviceDisconnected" && !isAutomatic && !applicationId) {
                stopForDisconnectedSource();
                return;
              }
              if (
                (payload.reason === "deviceInvalidated" ||
                  payload.reason === "inputStreamInvalidated" ||
                  payload.reason === "audioServiceInterrupted" ||
                  payload.reason === "deviceDisconnected") &&
                scheduleRecovery(payload.reason, exactDevice)
              )
                return;
              stopForCaptureFailure(message, payload.reason);
            })
          );
          if (!mounted || disconnected) {
            releaseListeners();
            return;
          }
          beginMixCapture?.(mixApplicationIds ? captureDeviceId : null, continueSession);
          if (mixApplicationIds || linuxApplication) {
            unsubs.push(
              await onMixCaptureStatus((payload) => {
                if (
                  !mounted ||
                  disconnected ||
                  recoveryScheduled ||
                  !payload ||
                  !Array.isArray(payload.unavailable)
                )
                  return;
                if (mixApplicationIds) {
                  updateMixCapture?.(captureDeviceId, payload);
                } else if (payload.unavailable.includes(captureDeviceId)) {
                  // Native startup is pending until the first binding resolves. An
                  // unavailable status therefore ends this session, even before PCM.
                  liveAudio.continuable = false;
                  if (!waitingOnApplicationMember) {
                    waitingOnApplicationMember = true;
                    waitForApplication();
                  }
                  if (recoveryTimer === undefined) {
                    recoveryTimer = window.setTimeout(
                      () => setRecoveryRevision((value) => value + 1),
                      2_000
                    );
                  }
                }
                // Readiness and PCM travel separately. Once unavailable, only a fresh native
                // session may resume: queued frames cannot cancel retry or retain old accumulators.
              })
            );
          }
          if (!mounted || disconnected) {
            releaseListeners();
            return;
          }
          if (!retrying) measurementOwner?.beginSession();
          try {
            opening = true;
            reportDrop = beginAudioDropStream?.(continueSession || rejoinId != null, retrying);
            if (transport.rejoinRef) transport.rejoinRef.current = paused;
            nativeStart = startAudioCapture({
              ...(rejoinId != null && { rejoinId }),
              deviceId: engineDeviceId,
              continuationKey: [captureDeviceId, captureFormatSignature],
              onReader: ({ readerId, history, format, historyPending }) => {
                const release = intake.bindGapReader((request) =>
                  readHistoryGap({ ...request, readerId })
                );
                if (rejoinId != null && !historyPending && history.processedSequence) {
                  intake.joinHistory(
                    history.snapshot.stamp.generation,
                    history.processedSequence,
                    format?.sampleRate ?? defaultSampleRateRef.current,
                    histMaxSamplesRef.current,
                    visualMaxSamplesRef.current
                  );
                }
                return release;
              },
              onLossTotal: reportDrop?.total,
              ...(exactDevice?.endpointKey && { endpointKey: exactDevice.endpointKey }),
              ...(retrying && { recoveryAttempt: recoveryAttemptsRef.current }),
              shouldOpen: () => mounted && !disconnected && !recoveryScheduled,
              onStreamId: (id) => {
                streamId = id;
              },
              ...(applicationId ? { applicationId } : {}),
              ...(mixApplicationIds ? { mixApplicationIds } : {}),
              ...(mixInput ? { mixInput } : {}),
              ...(mixOutputId ? { mixOutputId } : {}),
              ...(mixCaptureInputs ? { mixInputs: mixCaptureInputs } : {}),
              ...(mixRouting ? { mixRouting } : {}),
              continueSession,
              onDroppedChunks: reportDrop,
              onSessionRestarted: () => {
                restoreClock = false;
                forgetPause();
                // Loss reports for the new measurement precede its first frame.
                reportDrop?.restart?.();
                if (linuxApplication) {
                  // Refusing carry does not publish a new Linux App archive.
                  // Wait for measurement just as on a fresh App switch.
                  liveAudio.continuable = false;
                  pendingSourceReset = true;
                  return;
                }
                // Native validates actual PCM topology after frontend preflight.
                // Refused carry starts a new timeline before its first frame.
                if (continueSession && mounted && !disconnected && !recoveryScheduled)
                  clearLocalMeterStateForRestart();
              },
              onFrame: applyFrame,
            });
            if (rejoinId != null) {
              // Once registration starts it owns retirement, including cancellation
              // during the IPC round trip. Keep the Stop barrier until it settles.
              nativeStart = nativeStart.catch(async (error) => {
                forgetPause();
                await stopAudioCapture(rejoinId, false);
                throw error;
              });
            }
            meter = await nativeStart;
            opening = false;
          } catch (error) {
            releaseListeners();
            if (!retrying) {
              measurementOwner?.abortSession();
              pendingApplicationMeasurement = false;
            }
            throw error;
          }
          if (!mounted || disconnected || recoveryScheduled) {
            meter?.closeMeterResets();
            releaseListeners();
            if (!retrying) measurementOwner?.abortSession();
            return;
          }
          if (!retrying && !linuxApplication && !deferSourceReset && !waitingOnApplicationMember)
            measurementOwner?.commitSession();
          forgetPause();
          activeDeviceRef.current = exactDevice;
          if (applicationId && !rebindingApplication && !waitingOnApplicationMember)
            applicationRef.current = { id: applicationId, waiting: false };
          liveAudio.meter = meter;
          audioRef.current = liveAudio;
          if (!retrying && !waitingOnApplicationMember) publishStarted();
          return;
        }

        const connection = getRemoteDisplayConnection();
        if (connection) {
          // The desktop captures and analyses; this page renders the frames it forwards, through
          // the same intake and reducer as the desktop window. It owns no measurement session.
          if (clearAfterSourceCheck) clearLocalMeterStateForRestart();
          defaultSampleRateRef.current = 48_000;
          const { applyFrame: remoteApply } = buildTauriFrameApply({
            histMaxSamples: histMaxSamplesRef,
            visualMaxSamples: visualMaxSamplesRef,
            intake,
            frameRef,
            defaultSampleRateRef,
            setAudio,
            latestAudioRef,
            shouldPublishDisplay: () => selectedOffsetRef.current < 0,
            ackFrames: null,
          });
          const lost = () => {
            if (mounted && !disconnected) {
              stopForCaptureFailure("Remote Display lost its connection to PLVS.", undefined);
            }
          };
          if (connection.isClosed()) {
            lost();
            return;
          }
          unsubs.push(
            connection.subscribeFrames((frame) => {
              if (mounted && !disconnected) remoteApply(frame);
            }),
            connection.subscribeClose(lost)
          );
          liveAudio.mode = "remote";
          audioRef.current = liveAudio;
          markStarted?.({ resolvedDeviceId: "default" });
          return;
        }

        halt(new Error("Browser preview does not provide audio capture."));
        setSelectedOffset(-1);
        raiseNotice(
          "error",
          "Error: Browser preview: metering runs in the desktop app. Use `npm run desktop:dev`."
        );
      } catch (err) {
        releaseListeners();
        if (!mounted || disconnected || recoveryScheduled) return;
        if (rejoinId != null) {
          stopForCaptureFailure(err?.message || "Live session unavailable", undefined);
          return;
        }
        // The server probes again at startup; its result can be newer than the UI inventory.
        // Known transient Linux preflight outcomes wait; other startup failures remain errors.
        if (
          linuxApplication &&
          [
            "The application has no supported capture roles.",
            "The application capture service is temporarily unavailable.",
          ].includes(err?.message ?? err)
        ) {
          waitForApplication();
          // Retry even if the App returns to the same layout between inventory polls.
          recoveryTimer = window.setTimeout(() => setRecoveryRevision((value) => value + 1), 2_000);
          return;
        }
        const message = err?.message || "Audio unavailable";
        if (
          (listing || opening) &&
          deviceRecovery &&
          !recoveringStalledInput() &&
          scheduleRecovery(deviceRecovery.reason, deviceRecovery)
        ) {
          return;
        }
        stopForCaptureFailure(message, undefined);
      }
    };
    // An inventory-driven rerender can replace the retry effect before its timer fires.
    const deviceRecovery = deviceRecoveryRef.current;
    const retryDelay =
      deviceRecovery?.deviceId === captureDeviceId ? deviceRecovery.retryAt - Date.now() : 0;
    if (recoveringDevice() && recoveryPendingRef.current && deviceRecovery?.started) {
      // If the old effect had already begun opening the source, this is a new attempt.
      if (!scheduleRecovery(deviceRecovery.reason, deviceRecovery)) {
        if (captureDeviceUnavailable) stopForDisconnectedSource();
        else
          stopForCaptureFailure(
            "Capture stopped: the selected input did not stabilize.",
            undefined
          );
      }
      return () => window.clearTimeout(recoveryTimer);
    }
    if (retryDelay > 0) recoveryTimer = window.setTimeout(init, retryDelay);
    else void init();
    return () => {
      mounted = false;
      window.clearTimeout(recoveryTimer);
      if (
        (pendingSourceReset || waitingOnApplicationMember || pendingApplicationMeasurement) &&
        !retrying
      )
        measurementOwner?.abortSession();
      meter?.beginStop?.();
      releaseListeners();
      if (nativeStart) {
        // A stop or replacement must wait for this exact native start, even before it is visible.
        const stopped = nativeStart.then(
          async () => {
            const failed =
              disconnected ||
              recoveryScheduled ||
              // A fresh Linux App can already have supplied PCM to native
              // delivery before this document sees its first frame.
              (!liveAudio.continuable &&
                (!linuxApplication ||
                  waitingOnApplicationMember ||
                  (retrying && !rebindingApplication))) ||
              lifecycleRef.current === "error";
            if (failed) forgetPause();
            let stoppedAt;
            try {
              stoppedAt = failed
                ? await stopAudioCapture(streamId, false)
                : await stopAudioCapture(streamId);
            } finally {
              meter?.closeMeterResets(stoppedAt);
            }
            if (stoppedAt?.continuable === false) forgetPause();
            // A Linux App replacement defers retirement until it actually
            // measures. Stop may be the first proof that the worker did so.
            // Native may also reject continuation for an incompatible layout.
            // Stop can close the channel before the initial state is inspected.
            const changedArchive =
              stoppedAt?.history != null &&
              (pendingSourceReset || intake.historyGeneration != null) &&
              stoppedAt.history.generation !== intake.historyGeneration;
            // A measured archive survives even if the App is now unavailable.
            if (changedArchive || (pendingSourceReset && stoppedAt?.continuable)) {
              applicationWaitRef.current = false;
              transport.clearReplacedMeasurement?.();
              pendingSourceReset = false;
              // Clearing the display also clears previously delivered losses.
              // Restore the full Stop count even if IPC already sent that total.
              reportDrop?.total?.(stoppedAt.droppedChunks);
            } else meter?.reconcileLoss?.(stoppedAt);
            if (pendingSourceReset) return stoppedAt;
            // Stop can beat the first renderer frame, even on a fresh Start.
            // Use the producer's final generation, including any queued Clear.
            if (intake.historyGeneration == null && (stoppedAt?.history || rejoinId != null))
              restoreAtStop(stoppedAt, attachment?.history);
            else await intake.finishHistory?.();
            return stoppedAt;
          },
          () => {}
        );
        trackStop(
          stopped.catch((error) => {
            forgetPause();
            throw error;
          })
        );
      }
    };
  };

  useEffect(() => {
    const pause = pauseRef.current;
    if (!running || !pause) return syncCapture();
    // Decide continuation only after native Stop and the final history read.
    let active = true;
    let dispose;
    void pause.then(
      () => {
        if (active) dispose = syncCapture();
      },
      (error) => {
        if (active) markStopFailed?.(error);
      }
    );
    return () => {
      active = false;
      dispose?.();
    };
  }, [
    running,
    captureDeviceId,
    mixApplicationIds,
    mixInput,
    mixOutputId,
    mixCaptureInputs,
    mixRouting,
    beginMixCapture,
    updateMixCapture,
    captureFormatSignature,
    captureDeviceUnavailable,
    captureApplicationUnavailable,
    recoveryRevision,
  ]);
  /* eslint-enable react-hooks/exhaustive-deps, react-hooks/immutability */
}

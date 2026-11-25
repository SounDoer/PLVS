import { useEffect, useRef } from "react";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import {
  getDeviceLinkInfo,
  onDeviceLinkEvent,
  sendDeviceLink,
  startDeviceLink,
  stopDeviceLink,
} from "../ipc/deviceLink.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import { useDisplaySnapshot } from "../runtime/DisplaySnapshotContext.jsx";
import {
  useMeterDisplayState,
  useMeterRuntime,
  useMeterRuntimeAssembly,
} from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import {
  buildDeviceConfig,
  buildDeviceMeasure,
  buildDeviceState,
  planDeviceAction,
} from "./deviceLinkContent.js";
import { createThemeColorResolver } from "./themeColor.js";

/** Rounds below 60 Measures a second; the device redraws at about 30 fps anyway. */
const MIN_MEASURE_INTERVAL_MS = 14;

/**
 * Experimental hardware display (PLVS-Hardware). Renders nothing: it mirrors what this Workbench
 * shows to the display and runs the display's Header buttons through the same transport functions
 * as the desktop Header. Inert unless PLVS started with `PLVS_DEVICE_LINK` set.
 */
export function DeviceLinkBridge() {
  const { displayAudio } = useDisplaySnapshot();
  const { display } = useMeterRuntimeAssembly();
  const { running, sourceMode, liveLifecycle } = useMeterRuntime();
  const { selectedOffset, selectedSnapshotTimeMs } = useMeterDisplayState();
  const { onSourceTransportAction, clearAll, canClear, measurementResetEpoch } = useSourceActions();
  const { document: profileDocument } = useLoudnessProfile();
  const { peakLabelContext } = useAnalysisSession();

  const enabledRef = useRef(false);
  const connectedRef = useRef(false);
  const configRevisionRef = useRef(0);
  const lastMeasureAtRef = useRef(0);
  const generationRef = useRef({ key: null, value: 1 });

  // A new generation whenever earlier readings stop being valid: Clear, entering, moving or
  // leaving a Snapshot, or a source change (decision 6). The device drops Measures of any other.
  const snapshotActive = selectedOffset >= 0;
  const generationKey = `${measurementResetEpoch}|${snapshotActive ? selectedOffset : -1}|${sourceMode}`;
  if (generationRef.current.key !== generationKey) {
    generationRef.current = {
      key: generationKey,
      value: generationRef.current.key === null ? 1 : generationRef.current.value + 1,
    };
  }
  const generation = generationRef.current.value;

  const channelCount = Array.isArray(displayAudio?.peakDb) ? displayAudio.peakDb.length : 2;
  const channelLabels = getPeakMeterChannelLabels(channelCount || 2, peakLabelContext || {});

  // Latest values for the event listener, which outlives renders.
  const latest = useRef(null);
  latest.current = {
    generation,
    displayAudio,
    profileDocument,
    channelLabels,
    running,
    sourceMode,
    liveLifecycle,
    snapshotActive,
    snapshotMs: snapshotActive ? selectedSnapshotTimeMs : null,
    canClear,
    getElapsedMs: display.clock.getElapsedMs,
    onSourceTransportAction,
    clearAll,
  };

  // Content is built only while a display is connected: with the link off (the normal case)
  // the bridge does no work per frame.
  const live = () => enabledRef.current && connectedRef.current;
  const send = (message) => {
    void sendDeviceLink(message).catch(() => {});
  };

  const sendConfig = () => {
    if (!live()) return;
    const now = latest.current;
    configRevisionRef.current += 1;
    send(
      buildDeviceConfig({
        revision: configRevisionRef.current,
        resolveColor: createThemeColorResolver(),
        channelLabels: now.channelLabels,
        profileDocument: now.profileDocument,
      })
    );
  };

  const sendState = () => {
    if (!live()) return;
    const now = latest.current;
    send(
      buildDeviceState({
        generation: now.generation,
        running: now.running,
        elapsedMs: now.getElapsedMs(),
        snapshotMs: now.snapshotMs,
      })
    );
  };

  const sendMeasure = () => {
    if (!live()) return;
    const now = latest.current;
    lastMeasureAtRef.current = performance.now();
    send(
      buildDeviceMeasure({
        generation: now.generation,
        displayAudio: now.displayAudio,
        profileDocument: now.profileDocument,
      })
    );
  };

  const runAction = async ({ request, action }) => {
    const now = latest.current;
    const plan = planDeviceAction(action, now);
    let outcome = 0;
    let message = null;
    if ("refuse" in plan) {
      outcome = 1;
      message = plan.refuse;
    } else {
      try {
        if (plan.run === "clear") await now.clearAll();
        else await now.onSourceTransportAction(plan.run);
      } catch (error) {
        outcome = 2;
        message = error instanceof Error ? error.message.slice(0, 40) : "Failed";
      }
    }
    if (live()) send({ type: "actionResult", request, outcome, message });
  };

  // Start the link once; it is inert unless PLVS_DEVICE_LINK was set.
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    let started = false;
    const start = async () => {
      const info = await getDeviceLinkInfo();
      if (disposed || !info?.enabled) return;
      unlisten = await onDeviceLinkEvent((event) => {
        if (event.state === "connected") {
          connectedRef.current = true;
          // A new connection starts from the full configuration and state (decision 6).
          sendConfig();
          sendState();
          sendMeasure();
        } else if (["disconnected", "searching", "opened", "incompatible"].includes(event.state)) {
          connectedRef.current = false;
        } else if (event.state === "action") {
          void runAction(event.action);
        }
      });
      if (disposed) {
        unlisten?.();
        return;
      }
      enabledRef.current = true;
      started = true;
      await startDeviceLink();
    };
    // An experiment must never disturb the app: any failure leaves the link off.
    start().catch(() => {
      enabledRef.current = false;
    });
    return () => {
      disposed = true;
      enabledRef.current = false;
      connectedRef.current = false;
      unlisten?.();
      if (started) void stopDeviceLink().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount; handlers read `latest`.
  }, []);

  // State on every change that the Header shows; the device runs the clock between States.
  const snapshotMs = snapshotActive ? selectedSnapshotTimeMs : null;
  useEffect(() => {
    sendState();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendState` reads `latest`.
  }, [generation, running, snapshotMs]);

  // Configuration when what it is built from changes.
  const labelsKey = channelLabels.join("|");
  useEffect(() => {
    sendConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendConfig` reads `latest`.
  }, [profileDocument, labelsKey]);

  // One Measure per displayed frame, at most about 60 a second.
  useEffect(() => {
    if (performance.now() - lastMeasureAtRef.current < MIN_MEASURE_INTERVAL_MS) return;
    sendMeasure();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendMeasure` reads `latest`.
  }, [displayAudio, generation]);

  return null;
}

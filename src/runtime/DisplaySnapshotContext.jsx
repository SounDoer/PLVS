import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { useSnapshot } from "../hooks/useSnapshot";
import { latestHistoryTimestampMs } from "../lib/historyTimestamps.js";
import { deriveSourceTransportState } from "../lib/sourceTransportState.js";
import {
  useMeterDisplayState,
  useMeterRuntime,
  useMeterRuntimeAssembly,
} from "./MeterRuntimeContext.jsx";
import { useSourceActions } from "./SourceActionsContext.jsx";

/**
 * @typedef {ReturnType<typeof useSnapshot> & {
 *   channelCount: number,
 *   sourceTransportState: ReturnType<typeof deriveSourceTransportState>,
 * }} DisplaySnapshot
 */
const DisplaySnapshotContext = createContext(/** @type {DisplaySnapshot | null} */ (null));

const DisplayChannelsContext = createContext(
  /** @type {{channelCount: number, autoChannelRoles: string[] | null, hasCustomLayout: boolean} | null} */ (
    null
  )
);

export function useDisplayChannels() {
  const channels = useContext(DisplayChannelsContext);
  if (!channels) throw new Error("useDisplayChannels must be used inside DisplaySnapshotProvider");
  return channels;
}

/**
 * The one mount of `useSnapshot`: what the panels and the transport pill show right now, live or at
 * the scrub position. Reads the metering runtime and the source actions (the active file session).
 *
 * Its value changes on every meter frame. Channel configuration has a separate subscription.
 */
export function DisplaySnapshotProvider({ children }) {
  const { display, routing } = useMeterRuntimeAssembly();
  const {
    sourceMode,
    running,
    liveLifecycle,
    analyzingFileSession,
    activeFileSession,
    preparingFileId,
    fileTaskBusy,
  } = useMeterRuntime();
  const { selectedOffset, selectedSnapshotTimeMs, requestedTimestampMs } = useMeterDisplayState();
  const { fileSession, fileImport, fileQueue } = useSourceActions();
  const { audio } = display;
  const { getElapsedMs, getElapsedSecond, subscribe } = display.clock;
  const liveClockVisible = sourceMode === "live" && running && selectedOffset < 0;
  // An unavailable Mix can remain running without publishing any meter frames.
  const elapsedSecond = useSyncExternalStore(subscribe, () =>
    liveClockVisible ? getElapsedSecond() : null
  );
  const snapshot = useSnapshot({
    selectedOffset,
    requestedTimestampMs,
    sampleSec: HIST_SAMPLE_SEC,
    isFile: sourceMode === "file",
    intake: routing.intakeRef.current,
    audio:
      sourceMode === "file" && activeFileSession?.successfulResult?.audio
        ? activeFileSession.successfulResult.audio
        : audio,
  });
  const { displayAudio, histSourceList, targetTimestampMs } = snapshot;
  const displayChannelCount = Array.isArray(displayAudio.peakDb) ? displayAudio.peakDb.length : 0;
  const liveChannelCount = Array.isArray(audio.peakDb) ? audio.peakDb.length : 0;
  const channelCount = displayChannelCount > 0 ? displayChannelCount : liveChannelCount;

  // Frames may carry fresh arrays with identical roles. Keep the role order,
  // including changes that leave the number of channels unchanged.
  const autoRolesKey = JSON.stringify(displayAudio?.autoChannelRoles ?? null);
  const autoChannelRoles = useMemo(() => JSON.parse(autoRolesKey), [autoRolesKey]);
  const hasCustomLayout =
    autoChannelRoles?.length === channelCount && displayAudio?.loudnessLayoutKnown !== false;
  const channels = useMemo(
    () => ({ channelCount, autoChannelRoles, hasCustomLayout }),
    [channelCount, autoChannelRoles, hasCustomLayout]
  );

  // In file mode the selected history sample's timestamp is absolute media time (>= 0); clamp it so
  // a scrub past the decoded tail never renders a negative time in the transport pill. Live mode
  // keeps the raw value (its timeline is wall-clock relative).
  const selectedMediaTimeMs =
    sourceMode === "file" && Number.isFinite(targetTimestampMs)
      ? Math.max(0, targetTimestampMs)
      : targetTimestampMs;

  const latestTimestampMs = useMemo(() => {
    return latestHistoryTimestampMs(histSourceList);
    // The history ring mutates in place; its version is an intentional cache invalidator.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [histSourceList, histSourceList.version]);

  const sourceTransportState = deriveSourceTransportState({
    sourceMode,
    running,
    liveLifecycle,
    selectedOffset,
    latestTimestampMs,
    elapsedMs: elapsedSecond === null ? getElapsedMs() : elapsedSecond * 1_000,
    selectedSnapshotTimeMs,
    selectedMediaTimeMs,
    fileSession,
    analyzingFileSession,
    preparingFileId,
    fileImportBusy: fileImport.importBusy || fileQueue.probing,
    showBackgroundFileProgress: fileQueue.active,
    fileTaskBusy: fileTaskBusy || fileQueue.active || Boolean(fileImport.selection),
  });

  return (
    <DisplaySnapshotContext.Provider value={{ ...snapshot, channelCount, sourceTransportState }}>
      <DisplayChannelsContext.Provider value={channels}>{children}</DisplayChannelsContext.Provider>
    </DisplaySnapshotContext.Provider>
  );
}

export function useDisplaySnapshot() {
  const snapshot = useContext(DisplaySnapshotContext);
  if (!snapshot) throw new Error("useDisplaySnapshot must be used inside DisplaySnapshotProvider");
  return snapshot;
}

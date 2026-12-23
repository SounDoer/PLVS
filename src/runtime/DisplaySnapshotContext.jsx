import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { useSharedTimeViewport } from "../workspace/useSharedTimeViewport.js";
import { HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { useSnapshot } from "../hooks/useSnapshot";
import { deriveSourceTransportState } from "../lib/sourceTransportState.js";
import {
  useMeterDisplayState,
  useMeterRuntime,
  useMeterRuntimeAssembly,
} from "./MeterRuntimeContext.jsx";
import { useFileInstruments } from "./useFileViewInstruments.js";
import { useSourceActions } from "./SourceActionsContext.jsx";

/**
 * @typedef {ReturnType<typeof useSnapshot> & {
 *   channelCount: number,
 * }} DisplaySnapshot
 */
const DisplaySnapshotContext = createContext(/** @type {DisplaySnapshot | null} */ (null));

/** @typedef {{
 *   frozenHistorySec: number | null,
 *   histSourceList: DisplaySnapshot["histSourceList"],
 *   historyVersion: number | undefined,
 *   hasHistoryData: boolean,
 *   sourceTransportState: ReturnType<typeof deriveSourceTransportState>,
 * }} DisplaySummary */
const DisplaySummaryContext = createContext(/** @type {DisplaySummary | null} */ (null));

export function useDisplaySummary() {
  const summary = useContext(DisplaySummaryContext);
  if (!summary) throw new Error("useDisplaySummary must be used inside DisplaySnapshotProvider");
  return summary;
}

// Seed late followers with the last Live curves and, with History Off, the
// stopped reading and clock. A frozen cursor must never become the Live seed.
const StoppedDisplayContext = createContext(null);
export function useStoppedDisplay() {
  return useContext(StoppedDisplayContext);
}

// File review follows the selected media and cursor. Independent Live readers
// must not subscribe to Desktop's meter publications to follow a File.
const FileSourceContext = createContext(null);
const FileDisplayContext = createContext(null);

// Keep frame-rate publications out of AnalysisSession. Desktop, Web and
// Follow Desktop share one view of the selected recording.
export function FileDisplayProvider({ view, children }) {
  const file = useContext(FileSourceContext);
  const instruments = useFileInstruments(file, view);
  return (
    <FileDisplayContext.Provider value={file && { ...file, instruments }}>
      {children}
    </FileDisplayContext.Provider>
  );
}

export function useFileDisplay() {
  return useContext(FileDisplayContext);
}

const DisplayChannelsContext = createContext(
  /** @type {{channelCount: number, autoChannelRoles: string[] | null, hasCustomLayout: boolean, loudnessLayoutKnown: boolean | undefined} | null} */ (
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
 * Panels receive every meter update. The shell summary and channel configuration each
 * have a separate subscription.
 */
export function DisplaySnapshotProvider({ children }) {
  const { sharedTimeViewport: historyAxis } = useSharedTimeViewport();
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
  const { selectedOffset, snapshotBaseElapsedMs, requestedTimestampMs } = useMeterDisplayState();
  const { fileSession, fileImport, fileQueue } = useSourceActions();
  const { audio } = display;
  const { getElapsedMs, getElapsedSecond, subscribe } = display.clock;
  const liveClockVisible = sourceMode === "live" && running && selectedOffset < 0;
  // An unavailable Mix can remain running without publishing any meter frames.
  const elapsedSecond = useSyncExternalStore(subscribe, () =>
    liveClockVisible ? getElapsedSecond() : null
  );
  const snapshot = useSnapshot({
    historyAxis,
    snapshotToken: display.snapshotToken,
    frozenHistorySec: display.frozenHistorySec,
    acceptedSource: display.acceptedSource,
    demandIntake: routing.intakeRef.current,
    selectedOffset,
    requestedTimestampMs: display.snapshotTargetMs ?? requestedTimestampMs,
    snapshotBaseElapsedMs,
    sampleSec: HIST_SAMPLE_SEC,
    isFile: sourceMode === "file",
    intake: (sourceMode === "live" && display.snapshotIntake) || routing.intakeRef.current,
    audio:
      sourceMode === "file" && activeFileSession?.successfulResult?.audio
        ? activeFileSession.successfulResult.audio
        : audio,
  });
  const { displayAudio, histSourceList, targetTimestampMs, selectedSnapshotTimeMs } = snapshot;
  const displayChannelCount = Array.isArray(displayAudio.peakDb) ? displayAudio.peakDb.length : 0;
  const liveChannelCount = Array.isArray(audio.peakDb) ? audio.peakDb.length : 0;
  const channelCount = displayChannelCount > 0 ? displayChannelCount : liveChannelCount;

  // Frames may carry fresh arrays with identical roles. Keep the role order,
  // including changes that leave the number of channels unchanged.
  const autoRolesKey = JSON.stringify(displayAudio?.autoChannelRoles ?? null);
  const autoChannelRoles = useMemo(() => JSON.parse(autoRolesKey), [autoRolesKey]);
  const hasCustomLayout =
    autoChannelRoles?.length === channelCount && displayAudio?.loudnessLayoutKnown !== false;
  const loudnessLayoutKnown = displayAudio?.loudnessLayoutKnown;
  const channels = useMemo(
    () => ({ channelCount, autoChannelRoles, hasCustomLayout, loudnessLayoutKnown }),
    [channelCount, autoChannelRoles, hasCustomLayout, loudnessLayoutKnown]
  );

  // Only File uses absolute media time. Live reads the session clock or frozen cursor.
  const selectedMediaTimeMs =
    sourceMode === "file" && Number.isFinite(targetTimestampMs)
      ? Math.max(0, targetTimestampMs)
      : null;
  const fileImportBusy = fileImport.importBusy || fileQueue.probing;
  const busy = fileTaskBusy || fileQueue.active || Boolean(fileImport.selection);
  const sourceTransportState = useMemo(
    () =>
      deriveSourceTransportState({
        sourceMode,
        running,
        liveLifecycle,
        selectedOffset,
        elapsedMs: elapsedSecond === null ? getElapsedMs() : elapsedSecond * 1_000,
        selectedSnapshotTimeMs,
        selectedMediaTimeMs,
        fileSession,
        analyzingFileSession,
        preparingFileId,
        fileImportBusy,
        showBackgroundFileProgress: fileQueue.active,
        fileTaskBusy: busy,
      }),
    [
      sourceMode,
      running,
      liveLifecycle,
      selectedOffset,
      elapsedSecond,
      getElapsedMs,
      selectedSnapshotTimeMs,
      selectedMediaTimeMs,
      fileSession,
      analyzingFileSession,
      preparingFileId,
      fileImportBusy,
      fileQueue.active,
      busy,
    ]
  );

  // The ring mutates in place even after its length stops growing.
  const historyVersion = histSourceList.version;
  const { hasHistoryData, frozenHistorySec } = snapshot;
  const summary = useMemo(
    () => ({
      frozenHistorySec,
      histSourceList,
      historyVersion,
      hasHistoryData,
      sourceTransportState,
    }),
    [frozenHistorySec, histSourceList, historyVersion, hasHistoryData, sourceTransportState]
  );
  const value = { ...snapshot, channelCount };
  const stopped =
    sourceMode === "live" && !running
      ? { displayAudio: display.latestAudioRef.current, getElapsedMs }
      : null;
  const file =
    sourceMode === "file"
      ? { ...value, intake: routing.intakeRef.current, getElapsedMs, selectedOffset }
      : null;
  return (
    <DisplaySnapshotContext.Provider value={value}>
      <DisplaySummaryContext.Provider value={summary}>
        <DisplayChannelsContext.Provider value={channels}>
          <StoppedDisplayContext.Provider value={stopped}>
            <FileSourceContext.Provider value={file}>{children}</FileSourceContext.Provider>
          </StoppedDisplayContext.Provider>
        </DisplayChannelsContext.Provider>
      </DisplaySummaryContext.Provider>
    </DisplaySnapshotContext.Provider>
  );
}

export function useDisplaySnapshot() {
  const snapshot = useContext(DisplaySnapshotContext);
  if (!snapshot) throw new Error("useDisplaySnapshot must be used inside DisplaySnapshotProvider");
  return snapshot;
}

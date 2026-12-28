import { listenDockShortcutEditing } from "../ipc/dockAccessoryEvents.js";
import { editingText } from "../lib/accelerator.js";
import { crossesHistoryOff, normalizeHistoryRetentionSec } from "../settings/defaults.js";
import { UI_PREFERENCES } from "../uiPreferences.js";
import { createContext, useCallback, useContext, useRef, useEffect, useState } from "react";
import packageInfo from "../../package.json";
import { useSharedTimeViewport } from "../workspace/useSharedTimeViewport.js";
import { ShortcutSettingsProvider, useAppSettings } from "../settings/SettingsContext.jsx";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { useFileAnalysisReportExport } from "../hooks/useFileAnalysisReportExport.js";
import { useSourceTransportActions } from "../hooks/useSourceTransportActions.js";
import { useFileImport } from "../hooks/useFileImport.js";
import { useFileImportQueue } from "../hooks/useFileImportQueue.js";
import { isTauri } from "../ipc/env.js";
import { FileAudioTrackDialog } from "../components/FileAudioTrackDialog.jsx";
import { ItemPickerDialog } from "../components/ItemPickerDialog.jsx";
import { useFileStatisticsExport } from "../hooks/useFileStatisticsExport.js";
import { deriveDialogueRuntime, displayDialogueEnabled } from "./appRuntimeDerivations.js";
import { useMeterDisplayState, useMeterRuntime } from "./MeterRuntimeContext.jsx";

const APP_VERSION = packageInfo.version;
const EMPTY_FILE_SESSION = Object.freeze({ state: "empty" });

/**
 * @typedef {ReturnType<typeof useSourceTransportActions> & {
 *   canClear: boolean,
 *   dispatchShortcut: (actionId: string) => any,
 *   changeHistoryRetention: (value: string | number, control?: {target: ReturnType<ReturnType<typeof useMeterRuntime>["liveClearTarget"]>, applyRules?: (resetForHistory: boolean) => Promise<boolean>}) => Promise<boolean>,
 *   resetLiveDisplayControls: (target: ReturnType<ReturnType<typeof useMeterRuntime>["liveClearTarget"]>) => void,
 *   fileSession: any,
 *   dialogueGating: boolean,
 *   displayDialogueDetection: boolean,
 *   currentFileAnalysisSettings: () => { dialogue: {
 *     enabled: boolean,
 *     engine: any,
 *     engineConfiguration: string | null,
 *     multichannelFusion: string | null,
 *   } },
 *   exportFileAnalysisReport: (...args: any[]) => any,
 *   copyFileAnalysisReportMarkdown: (...args: any[]) => any,
 *   measurementResetEpoch: number,
 *   vectorscopeResetEpoch: number,
 *   stereoMapResetEpoch: number,
 *   fileImport: ReturnType<typeof useFileImport>,
 *   fileQueue: ReturnType<typeof useFileImportQueue>,
 *   clearFileCollection: () => Promise<void>,
 *   onExportFileStatistics: () => void,
 * }} SourceActions
 */
const SourceActionsContext = createContext(/** @type {SourceActions | null} */ (null));

/**
 * What the user does to the active source: start and stop, clear, and the file actions.
 *
 * Shortcut inputs and History Length settings call the same actions as the source controls.
 */
export function SourceActionsProvider({ children }) {
  const { setHistoryWindowSec, setHistoryOffsetSec } = useSharedTimeViewport();
  const {
    sourceMode,
    liveIntakeRef,
    fileRequestInputsRef,
    getFileSourceToken,
    running,
    liveLifecycle,
    activeFileSession,
    fileSessions,
    fileTaskBusy,
    replacementTrackSelection,
    startLive,
    stopLive,
    switchSource,
    clearActiveSource,
    clearLiveForControl,
    deferLiveClear,
    liveClearTarget,
    beginFileAnalysis: beginRuntimeFileAnalysis,
    reanalyzeFile,
    selectFile,
    removeFile,
    clearFiles,
    stopFileAnalysis,
  } = useMeterRuntime();
  const {
    selectedOffset,
    setSelectedOffset,
    selectSnapshot,
    clearSnapshot,
    raiseNotice,
    showClock,
  } = useMeterDisplayState();
  const canClear = sourceMode === "file" ? Boolean(activeFileSession) : running || showClock;
  const settings = useAppSettings();
  const { setHistoryRetentionSec } = settings;
  const fileDialogueDetection = settings.fileDialogueDetection === true;
  const loudnessProfile = useLoudnessProfile();

  // Advances whenever the live measurement starts over (Clear, or a reset of the live display), so
  // a consumer outside the panels can tell readings before it from readings after it.
  const [measurementResetEpoch, setMeasurementResetEpoch] = useState(0);
  const [vectorscopeResetEpoch, setVectorscopeResetEpoch] = useState(0);
  const [stereoMapResetEpoch, setStereoMapResetEpoch] = useState(0);
  const fileSession = activeFileSession ?? EMPTY_FILE_SESSION;
  const { dialogueGating } = deriveDialogueRuntime(settings);
  const currentFileAnalysisSettings = useCallback(
    () => ({
      requestInputs: fileRequestInputsRef.current,
      dialogue: {
        enabled: fileDialogueDetection,
        engine: fileDialogueDetection ? settings.dialogueVadEngine : null,
        engineConfiguration: fileDialogueDetection ? "default" : null,
        multichannelFusion: fileDialogueDetection ? "center-priority-fallback-v1" : null,
      },
    }),
    [fileDialogueDetection, settings.dialogueVadEngine, fileRequestInputsRef]
  );
  const { exportFileAnalysisReport, copyFileAnalysisReportMarkdown } = useFileAnalysisReportExport({
    fileSession,
    appVersion: APP_VERSION,
    raiseNotice,
    loudnessProfile,
  });
  const fileImport = useFileImport({
    files: fileSessions,
    busy: fileTaskBusy,
    getSettings: currentFileAnalysisSettings,
    begin: beginRuntimeFileAnalysis,
    select: selectFile,
    raiseNotice,
    getFileSourceToken,
  });
  const fileQueue = useFileImportQueue({
    enabled: sourceMode === "file",
    busy: fileTaskBusy || fileImport.importBusy || Boolean(fileImport.selection),
    files: fileSessions,
    activeFileId: activeFileSession?.id,
    getSettings: currentFileAnalysisSettings,
    begin: beginRuntimeFileAnalysis,
    select: selectFile,
    stop: stopFileAnalysis,
    raiseNotice,
  });
  const statistics = useFileStatisticsExport({
    fileSessions,
    loudnessProfile,
    raiseNotice,
    appVersion: APP_VERSION,
  });
  const { active: queueActive, enqueue } = fileQueue;
  const { importFile } = fileImport;
  const clearFileCollection = () =>
    clearFiles(async () => {
      await fileImport.cancel();
      await fileQueue.clear();
    });
  const importMedia = useCallback(
    (input) => {
      const paths = Array.isArray(input) ? input : [input];
      if (!paths.length || !getFileSourceToken()) return;
      if (isTauri() && (paths.length > 1 || queueActive || fileTaskBusy)) enqueue(paths);
      else return importFile(paths[0]);
    },
    [getFileSourceToken, queueActive, fileTaskBusy, enqueue, importFile]
  );
  const actions = useSourceTransportActions({
    liveClearTarget,
    sourceMode,
    getFileSourceToken,
    running,
    liveLifecycle,
    historyOff: settings.historyRetentionSec === 0,
    hasLiveHistory: () => liveIntakeRef.current.getLoudnessHistory().length > 0,
    selectedOffset,
    setSelectedOffset,
    selectSnapshot,
    clearSnapshot,
    setHistoryOffsetSec,
    setHistoryWindowSec,
    startLive,
    stopLive,
    switchSource,
    clearActiveSource,
    beginRuntimeFileAnalysis,
    importFile: importMedia,
    fileTaskBusy:
      fileTaskBusy || fileQueue.active || fileImport.importBusy || Boolean(fileImport.selection),
    fileImportBusy: fileImport.importBusy || fileQueue.probing,
    cancelFileImport: () => {
      void fileImport.cancel().catch(() => {});
      if (fileQueue.probing) fileQueue.stopCurrent()?.catch(() => {});
    },
    reanalyzeFile,
    selectFile: (id) => {
      fileQueue.onFileSelected(id);
      if (id !== activeFileSession?.id) selectFile(id);
    },
    removeFile,
    clearFiles: clearFileCollection,
    stopFileAnalysis,
    activeFileSession,
    getFileAnalysisSettings: currentFileAnalysisSettings,
    raiseNotice,
    onClearSucceeded: () => {
      setMeasurementResetEpoch((epoch) => epoch + 1);
      setVectorscopeResetEpoch((epoch) => epoch + 1);
      setStereoMapResetEpoch((epoch) => epoch + 1);
    },
  });
  const editingAccessory = useRef(null);
  useEffect(() => {
    if (!isTauri()) return;
    const clear = () => {
      editingAccessory.current = null;
    };
    const stop = listenDockShortcutEditing(({ surface, editing }) => {
      if (editing) editingAccessory.current = surface;
      else if (editingAccessory.current === surface) clear();
    });
    window.addEventListener("focus", clear);
    return () => {
      window.removeEventListener("focus", clear);
      void stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
  const dispatchShortcut = (actionId) => {
    // A global shortcut may arrive through the coordinator instead of a keydown.
    if (document.hasFocus() ? editingText() : editingAccessory.current) return false;
    if (actionId === "toggleLiveCapture") return actions.toggleLiveCapture();
    if (actionId === "toggleLiveSnapshot") return actions.toggleLiveSnapshot();
    if (actionId === "clear") return canClear ? actions.clearAll() : false;
  };
  const resetLiveDisplayControls = useCallback(
    (target) => {
      const current = liveClearTarget();
      if (current.selection !== target.selection || current.meter !== target.meter) return;
      setHistoryOffsetSec(0);
      setHistoryWindowSec(UI_PREFERENCES.modules.loudness.history.defaultWindowSec);
      setMeasurementResetEpoch((epoch) => epoch + 1);
      setVectorscopeResetEpoch((epoch) => epoch + 1);
      setStereoMapResetEpoch((epoch) => epoch + 1);
    },
    [liveClearTarget, setHistoryOffsetSec, setHistoryWindowSec]
  );
  const changingRetention = useRef(false);
  const changeHistoryRetention = async (value, control = null) => {
    if (changingRetention.current) {
      if (control) throw new Error("History Length is already changing.");
      return false;
    }
    const next = normalizeHistoryRetentionSec(Number(value));
    // Agent Control may have awaited another setting while the UI changed retention.
    const previous = settings.getHistoryRetentionSec();
    if (control && previous !== settings.historyRetentionSec) {
      throw new Error("History Length changed before applying the requested setting.");
    }
    changingRetention.current = true;
    try {
      const resetForHistory = crossesHistoryOff(previous, next);
      if (control?.applyRules) {
        // Commit the rules only after their shared reset succeeds.
        await control.applyRules(resetForHistory);
      } else if (resetForHistory) {
        const target = control?.target ?? liveClearTarget();
        if (target.selection.mode === "file") {
          const current = liveClearTarget();
          if (current.selection !== target.selection || current.meter !== target.meter) {
            throw new Error("The Live source changed before the reset.");
          }
          // File owns its own selection and Clear action. Reset Live on return.
          await deferLiveClear();
        } else if (control) {
          await clearLiveForControl(target);
          resetLiveDisplayControls(target);
        } else if (!(await actions.clearAll())) {
          return false;
        }
      }
      return setHistoryRetentionSec(next);
    } finally {
      changingRetention.current = false;
    }
  };
  return (
    <SourceActionsContext.Provider
      value={{
        ...actions,
        dispatchShortcut,
        changeHistoryRetention,
        resetLiveDisplayControls,
        canClear,
        fileImport,
        fileQueue,
        clearFileCollection,
        onExportFileStatistics: statistics.onOpen,
        fileSession,
        dialogueGating,
        displayDialogueDetection: displayDialogueEnabled(sourceMode, settings, fileSession),
        currentFileAnalysisSettings,
        exportFileAnalysisReport,
        copyFileAnalysisReportMarkdown,
        measurementResetEpoch,
        vectorscopeResetEpoch,
        stereoMapResetEpoch,
      }}
    >
      <FileAudioTrackDialog
        selection={replacementTrackSelection ?? fileImport.selection ?? fileQueue.selection}
        onConfirm={
          replacementTrackSelection?.onConfirm ??
          (fileImport.selection ? fileImport.confirm : fileQueue.confirm)
        }
        onCancel={
          replacementTrackSelection?.onCancel ??
          (fileImport.selection ? () => fileImport.cancel().catch(() => {}) : fileQueue.dismiss)
        }
      />
      {statistics.open ? (
        <ItemPickerDialog
          open
          type="fileStatistics"
          mode="pick"
          items={statistics.items}
          busy={statistics.busy}
          onExport={statistics.onExport}
          onClose={statistics.onClose}
        />
      ) : null}
      <ShortcutSettingsProvider dispatchShortcut={dispatchShortcut}>
        {children}
      </ShortcutSettingsProvider>
    </SourceActionsContext.Provider>
  );
}

export function useSourceActions() {
  const actions = useContext(SourceActionsContext);
  if (!actions) throw new Error("useSourceActions must be used inside SourceActionsProvider");
  return actions;
}

import { randomUuid } from "../lib/randomUuid.js";
import {
  captureDisplayScreenshot,
  getHardwareDisplayInfo,
  firmwareInstallBusy,
} from "../ipc/hardwareDisplay.js";
import { hardwarePresetPatch } from "../hardwareDisplay/layout/preset.js";
import { liveHistoryWindowSec } from "../math/historyMath.js";
import { useCallback, useMemo, useRef } from "react";
import { readMonitorInventory } from "./monitorInventory.js";
import { useDock } from "../dock/DockContext.jsx";
import { useWindowChrome } from "../hooks/WindowChromeContext.jsx";
import { usePresetLibrary } from "../hooks/PresetsContext.jsx";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useAppLifecycle } from "../hooks/AppLifecycleContext.jsx";
import { useMeterDisplayState, useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { useSource } from "../runtime/SourceContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import { useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import { useDisplaySummary } from "../runtime/DisplaySnapshotContext.jsx";
import { useSceneGuard } from "../hooks/SceneGuardContext.jsx";
import { firstHistoryTimestampMs, latestHistoryTimestampMs } from "../lib/historyTimestamps.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { deriveChannelLabelRuntime } from "../runtime/appRuntimeDerivations.js";
import { isDockSupported } from "../lib/platform.js";
import { seedTokensFromLabels } from "../math/channelRoles.js";
import { buildPublicSettings } from "./settingsControl.js";
import {
  DEFAULT_HARDWARE_DISPLAY,
  hardwarePresetValue,
  patchHardwareDisplay,
  hardwareDisplayAvailable,
} from "../hardwareDisplay/hardwareDisplay.js";
import { mainWorkspaceId, ownWorkspaceId } from "../hardwareDisplay/hardwareDisplayStore.js";
import {
  useHardwareDisplayOverview,
  useOwnHardwareDisplayStatus,
} from "../hardwareDisplay/useHardwareDisplay.js";
import {
  buildTransportSnapshot,
  clearLiveMeasurement,
  selectImportTrack,
} from "./transportControl.js";
import { semanticFailure } from "./bridge/failures.js";
import { getSuccessfulFileSession } from "../lib/fileAnalysisSessionRegistry.js";
import { useAgentControlBridge } from "./useAgentControlBridge.js";
import { useAgentControlState } from "./AgentControlStateContext.jsx";
import { watchRecordingRender } from "./recordingRenderWatch.js";
import { useVisualCaptureSurfaces } from "./useVisualCaptureSurfaces.js";
import { settleDockAccessory } from "./settleDockAccessory.js";
import { useDockAccessories } from "../dock/DockAccessoriesContext.jsx";
import { isParticipantInstance } from "../lib/runtimeRole.js";
import { useDevelopmentEventFixtures } from "../dev/DevelopmentEventFixturesContext.jsx";
import { useDevelopmentPerformance } from "../dev/useDevelopmentPerformance.js";
import { useEditorDraftRegistry } from "./EditorDraftContext.jsx";
import {
  maximizeWindow,
  minimizeWindow,
  moveWindowTo,
  readWindowGeometry,
  readWindowMonitors,
  unmaximizeWindow,
} from "../lib/windowGeometry.js";
import { isTauri } from "../ipc/env.js";
import { prepareGlobalOperation, quitPreparedInstances } from "../runtime/coordination.js";
import { planFileImport } from "../lib/fileImportPlan.js";
import {
  applyWindowBounds,
  listRuntimeInstances,
  openAdditionalWorkbench,
  rememberMainWindowPosition,
  startFileProbe,
  captureVisualScreenshot,
  revealVisualWindow,
  updateVisualRecordingRenderState,
  movePointer,
  inspectVisualRecording,
  startVisualRecording,
  stopVisualRecording,
  updateVisualRecordingAudioState,
  updateVisualRecordingGeometry,
} from "../ipc/commands.js";

/**
 * Agent Control as a component, so it can sit inside the domain providers and read them itself.
 * It builds every area from the owning domain and takes nothing from its parent.
 */
export function AgentControlBridge({ loudnessProfileStats = null } = {}) {
  const { runtime, enabled, platformCapabilities, setRecordingState } = useAgentControlState();
  const { visualRuntimeRef, getAccessoryTargets } = useDockAccessories();
  const editorDraft = useEditorDraftRegistry();
  const {
    docked,
    dockEdge,
    dockMonitor,
    dockHeight,
    dockSuspended,
    dockTransitioning,
    reserveSpace,
    aboveFullScreen,
    layout: dockLayout,
    executeDockForControl,
  } = useDock();

  const agentControlDock = useMemo(
    () => ({
      supported: isDockSupported(),
      enabled: docked,
      edge: dockEdge,
      monitor: dockMonitor,
      reserveSpace,
      aboveFullScreen,
      height: dockHeight,
      suspended: dockSuspended,
      panelsById: dockLayout.panelsById,
      panelOrder: dockLayout.panelOrder,
      panelSizesById: dockLayout.panelSizesById,
      controlsByPanelId: dockLayout.controlsByPanelId,
    }),
    [
      dockEdge,
      dockHeight,
      dockLayout.controlsByPanelId,
      dockLayout.panelOrder,
      dockLayout.panelSizesById,
      dockLayout.panelsById,
      dockMonitor,
      dockSuspended,
      docked,
      reserveSpace,
      aboveFullScreen,
    ]
  );

  const { view, applyViewState, reveal: chromeReveal = null } = useWindowChrome();
  const { pinned, focusView, panelPresentation, surfaceOpacity, dockSurfaceOpacity, glassEnabled } =
    view;
  const agentControlViewContext = useMemo(
    () => ({
      view: {
        pinned,
        focusView,
        panelPresentation,
        surfaceOpacity,
        dockSurfaceOpacity,
        glassEnabled,
      },
      platform: runtime.platform,
      docked,
      applyView: applyViewState,
    }),
    [
      runtime.platform,
      applyViewState,
      docked,
      focusView,
      panelPresentation,
      glassEnabled,
      surfaceOpacity,
      dockSurfaceOpacity,
      pinned,
    ]
  );

  const presets = usePresetLibrary();
  const uiNavigation = useUiNavigation();
  const developmentFixtures = useDevelopmentEventFixtures();
  const developmentPerformance = useDevelopmentPerformance(developmentFixtures.enabled);
  const meterRuntime = useMeterRuntime();
  const {
    analyzingFileId,
    preparingFileId,
    stopFileAnalysis,
    switchSource,
    stopLiveForControl,
    startLiveForControl,
    clearLiveForControl,
    liveClearTarget,
    beginFileAnalysisForControl,
    reanalyzeFileForControl,
    restoreFileHistoryForControl,
    selectFile,
    removeFile,
  } = meterRuntime;
  const { selectedOffset, requestedTimestampMs, selectSnapshot, clearSnapshot } =
    useMeterDisplayState();
  const { histSourceList, frozenHistorySec } = useDisplaySummary();
  const {
    snapshot: audioDeviceSnapshot,
    captureDeviceId,
    previewSelection,
    commitCaptureDevice,
    retryCaptureDevicePersistence,
    refreshCaptureApplications,
    sourceMixes,
  } = useSource();
  const { beginDeviceRestartForControl } = meterRuntime;
  const {
    updateBusy,
    firmwareControls,
    updateControls,
    requestCloseAction,
    windowVisible,
    onShowWindow,
    onLocateWindow,
    trayControl,
    crashReportSetting,
  } = useAppLifecycle();
  // Capture reveals a covered or minimized window, never one deliberately hidden (Tray Hide).
  const windowVisibleRef = useRef(windowVisible);
  windowVisibleRef.current = windowVisible;
  const windowControl = useMemo(
    () => ({
      available: isTauri(),
      form: docked ? "dock" : "normal",
      visible: windowVisible,
      moveAvailable: runtime.windowPositionAvailable !== false,
      minimizeAvailable: runtime.windowPositionAvailable !== false,
      readGeometry: readWindowGeometry,
      readMonitors: readWindowMonitors,
      applyBounds: applyWindowBounds,
      moveTo: moveWindowTo,
      rememberPosition: rememberMainWindowPosition,
      maximize: maximizeWindow,
      unmaximize: unmaximizeWindow,
      minimize: minimizeWindow,
      show: onShowWindow,
      locate: () => (updateBusy ? false : onLocateWindow()),
      // The tray's Hide: persistence is flushed first, and it is refused while an update installs.
      hide: () => requestCloseAction("tray"),
    }),
    [
      docked,
      onLocateWindow,
      onShowWindow,
      requestCloseAction,
      runtime.windowPositionAvailable,
      updateBusy,
      windowVisible,
    ]
  );
  // Quit Workbench, Quit PLVS and a second launch, through the paths the Tray and the OS use.
  const workbenchControl = useMemo(
    () => ({
      available: isTauri(),
      busy: updateBusy,
      quitWorkbench: () => requestCloseAction("quit"),
      prepareQuitAll: prepareGlobalOperation,
      commitQuitAll: quitPreparedInstances,
      listInstances: listRuntimeInstances,
      openWorkbench: openAdditionalWorkbench,
    }),
    [requestCloseAction, updateBusy]
  );
  const agentControlDevice = useMemo(
    () => ({
      snapshot: audioDeviceSnapshot,
      live: {
        state: meterRuntime.liveLifecycle,
        transition: meterRuntime.liveDeviceTransition,
        usingRequestedSelection:
          meterRuntime.liveLifecycle === "running" &&
          meterRuntime.liveDeviceTransition === null &&
          (captureDeviceId === "default" || meterRuntime.liveResolvedDeviceId === captureDeviceId),
      },
      previewSelection,
      commitSelection: commitCaptureDevice,
      retrySelectionPersistence: retryCaptureDevicePersistence,
      refreshApplications: refreshCaptureApplications,
      beginRestart: beginDeviceRestartForControl,
      runtimeUnavailable: updateBusy,
      mixEditorOpen: Boolean(sourceMixes?.draft),
      sourceMixes,
    }),
    [
      audioDeviceSnapshot,
      beginDeviceRestartForControl,
      captureDeviceId,
      commitCaptureDevice,
      refreshCaptureApplications,
      sourceMixes,
      retryCaptureDevicePersistence,
      meterRuntime.liveDeviceTransition,
      meterRuntime.liveLifecycle,
      meterRuntime.liveResolvedDeviceId,
      previewSelection,
      updateBusy,
    ]
  );
  const {
    currentFileAnalysisSettings,
    displayDialogueDetection,
    dialogueGating,
    fileQueue,
    clearFileCollection,
    changeHistoryRetention,
    resetLiveDisplayControls,
  } = useSourceActions();
  const agentControlTransport = useMemo(
    () =>
      buildTransportSnapshot(meterRuntime, {
        requestedDeviceId: captureDeviceId,
        selectedOffset,
        docked,
        fileBatch: fileQueue?.snapshot,
      }),
    [captureDeviceId, docked, fileQueue?.snapshot, meterRuntime, selectedOffset]
  );
  const executeAgentControlTransport = useCallback(
    async (
      /** @type {string} */ method,
      params,
      guardFileEntry = (_checkRevision) => null,
      /** @type {AbortSignal | undefined} */ signal = undefined
    ) => {
      const enterFileForRun = async (checkRevision = false) => {
        const current = guardFileEntry(checkRevision);
        if ((current?.live.state ?? meterRuntime.liveLifecycle) === "running") {
          await stopLiveForControl();
          try {
            guardFileEntry(false);
          } catch (error) {
            throw Object.assign(new Error(error.message, { cause: error }), {
              stage: "enterFile",
            });
          }
        }
        switchSource("file");
      };
      const fileTaskId = analyzingFileId ?? preparingFileId;
      if (method.startsWith("transport.file.batch.")) {
        const batch = fileQueue.snapshot;
        const reject = (message) => {
          throw semanticFailure("invalidFileBatchState", "$.params", message, -32012);
        };
        if (meterRuntime.sourceMode !== "file" || docked)
          reject("Switch to File Mode before controlling the batch.");
        if (method === "transport.file.batch.enqueue") fileQueue.enqueue(params.paths);
        else if (method === "transport.file.batch.chooseTrack") {
          if (!fileQueue.confirmTrack(params.itemId, params.trackIndex))
            reject("The queued item is not waiting for that audio track.");
        } else if (method === "transport.file.batch.stop") {
          if (batch.currentId !== params.itemId) reject("That item is no longer running.");
          await fileQueue.stopCurrent();
        } else if (method === "transport.file.batch.cancel") {
          if (!batch.active) reject("No File batch is active.");
          await fileQueue.cancelBatch();
        } else if (method === "transport.file.batch.resume") {
          if (batch.active || !batch.canResume) reject("No idle File batch can be resumed.");
          fileQueue.resumeBatch();
        }
        fileQueue.acknowledgeCommand();
        return { sequence: batch.commandSequence + 1 };
      }
      if (method === "transport.source.live") {
        if (fileTaskId) await stopFileAnalysis(fileTaskId);
        switchSource("live");
        return {};
      }
      if (method === "transport.source.file") {
        if (meterRuntime.liveLifecycle === "running") await stopLiveForControl();
        switchSource("file");
        return {};
      }
      if (method === "transport.live.start") {
        if (fileTaskId) await stopFileAnalysis(fileTaskId);
        switchSource("live");
        await startLiveForControl();
        return {};
      }
      if (method === "transport.live.stop") {
        await stopLiveForControl();
        return {};
      }
      if (method === "transport.live.clear") {
        await clearLiveMeasurement(
          { liveClearTarget, clearLiveForControl },
          resetLiveDisplayControls
        );
        return {};
      }
      if (method === "transport.snapshot.select") {
        await selectSnapshot(params.offsetSec);
        return {};
      }
      if (method === "transport.snapshot.clear") {
        await clearSnapshot();
        return {};
      }
      if (method === "transport.file.analyze") {
        // Same import decision as the GUI: probe first, choose the track, then reuse an unchanged
        // file/track entry instead of creating another. A refusal here has no side effects.
        const settings = currentFileAnalysisSettings();
        const probe = isTauri()
          ? selectImportTrack(
              await startFileProbe(params.path, { signal }).result,
              params.trackIndex
            )
          : null;
        const plan = probe
          ? planFileImport(meterRuntime.fileSessions, probe, settings)
          : { action: "analyze", sessionId: null };
        await enterFileForRun(true);
        signal?.throwIfAborted();
        if (plan.action === "select") {
          selectFile(plan.sessionId);
          return {
            sessionId: plan.sessionId,
            reused: true,
            result: { status: "completed" },
          };
        }
        const run = beginFileAnalysisForControl(
          params.path,
          settings,
          probe,
          plan.action === "rerun" ? plan.sessionId : null
        );
        if (!run) throw new Error("FILE analysis was not accepted.");
        const runId = await run.accepted;
        const { sessionId } = run;
        return { sessionId, runId };
      }
      if (method === "transport.file.reanalyze") {
        const run = await reanalyzeFileForControl(params.sessionId, currentFileAnalysisSettings(), {
          beforeRun: enterFileForRun,
          signal,
          selectReplacementTrack: (probe) =>
            selectImportTrack(probe, undefined, { replacement: true }),
        });
        if (!run) throw new Error("FILE reanalysis was not accepted.");
        const runId = await run.accepted;
        return { sessionId: run.sessionId, runId };
      }
      if (method === "transport.file.restore") {
        const run = await restoreFileHistoryForControl(params.sessionId, {
          beforeRun: enterFileForRun,
          signal,
        });
        if (!run) throw new Error("History restoration was not accepted.");
        const runId = await run.accepted;
        return { sessionId: run.sessionId, runId };
      }
      if (method === "transport.file.stop") {
        await stopFileAnalysis(params.sessionId);
        return { sessionId: params.sessionId };
      }
      if (method === "transport.file.select") {
        if (meterRuntime.liveLifecycle === "running") await stopLiveForControl();
        switchSource("file");
        selectFile(params.sessionId);
        return { sessionId: params.sessionId };
      }
      if (method === "transport.file.remove") {
        await removeFile(params.sessionId);
        return { sessionId: params.sessionId };
      }
      if (method === "transport.file.clear") {
        await clearFileCollection();
        return {};
      }
      throw new Error(`Unsupported Transport method: ${method}`);
    },
    [
      analyzingFileId,
      preparingFileId,
      beginFileAnalysisForControl,
      clearFileCollection,
      liveClearTarget,
      clearLiveForControl,
      resetLiveDisplayControls,
      clearSnapshot,
      currentFileAnalysisSettings,
      docked,
      fileQueue,
      meterRuntime.sourceMode,
      meterRuntime.fileSessions,
      meterRuntime.liveLifecycle,
      reanalyzeFileForControl,
      restoreFileHistoryForControl,
      removeFile,
      selectFile,
      selectSnapshot,
      startLiveForControl,
      stopFileAnalysis,
      stopLiveForControl,
      switchSource,
    ]
  );
  const loudnessProfile = useLoudnessProfile();
  const settings = useAppSettings();
  const pointerControl = useMemo(
    () => ({
      available: isTauri() && ["windows", "macos"].includes(runtime.platform),
      windowVisible,
      scale: (surface) => {
        const geometry = visualRuntimeRef.current?.accessoryGeometry?.dockSettings;
        return (
          (surface === geometry?.windowLabel && geometry?.devicePixelRatio) ||
          globalThis.devicePixelRatio ||
          1
        );
      },
      move: movePointer,
      accessoryTargets: getAccessoryTargets,
      // An auto-hidden toolbar appears when a person's pointer reaches the top of the window.
      revealToolbar: chromeReveal?.showControls,
    }),
    [
      chromeReveal?.showControls,
      getAccessoryTargets,
      runtime.platform,
      visualRuntimeRef,
      windowVisible,
    ]
  );
  const updateControl = useMemo(
    () => ({
      initialized: updateControls.initialized,
      info: updateControls.updateInfo,
      installStatus: updateControls.installStatus,
      detailsVersion: updateControls.details?.target.version ?? null,
      installationSupported: updateControls.installationSupported === true,
      check: updateControls.refreshUpdateCheck,
      // About's Install: open the update details for the target, then confirm them.
      openDetails: updateControls.openDetails,
      showWindow: onShowWindow,
      confirmInstall: updateControls.confirmInstall,
    }),
    [onShowWindow, updateControls]
  );
  const developmentUpdate = useMemo(
    () => ({
      enabled: runtime.identifier?.startsWith("com.soundoer.plvs.updatetest.h") === true,
      setPreferences: settings.setUpdatePreferences,
      open: updateControls.openDetails,
      confirm: () => updateControls.confirmInstall(),
      quit: () => requestCloseAction("quit"),
    }),
    [requestCloseAction, runtime.identifier, settings.setUpdatePreferences, updateControls]
  );
  const {
    state: workspaceState,
    replaceWorkspace,
    resetWorkspace,
    setPanelControlsForPanel,
    renamePanel,
    addPanel,
    confirmPinnedAdd,
    waitForWorkspacePersistenceEnqueue,
  } = useWorkspaceStore();
  const {
    channelCount,
    channelLabelRuntime,
    channelLayoutLocked,
    sourceChannels,
    applyMeasurementRules,
    derivedAnalysisRequests,
    analysisRequests,
    fileDurationMs,
    channelTopology,
  } = useAnalysisSession();
  const { channelLabelOverride } = channelLabelRuntime;
  const { activeBlockingEditors, getSceneOperationBlockers } = useSceneGuard();
  const { historyRetentionSec, channelLabelOverrides } = settings;
  const { sourceMode, running, fileSessions } = meterRuntime;
  const settingsChannelCount = channelLayoutLocked ? sourceChannels.channelCount : channelCount;
  const settingsChannelRoles = channelLayoutLocked
    ? sourceChannels.roles
    : channelLabelRuntime.channelLabelTokens;
  // Which Workbench drives the display and its status, the same in every Workbench; this
  // Workbench's own status is current while it drives.
  const ownHardwareDisplayStatus = useOwnHardwareDisplayStatus();
  const hardwareDisplayOverview = useHardwareDisplayOverview(
    settings.hardwareDisplay ?? DEFAULT_HARDWARE_DISPLAY
  );
  const hardwareDisplayStatus = ownHardwareDisplayStatus ?? hardwareDisplayOverview.status;
  const screenConnection = useMemo(
    () =>
      ownHardwareDisplayStatus?.screen?.connectionId != null &&
      ownHardwareDisplayStatus?.display?.id
        ? randomUuid()
        : null,
    [ownHardwareDisplayStatus?.display?.id, ownHardwareDisplayStatus?.screen?.connectionId]
  );
  const firmwareSummary = ownHardwareDisplayStatus
    ? firmwareControls?.summary
    : hardwareDisplayStatus?.firmwareSummary;
  const drivingWorkbench = hardwareDisplayOverview.drivingWorkbench;
  const hardwareDisplayWorkbench = useMemo(
    () => (ownHardwareDisplayStatus ? { workspaceId: ownWorkspaceId() } : drivingWorkbench),
    [drivingWorkbench, ownHardwareDisplayStatus]
  );
  const hardwareDisplayInstances = hardwareDisplayOverview.instances;
  const agentControlSettingsContext = useMemo(
    () => ({
      workspaceId: ownWorkspaceId(),
      autostartReady: settings.autostartReady,
      firmwareSummary,
      hardwareDisplayStatus,
      hardwareDisplayWorkbench,
      firmwareInstallBusy,
      hardwareRouting: settings.hardwareDisplay,
      hardwarePresetIds: presets.list.map(({ id }) => id),
      hardwarePresetsBlocked: presets.blocked,
      mainWorkspaceId: mainWorkspaceId(hardwareDisplayInstances),
      updatesAvailable: updateControls.enabled === true,
      hardwareDisplayAvailable: hardwareDisplayAvailable(),
      updateInstallationSupported: updateControls.installationSupported === true,
      askToSendCrashReports: crashReportSetting.enabled,
      shortcutsReady: settings.shortcutsReady,
      shortcutCapturing: settings.shortcutCapturing,
      shortcutRegistrationErrors: settings.shortcutRegistrationErrors,
      dialogueDetectionRequested: dialogueGating,
      dialogueDetectionActive: dialogueGating && running,
      hasCompletedFileAnalysis: fileSessions.some((session) =>
        Boolean(getSuccessfulFileSession(session))
      ),
      sourceMode,
      channelCount: settingsChannelCount,
      channelLayoutLocked,
      channelLabelMode: channelLabelOverride ? "custom" : "auto",
      channelLabelRoles: settingsChannelRoles,
      channelAutoRoles: seedTokensFromLabels(channelLabelRuntime.channelAutoLabels),
    }),
    [
      channelLayoutLocked,
      channelLabelOverride,
      channelLabelRuntime.channelAutoLabels,
      dialogueGating,
      fileSessions,
      running,
      settings.autostartReady,
      updateControls.enabled,
      updateControls.installationSupported,
      crashReportSetting.enabled,
      firmwareSummary,
      hardwareDisplayStatus,
      hardwareDisplayWorkbench,
      hardwareDisplayInstances,
      presets.list,
      presets.blocked,
      settings.hardwareDisplay,
      settings.shortcutCapturing,
      settings.shortcutRegistrationErrors,
      settings.shortcutsReady,
      sourceMode,
      settingsChannelCount,
      settingsChannelRoles,
    ]
  );
  const agentControlSettings = useMemo(
    () => buildPublicSettings(settings, agentControlSettingsContext),
    [agentControlSettingsContext, settings]
  );
  const applyAgentControlSettings = useCallback(
    async (next, { changed }) => {
      const compensation = [];
      let displayPatch;
      if (changed.includes("settings.hardwareDisplay")) {
        const { preset, ...route } = next.hardwareDisplay;
        const routed = patchHardwareDisplay(
          settings.hardwareDisplay ?? DEFAULT_HARDWARE_DISPLAY,
          route,
          mainWorkspaceId(hardwareDisplayInstances)
        );
        const choice =
          preset === hardwarePresetValue(routed)
            ? {}
            : hardwarePresetPatch(
                routed,
                preset === "follow" ? null : preset.slice("preset:".length),
                presets,
                loudnessProfile.profiles
              );
        if (!choice) throw new Error("Hardware Preset unavailable");
        displayPatch = {
          ...route,
          ...choice,
          workbenchName:
            hardwareDisplayInstances?.find(({ workspaceId }) => workspaceId === route.workbenchId)
              ?.displayName ?? routed.workbenchName,
        };
      }
      const target = liveClearTarget();
      const changesRules =
        changed.includes("settings.liveDialogueDetection") ||
        changed.includes("settings.dialogueVadEngine") ||
        changed.includes("settings.channelLabels");
      try {
        if (changed.includes("settings.openAtLogin")) {
          await settings.setAutostartEnabledForControl(next.openAtLogin);
          compensation.push(() =>
            settings.setAutostartEnabledForControl(agentControlSettings.openAtLogin)
          );
        }
        if (changed.includes("settings.updates")) {
          // Settings' Auto Check / Auto Download: persisted before it returns, as the switches are.
          await settings.setUpdatePreferences(next.updates);
          compensation.push(() => settings.setUpdatePreferences(agentControlSettings.updates));
        }
        if (changed.includes("settings.askToSendCrashReports")) {
          await crashReportSetting.setEnabled(next.askToSendCrashReports);
          compensation.push(() =>
            crashReportSetting.setEnabled(agentControlSettings.askToSendCrashReports)
          );
        }
        if (changed.some((path) => path.startsWith("settings.keyboardShortcuts."))) {
          await settings.applyKeyboardShortcutsForControl(
            next.keyboardShortcuts,
            agentControlSettings.keyboardShortcuts
          );
          compensation.push(() =>
            settings.applyKeyboardShortcutsForControl(
              agentControlSettings.keyboardShortcuts,
              next.keyboardShortcuts
            )
          );
        }
        const applyRules = (resetForHistory = false) =>
          applyMeasurementRules(
            {
              ...(changed.includes("settings.liveDialogueDetection")
                ? { dialogueGating: next.liveDialogueDetection }
                : {}),
              ...(changed.includes("settings.dialogueVadEngine")
                ? { dialogueVadEngine: next.dialogueVadEngine }
                : {}),
              ...(changed.includes("settings.channelLabels")
                ? { channelRoles: next.channelLabels.roles ?? null }
                : {}),
            },
            target,
            resetForHistory
          );
        if (changed.includes("settings.historyRetentionSec")) {
          await changeHistoryRetention(next.historyRetentionSec, {
            target,
            applyRules: changesRules ? applyRules : undefined,
          });
        } else if (changesRules) {
          await applyRules();
        }
      } catch (error) {
        let rollbackFailed = error?.rollback === "failed";
        for (const compensate of compensation.reverse()) {
          await compensate().catch(() => {
            rollbackFailed = true;
          });
        }
        const failure = error && typeof error === "object" ? error : new Error(String(error));
        failure.partial = rollbackFailed;
        failure.rollback = rollbackFailed ? "failed" : "completed";
        throw failure;
      }

      if (changed.includes("settings.closeBehavior")) {
        settings.setCloseAction(next.closeBehavior);
      }
      if (changed.includes("settings.interfaceSize")) {
        settings.setInterfaceSize(next.interfaceSize);
      }
      if (changed.includes("settings.dialogueVadEngine")) {
        settings.setDialogueVadEngine(next.dialogueVadEngine);
      }
      if (changed.includes("settings.liveDialogueDetection")) {
        settings.setLiveDialogueDetection(next.liveDialogueDetection);
      }
      if (changed.includes("settings.fileDialogueDetection")) {
        settings.setFileDialogueDetection(next.fileDialogueDetection);
      }
      if (displayPatch) settings.setHardwareDisplay(displayPatch);
      if (changed.includes("settings.fileSummaryMetrics")) {
        settings.setFileSummaryMetrics(next.fileSummaryMetrics);
      }
      if (changed.includes("settings.channelLabels")) {
        settings.setChannelLabelOverrides((current) => {
          const updated = { ...current };
          if (next.channelLabels.mode === "custom") {
            updated[next.channelLabels.channelCount] = [...next.channelLabels.roles];
          } else {
            delete updated[next.channelLabels.channelCount];
          }
          return updated;
        });
      }
    },
    [
      agentControlSettings,
      crashReportSetting,
      changeHistoryRetention,
      applyMeasurementRules,
      liveClearTarget,
      settings,
      presets,
      loudnessProfile.profiles,
      hardwareDisplayInstances,
    ]
  );

  const agentControlAnalysisContext = useMemo(
    () => {
      const firstTimestampMs = firstHistoryTimestampMs(histSourceList);
      const latestTimestampMs = latestHistoryTimestampMs(histSourceList);
      const measuredDurationSec =
        Number.isFinite(firstTimestampMs) && Number.isFinite(latestTimestampMs)
          ? Math.max(0, (latestTimestampMs - firstTimestampMs) / 1000)
          : 0;
      const availableDurationSec =
        sourceMode === "file"
          ? Number.isFinite(fileDurationMs)
            ? fileDurationMs / 1000
            : measuredDurationSec
          : Math.min(
              liveHistoryWindowSec(historyRetentionSec, frozenHistorySec),
              measuredDurationSec
            );
      return {
        channelCount,
        channelTopology,
        channelLabels: channelLabelRuntime.channelAutoLabels,
        dialogueDetectionActive: displayDialogueDetection,
        spectralWaveformActive: derivedAnalysisRequests.spectralWaveform,
        timeMaxWindowSec: Math.max(60, availableDurationSec),
        timeMaxOffsetSec: Math.max(0, availableDurationSec - 5),
        historyAvailable:
          (sourceMode === "file" || historyRetentionSec !== 0) &&
          Number.isFinite(firstTimestampMs) &&
          Number.isFinite(latestTimestampMs),
        // File starts at media time zero, including the lead-in before the first tick.
        historyMaxOffsetSec:
          sourceMode === "file" && Number.isFinite(latestTimestampMs)
            ? Math.max(0, latestTimestampMs / 1000)
            : measuredDurationSec,
      };
    },
    // The history ring mutates in place; its version intentionally invalidates this snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      channelCount,
      channelTopology,
      channelLabelRuntime.channelAutoLabels,
      displayDialogueDetection,
      derivedAnalysisRequests.spectralWaveform,
      fileDurationMs,
      histSourceList,
      histSourceList.version,
      frozenHistorySec,
      historyRetentionSec,
      sourceMode,
    ]
  );
  const measurementChannelLabels = useCallback(
    (record) => {
      const count = Array.isArray(record?.audio?.peakDb) ? record.audio.peakDb.length : 0;
      if (count <= 0) return [];
      const runtime = deriveChannelLabelRuntime({
        channelCount: count,
        channelLabelOverrides,
        autoChannelRoles: record?.audio?.autoChannelRoles ?? null,
      });
      return getPeakMeterChannelLabels(count, runtime.peakLabelContext);
    },
    [channelLabelOverrides]
  );
  const agentControlMeasurementContext = useMemo(
    () => ({
      getLiveMeasurement: meterRuntime.getLiveMeasurement,
      subscribeLiveMeasurement: meterRuntime.subscribeLiveMeasurement,
      getChannelLabels: measurementChannelLabels,
      liveState: meterRuntime.liveLifecycle,
      vectorscopeRequests: analysisRequests.vectorscope,
      dialogueActive: dialogueGating,
    }),
    [
      analysisRequests.vectorscope,
      dialogueGating,
      measurementChannelLabels,
      meterRuntime.getLiveMeasurement,
      meterRuntime.subscribeLiveMeasurement,
      meterRuntime.liveLifecycle,
    ]
  );

  const visualCaptureSurfaces = useVisualCaptureSurfaces({
    workspace: workspaceState,
    dockEdge: docked ? dockEdge : null,
  });
  const agentControlVisual = useMemo(
    () => ({
      platformCapabilities,
      getRuntime: () => visualRuntimeRef.current,
      settle: (target, options) => {
        if (
          ["dockHeader", "dockEditor", "dockUpdate", "dockImport", "dockSettings"].includes(
            target.kind
          )
        ) {
          return settleDockAccessory(target, visualRuntimeRef.current, options);
        }
        if (windowVisibleRef.current === false) throw { reason: "windowHidden" };
        return visualCaptureSurfaces.settle(target, {
          ...options,
          reveal: options.revealRequested ? null : () => revealVisualWindow(),
        });
      },
      prepareRecording: async () => {
        if (windowVisibleRef.current === false) return false;
        const geometry = await readWindowGeometry().catch(() => null);
        if (geometry?.minimized !== true) return false;
        // On macOS, raising during deminiaturization can leave WebKit hidden. Ask AppKit to
        // restore and raise as one operation, then leave it to the native completion observer.
        const revealRequested = platformCapabilities?.platform === "macos";
        await revealVisualWindow({ raise: revealRequested });
        return revealRequested;
      },
      watchRecordingRender: (recordingId) =>
        watchRecordingRender({
          isMinimized: async () => (await readWindowGeometry())?.minimized === true,
          report: (rendering) =>
            updateVisualRecordingRenderState({ recordingId, rendering }).catch(() => undefined),
        }),
      captureScreenshot: captureVisualScreenshot,
      captureDisplayScreenshot,
      getHardwareDisplayInfo,
      startRecording: startVisualRecording,
      inspectRecording: inspectVisualRecording,
      stopRecording: stopVisualRecording,
      updateRecordingGeometry: updateVisualRecordingGeometry,
      updateRecordingAudioState: updateVisualRecordingAudioState,
      subscribe: visualCaptureSurfaces.subscribe,
      setRecordingState,
    }),
    [platformCapabilities, setRecordingState, visualCaptureSurfaces, visualRuntimeRef]
  );

  useAgentControlBridge({
    enabled:
      runtime.available === true &&
      (enabled || isParticipantInstance()) &&
      platformCapabilities !== null,
    runtime,
    visual: agentControlVisual,
    analysisContext: agentControlAnalysisContext,
    measurementContext: agentControlMeasurementContext,
    workspace: workspaceState,
    replaceWorkspace,
    resetWorkspace,
    setPanelControlsForPanel,
    desktopActions: {
      addPanel,
      confirmPinnedAdd,
      docked,
      stats: loudnessProfileStats,
      retryAutostart: settings.autostartReady === false ? settings.retryAutostart : null,
      screenConnection,
      screen: ownHardwareDisplayStatus,
      firmware: firmwareControls,
    },
    renamePanel,
    waitForWorkspacePersistenceEnqueue,
    settings: agentControlSettings,
    settingsContext: agentControlSettingsContext,
    applySettings: applyAgentControlSettings,
    transport: agentControlTransport,
    transportContext: {
      requestedTimestampMs,
      docked,
      deviceTransitioning: meterRuntime.liveDeviceTransition !== null,
      historyAvailable: agentControlAnalysisContext.historyAvailable,
      historyMaxOffsetSec: agentControlAnalysisContext.historyMaxOffsetSec,
    },
    executeTransport: executeAgentControlTransport,
    uiNavigation,
    editorDraft,
    developmentFixtures,
    developmentPerformance,
    developmentUpdate,
    windowControl,
    trayControl,
    workbenchControl,
    updateControl,
    pointerControl,
    device: agentControlDevice,
    presets,
    loudnessProfile,
    hasLoudnessReference: Number.isFinite(loudnessProfile.referenceLufs),
    customThemes: settings.customThemes,
    theme: { control: settings.themeControl, state: settings.themeControl.readState() },
    viewContext: agentControlViewContext,
    dock: agentControlDock,
    dockContext: {
      sharedFrequencyViewport: workspaceState.axisViewports.frequency,
      platform: runtime.platform,
      ...agentControlAnalysisContext,
      sourceMode,
      activeEditors: activeBlockingEditors,
      readDockEntryBlockingEditors: () =>
        getSceneOperationBlockers?.("dock.enter") ?? activeBlockingEditors,
      transitioning: dockTransitioning,
      readMonitorInventory,
    },
    executeDock: executeDockForControl,
  });
  return null;
}

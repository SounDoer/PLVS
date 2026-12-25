import { useWebDisplayHost } from "../hooks/useWebDisplayHost.js";
import { useEffect } from "react";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { useSharedTimeViewport } from "./useSharedTimeViewport.js";
import { useDock } from "../dock/DockContext.jsx";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { useHistoryPerformanceHarness } from "../dev/useHistoryPerformanceHarness.js";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import { useDisplaySnapshot, useFileDisplay } from "../runtime/DisplaySnapshotContext.jsx";
import {
  useMeterDisplayState,
  useMeterRuntime,
  useMeterRuntimeAssembly,
} from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDisplayData } from "./useDisplayData.js";

export function usePanelRuntimeData(panelPresentation, fileHistoryStatus = null) {
  const meterRuntime = useMeterRuntime();
  const { sourceMode, running } = meterRuntime;
  const { selectedOffset, setSelectedOffset, selectSnapshot } = useMeterDisplayState();
  const { display, routing } = useMeterRuntimeAssembly();
  const { state: workspaceState } = useWorkspaceStore();
  const { sharedTimeViewport, setHistoryWindowSec, setHistoryOffsetSec } = useSharedTimeViewport();
  const { docked, dockTransitioning } = useDock();
  const { resolvedThemeId, historyRetentionSec, interfaceSize } = useAppSettings();
  const loudnessProfile = useLoudnessProfile();
  const {
    vectorscopeResetEpoch,
    stereoMapResetEpoch,
    measurementResetEpoch,
    displayDialogueDetection,
  } = useSourceActions();
  const { analysisRequests, peakLabelContext, vectorscopePairOptions, spectrumChannelOptions } =
    useAnalysisSession();

  useHistoryPerformanceHarness({
    analysisRequests,
    intakeRef: routing.intakeRef,
    setAudio: display.setAudio,
  });

  const canResetPeaks =
    sourceMode === "live" &&
    meterRuntime.liveLifecycle === "running" &&
    !meterRuntime.liveDeviceTransition &&
    selectedOffset < 0;
  const file = useFileDisplay();

  const { data, spectrumLiveLabel, vectorscopeLiveLabel } = useDisplayData({
    workspaceState,
    panelPresentation,
    docked,
    resolvedThemeId,
    historyRetentionSec,
    sharedTimeViewport,
    loudnessProfile,
    snapshot: useDisplaySnapshot(),
    selectedOffset,
    sourceMode,
    running,
    measurementResetEpoch,
    vectorscopeResetEpoch,
    stereoMapResetEpoch,
    displayDialogueDetection,
    peakLabelContext,
    vectorscopePairOptions,
    spectrumChannelOptions,
    instruments: file?.instruments ?? meterRuntime.liveIntakeRef.current,
    peakRuntime: meterRuntime.liveIntakeRef.current.peakRuntime,
    fileDisplayIntake: routing.fileDisplayIntake,
    getSpectrogramSnapsForKey: routing.getSpectrogramSnapsForKey,
    getVectorscopeHistoryForKey: (key) =>
      routing.intakeRef.current.getVisualVectorscopeHistByKey(key),
    getStereoMapHistoryForKey: (key) => routing.intakeRef.current.getVisualStereoMapHistByKey(key),
    operations: {
      setSelectedOffset,
      selectSnapshot,
      setHistoryWindowSec,
      setHistoryOffsetSec,
      onResetTpMax: canResetPeaks ? meterRuntime.resetLiveTruePeakMax : null,
      onResetSamplePeakMax: canResetPeaks ? meterRuntime.resetLiveSamplePeakMax : null,
    },
  });
  const { intakeRef } = routing;
  useEffect(() => {
    intakeRef.current.setCurrentChannelMetadata({
      frequencyLabel: spectrumLiveLabel,
      vectorscopePairLabel: vectorscopeLiveLabel,
    });
  }, [intakeRef, spectrumLiveLabel, vectorscopeLiveLabel]);

  useWebDisplayHost(
    fileHistoryStatus ? { ...data, fileHistoryStatus } : data,
    workspaceState,
    interfaceSize,
    docked || dockTransitioning || !!fileHistoryStatus
  );
  return data;
}

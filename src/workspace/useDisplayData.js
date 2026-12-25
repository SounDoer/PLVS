import { useMemo, useCallback } from "react";
import { useFileViewInstruments } from "../runtime/useFileViewInstruments.js";
import { liveHistoryWindowSec } from "../math/historyMath.js";
import { getPanelControls } from "./panelControlInstances.js";
import { useLoudnessHistory } from "../hooks/useLoudnessHistory.js";
import { normalizePanelControls } from "../lib/panelControls.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { spectrumViewLegend } from "../math/spectrumChannelViewOptions.js";
import { formatVectorscopePairLabel } from "../math/vectorscopePairMath.js";
// A reader supplies a resolved view, never the application or a measurement controller.
// Only the desktop adapter can offer guarded operations and persist channel metadata.
export function useDisplayData({
  workspaceState,
  panelPresentation,
  docked,
  resolvedThemeId,
  historyRetentionSec,
  sharedTimeViewport,
  loudnessProfile,
  snapshot,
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
  instruments: hostInstruments,
  independentFileDisplay = null,
  peakRuntime,
  fileDisplayIntake,
  getSpectrogramSnapsForKey,
  getVectorscopeHistoryForKey,
  getStereoMapHistoryForKey,
  operations = null,
}) {
  const {
    setSelectedOffset,
    selectSnapshot,
    setHistoryWindowSec,
    setHistoryOffsetSec,
    onResetTpMax,
    onResetSamplePeakMax,
  } = operations ?? {};
  const fileView = useFileViewInstruments(
    independentFileDisplay ? snapshot : null,
    independentFileDisplay,
    { spectrumChannelOptions, peakLabelContext }
  );
  const instruments = fileView ?? hostInstruments;
  const normalizedPanelControls = useMemo(() => {
    const firstPanelId = workspaceState.panelOrder.find((id) => workspaceState.panelsById[id]);
    return normalizePanelControls(
      firstPanelId ? getPanelControls(workspaceState, firstPanelId) : undefined
    );
  }, [workspaceState]);
  const referenceLufs = loudnessProfile.referenceLufs;
  // Only the two metrics the history chart draws can tint their traces; split them out here so the
  // panel and the dock read the same rules from one place.
  const loudnessTraceRules = useMemo(() => {
    const rules = loudnessProfile.document?.rules ?? [];
    return {
      momentary: rules.filter((rule) => rule.metricId === "momentary"),
      shortTerm: rules.filter((rule) => rule.metricId === "shortTerm"),
    };
  }, [loudnessProfile.document]);

  const vectorscopePairUi = normalizedPanelControls.vectorscopePair;
  const spectrumChannelUi = normalizedPanelControls.spectrumChannel;
  const spectrumViewUi = normalizedPanelControls.spectrumView;

  const {
    frozenHistorySec,
    histSourceList,
    targetTimestampMs,
    visualTimestampMs,
    loudnessDisplayIndex,
    waveformHistoryIndex,
    waveformBlocks,
    livePeakFrames,
    visualWaveformHist,
    frequencyMarkerIndex,
    displayAudio,
    snapshotPlaybackMax,
    hasHistoryData,
    correlation,
    channelMetadata,
    snapshotSpectrumByKey,
    resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey,
    channelCount,
  } = snapshot;

  const { historyChartInteractive, totalSamples, statsMetrics } = useLoudnessHistory({
    histSourceList,
    hasHistoryData,
    running,
    displayAudio,
    referenceLufs,
  });

  const hasTpMaxValue = Number.isFinite(displayAudio?.tpMax);
  const spectrumValueKey =
    spectrumChannelUi.type === "pair"
      ? `p-${spectrumChannelUi.x}-${spectrumChannelUi.y}`
      : `s-${spectrumChannelUi.ch}`;
  const spectrumLiveLabel =
    spectrumChannelOptions.find((o) => o.key === spectrumValueKey)?.label ??
    spectrumChannelOptions[0]?.label ??
    "L/R";
  const vectorscopeChannelLabels = useMemo(
    () => getPeakMeterChannelLabels(channelCount >= 2 ? channelCount : 2, peakLabelContext),
    [channelCount, peakLabelContext]
  );
  const vectorscopeLiveLabel = formatVectorscopePairLabel({
    x: vectorscopePairUi.x,
    y: vectorscopePairUi.y,
    channelLabels: vectorscopeChannelLabels,
  });
  const vectorscopeDisplayLabel = channelMetadata?.vectorscopePairLabel ?? vectorscopeLiveLabel;

  const captureCurrentSnapshot = useCallback(() => {
    if (!historyChartInteractive || totalSamples <= 0) return;
    setSelectedOffset?.(0);
  }, [historyChartInteractive, totalSamples, setSelectedOffset]);

  const spectrumViewLegendValue = useMemo(
    () => spectrumViewLegend(spectrumViewUi, spectrumChannelUi, vectorscopeChannelLabels),
    [spectrumViewUi, spectrumChannelUi, vectorscopeChannelLabels]
  );
  const panelChromeData = useMemo(
    () => ({
      hidePanelHeaders: panelPresentation.workspace.hidePanelHeaders,
      hideAxesAndLabels: panelPresentation[docked ? "dock" : "workspace"].hideAxesAndLabels,
      docked,
      channelCount,
      vectorscopePairOptions,
      stereoMapPairOptions: vectorscopePairOptions,
      stereoMapPairDisplayLabel: vectorscopeDisplayLabel,
      spectrumChannelOptions,
      spectrumViewLegend: spectrumViewLegendValue,
    }),
    [
      panelPresentation,
      docked,
      channelCount,
      vectorscopePairOptions,
      vectorscopeDisplayLabel,
      spectrumChannelOptions,
      spectrumViewLegendValue,
    ]
  );

  const frameData = {
    // Peak
    displayAudio,
    snapshotPlaybackMax,
    measurementResetEpoch,
    peakRuntime,
    livePanelPeaks: instruments?.livePanelPeaks ?? null,
    liveSpectrumHolds: instruments?.liveSpectrumHolds ?? null,
    peakFrozen: selectedOffset >= 0 || sourceMode === "file",
    hasTpMaxValue,
    onResetTpMax,
    onResetSamplePeakMax,
    // Vectorscope
    correlation,
    vectorscopePairX: vectorscopePairUi.x,
    vectorscopePairY: vectorscopePairUi.y,
    channelCount,
    peakLabelContext,
    resolvedThemeId,
    spectrumChannelOptions,
  };
  const historyOff = sourceMode === "live" && selectedOffset < 0 && historyRetentionSec === 0;
  // Settings can change before the intake resets. Only the separate rolling
  // buffer can supply Off charts. Bind its spectrum lookup to the same rows.
  const owner = snapshot.intake ?? hostInstruments;
  const rolling = historyOff ? owner?.displayHistory : null;
  const rollingLive =
    !!rolling && rolling !== owner && rolling.getLoudnessHistory() === histSourceList;
  const historyData = {
    selectedOffset,
    selectedMediaTimestampMs: targetTimestampMs,
    visualTimestampMs,
    setSelectedOffset,
    selectSnapshot,
    // The Time Range settings row edits the viewport these describe. It reads the effective values
    // rather than the stored window, because those are what the axis labels are built from.
    sourceMode,
    fileDisplayIntake: sourceMode === "file" ? fileDisplayIntake : null,
    historyOff,
    rollingLive,
    historyMaxWindowSec: liveHistoryWindowSec(historyRetentionSec, frozenHistorySec),
    historyWindowSec: sharedTimeViewport.windowSec,
    historyOffsetSec: sharedTimeViewport.offsetSec,
    setHistoryWindowSec,
    setHistoryOffsetSec,
    running,
    referenceLufs,
    momentaryRules: loudnessTraceRules.momentary,
    shortTermRules: loudnessTraceRules.shortTerm,
    hasHistoryData,
    readOnly: !operations,
    historyChartInteractive: !!operations && historyChartInteractive,
    captureCurrentSnapshot: operations ? captureCurrentSnapshot : undefined,
    frequencyMarkerIndex,
    totalSamples,
    histSourceList,
    loudnessDisplayIndex,
    waveformHistoryIndex,
    waveformBlocks,
    livePeakFrames,
    visualWaveformHist,
    snapshotSpectrumByKey,
    resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey,
    getVectorscopeHistoryForKey,
    getStereoMapHistoryForKey,
    vectorscopeResetEpoch,
    stereoMapResetEpoch,
    getSpectrogramSnapsForKey: rollingLive
      ? (key) => rolling.getSpectrogramSnapsForKey(key)
      : getSpectrogramSnapsForKey,
  };
  // frameData/historyData change at frame/history-sample rate by nature, so memoizing
  // them buys nothing; the low-frequency layers are metricsData (below), panelChromeData
  // and the memoized runtime object in MeterRuntimeContext.
  const dialogueOffHint =
    displayDialogueDetection !== false
      ? undefined
      : sourceMode === "file"
        ? "Dialogue Detection is off for this file. Enable it in the File toolbar and analyze the file again."
        : "Live Dialogue Detection is off. Turn it on in System Settings to measure this metric.";
  const dialogueActiveNow = displayAudio?.dialogueActiveNow ?? false;
  const metricsData = useMemo(
    () => ({ statsMetrics, dialogueActiveNow, dialogueOffHint }),
    [statsMetrics, dialogueActiveNow, dialogueOffHint]
  );
  return {
    data: {
      frameData,
      historyData,
      metricsData,
      panelChromeData,
      workspacePresentation: panelPresentation.workspace,
      profile: loudnessProfile.document ?? null,
    },
    spectrumLiveLabel,
    vectorscopeLiveLabel,
  };
}

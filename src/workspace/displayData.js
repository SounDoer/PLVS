import { buildStatsMetrics, loudnessTraceRules } from "../lib/statsCatalog.js";
import { liveHistoryWindowSec } from "../math/historyMath.js";
import { getPanelControls } from "./panelControlInstances.js";
import { normalizePanelControls } from "../lib/panelControls.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { spectrumViewLegend } from "../math/spectrumChannelViewOptions.js";
import { formatVectorscopePairLabel } from "../math/vectorscopePairMath.js";

// Cache one result per selector and per reader. Never retain a frame, a history
// owner or an operation in the cache. In particular, a stable chrome object
// lets a publisher keep its accepted baseline between audio observations.
function remember(derive) {
  let previous, result;
  return (...args) => {
    if (!previous || args.some((value, i) => !Object.is(previous[i], value))) {
      result = derive(...args);
      previous = args;
    }
    return result;
  };
}

export function createDisplayData() {
  const firstControls = remember((workspaceState) => {
    const firstPanelId = workspaceState.panelOrder.find((id) => workspaceState.panelsById[id]);
    return normalizePanelControls(
      firstPanelId ? getPanelControls(workspaceState, firstPanelId) : undefined
    );
  });
  const traces = remember(loudnessTraceRules);
  const labels = remember((count, context) =>
    getPeakMeterChannelLabels(Math.max(2, count), context)
  );
  const legend = remember(spectrumViewLegend);
  const chrome = remember(
    (
      panelPresentation,
      docked,
      channelCount,
      vectorscopePairOptions,
      vectorscopeDisplayLabel,
      spectrumChannelOptions,
      spectrumViewLegendValue
    ) => ({
      hidePanelHeaders: panelPresentation.workspace.hidePanelHeaders,
      hideAxesAndLabels: panelPresentation[docked ? "dock" : "workspace"].hideAxesAndLabels,
      docked,
      channelCount,
      vectorscopePairOptions,
      stereoMapPairOptions: vectorscopePairOptions,
      stereoMapPairDisplayLabel: vectorscopeDisplayLabel,
      spectrumChannelOptions,
      spectrumViewLegend: spectrumViewLegendValue,
    })
  );
  const metrics = remember((statsMetrics, dialogueActiveNow, dialogueOffHint) => ({
    statsMetrics,
    dialogueActiveNow,
    dialogueOffHint,
  }));

  return function displayData(
    {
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
      peakRuntime,
      fileDisplayIntake,
      getSpectrogramSnapsForKey,
      getVectorscopeHistoryForKey,
      getStereoMapHistoryForKey,
      operations = null,
    },
    {
      fileView = null,
      historyChartInteractive = false,
      captureCurrentSnapshot = undefined,
      statsMetrics = undefined,
    } = {}
  ) {
    const {
      setSelectedOffset,
      selectSnapshot,
      setHistoryWindowSec,
      setHistoryOffsetSec,
      onResetTpMax,
      onResetSamplePeakMax,
    } = operations ?? {};

    const instruments = fileView ?? hostInstruments;
    const normalizedPanelControls = firstControls(workspaceState);
    const referenceLufs = loudnessProfile.referenceLufs;
    const traceRules = traces(loudnessProfile.document);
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

    const totalSamples = histSourceList.length;
    const hasTpMaxValue = Number.isFinite(displayAudio?.tpMax);
    const spectrumValueKey =
      spectrumChannelUi.type === "pair"
        ? `p-${spectrumChannelUi.x}-${spectrumChannelUi.y}`
        : `s-${spectrumChannelUi.ch}`;
    const spectrumLiveLabel =
      spectrumChannelOptions.find((o) => o.key === spectrumValueKey)?.label ??
      spectrumChannelOptions[0]?.label ??
      "L/R";
    const vectorscopeChannelLabels = labels(channelCount, peakLabelContext);
    const vectorscopeLiveLabel = formatVectorscopePairLabel({
      x: vectorscopePairUi.x,
      y: vectorscopePairUi.y,
      channelLabels: vectorscopeChannelLabels,
    });
    const vectorscopeDisplayLabel = channelMetadata?.vectorscopePairLabel ?? vectorscopeLiveLabel;

    const spectrumViewLegendValue = legend(
      spectrumViewUi,
      spectrumChannelUi,
      vectorscopeChannelLabels
    );
    const panelChromeData = chrome(
      panelPresentation,
      docked,
      channelCount,
      vectorscopePairOptions,
      vectorscopeDisplayLabel,
      spectrumChannelOptions,
      spectrumViewLegendValue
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
      ...traceRules,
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
    const dialogueOffHint =
      displayDialogueDetection !== false
        ? undefined
        : sourceMode === "file"
          ? "Dialogue Detection is off for this file. Enable it in the File toolbar and analyze the file again."
          : "Live Dialogue Detection is off. Turn it on in System Settings to measure this metric.";
    const dialogueActiveNow = displayAudio?.dialogueActiveNow ?? false;

    const metricsData = metrics(
      statsMetrics ?? buildStatsMetrics(displayAudio),
      dialogueActiveNow,
      dialogueOffHint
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
  };
}

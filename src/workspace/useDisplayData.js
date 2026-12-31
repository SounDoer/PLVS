import { useMemo, useCallback } from "react";
import { useFileViewInstruments } from "../runtime/useFileViewInstruments.js";
import { useLoudnessHistory } from "../hooks/useLoudnessHistory.js";
import { createDisplayData } from "./displayData.js";

// The React adapter owns File instrument recovery and guarded UI actions.
export function useDisplayData(inputs) {
  const {
    snapshot,
    independentFileDisplay,
    spectrumChannelOptions,
    peakLabelContext,
    running,
    loudnessProfile,
  } = inputs;
  const { histSourceList, hasHistoryData, displayAudio } = snapshot;
  const setSelectedOffset = inputs.operations?.setSelectedOffset;
  const referenceLufs = loudnessProfile.referenceLufs;
  const fileView = useFileViewInstruments(
    independentFileDisplay ? snapshot : null,
    independentFileDisplay,
    { spectrumChannelOptions, peakLabelContext }
  );
  const { historyChartInteractive, totalSamples, statsMetrics } = useLoudnessHistory({
    histSourceList,
    hasHistoryData,
    running,
    displayAudio,
    referenceLufs,
  });

  const captureCurrentSnapshot = useCallback(() => {
    if (!historyChartInteractive || totalSamples <= 0) return;
    setSelectedOffset?.(0);
  }, [historyChartInteractive, totalSamples, setSelectedOffset]);

  const project = useMemo(() => createDisplayData(), []);
  return project(inputs, {
    fileView,
    historyChartInteractive,
    captureCurrentSnapshot,
    statsMetrics,
  });
}

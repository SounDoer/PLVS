import { useMemo } from "react";
import { deriveDisplayAnalysis } from "./appRuntimeDerivations.js";
import { displayFooter } from "./displayPresentation.js";
import { displayFileSummary } from "../lib/fileSummaryPresentation.js";
import { useMeterRuntime } from "./MeterRuntimeContext.jsx";
import { useSourceActions } from "./SourceActionsContext.jsx";
import { useAnalysisSession } from "./AnalysisSessionContext.jsx";
import { useAppSettings } from "../settings/SettingsContext.jsx";

// Host only. Neither moving the cursor nor receiving another audio frame
// should replace the labels, recompute a report or invalidate a baseline.
export function useDisplayLabels(display, presets, sourceLabel, showSummary) {
  const { sourceMode, activeFileId, analyzingFileId, preparingFileId } = useMeterRuntime();
  const { fileSession, currentFileAnalysisSettings } = useSourceActions();
  const {
    analysisRequests: desktopRequests,
    channelCount,
    spectrumChannelOptions,
    peakLabelContext,
  } = useAnalysisSession();
  const { fileSummaryMetrics } = useAppSettings();
  const { followDesktop, profileDocument, presetId, autoHideControls } = display ?? {};
  const { list, activeId, dirty } = presets ?? {};
  const footer = useMemo(
    () =>
      displayFooter({ followDesktop, profileDocument, presetId, sourceMode }, sourceLabel, {
        list,
        activeId,
        dirty,
      }),
    [sourceMode, followDesktop, profileDocument, presetId, sourceLabel, list, activeId, dirty]
  );
  const needsSummary = !!display && sourceMode === "file" && showSummary;
  // The reader's requests describe Live. Resolve the accepted Preset against
  // the selected file's channels, just as its browsing panels do.
  const workspace = needsSummary && !followDesktop ? display.requestedWorkspace : null;
  const analysisRequests = useMemo(
    () =>
      workspace
        ? deriveDisplayAnalysis(workspace, {
            channelCount,
            spectrumChannelOptions,
            peakLabelContext,
          }).requests
        : desktopRequests,
    [workspace, channelCount, spectrumChannelOptions, peakLabelContext, desktopRequests]
  );
  const summary = useMemo(
    () =>
      needsSummary
        ? displayFileSummary({
            fileSession,
            activeFileId,
            analyzingFileId: preparingFileId ?? analyzingFileId,
            currentSettings: {
              ...currentFileAnalysisSettings(),
              requests: analysisRequests,
            },
            summaryMetrics: fileSummaryMetrics,
          })
        : null,
    [
      needsSummary,
      fileSession,
      activeFileId,
      preparingFileId,
      analyzingFileId,
      currentFileAnalysisSettings,
      analysisRequests,
      fileSummaryMetrics,
    ]
  );

  return useMemo(
    () => ({ footer, summary, autoHideControls }),
    [footer, summary, autoHideControls]
  );
}

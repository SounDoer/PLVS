import { useMemo } from "react";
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
  const { analysisRequests } = useAnalysisSession();
  const { fileSummaryMetrics } = useAppSettings();
  const { followDesktop, profileDocument, presetId, autoHideControls } = display ?? {};
  const { list, activeId, dirty } = presets ?? {};
  const footer = useMemo(
    () =>
      displayFooter({ followDesktop, profileDocument, presetId }, sourceLabel, {
        list,
        activeId,
        dirty,
      }),
    [followDesktop, profileDocument, presetId, sourceLabel, list, activeId, dirty]
  );
  const needsSummary = !!display && sourceMode === "file" && showSummary;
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

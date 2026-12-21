import { dismissOnHeaderPress } from "../lib/popoverDismissal.js";
import { TruncatingLabel } from "./TruncatingLabel.jsx";
import { MiddleTruncatedText } from "./MiddleTruncatedText.jsx";
import { useCallback } from "react";
import { MeterRuntimeEngines } from "../runtime/MeterRuntimeEngines.jsx";
import { AppHeader } from "./AppHeader.jsx";
import { FileAnalysisSummary } from "./FileAnalysisSummary.jsx";
import { FileDropOverlay } from "./FileDropOverlay.jsx";
import { SplitLayout } from "../workspace/SplitLayout.jsx";
import { DragProvider } from "../workspace/DragContext.jsx";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { DockStrip } from "../dock/DockStrip.jsx";
import { RecordingIndicator } from "./RecordingIndicator.jsx";
import { Button } from "./ui/button.jsx";
import {
  FOOTER_DIVIDER,
  FOOTER_LABEL,
  FOOTER_VALUE,
  SHELL_BOTTOM_REVEAL_HOT_ZONE,
  SHELL_FOOTER,
  SHELL_FOOTER_OVERLAY,
  SHELL_INNER,
  SHELL_INNER_FOCUS,
  SHELL_PAGE,
  SHELL_TOP_REVEAL_HOT_ZONE,
} from "@/lib/shellLayout";

/**
 * @param {{
 *   historyState: { sourceMode: string, selectedOffset: number },
 *   runtimeEnginesProps: Parameters<typeof MeterRuntimeEngines>[0] | null,
 *   fileDropProps: Parameters<typeof FileDropOverlay>[0] | null,
 *   focusView: import("../lib/focusView.js").FocusView,
 *   focusControlsVisible: boolean,
 *   footerVisible: boolean,
 *   shellHandlers: Record<"leaveWindow" | "showFooter" | "hideFooterLater" | "hideFocusControlsLater" | "showFocusControls" | "handleWindowDrag" | "releaseFocusControlsHold", (...args: any[]) => any>,
 *   headerProps: Parameters<typeof AppHeader>[0],
 *   showFileAnalysisResult: boolean,
 *   fileHistoryRestore?: { pending: boolean, disabled: boolean, onRestore: () => void } | null,
 *   fileSummaryProps: Parameters<typeof FileAnalysisSummary>[0] | null,
 *   footer: { sourceLabel: string, loudnessProfileName: string | null, activePresetName: string | null },
 *   docked?: boolean,
 *   dockProps?: Omit<Parameters<typeof DockStrip>[0], "recordingState"> | null,
 *   children?: import("react").ReactNode,
 *   settingsOverlays?: import("react").ReactNode,
 *   recordingState?: string | null,
 * }} props
 */
export function AppShell({
  historyState,
  runtimeEnginesProps,
  fileDropProps,
  focusView,
  focusControlsVisible,
  footerVisible,
  shellHandlers,
  headerProps,
  showFileAnalysisResult,
  fileHistoryRestore = null,
  fileSummaryProps,
  footer,
  docked = false,
  dockProps = null,
  children,
  settingsOverlays = null,
  recordingState = null,
}) {
  const autoHideControls = focusView.autoHideControls;
  const controlsVisible = !autoHideControls || focusControlsVisible;
  const { moveTab, addPanelAt } = useWorkspaceStore();
  const onDrop = useCallback(
    (payload, drop) =>
      payload.kind === "move" ? moveTab(payload.id, drop) : addPanelAt(payload.moduleId, drop),
    [moveTab, addPanelAt]
  );

  // Engines and settings stay mounted across form changes. The settings host
  // decides where its content can be shown.
  // Other dialogs (children) remain normal-form only.
  return (
    <>
      {settingsOverlays}
      {runtimeEnginesProps ? <MeterRuntimeEngines {...runtimeEnginesProps} /> : null}
      {docked ? (
        <DockStrip {...dockProps} recordingState={recordingState} />
      ) : (
        <>
          {fileDropProps ? <FileDropOverlay {...fileDropProps} /> : null}
          <div
            data-visual-capture-surface="main"
            data-visual-capture-ready="true"
            data-history={
              historyState.selectedOffset >= 0 && historyState.sourceMode !== "file"
                ? ""
                : undefined
            }
            className={SHELL_PAGE}
          >
            <DragProvider onDrop={onDrop}>
              <div
                className={autoHideControls ? SHELL_INNER_FOCUS : SHELL_INNER}
                onPointerLeave={autoHideControls ? shellHandlers.leaveWindow : undefined}
              >
                {autoHideControls ? (
                  <div
                    className={SHELL_TOP_REVEAL_HOT_ZONE}
                    onPointerEnter={shellHandlers.showFocusControls}
                    onPointerLeave={shellHandlers.hideFocusControlsLater}
                    onPointerDown={(event) => {
                      dismissOnHeaderPress(event);
                      shellHandlers.handleWindowDrag(event);
                    }}
                    onPointerUp={shellHandlers.releaseFocusControlsHold}
                    onPointerCancel={shellHandlers.releaseFocusControlsHold}
                  />
                ) : null}
                {controlsVisible ? <AppHeader {...headerProps} /> : null}

                {showFileAnalysisResult ? (
                  <div
                    className={
                      autoHideControls
                        ? "absolute left-[var(--ui-space-1)] right-[var(--ui-space-1)] top-[calc(var(--ui-space-1)+2.75rem)] z-30"
                        : "shrink-0"
                    }
                    onPointerEnter={autoHideControls ? shellHandlers.showFocusControls : undefined}
                    onPointerLeave={
                      autoHideControls ? shellHandlers.hideFocusControlsLater : undefined
                    }
                  >
                    {fileSummaryProps ? <FileAnalysisSummary {...fileSummaryProps} /> : null}
                  </div>
                ) : null}

                {fileHistoryRestore ? (
                  <main
                    data-visual-capture-surface="workspace"
                    data-visual-capture-ready="true"
                    className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[var(--ui-space-1)] px-4 text-center text-[length:var(--ui-font-m)] text-muted-foreground"
                  >
                    <p role="status">
                      {fileHistoryRestore.pending
                        ? "Preparing browsing history…"
                        : "Browsing history was released to free memory. Whole-file results are still available."}
                    </p>
                    <Button
                      variant="secondary"
                      data-ui-target="file-history:restore"
                      disabled={fileHistoryRestore.disabled}
                      onClick={fileHistoryRestore.onRestore}
                    >
                      Restore History
                    </Button>
                  </main>
                ) : (
                  <SplitLayout />
                )}

                {!autoHideControls || footerVisible ? (
                  <footer
                    className={autoHideControls ? SHELL_FOOTER_OVERLAY : SHELL_FOOTER}
                    onPointerEnter={autoHideControls ? shellHandlers.showFooter : undefined}
                    onPointerLeave={autoHideControls ? shellHandlers.hideFooterLater : undefined}
                  >
                    <span className={FOOTER_LABEL}>Source</span>
                    <TruncatingLabel className={FOOTER_VALUE} text={footer.sourceLabel} />
                    {/* Which regime you are monitoring under is the fact worth a permanent slot;
                      the reference value is already drawn on the chart as the line it describes.
                      Labelled Loudness, not Profile: that word belongs to Configuration Profile,
                      and this item sits directly beside Preset. */}
                    {footer.loudnessProfileName ? (
                      <>
                        <div className={FOOTER_DIVIDER} />
                        <span className={FOOTER_LABEL}>Loudness</span>
                        <MiddleTruncatedText
                          className={FOOTER_VALUE}
                          text={footer.loudnessProfileName}
                        />
                      </>
                    ) : null}
                    {footer.activePresetName ? (
                      <>
                        <div className={FOOTER_DIVIDER} />
                        <span className={FOOTER_LABEL}>Preset</span>
                        <MiddleTruncatedText
                          className={FOOTER_VALUE}
                          text={footer.activePresetName}
                        />
                      </>
                    ) : null}
                  </footer>
                ) : null}
                {autoHideControls ? (
                  <div
                    className={SHELL_BOTTOM_REVEAL_HOT_ZONE}
                    onPointerEnter={shellHandlers.showFooter}
                    onPointerLeave={shellHandlers.hideFooterLater}
                  />
                ) : null}
              </div>
            </DragProvider>

            {children}
            <RecordingIndicator state={recordingState} />
          </div>
        </>
      )}
    </>
  );
}

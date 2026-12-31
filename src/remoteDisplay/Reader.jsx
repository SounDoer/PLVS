import { useEffect, useMemo, useRef } from "react";
import { startDisplayPublisher } from "../ipc/webDisplayHost.js";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import { useFileDisplay } from "../runtime/DisplaySnapshotContext.jsx";
import { useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import { displayReaderSettings } from "../runtime/displayPreset.js";
import { displayReaderInputs, fileDisplayInputs } from "../runtime/displayReaderInputs.js";
import { useDisplayLabels } from "../runtime/useDisplayLabels.js";
import { displayTransport } from "../runtime/displayPresentation.js";
import { useDisplayReader } from "../runtime/useDisplayReader.js";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDisplayData } from "../workspace/useDisplayData.js";

export function Reader({
  selected,
  profiles,
  desktop = null,
  connection = selected?.presetId,
  memory = null,
  send,
  personal = null,
  dashboard = null,
}) {
  const { historyRetentionSec, channelLabelOverrides, resolvedThemeId, interfaceSize, focusView } =
    useAppSettings();
  const autoHideControls = !selected && focusView?.autoHideControls === true;
  const analysis = useAnalysisSession();
  const overrides = analysis.channelLayoutLocked ? undefined : channelLabelOverrides;
  const settings = useMemo(
    () =>
      displayReaderSettings(
        { ...desktop, autoHideControls, historyRetentionSec, channelLabelOverrides: overrides },
        selected,
        profiles
      ),
    [desktop, selected, profiles, historyRetentionSec, overrides, autoHideControls]
  );
  const { view } = useDisplayReader(connection, settings, memory);
  const { sourceMode, running } = useMeterRuntime();
  const { displayDialogueDetection, measurementResetEpoch } = useSourceActions();
  const file = useFileDisplay();
  if (
    !view ||
    view.display.requestedWorkspace !== settings.workspace ||
    view.display.profileDocument !== settings.profileDocument ||
    view.display.followDesktop !== settings.followDesktop
  )
    return null;
  const context = { ...settings, running, resolvedThemeId, displayDialogueDetection };
  const inputs =
    sourceMode === "file"
      ? fileDisplayInputs(view.display, context, file, analysis, measurementResetEpoch)
      : view.displayAudio && displayReaderInputs(view, context);
  if (!inputs) return null;
  const props = { inputs, interfaceSize, send, personal };
  return dashboard ? (
    <PersonalPublisher {...props} {...dashboard} view={view} />
  ) : (
    <Publisher {...props} />
  );
}

function PersonalPublisher({
  controls,
  presets,
  sourceLabel,
  showSummary,
  view,
  inputs,
  interfaceSize,
  send,
  personal,
}) {
  const labels = useDisplayLabels(view.display, presets, sourceLabel, showSummary);
  const { liveLifecycle, preparingFileId, fileTaskBusy, activeFileSession } = useMeterRuntime();
  const { canClear, fileSession, fileImport } = useSourceActions();
  const { snapshot, selectedOffset, sourceMode } = inputs;
  const fileHistoryStatus =
    sourceMode === "file" && activeFileSession?.historyReleased
      ? preparingFileId === activeFileSession.id
        ? "preparing"
        : "released"
      : null;
  const { authorized, snapshotActive, ...receipt } = controls;
  const readerFrozen = selectedOffset >= 0;
  const transport = displayTransport(
    {
      sourceMode,
      selectedOffset,
      liveLifecycle,
      preparingFileId,
      fileTaskBusy,
      canClear,
      fileSession,
      importing: fileImport.importBusy,
      selectedSnapshotTimeMs: snapshot.selectedSnapshotTimeMs,
      targetTimestampMs: snapshot.targetTimestampMs,
      elapsedMs: snapshot.getElapsedMs?.(),
      readState: view.snapshot?.readState,
    },
    authorized && snapshotActive === readerFrozen
  );
  return (
    <Publisher
      inputs={inputs}
      interfaceSize={interfaceSize}
      send={send}
      personal={personal}
      fileHistoryStatus={fileHistoryStatus}
      dashboard={{ labels, transport, ...receipt }}
    />
  );
}

function Publisher({
  inputs,
  interfaceSize,
  send,
  personal,
  dashboard = null,
  fileHistoryStatus = null,
}) {
  const { data } = useDisplayData(inputs);
  const host = useRef(null);
  useEffect(() => {
    const publisher = startDisplayPublisher(send, personal);
    host.current = publisher;
    return () => publisher.close();
  }, [send, personal]);
  useEffect(() => {
    host.current.update({
      data: fileHistoryStatus ? { ...data, fileHistoryStatus } : data,
      workspace: inputs.workspaceState,
      interfaceSize,
      extent: null,
      dashboard,
    });
  });
  return null;
}

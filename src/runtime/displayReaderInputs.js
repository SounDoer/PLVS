import { effectiveWorkspaceState } from "../analysis/effectiveChannels.js";
import { liveDisplayView } from "./liveDisplayView.js";
import { normalizeAxisViewport } from "../workspace/axisViewports.js";
import { normalizePanelPresentation } from "../lib/panelPresentation.js";

// A changing options identity would force a new display baseline on every frame.
const emptyPairs = [];
const defaultPresentation = normalizePanelPresentation(null);

function presentation(display, settings, workspace, current, instruments) {
  const { profileDocument } = display;
  return {
    workspaceState: workspace,
    panelPresentation: display.panelPresentation ?? defaultPresentation,
    docked: false,
    resolvedThemeId: settings.resolvedThemeId,
    historyRetentionSec: settings.historyRetentionSec,
    sharedTimeViewport: normalizeAxisViewport("time", workspace.axisViewports?.time),
    loudnessProfile: {
      document: profileDocument,
      referenceLufs: profileDocument?.referenceLufs ?? null,
    },
    measurementResetEpoch: current.measurementResetEpoch,
    vectorscopeResetEpoch: current.measurementResetEpoch,
    stereoMapResetEpoch: current.measurementResetEpoch,
    displayDialogueDetection: settings.displayDialogueDetection,
    peakLabelContext: current.peakLabelContext,
    vectorscopePairOptions: emptyPairs,
    spectrumChannelOptions: current.spectrumChannelOptions,
    instruments,
    peakRuntime: instruments?.peakRuntime,
  };
}

// File and Snapshot keep their own channel count while the active input can change.
export function fileDisplayView(file, topology, measurementResetEpoch) {
  return {
    ...file,
    channelCount: file?.channelCount,
    peakLabelContext: topology.peakLabelContext,
    spectrumChannelOptions: topology.spectrumChannelOptions,
    measurementResetEpoch,
  };
}

// File uses the host's already selected result and cursor. Project the accepted
// configuration against File channels without sending any analysis request.
export function fileDisplayInputs(display, settings, file, topology, measurementResetEpoch) {
  if (!file?.intake) return null;
  const { intake } = file;
  const current = fileDisplayView(file, topology, measurementResetEpoch);
  const workspace = effectiveWorkspaceState(display.requestedWorkspace, current);
  return {
    ...presentation(display, settings, workspace, current, file.instruments),
    independentFileDisplay: display.followDesktop ? null : display,
    snapshot: file,
    selectedOffset: file.selectedOffset,
    sourceMode: "file",
    running: false,
    fileDisplayIntake: intake,
    getSpectrogramSnapsForKey: (key) => intake.getSpectrogramSnapsForKey(key),
    getVectorscopeHistoryForKey: (key) => intake.getVisualVectorscopeHistByKey(key),
    getStereoMapHistoryForKey: (key) => intake.getVisualStereoMapHistByKey(key),
  };
}

// Translate an openLiveReader publication without owning its clock, history or cursor.
// Followers may supply the host's panel state separately from the reader's own intake.
export function displayReaderInputs(view, settings, instruments = view.instruments ?? view.intake) {
  const { snapshot, intake, display } = view;
  const source = snapshot?.source;
  const history = intake.displayHistory ?? intake;
  const current = liveDisplayView(view, settings.channelLabelOverrides);
  // Live subscriptions stay on the current input. The selected row may have
  // different channels, so resolve it from the original requested pairs.
  const workspace = snapshot
    ? effectiveWorkspaceState(display.requestedWorkspace, current)
    : display.workspace;
  return {
    ...presentation(display, settings, workspace, current, instruments),
    snapshot: {
      ...current,
      waveformHistoryIndex: snapshot
        ? source?.waveformHistoryIndex
        : history.getWaveformHistoryIndex(),
      frequencyMarkerIndex: snapshot
        ? source?.frequencyMarkerIndex
        : history.getSparseFrequencyChannelMarkers(),
      livePeakFrames: intake.livePeakFrames,
      correlation: snapshot ? snapshot.correlation : view.displayAudio?.correlation,
      channelMetadata: snapshot?.channelMetadata,
      hasHistoryData: current.histSourceList.length > 0,
    },
    selectedOffset: current.selectedOffset,
    sourceMode: "live",
    running: settings.running,
    fileDisplayIntake: null,
    getSpectrogramSnapsForKey: (key) =>
      snapshot ? source?.spectrumByKey?.[key] : intake.getSpectrogramSnapsForKey(key),
    getVectorscopeHistoryForKey: (key) =>
      snapshot ? null : intake.getVisualVectorscopeHistByKey(key),
    getStereoMapHistoryForKey: (key) => (snapshot ? null : intake.getVisualStereoMapHistByKey(key)),
  };
}

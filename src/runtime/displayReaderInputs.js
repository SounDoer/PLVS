import { liveDisplayView } from "./liveDisplayView.js";
import { normalizeAxisViewport } from "../workspace/axisViewports.js";
import { normalizePanelPresentation } from "../lib/panelPresentation.js";

const defaultPresentation = normalizePanelPresentation(null);

// Translate an openLiveReader publication without owning its clock, history or cursor.
// Followers may supply the host's panel state separately from the reader's own intake.
export function displayReaderInputs(view, settings, instruments = view.instruments ?? view.intake) {
  const { snapshot, intake, display } = view;
  const source = snapshot?.source;
  const history = intake.displayHistory ?? intake;
  const current = liveDisplayView(view, settings.channelLabelOverrides);
  const { profileDocument, workspace } = display;
  return {
    workspaceState: workspace,
    panelPresentation: settings.panelPresentation ?? defaultPresentation,
    docked: false,
    resolvedThemeId: settings.resolvedThemeId,
    historyRetentionSec: settings.historyRetentionSec,
    sharedTimeViewport: normalizeAxisViewport("time", workspace.axisViewports?.time),
    loudnessProfile: {
      document: profileDocument,
      referenceLufs: profileDocument?.referenceLufs ?? null,
    },
    snapshot: {
      ...current,
      loudnessDisplayIndex: snapshot
        ? source?.loudnessDisplayIndex
        : history.getLoudnessDisplayIndex(),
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
    measurementResetEpoch: current.measurementResetEpoch,
    vectorscopeResetEpoch: current.measurementResetEpoch,
    stereoMapResetEpoch: current.measurementResetEpoch,
    displayDialogueDetection: settings.displayDialogueDetection,
    peakLabelContext: current.peakLabelContext,
    vectorscopePairOptions: [],
    spectrumChannelOptions: current.spectrumChannelOptions,
    instruments,
    peakRuntime: instruments.peakRuntime,
    fileDisplayIntake: null,
    getSpectrogramSnapsForKey: (key) =>
      snapshot ? source?.spectrumByKey?.[key] : intake.getSpectrogramSnapsForKey(key),
    getVectorscopeHistoryForKey: (key) =>
      snapshot ? null : intake.getVisualVectorscopeHistByKey(key),
    getStereoMapHistoryForKey: (key) => (snapshot ? null : intake.getVisualStereoMapHistByKey(key)),
  };
}

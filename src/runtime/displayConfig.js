import { mergeDockRetainedKeys } from "../dock/dockAnalysisRequest.js";
import {
  spectrumHoldSubscriptions,
  livePanelSubscriptions,
  deriveRetainedAnalysisKeys,
  unionRetainedAnalysisKeys,
} from "../analysis/analysisRequests.js";
import {
  deriveChannelLabelRuntime,
  deriveSpectrumChannelOptions,
  deriveDisplayAnalysis,
} from "./appRuntimeDerivations.js";

export function liveChannelTopology(input, channelLabelOverrides = {}) {
  const { peakLabelContext } = deriveChannelLabelRuntime({ ...input, channelLabelOverrides });
  return {
    channelCount: input.channelCount,
    peakLabelContext,
    spectrumChannelOptions: deriveSpectrumChannelOptions(input.channelCount, peakLabelContext),
  };
}

export function reconcileLivePanels(intake, live, measurementResetEpoch) {
  // Release local subscriptions when a reader starts following host instruments.
  const { peaks, levels } = live
    ? livePanelSubscriptions(live.workspace, live.derived)
    : { peaks: [], levels: [] };
  intake?.livePanelPeaks?.reconcile(peaks);
  intake?.peakRuntime?.reconcile(levels, measurementResetEpoch);
  intake?.liveSpectrumHolds?.reconcile(
    live ? spectrumHoldSubscriptions(live.workspace, live.derived.spectrumRequests) : []
  );
}

// Live and the visible view can have different channel fallbacks during review.
export function retainedDisplayKeys(workspaceState, dockPanelInstances, live, view = live) {
  const { workspace: effectiveWorkspace, dock: effectiveDockPanelInstances } = view;
  return mergeDockRetainedKeys(
    unionRetainedAnalysisKeys(
      unionRetainedAnalysisKeys(
        deriveRetainedAnalysisKeys(workspaceState),
        live.workspace === effectiveWorkspace ? null : deriveRetainedAnalysisKeys(live.workspace)
      ),
      effectiveWorkspace === workspaceState ? null : deriveRetainedAnalysisKeys(effectiveWorkspace)
    ),
    [
      ...dockPanelInstances,
      ...live.dock.filter(
        (panel, index) =>
          panel !== dockPanelInstances[index] && panel !== effectiveDockPanelInstances[index]
      ),
      ...effectiveDockPanelInstances.filter((panel, index) => panel !== dockPanelInstances[index]),
    ]
  );
}

// The Workbench resolves Presets, editor drafts and Profile selection. Keep
// presentation (including the workspace axes) out of native analysis demand.
export function resolveDisplayConfig(
  {
    workspace,
    dockPanels = [],
    docked = false,
    channelLabelOverrides = {},
    profileDocument = null,
    panelPresentation = undefined,
    followDesktop = false,
  },
  format
) {
  const topology = liveChannelTopology(
    {
      channelCount: format?.channels ?? 0,
      autoChannelRoles: format?.roles,
    },
    channelLabelOverrides
  );
  const live = deriveDisplayAnalysis(workspace, topology, dockPanels, docked);
  return {
    ...live,
    followDesktop,
    requestedWorkspace: workspace,
    panelPresentation,
    topology,
    profileDocument,
    retained: retainedDisplayKeys(workspace, dockPanels, live),
  };
}

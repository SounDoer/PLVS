import { dockModuleIdForPanelModuleId, panelModuleIdForDockModuleId } from "../dock/dockLayout.js";
import { normalizeDockModuleControls } from "../dock/dockModuleControls.js";

import { mergeDockRetainedKeys } from "../dock/dockAnalysisRequest.js";
import {
  deriveAnalysisRequests,
  dockPanelIdentity,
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

// A native request can serve multiple panels. Derive subscriptions before
// deduplication so a shared key never removes a Dock panel's own Hold.
export function dockSubscriptions(live, sourceMode = "live") {
  const panelsById = {};
  const panelControlsById = {};
  for (const panel of live.dock) {
    const id = dockPanelIdentity(panel.panelId);
    const moduleId = panelModuleIdForDockModuleId(panel.moduleId);
    const dockId = dockModuleIdForPanelModuleId(moduleId);
    if (!dockId) continue;
    panelsById[id] = { moduleId };
    panelControlsById[id] = normalizeDockModuleControls(dockId, panel.controls);
  }
  const panelOrder = Object.keys(panelsById);
  /** @type {import("../workspace/types.js").WorkspaceState} */
  const state = {
    fullscreenId: null,
    pinnedPanelsById: {},
    panelsById,
    panelControlsById,
    panelOrder,
    tree: { type: "leaf", tabs: panelOrder, activeTab: panelOrder[0] },
    axisViewports: live.workspace.axisViewports,
  };
  const requests = deriveAnalysisRequests(state);
  return {
    ...livePanelSubscriptions(state, requests, sourceMode),
    holds: spectrumHoldSubscriptions(state, requests.spectrumRequests, sourceMode),
  };
}

export function reconcileLivePanels(intake, live, measurementResetEpoch) {
  // Release local subscriptions when a reader starts following host instruments.
  const { peaks, levels } = live
    ? livePanelSubscriptions(live.workspace, live.derived)
    : { peaks: [], levels: [] };
  const holds = live
    ? spectrumHoldSubscriptions(live.workspace, live.derived.spectrumRequests)
    : [];
  if (live?.docked && live.dock.length) {
    const dock = dockSubscriptions(live);
    levels.push(...dock.levels);
    peaks.push(...dock.peaks);
    holds.push(...dock.holds);
  }
  intake?.livePanelPeaks?.reconcile(peaks);
  intake?.peakRuntime?.reconcile(levels, measurementResetEpoch);
  intake?.liveSpectrumHolds?.reconcile(holds);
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
    autoHideControls = false,
    presetId = null,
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
    autoHideControls,
    presetId,
    requestedWorkspace: workspace,
    panelPresentation,
    topology,
    profileDocument,
    retained: retainedDisplayKeys(workspace, dockPanels, live),
  };
}

import { resolveActiveDocument } from "../lib/loudnessProfileCatalog.js";
import { normalizeLoudnessProfileSelection } from "../lib/loudnessProfileNormalize.js";
import { normalizePanelPresentation } from "../lib/panelPresentation.js";
import { sameValue } from "../lib/presetDivergence.js";
import { presetWorkspaceView } from "../lib/presetWorkspaceView.js";
import { SCENE_OPERATIONS, SceneOperationBlockedError } from "../lib/sceneOperations.js";
import { hasKnownModulesOnly } from "../workspace/panelInstances.js";

// Only project fields an extra Workspace can apply. The Library and Desktop
// selection stay with the host. A device never applies window or Dock settings.
function project(preset, profiles) {
  return {
    workspace: presetWorkspaceView(preset),
    autoHideControls: preset.focusView?.autoHideControls === true,
    panelPresentation: normalizePanelPresentation(
      { workspace: preset.panelPresentation?.workspace },
      preset.focusView
    ),
    loudnessProfileActive: normalizeLoudnessProfileSelection(
      preset.loudnessProfileActive,
      profiles
    ),
  };
}

// null means Follow Desktop. An independent view whose Preset was deleted
// retains its current configuration with no association.
export function selectDisplayPreset(id, { list, profiles, blockingEditors = [] }) {
  if (blockingEditors.length)
    throw new SceneOperationBlockedError(SCENE_OPERATIONS.presetApply, blockingEditors);
  if (id === null) return null;
  const preset = list.find((item) => item.id === id);
  if (!preset || !hasKnownModulesOnly(preset)) throw new Error("Display Preset unavailable");
  return apply(preset.id, project(preset, profiles));
}

function apply(presetId, applied) {
  return { presetId, applied, current: structuredClone(applied) };
}

export function displayPresetModified(view) {
  if (!view?.applied) return false;
  // Local enlargement and temporary placement feedback are not Preset edits.
  const workspace = { ...view.current.workspace, fullscreenId: null };
  delete workspace.placementNotice;
  return !sameValue({ ...view.current, workspace }, view.applied);
}

// Call on Library changes and again when blocking editors close. Keep the
// previously applied baseline until the new version is actually accepted.
export function reconcileDisplayPreset(view, { list, profiles, blockingEditors = [] }) {
  if (!view?.presetId) return view;
  const saved = list.find((item) => item.id === view.presetId);
  if (!saved) return { presetId: null, applied: null, current: view.current };
  if (blockingEditors.length || displayPresetModified(view) || !hasKnownModulesOnly(saved))
    return view;
  const applied = project(saved, profiles);
  if (sameValue(view.applied, applied)) return view;
  return apply(saved.id, applied);
}

// The host supplies the current shared preferences and the committed Profile
// library. The independent view never borrows a Desktop preview draft.
export function displayReaderSettings(desktop, view, profiles) {
  if (!view) return { ...desktop, followDesktop: true };
  const { workspace, panelPresentation, loudnessProfileActive } = view.current;
  return {
    ...desktop,
    followDesktop: false,
    presetId: view.presetId,
    autoHideControls: view.current.autoHideControls === true,
    workspace,
    panelPresentation,
    docked: false,
    dockPanels: [],
    profileDocument: resolveActiveDocument({ active: loudnessProfileActive, profiles }),
  };
}

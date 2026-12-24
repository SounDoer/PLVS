import { hardwareViewRecord, withDeviceView } from "../hardwareDisplay.js";
import { readHardwareDisplay, updateHardwareDisplay } from "../hardwareDisplayStore.js";
import { selectDisplayPreset, reconcileDisplayPreset } from "../../runtime/displayPreset.js";
import { sameValue } from "../../lib/presetDivergence.js";
import { hasKnownModulesOnly } from "../../workspace/panelInstances.js";

// The device may be disconnected, but the choice must still refer to the same
// serial number. A Dock window can deliver an earlier menu action after a switch.
export function chooseHardwarePreset(displayId, presetId, { list, blocked }, profiles) {
  const setting = readHardwareDisplay();
  if (!setting.enabled || setting.displayId !== displayId) return false;
  const patch = hardwarePresetPatch(setting, presetId, { list, blocked }, profiles);
  if (!patch) return false;
  updateHardwareDisplay(patch);
  return true;
}

export function hardwarePresetPatch(setting, presetId, { list, blocked }, profiles) {
  if (!setting.displayId || blocked) return null;
  if (presetId !== null && !list.some((item) => item.id === presetId)) return null;
  const view = selectDisplayPreset(presetId, { list, profiles });
  return { devices: withDeviceView(setting, view) };
}

export function resolveHardwarePreset(record, list, profiles, blocked) {
  if (!record) return null;
  const workspace = record.current?.workspace;
  if (
    !workspace?.panelsById ||
    !Array.isArray(workspace.panelOrder) ||
    !hasKnownModulesOnly(workspace)
  )
    return null;
  const view = { ...record, applied: record.presetId ? record.current : null };
  if (blocked || !record.presetId) return view;
  return reconcileDisplayPreset(view, { list, profiles });
}

// A Library change can land while the native reader is accepting another
// configuration. Never overwrite a newer explicit selection or Workbench move.
export function rememberHardwarePreset(expected, view) {
  const current = readHardwareDisplay();
  if (
    !current.enabled ||
    current.displayId !== expected.displayId ||
    current.workbenchId !== expected.workbenchId ||
    !sameValue(hardwareViewRecord(current), hardwareViewRecord(expected))
  )
    return;
  updateHardwareDisplay({ devices: withDeviceView(current, view) });
}

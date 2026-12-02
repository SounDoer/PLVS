/** Reads and writes the Hardware Display setting (`hardwareDisplay.js`) in the settings domain. */
import { settingsStore } from "../persistence/index.js";
import {
  HARDWARE_DISPLAY_KEY,
  normalizeHardwareDisplay,
  patchHardwareDisplay,
  text,
} from "./hardwareDisplay.js";

export function readHardwareDisplay() {
  return normalizeHardwareDisplay(settingsStore.read()[HARDWARE_DISPLAY_KEY]);
}

/** This Workbench's identity, null in a single-instance boot. */
export function ownWorkspaceId() {
  const id = globalThis.window?.__PLVS_INITIAL_STATE__?.workspaceId;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * Writes the setting. The one writer for Settings, the Tray, Agent Control and the link
 * remembering its display; every Workbench and surface hears it through the settings store.
 * Turning the display on chooses this Workbench unless the patch chooses one.
 * @param {Partial<import("./hardwareDisplay.js").HardwareDisplaySetting>} patch
 */
export function updateHardwareDisplay(patch) {
  const current = readHardwareDisplay();
  const next = patchHardwareDisplay(current, patch, ownWorkspaceId());
  if (JSON.stringify(next) === JSON.stringify(current)) return current;
  settingsStore.patch({ [HARDWARE_DISPLAY_KEY]: next });
  settingsStore.notifyLocal();
  return next;
}

/**
 * The display a connection reached, remembered when none was chosen (the only one plugged in) or
 * when the chosen one reports a new model name.
 * @param {{ deviceId?: string, model?: string }} hello
 */
export function rememberConnectedDisplay(hello) {
  const id = text(hello?.deviceId);
  if (id === null) return;
  const current = readHardwareDisplay();
  if (current.displayId !== null && current.displayId !== id) return;
  updateHardwareDisplay({ displayId: id, displayModel: text(hello?.model) });
}

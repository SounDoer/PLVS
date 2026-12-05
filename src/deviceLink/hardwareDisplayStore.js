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
 * Writes the setting for Settings, the Tray, Agent Control and connected model updates.
 * Every Workbench and surface hears it through the settings store.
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
 * Records a successful handshake. An automatic trial can bind an empty selection only in the
 * Workbench that turned it on; a late handshake cannot replace a newer choice.
 * @param {{ deviceId?: string, model?: string }} hello
 * @param {boolean} [automatic]
 */
export function rememberDisplayModel(hello, automatic = false) {
  const id = text(hello?.deviceId);
  if (id === null) return false;
  const current = readHardwareDisplay();
  if (!current.enabled) return false;
  const adopting =
    automatic && current.displayId === null && current.workbenchId === ownWorkspaceId();
  if (current.displayId !== id && !adopting) return false;
  updateHardwareDisplay({ displayId: id, displayModel: text(hello?.model) });
  return true;
}

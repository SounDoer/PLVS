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
 * Stores the model reported by the selected display. Late confirmations cannot select a board.
 * @param {{ deviceId?: string, model?: string }} hello
 */
export function rememberDisplayModel(hello) {
  const id = text(hello?.deviceId);
  if (id === null) return;
  const current = readHardwareDisplay();
  if (!current.enabled || current.displayId !== id) return;
  updateHardwareDisplay({ displayModel: text(hello?.model) });
}

/** Reads and writes the Hardware Display setting (`hardwareDisplay.js`) in the settings domain. */
import { settingsStore } from "../persistence/index.js";
import { HARDWARE_DISPLAY_KEY, normalizeHardwareDisplay, text } from "./hardwareDisplay.js";

export function readHardwareDisplay() {
  return normalizeHardwareDisplay(settingsStore.read()[HARDWARE_DISPLAY_KEY]);
}

/**
 * Writes the setting. The one writer for Settings, Agent Control and the link remembering its
 * display; every Workbench and surface hears it through the settings store.
 * @param {Partial<import("./hardwareDisplay.js").HardwareDisplaySetting>} patch
 */
export function updateHardwareDisplay(patch) {
  const current = readHardwareDisplay();
  const next = normalizeHardwareDisplay({
    ...current,
    ...patch,
    // A newly chosen display's model is known only once it has connected.
    ...("displayId" in patch && patch.displayId !== current.displayId && !("displayModel" in patch)
      ? { displayModel: null }
      : null),
  });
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

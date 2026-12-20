import { interfaceScale } from "./interfaceScale.js";
import { settingsStore } from "../persistence/index.js";
import {
  DEFAULT_INTERFACE_SIZE,
  INTERFACE_SIZE_OPTIONS,
  normalizeInterfaceSize,
} from "../settings/defaults.js";
import { UI_PREFERENCES } from "./data.js";

export { DEFAULT_INTERFACE_SIZE, INTERFACE_SIZE_OPTIONS, normalizeInterfaceSize };

export function readPersistedInterfaceSize() {
  return normalizeInterfaceSize(settingsStore.read().interfaceSize);
}

/**
 * @param {string} rawSize
 */
export function resolveInterfacePreferences(prefs = UI_PREFERENCES, rawSize) {
  const scale = interfaceScale(rawSize);
  return prefs.scale === scale ? prefs : { ...prefs, scale };
}

import { settingsStore } from "../persistence/index.js";
import {
  DEFAULT_INTERFACE_SIZE,
  INTERFACE_SIZE_OPTIONS,
  normalizeInterfaceSize,
} from "../settings/defaults.js";
export { resolveInterfacePreferences } from "./data.js";

export { DEFAULT_INTERFACE_SIZE, INTERFACE_SIZE_OPTIONS, normalizeInterfaceSize };

export function readPersistedInterfaceSize() {
  return normalizeInterfaceSize(settingsStore.read().interfaceSize);
}

/** Reads and writes the Hardware Display setting (`hardwareDisplay.js`) in the settings domain. */
import { flushPersistence, refreshSharedPersistence, settingsStore } from "../persistence/index.js";
import {
  HARDWARE_DISPLAY_KEY,
  normalizeHardwareDisplay,
  patchHardwareDisplay,
  text,
} from "./hardwareDisplay.js";
import { adoptDeviceLinkTrial, startDeviceLink } from "../ipc/deviceLink.js";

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
 * @param {string} [explicitTrial]
 */
export function updateHardwareDisplay(patch, explicitTrial) {
  const current = readHardwareDisplay();
  const next = patchHardwareDisplay(current, patch, ownWorkspaceId(), explicitTrial);
  if (JSON.stringify(next) === JSON.stringify(current)) return current;
  settingsStore.patch({ [HARDWARE_DISPLAY_KEY]: next });
  settingsStore.notifyLocal();
  return next;
}

/** Wait for the explicit enable to reach the shared settings before permitting any port open. */
export async function startHardwareDisplayTrial(trialId) {
  // An unrelated domain may fail after the shared display preference has been saved.
  // Native code checks the authoritative trial before either opening or adopting it.
  await flushPersistence().catch(() => {});
  if (readHardwareDisplay().trialId === trialId) await startDeviceLink(null, trialId);
}

/** Store the model reported by an already selected display. */
export function rememberDisplayModel(hello) {
  const id = text(hello?.deviceId);
  const current = readHardwareDisplay();
  if (id === null || !current.enabled || current.displayId !== id) return false;
  updateHardwareDisplay({ displayModel: text(hello?.model) });
  return true;
}

/** Adopt only the Hello for the current explicit enable. The native compare-and-set also checks
 * the active serial session and shared preference revision before saving the device. */
export async function rememberDisplayTrial(trialId, connectionId) {
  if (readHardwareDisplay().trialId !== trialId) return false;
  await flushPersistence().catch(() => {});
  if (readHardwareDisplay().trialId !== trialId) return false;
  const adopted = await adoptDeviceLinkTrial(trialId, connectionId);
  if (adopted) await refreshSharedPersistence();
  return adopted;
}

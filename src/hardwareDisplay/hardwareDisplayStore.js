/** Reads and writes the Hardware Display setting (`hardwareDisplay.js`) in the settings domain. */
import { ownsCoordinatorResources } from "../lib/runtimeRole.js";
import { flushPersistence, refreshSharedPersistence, settingsStore } from "../persistence/index.js";
import {
  HARDWARE_DISPLAY_KEY,
  drivesHardwareDisplay,
  normalizeHardwareDisplay,
  patchHardwareDisplay,
  text,
} from "./hardwareDisplay.js";
import {
  adoptHardwareDisplayTrial,
  firmwareInstallBusy,
  listHardwareDisplays,
  startHardwareDisplay,
} from "../ipc/hardwareDisplay.js";

export function readHardwareDisplay() {
  return normalizeHardwareDisplay(settingsStore.read()[HARDWARE_DISPLAY_KEY]);
}

/** This Workbench's identity, null in a single-instance boot. */
export function ownWorkspaceId() {
  const id = globalThis.window?.__PLVS_INITIAL_STATE__?.workspaceId;
  return typeof id === "string" && id !== "" ? id : null;
}

/** The selected ID stays fixed if a different instance later becomes Main. */
export function mainWorkspaceId(instances = null) {
  return ownsCoordinatorResources()
    ? ownWorkspaceId()
    : (instances?.find((instance) => instance.trayState?.isCoordinator)?.workspaceId ?? null);
}

/**
 * Writes the setting for Settings, the Tray, Agent Control and connected model updates.
 * Every Workbench and surface hears it through the settings store.
 * @param {Partial<import("./hardwareDisplay.js").HardwareDisplaySetting>} patch
 * @param {string} [explicitTrial]
 */
export function updateHardwareDisplay(patch, explicitTrial) {
  const current = readHardwareDisplay();
  const next = patchHardwareDisplay(current, patch, mainWorkspaceId(), explicitTrial);
  if (JSON.stringify(next) === JSON.stringify(current)) return current;
  settingsStore.patch({ [HARDWARE_DISPLAY_KEY]: next });
  settingsStore.notifyLocal();
  return next;
}

/** A search hint can outlive a manual choice, a port change or a Workbench handover.
 * Use the same selection path as Settings so the remembered Workbench and view travel together. */
export async function switchToRememberedDisplay({ missing, candidate }, stillSearching) {
  const eligible = () => {
    const current = readHardwareDisplay();
    return (
      stillSearching() &&
      missing &&
      candidate &&
      missing !== candidate &&
      current.displayId === missing &&
      drivesHardwareDisplay(current, {
        ownWorkspaceId: ownWorkspaceId(),
        isMain: ownsCoordinatorResources(),
      }) &&
      current.devices?.some((device) => device.displayId === candidate)
    );
  };
  if (!eligible() || (await firmwareInstallBusy()) !== false) return;
  await refreshSharedPersistence();
  if (!eligible()) return;
  const ports = await listHardwareDisplays();
  if (ports.length !== 1 || ports[0].id !== candidate || !eligible()) return;
  updateHardwareDisplay({ displayId: candidate });
}

/** Wait for the explicit enable to reach the shared settings before permitting any port open. */
export async function startHardwareDisplayTrial(trialId) {
  // An unrelated domain may fail after the shared display preference has been saved.
  // Native code checks the authoritative trial before either opening or adopting it.
  await flushPersistence().catch(() => {});
  if (readHardwareDisplay().trialId === trialId) await startHardwareDisplay(null, trialId);
}

/** Store the model reported by an already selected display. */
export function rememberDisplayModel(hello) {
  const id = text(hello?.deviceId);
  const current = readHardwareDisplay();
  if (id === null || !current.enabled || current.displayId !== id) return false;
  const driver = current.workbenchId ?? mainWorkspaceId();
  if (driver !== ownWorkspaceId()) return false;
  updateHardwareDisplay({ displayModel: text(hello?.model), workbenchId: driver });
  return true;
}

/** Adopt only the Hello for the current explicit enable. The native compare-and-set also checks
 * the active serial session and shared preference revision before saving the device. */
export async function rememberDisplayTrial(trialId, connectionId) {
  if (readHardwareDisplay().trialId !== trialId) return false;
  await flushPersistence().catch(() => {});
  if (readHardwareDisplay().trialId !== trialId) return false;
  const adopted = await adoptHardwareDisplayTrial(trialId, connectionId);
  if (adopted) await refreshSharedPersistence();
  return adopted;
}

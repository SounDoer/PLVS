/**
 * The Hardware Display setting: whether PLVS drives a hardware display, and which one.
 *
 * Stored app-wide in the settings domain, so every Workbench reads the same choice. One Workbench
 * drives the display, chosen by its stable workspaceId. The first selection is Main.
 * A closed Workbench waits for explicit reselection. PLVS remembers the USB serial number
 * (the Hello's `deviceId`), which it can read without opening a port. Opening one can reset a board, so PLVS only opens the selected
 * port, or makes one trial when the user enables Hardware Display in Settings.
 *
 * Pure: reading and writing the setting is `hardwareDisplayStore.js`.
 */
export const HARDWARE_DISPLAY_KEY = "hardwareDisplay";

/**
 * Whether this build offers Hardware Display: the dev and preview identities do while PLVS Display
 * is in development, stable does not (`device_link::AVAILABLE`, injected at boot). Only an explicit
 * `false` hides it, so tests and the browser preview, which have no native flag, keep it.
 */
export function hardwareDisplayAvailable() {
  return (
    typeof window === "undefined" ||
    window.__PLVS_INITIAL_STATE__?.hardwareDisplayAvailable !== false
  );
}

/**
 * `workbenchName` is the chosen Workbench's name when it was chosen, shown while it is not running.
 * @typedef {{
 *   enabled: boolean,
 *   displayId: string | null,
 *   displayModel: string | null,
 *   workbenchId: string | null,
 *   workbenchName: string | null,
 *   trialId?: string,
 * }} HardwareDisplaySetting
 */

/** @type {HardwareDisplaySetting} */
export const DEFAULT_HARDWARE_DISPLAY = Object.freeze({
  enabled: false,
  displayId: null,
  displayModel: null,
  workbenchId: null,
  workbenchName: null,
});

export const text = (value) => (typeof value === "string" && value.trim() !== "" ? value : null);

/** @returns {HardwareDisplaySetting} */
export function normalizeHardwareDisplay(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_HARDWARE_DISPLAY;
  const displayId = text(raw.displayId);
  const workbenchId = text(raw.workbenchId);
  const trialId = raw.enabled === true && displayId === null ? text(raw.trialId) : null;
  return {
    enabled: raw.enabled === true,
    displayId,
    displayModel: displayId === null ? null : text(raw.displayModel),
    workbenchId,
    workbenchName: workbenchId === null ? null : text(raw.workbenchName),
    ...(trialId ? { trialId } : null),
  };
}

/**
 * The setting after `patch`. The first enable chooses Main unless the patch
 * chooses a Workbench itself. A newly chosen display's model, and a newly chosen Workbench's name,
 * are known only once given.
 * @param {HardwareDisplaySetting} current
 * @param {Partial<HardwareDisplaySetting>} patch
 * @param {string | null} mainWorkspaceId
 * @param {string} [explicitTrial]
 */
export function patchHardwareDisplay(current, patch, mainWorkspaceId, explicitTrial) {
  const turningOn = patch.enabled === true && !current.enabled;
  const choosing =
    "workbenchId" in patch
      ? patch.workbenchId
      : turningOn && current.workbenchId === null && mainWorkspaceId != null
        ? mainWorkspaceId
        : undefined;
  return normalizeHardwareDisplay({
    ...current,
    ...patch,
    trialId: turningOn
      ? explicitTrial
      : choosing !== undefined && choosing !== current.workbenchId
        ? undefined
        : current.trialId,
    ...("displayId" in patch && patch.displayId !== current.displayId && !("displayModel" in patch)
      ? { displayModel: null }
      : null),
    ...(choosing !== undefined
      ? {
          workbenchId: choosing ?? null,
          workbenchName:
            "workbenchName" in patch
              ? patch.workbenchName
              : choosing === current.workbenchId
                ? current.workbenchName
                : null,
        }
      : null),
  });
}

/** An explicit choice is never replaced by role promotion or a missing inventory entry. */
export function drivesHardwareDisplay(setting, { ownWorkspaceId, isMain }) {
  return (
    setting.enabled &&
    (setting.workbenchId === null ? isMain : setting.workbenchId === ownWorkspaceId)
  );
}

/**
 * Which Workbench drives the display and how its connection stands, as every Workbench, Settings and
 * the Tray show it. Each Workbench publishes its link's status (from `describeHardwareDisplayStatus`)
 * in its instance state while its link runs; `instances` is the runtime instance list.
 * @param {HardwareDisplaySetting} setting
 * @param {{ workspaceId: string, displayName: string, trayState?: any }[] | null} instances
 */
export function hardwareDisplayOverview(setting, instances) {
  const running = Array.isArray(instances) ? instances : [];
  const chosen = running.find((instance) => instance.workspaceId === setting.workbenchId) ?? null;
  const target =
    setting.workbenchId === null
      ? running.find((instance) => instance?.trayState?.hardwareDisplay)
      : chosen;
  const driver = setting.enabled && target?.trayState?.hardwareDisplay ? target : null;
  const waiting =
    setting.enabled && Array.isArray(instances) && setting.workbenchId !== null && !chosen;
  const status = waiting
    ? {
        id: "unavailable",
        label: "Workbench Not Running",
        detail: "Choose a running Workbench.",
        display: null,
      }
    : (driver?.trayState.hardwareDisplay ?? describeHardwareDisplayStatus(setting.enabled, null));
  return {
    status,
    drivingWorkbench: driver
      ? { workspaceId: driver.workspaceId, displayName: driver.displayName }
      : null,
    chosenRunning: chosen !== null,
  };
}

/**
 * The choices for the Workbench dropdown: every running Workbench, plus the chosen one when it is
 * not running.
 * @param {HardwareDisplaySetting} setting
 * @param {{ workspaceId: string, displayName: string }[] | null} instances
 */
export function hardwareDisplayWorkbenchChoices(setting, instances) {
  const choices = (instances ?? [])
    .filter((instance) => text(instance?.workspaceId))
    .map((instance) => ({ id: instance.workspaceId, label: instance.displayName, running: true }));
  if (setting.workbenchId !== null && !choices.some(({ id }) => id === setting.workbenchId)) {
    choices.unshift({
      id: setting.workbenchId,
      label: `${setting.workbenchName ?? "Workbench"} (Not Running)`,
      running: false,
    });
  }
  return choices;
}

const MODEL_NAMES = Object.freeze({
  "guition-p4-10": 'Guition ESP32-P4 10.1"',
  "waveshare-esp32-s3-touch-lcd-5": 'Waveshare ESP32-S3 5"',
  "waveshare-esp32-p4-wifi6-touch-lcd-7b": 'Waveshare ESP32-P4 7"',
});

/** A display's model as people read it; unknown models keep the name the display reports. */
export function displayModelName(model) {
  if (!text(model)) return "ESP32-S3 Board";
  return MODEL_NAMES[model] ?? model;
}

/** The end of a serial number, enough to tell two displays apart. */
export function shortDisplayId(id) {
  return id.length > 5 ? id.slice(-5) : id;
}

/**
 * The choices for the Display dropdown: each possible display plugged in, plus the remembered one
 * when it is not. Boards without a serial number cannot be chosen.
 * @param {HardwareDisplaySetting} setting
 * @param {{ id: string | null, port: string, model?: string }[] | null} candidates
 */
export function hardwareDisplayChoices(setting, candidates) {
  const present = new Set();
  const choices = [];
  for (const candidate of candidates ?? []) {
    const id = text(candidate?.id);
    if (id === null || present.has(id)) continue;
    present.add(id);
    const model = text(candidate.model) ?? (id === setting.displayId ? setting.displayModel : null);
    choices.push({
      id,
      label: `${displayModelName(model)} · ${shortDisplayId(id)}`,
      present: true,
    });
  }
  if (setting.displayId !== null && !present.has(setting.displayId)) {
    choices.unshift({
      id: setting.displayId,
      label: `${displayModelName(setting.displayModel)} · ${shortDisplayId(setting.displayId)} (Not Connected)`,
      present: false,
    });
  }
  return choices;
}

/**
 * What Settings and Agent Control report of the link, from its latest connection event.
 * `id` is stable for automation; `label` and `detail` are what Settings shows.
 * @param {boolean} enabled
 * @param {{ running?: boolean, status?: any, screenOn?: boolean | null } | null} info
 * @returns {{ id: string, label: string, detail: string | null, display: { id: string, model: string, firmware: string, resolution: number[] | null } | null, screen?: { connectionId: number, on: boolean } }}
 */
export function describeHardwareDisplayStatus(enabled, info) {
  const none = { display: null, detail: null };
  if (!enabled) return { ...none, id: "off", label: "Off" };
  const event = info?.running ? info.status : null;
  if (!event) return { ...none, id: "starting", label: "Starting" };
  switch (event.state) {
    case "searching":
      switch (event.code) {
        case "noDisplay":
          return {
            ...none,
            id: "searching",
            label: "Searching",
            detail: "Connect the display by USB.",
          };
        case "notFound":
          return {
            ...none,
            id: "notFound",
            label: "Not Found",
            detail: "The chosen display is not connected.",
          };
        case "chooseDisplay":
          return {
            ...none,
            id: "chooseDisplay",
            label: "Choose a Display",
            detail: "Select your display under Device.",
          };
        case "inUse":
          return {
            ...none,
            id: "inUse",
            label: "In Use",
            detail: "Another PLVS window or app is using the display.",
          };
        default:
          return { ...none, id: "unavailable", label: "Unavailable", detail: event.reason ?? null };
      }
    case "opened":
      return { ...none, id: "connecting", label: "Connecting" };
    case "connected": {
      if (event.trialId) return { ...none, id: "connecting", label: "Connecting" };
      const hello = event.hello ?? {};
      const resolution = Array.isArray(hello.resolution) ? hello.resolution : null;
      // The Display row names the model already.
      const parts = [`Firmware ${hello.firmware || "Unknown"}`];
      if (resolution) parts.push(`${resolution[0]}×${resolution[1]}`);
      return {
        id: "connected",
        label: "Connected",
        detail: parts.join(" · "),
        ...(typeof info?.screenOn === "boolean" && Number.isInteger(event.connectionId)
          ? { screen: { connectionId: event.connectionId, on: info.screenOn } }
          : {}),
        ...(Number.isInteger(hello.firmwareChunkBytes) && Number.isInteger(event.connectionId)
          ? { firmwareUpdate: { connectionId: event.connectionId } }
          : {}),
        display: {
          id: hello.deviceId ?? "",
          model: hello.model ?? "",
          firmware: hello.firmware ?? "",
          resolution,
        },
      };
    }
    case "incompatible":
      return event.update === "host"
        ? {
            ...none,
            id: "updatePlvs",
            label: "Update PLVS",
            detail: "The display needs a newer PLVS.",
          }
        : {
            ...none,
            id: "updateFirmware",
            label: "Update Display Firmware",
            detail: "The display's firmware is too old for this PLVS.",
          };
    case "disconnected":
      return { ...none, id: "reconnecting", label: "Reconnecting", detail: event.reason ?? null };
    default:
      return { ...none, id: "starting", label: "Starting" };
  }
}

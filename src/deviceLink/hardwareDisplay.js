/**
 * The Hardware Display setting: whether PLVS drives a hardware display, and which one.
 *
 * Stored app-wide in the settings domain, so every Workbench reads the same choice; the first to
 * open the display's port holds it. A display is remembered by its USB serial number (the Hello's
 * `deviceId`), which PLVS reads without opening a port: opening one can reset the board behind it,
 * so PLVS never opens a port to find out what it is.
 *
 * Pure: reading and writing the setting is `hardwareDisplayStore.js`.
 */
export const HARDWARE_DISPLAY_KEY = "hardwareDisplay";

/** @typedef {{ enabled: boolean, displayId: string | null, displayModel: string | null }} HardwareDisplaySetting */

/** @type {HardwareDisplaySetting} */
export const DEFAULT_HARDWARE_DISPLAY = Object.freeze({
  enabled: false,
  displayId: null,
  displayModel: null,
});

export const text = (value) => (typeof value === "string" && value.trim() !== "" ? value : null);

/** @returns {HardwareDisplaySetting} */
export function normalizeHardwareDisplay(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_HARDWARE_DISPLAY;
  const displayId = text(raw.displayId);
  return {
    enabled: raw.enabled === true,
    displayId,
    displayModel: displayId === null ? null : text(raw.displayModel),
  };
}

const MODEL_NAMES = Object.freeze({
  "waveshare-esp32-s3-touch-lcd-5": 'Waveshare ESP32-S3 5"',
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
 * when it is not. Boards without a serial number cannot be chosen; they are taken only as the one
 * display present.
 * @param {HardwareDisplaySetting} setting
 * @param {{ id: string | null, port: string }[] | null} candidates
 */
export function hardwareDisplayChoices(setting, candidates) {
  const present = new Set();
  const choices = [];
  for (const candidate of candidates ?? []) {
    const id = text(candidate?.id);
    if (id === null || present.has(id)) continue;
    present.add(id);
    const model = id === setting.displayId ? setting.displayModel : null;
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
 * @param {{ running?: boolean, status?: any } | null} info
 * @returns {{ id: string, label: string, detail: string | null, display: { id: string, model: string, firmware: string, resolution: number[] | null } | null }}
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
        case "several":
          return {
            ...none,
            id: "chooseDisplay",
            label: "Choose a Display",
            detail: "Several possible displays are connected.",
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
      const hello = event.hello ?? {};
      const resolution = Array.isArray(hello.resolution) ? hello.resolution : null;
      // The Display row names the model already.
      const parts = [`Firmware ${hello.firmware || "Unknown"}`];
      if (resolution) parts.push(`${resolution[0]}×${resolution[1]}`);
      return {
        id: "connected",
        label: "Connected",
        detail: parts.join(" · "),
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

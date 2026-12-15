/**
 * Experimental hardware display link (`src-tauri/src/device_link`). Rust owns the port, framing
 * and handshake; the frontend decides what the display shows. Started and stopped from the
 * Hardware Display setting (`src/deviceLink/hardwareDisplay.js`).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isTauri } from "./env.js";

/**
 * The link's display and its latest connection event (`status`, shaped as `onDeviceLinkEvent`'s),
 * null while stopped.
 * @returns {Promise<{ running: boolean, displayId: string | null, status: any, screenOn?: boolean | null }>}
 */
export async function getDeviceLinkInfo() {
  if (!isTauri()) return { running: false, displayId: null, status: null };
  return invoke("device_link_info");
}

/**
 * The possible displays plugged in, listed without opening their ports: `id` is the USB serial
 * number (null when the board reports none). The USB descriptor supplies the model when known.
 * @returns {Promise<{ id: string | null, port: string, model?: string }[]>}
 */
export async function listDeviceLinkDisplays() {
  if (!isTauri()) return [];
  return invoke("device_link_displays");
}

/**
 * Changes the display's backlight and waits for confirmation from this exact connection.
 * @param {{ displayId: string, connectionId: number, on: boolean }} request
 */
export function setDeviceScreenOn(request) {
  return invoke("device_link_set_screen_on", request);
}

export function checkDisplayFirmware(request) {
  return invoke("device_firmware_check", request);
}

export function installOnlineDisplayFirmware(request) {
  return invoke("device_firmware_install_online", request);
}

export function onDisplayFirmwareProgress(handler) {
  return listen("device-firmware-progress", ({ payload }) => handler(payload));
}

/** Clears the saved choice if this Workbench has exited and will not be restored. */
export function clearRetiredDisplayWorkbench(workspaceId) {
  return invoke("runtime_clear_retired_display_workbench", { workspaceId });
}

/**
 * Starts the link for this USB serial number. Only an explicit switch action can request a trial.
 * @param {string | null} displayId
 * @param {string | null} [trialId]
 */
export function startDeviceLink(displayId, trialId = null) {
  return invoke("device_link_start", { displayId, trialId });
}

export function adoptDeviceLinkTrial(trialId, connectionId) {
  return invoke("device_link_adopt_trial", { trialId, connectionId });
}

export function stopDeviceLink() {
  return invoke("device_link_stop");
}

// device_link_send resolves once Rust has enqueued the command. A replacement's
// one-shot backfill must never run ahead of its Config, even with a full USB budget.
/** @type {Promise<unknown> | undefined} */
let queuedConfig;

/**
 * Queues content for the display: `{ type: "config" | "state" | "measure" | "history" |
 * "panelData" | "panelRows" | "actionResult", ... }`. Dropped by Rust while no display is connected; Rust splits and paces
 * History.
 * @param {{ type: string, [key: string]: unknown }} message
 */
export function sendDeviceLink(message) {
  const enqueue = () => invoke("device_link_send", { message });
  if (message.type === "config") {
    queuedConfig = enqueue();
    return queuedConfig;
  }
  if (message.type === "panelRows" && queuedConfig) return queuedConfig.then(enqueue);
  return enqueue();
}

/**
 * Link events: `{ state: "searching" | "opened" | "connected" | "incompatible" |
 * "disconnected" | "deviceStatus" | "statsScroll" | "action", ... }`. `searching` carries a `code`: `noDisplay`,
 * `notFound`, `several`, `inUse`, `openFailed` or `listFailed`; `incompatible` carries `update`,
 * `"device"` or `"host"`.
 * @param {(event: any) => void} handler
 */
export function onDeviceLinkEvent(handler) {
  return listen("device-link", (event) => handler(event.payload));
}

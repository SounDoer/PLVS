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
 * number (null when the board reports none).
 * @returns {Promise<{ id: string | null, port: string }[]>}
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

/** Inspect a local package before the user confirms installation. */
export function inspectDisplayFirmware(path) {
  return invoke("device_firmware_inspect", { path });
}

/** Install the exact package and device connection which the user confirmed. */
export function installDisplayFirmware(request) {
  return invoke("device_firmware_install", request);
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
 * Starts the link for the display with this USB serial number, or for the only possible display
 * when null; restarts it when it runs for another.
 * @param {string | null} displayId
 */
export function startDeviceLink(displayId) {
  return invoke("device_link_start", { displayId });
}

export function stopDeviceLink() {
  return invoke("device_link_stop");
}

/**
 * Queues content for the display: `{ type: "config" | "state" | "measure" | "history" |
 * "panelData" | "panelRows" | "actionResult", ... }`. Dropped by Rust while no display is connected; Rust splits and paces
 * History.
 * @param {object} message
 */
export function sendDeviceLink(message) {
  return invoke("device_link_send", { message });
}

/**
 * Link events: `{ state: "searching" | "opened" | "connected" | "incompatible" |
 * "disconnected" | "deviceStatus" | "action", ... }`. `searching` carries a `code`: `noDisplay`,
 * `notFound`, `several`, `inUse`, `openFailed` or `listFailed`; `incompatible` carries `update`,
 * `"device"` or `"host"`.
 * @param {(event: any) => void} handler
 */
export function onDeviceLinkEvent(handler) {
  return listen("device-link", (event) => handler(event.payload));
}

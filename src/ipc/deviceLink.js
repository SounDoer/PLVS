/**
 * Experimental hardware display link (`src-tauri/src/device_link`). Rust owns the port, framing
 * and handshake; the frontend decides what the display shows. Enabled only when PLVS starts with
 * `PLVS_DEVICE_LINK` set.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isTauri } from "./env.js";

/** @returns {Promise<{ enabled: boolean, running: boolean }>} */
export async function getDeviceLinkInfo() {
  if (!isTauri()) return { enabled: false, running: false };
  return invoke("device_link_info");
}

/** @returns {Promise<boolean>} whether the link is running */
export function startDeviceLink() {
  return invoke("device_link_start");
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
 * "disconnected" | "deviceStatus" | "action", ... }`.
 * @param {(event: any) => void} handler
 */
export function onDeviceLinkEvent(handler) {
  return listen("device-link", (event) => handler(event.payload));
}

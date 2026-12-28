import { TrayIcon } from "@tauri-apps/api/tray";
import { isTauri } from "../ipc/env.js";
import { ownsCoordinatorResources } from "./runtimeRole.js";

export const PLVS_TRAY_ID = "plvs-main-tray";

let currentTray = null;

export function setCurrentTrayIcon(tray) {
  currentTray = tray;
}

export function clearCurrentTrayIcon(tray) {
  if (!tray || currentTray === tray) currentTray = null;
}

export async function closeTrayIcon() {
  if (!isTauri() || !ownsCoordinatorResources()) return;
  const tray = currentTray;
  currentTray = null;
  // A relaunch may have already invalidated either handle. Settle both
  // resource releases before removing the icon and restarting.
  try {
    await tray?.close();
  } catch (_) {}
  try {
    const existing = await TrayIcon.getById(PLVS_TRAY_ID);
    await existing?.close();
  } catch (_) {}
  try {
    await TrayIcon.removeById(PLVS_TRAY_ID);
  } catch (_) {}
}

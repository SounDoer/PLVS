import { isTauri } from "../ipc/env.js";
import {
  exportProfileCommand,
  importProfileCommand,
  resetProfileCommand,
} from "../ipc/commands.js";
import { LEGACY_CAPTURE_DEVICE_LS_KEY } from "../ipc/capturePrefs.js";
import { DEFAULT_KEYBOARD_SHORTCUTS } from "../data/keyboardShortcutActions.js";
import {
  exportAll,
  flushPersistence,
  pauseTransactionalPersistence,
  presetsStore,
  resetAll,
  sourceMixesStore,
  settingsStore,
  themesStore,
  workspaceStore,
} from "./index.js";
import { suspendPluginStorePersistence } from "./pluginStoreBackend.js";
import { buildProfileSnapshot, normalizeImportedProfile } from "./profileShape.js";
import { closeTrayIcon } from "../lib/trayIconLifecycle.js";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  abortGlobalOperation,
  commitGlobalOperation,
  prepareGlobalOperation,
} from "../runtime/coordination.js";

let pendingProfileRestart = null;
let savingProfile = false;
let restartingProfile = null;
const restartListeners = new Set();

export function configurationRestartPending() {
  return pendingProfileRestart !== null;
}

export function configurationRestartStatus() {
  if (!configurationRestartPending()) return null;
  return restartingProfile ? "restarting" : "required";
}

export function subscribeConfigurationRestart(listener) {
  restartListeners.add(listener);
  return () => restartListeners.delete(listener);
}

function setPendingProfileRestart(pending) {
  pendingProfileRestart = pending;
  notifyConfigurationRestart();
}

function notifyConfigurationRestart() {
  for (const listener of restartListeners) listener();
}

async function saveDesktopProfile(save) {
  if (savingProfile || configurationRestartPending()) {
    throw new Error("Finish the current configuration change before starting another.");
  }
  savingProfile = true;
  try {
    const operation = await prepareGlobalOperation();
    // The current window still has pre-import state until the next boot.
    const resumeWrites = await pauseTransactionalPersistence();
    try {
      await save();
    } catch (error) {
      resumeWrites?.();
      await abortGlobalOperation(operation);
      throw error;
    }
    suspendPluginStorePersistence();
    setPendingProfileRestart({ operation, peersClosed: false });
  } finally {
    savingProfile = false;
  }
}

function browserRawProfile() {
  const domains = exportAll();
  let captureDeviceId = "default";
  try {
    captureDeviceId = localStorage.getItem(LEGACY_CAPTURE_DEVICE_LS_KEY) || "default";
  } catch (_) {}
  return {
    ...domains,
    sourceMixes: { list: domains.sourceMixes.list ?? [] },
    windowBounds: null,
    captureDeviceId,
    keyboardShortcuts: DEFAULT_KEYBOARD_SHORTCUTS,
  };
}

function replaceStore(store, value) {
  store.reset();
  store.patch(value);
}

export async function readProfileForReview() {
  await flushPersistence();
  const raw = isTauri() ? await exportProfileCommand() : browserRawProfile();
  // Local revisions travel only between this window and its native session.
  return { profile: buildProfileSnapshot(raw), libraryRevisions: raw?.libraryRevisions ?? null };
}

export async function exportProfile() {
  return (await readProfileForReview()).profile;
}

export async function importProfile(raw, expectedLibrary = undefined) {
  const profile = normalizeImportedProfile(raw);
  if (isTauri()) {
    // Agent Control imports directly, without the Settings review dialog.
    const revisions =
      expectedLibrary === undefined
        ? (await readProfileForReview()).libraryRevisions
        : expectedLibrary;
    await saveDesktopProfile(() => importProfileCommand(profile, revisions));
    return profile;
  }

  replaceStore(settingsStore, profile.settings);
  replaceStore(workspaceStore, profile.workspace);
  replaceStore(presetsStore, profile.presets);
  replaceStore(themesStore, profile.themes);
  if (profile.sourceMixes) replaceStore(sourceMixesStore, profile.sourceMixes);
  try {
    localStorage.setItem(LEGACY_CAPTURE_DEVICE_LS_KEY, profile.captureDeviceId);
  } catch (_) {}
  return profile;
}

export async function resetProfile() {
  if (isTauri()) {
    await saveDesktopProfile(resetProfileCommand);
    return;
  }
  resetAll();
  try {
    localStorage.removeItem(LEGACY_CAPTURE_DEVICE_LS_KEY);
  } catch (_) {}
}

async function restartDesktopAfterProfileChange() {
  const pending = pendingProfileRestart;
  if (pending && !pending.peersClosed) {
    const operation = pending.operation ?? (await prepareGlobalOperation());
    try {
      await commitGlobalOperation(operation);
      pending.peersClosed = true;
    } catch (error) {
      pending.operation = null;
      await abortGlobalOperation(operation);
      throw error;
    }
  }
  await closeTrayIcon();
  await relaunch();
  setPendingProfileRestart(null);
}

export async function reloadAfterProfileChange() {
  if (isTauri()) {
    if (!restartingProfile) {
      restartingProfile = restartDesktopAfterProfileChange().finally(() => {
        restartingProfile = null;
        if (configurationRestartPending()) notifyConfigurationRestart();
      });
      if (configurationRestartPending()) notifyConfigurationRestart();
    }
    return restartingProfile;
  }
  window.location.reload();
}

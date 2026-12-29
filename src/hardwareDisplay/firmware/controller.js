import { normalizeUpdatePreferences } from "../../lib/updatePreferences.js";
import { isSupportedDisplayModel } from "../hardwareDisplay.js";

export const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

export function firmwareDevice(status) {
  const connectionId = status?.firmwareUpdate?.connectionId;
  const display = status?.display;
  return connectionId && display?.id && display?.firmware && isSupportedDisplayModel(display.model)
    ? { displayId: display.id, connectionId, model: display.model, firmware: display.firmware }
    : null;
}

function connection(device) {
  return { displayId: device.displayId, connectionId: device.connectionId };
}

const noError = { error: null, errorStage: null };

function idle(device) {
  return {
    device,
    offer: null,
    phase: "idle",
    progress: null,
    ...noError,
    details: false,
    installed: null,
    nextCheckAt: null,
    failure: null,
    busy: false,
  };
}

// Keep the failed operation when the controller returns to idle or recovers a saved offer.
function failureAt(errorStage, error) {
  return { errorStage, error: String(error) };
}

function operationFailure(error, fallback) {
  // Progress is optional. Installation and restart share the update failure label.
  const stage = ["cache", "check", "download"].includes(error?.stage) ? error.stage : fallback;
  return failureAt(
    stage,
    fallback === "download" && !error?.stage ? error : error?.message || error
  );
}

/** One controller per driving Workbench. Both review paths use the same target-bound confirmation. */
export function createFirmwareController(api) {
  let state = idle(null);
  let preferences = normalizeUpdatePreferences(null);
  let generation = 0;
  let pendingDevice = null;
  let pendingCleanup = null;
  let reminder = null;
  let mayRemind = false;
  const seen = new Set();
  const listeners = new Set();
  function publish(change) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  function remind() {
    if (
      !mayRemind ||
      !reminder ||
      state.failure ||
      state.details ||
      state.busy ||
      state.phase !== "idle"
    )
      return;
    if (!state.offer?.ready || reminder !== state.offer.id) return;
    reminder = null;
    publish({ details: true });
  }

  function valid(offer, device) {
    return (
      offer?.status !== "available" || (offer.id && offer.model === device.model && offer.version)
    );
  }

  async function stage(automatic = true) {
    const { device, offer } = state;
    if (
      !device ||
      offer?.status !== "available" ||
      offer.ready ||
      (automatic && !preferences.autoDownload) ||
      state.phase !== "idle" ||
      state.busy
    )
      return;
    const token = ++generation;
    publish({ phase: "download", progress: null, ...noError });
    try {
      await api.stageDisplayFirmware({ ...connection(device), id: offer.id, automatic });
      if (token !== generation) return;
      seen.add(offer.id);
      publish({ offer: { ...offer, ready: true }, phase: "idle", progress: null });
    } catch (error) {
      if (token !== generation) return;
      publish({ phase: "idle", ...operationFailure(error, "download"), progress: null });
      if (!state.details) void refreshLocal();
    }
  }

  // A cached lookup changes the native authorization. Reserve the entire transition,
  // including cleanup, and never change the target under an open confirmation.
  async function refreshLocal(cleared = null) {
    const { device, offer } = state;
    const token = ++generation;
    // After a failed replacement, only offer different bytes verified on disk.
    // The failure stage alone cannot tell us whether staging succeeded.
    const dismissed = !cleared && state.phase === "failed" ? offer?.id : null;
    const fallback = cleared || dismissed ? null : offer;
    publish({
      phase: "checking",
      details: false,
      progress: null,
      offer: fallback,
      ...(dismissed && noError),
    });
    try {
      if (cleared) await cleared;
      if (generation !== token) return;
      const current = await api.cachedDisplayFirmware(connection(device));
      if (generation === token)
        publish({
          phase: "idle",
          offer:
            current &&
            valid(current, device) &&
            (!dismissed || (current.ready && current.id !== dismissed))
              ? current
              : null,
        });
    } catch (error) {
      if (generation === token)
        publish({ phase: "idle", ...(!state.error && failureAt("check", error)) });
    }
  }

  async function check(automatic = false) {
    const { device } = state;
    if (
      !device ||
      state.busy ||
      state.details ||
      state.phase !== "idle" ||
      (automatic && !preferences.autoCheck)
    )
      return false;
    const token = ++generation;
    publish({ phase: "checking", ...noError, installed: null });
    try {
      const offer = await api.checkDisplayFirmware({ ...connection(device), automatic });
      if (token !== generation) return false;
      if (!valid(offer, device) || (!automatic && !offer))
        throw new Error("Invalid firmware response.");
      if (offer && offer.id !== reminder) reminder = null;
      publish({
        offer: offer ?? state.offer,
        phase: "idle",
        nextCheckAt: Date.now() + CHECK_INTERVAL_MS,
      });
      remind();
      void stage();
      return true;
    } catch (error) {
      if (token === generation) {
        publish({
          phase: "idle",
          ...failureAt("check", error),
          nextCheckAt: Date.now() + CHECK_INTERVAL_MS,
        });
        remind();
      }
      return false;
    }
  }

  async function restore(device, token) {
    try {
      const cached = await api.cachedDisplayFirmware(connection(device));
      if (generation !== token) return;
      if (cached?.ready && valid(cached, device)) {
        if (!seen.has(cached.id)) reminder = cached.id;
        seen.add(cached.id);
        publish({ offer: cached });
      }
    } catch (error) {
      if (generation !== token) return;
      publish(failureAt("check", error));
    }
    if (preferences.autoCheck) void check(true);
    else remind();
  }

  function cancel(clearCache) {
    ++generation;
    return api.cancelBackgroundFirmware(clearCache).catch((error) => {
      if (!state.busy) publish(failureAt("cache", error));
    });
  }

  function connect(device) {
    pendingDevice = device;
    if (state.busy || JSON.stringify(state.device) === JSON.stringify(device)) return;
    const previous = state.device;
    const cancelled = previous ? cancel(false) : null;
    const token = ++generation;
    reminder = null;
    // A new serial session cannot acknowledge a failed install on the old session.
    const failure = state.failure ?? (state.phase === "failed" && state.details ? state : null);
    publish({ ...idle(device), failure });
    if (device)
      void Promise.resolve(cancelled).then(() => {
        if (token === generation) return restore(device, token);
      });
  }

  function configure(value, installationSupported) {
    const old = preferences;
    preferences = normalizeUpdatePreferences(value);
    preferences.autoDownload &&= installationSupported;
    const clearing =
      (old.autoDownload && !preferences.autoDownload) || (old.autoCheck && !preferences.autoCheck);
    if (clearing) {
      reminder = null;
      if (state.busy) {
        // Native records a durable cleanup request without waiting on this installation.
        // If even recording failed, retry once after the confirmed transfer releases its locks.
        pendingCleanup = api.cancelBackgroundFirmware(true).then(
          () => true,
          () => false
        );
        return;
      }
      const { device, offer } = state;
      const cleared = cancel(true);
      if (device && offer?.id) void refreshLocal(cleared);
      else publish({ phase: "idle", progress: null, details: false });
      return;
    }
    if (!old.autoCheck && preferences.autoCheck) void check(true);
    else if (!old.autoDownload && preferences.autoDownload) void stage();
  }

  function request({ action, displayId, connectionId, id }) {
    if (
      !state.device ||
      state.busy ||
      state.failure ||
      state.device.connectionId !== connectionId ||
      state.device.displayId !== displayId
    )
      return false;
    if (action === "check" && state.phase === "idle" && !state.details) {
      void check();
      return true;
    }
    if (action === "stage") {
      if (
        !id ||
        id !== state.offer?.id ||
        state.offer.status !== "available" ||
        state.offer.ready ||
        state.phase !== "idle" ||
        state.details
      )
        return false;
      void stage(false);
      return true;
    }
    if (action !== "details" || !id || id !== state.offer?.id || state.phase === "checking")
      return false;
    reminder = null;
    publish({ details: true });
    return true;
  }

  function dismiss() {
    if (state.busy) return;
    reminder = null;
    if (state.failure) {
      publish({ failure: null });
      return;
    }
    if (state.phase === "failed") {
      if (state.device && state.offer?.id && !state.offer.ready) void refreshLocal();
      else publish({ details: false, offer: null, phase: "idle", ...noError });
    } else if (
      state.error &&
      state.phase === "idle" &&
      state.device &&
      state.offer?.id &&
      !state.offer.ready
    )
      void refreshLocal();
    else publish({ details: false });
  }

  async function confirm(target) {
    const { device, offer } = state;
    if (
      !state.details ||
      state.failure ||
      !device ||
      !offer?.id ||
      state.busy ||
      state.phase === "download" ||
      target !== targetId(state)
    )
      return false;
    const token = ++generation;
    publish({
      busy: true,
      phase: offer.ready ? "install" : "download",
      ...noError,
      progress: null,
    });
    try {
      await api.installDisplayFirmware({ ...connection(device), id: offer.id });
      if (generation !== token) return false;
      if (pendingDevice?.displayId === device.displayId && pendingDevice.model === device.model) {
        publish({ ...idle(pendingDevice), installed: offer.version });
      } else {
        publish({ busy: false });
        connect(pendingDevice);
      }
      return true;
    } catch (error) {
      if (generation !== token) return false;
      publish({
        busy: false,
        phase: "failed",
        progress: null,
        ...operationFailure(error, "install"),
      });
      connect(pendingDevice);
      return false;
    } finally {
      const cleanup = pendingCleanup;
      pendingCleanup = null;
      if (cleanup)
        void cleanup.then((recorded) => {
          if (!recorded && !preferences.autoDownload) {
            void api.cancelBackgroundFirmware(true).catch((error) => {
              if (!state.busy && !state.error) publish(failureAt("cache", error));
            });
          }
        });
    }
  }

  function progress(event) {
    if (
      !state.device ||
      event.connectionId !== state.device.connectionId ||
      event.id !== state.offer?.id
    )
      return;
    if (
      state.busy
        ? !["download", "install", "reboot"].includes(event.phase)
        : state.phase !== "download" || event.phase !== "download"
    )
      return;
    publish({ phase: event.phase, progress: event.progress });
  }

  return {
    connect,
    configure,
    check,
    request,
    dismiss,
    confirm,
    progress,
    eligible(value) {
      mayRemind = value;
      remind();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read: () => state,
  };
}

export function targetId(state) {
  return state.offer?.id && state.device
    ? `firmware:${state.device.connectionId}:${state.offer.id}`
    : null;
}

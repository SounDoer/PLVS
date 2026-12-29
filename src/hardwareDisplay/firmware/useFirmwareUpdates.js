import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import * as api from "../../ipc/hardwareDisplay.js";
import { CHECK_INTERVAL_MS, createFirmwareController, firmwareDevice } from "./controller.js";

export function useFirmwareUpdates(status, preferences, installationSupported, eligible) {
  const [controller] = useState(() => createFirmwareController(api));
  const state = useSyncExternalStore(controller.subscribe, controller.read);
  const device = useMemo(() => firmwareDevice(status), [status]);
  useEffect(() => {
    controller.configure(preferences, installationSupported);
  }, [controller, preferences, installationSupported]);
  useEffect(() => {
    controller.connect(device);
  }, [controller, device]);
  useEffect(() => {
    controller.eligible(eligible);
  }, [controller, eligible]);
  useEffect(() => {
    if (
      !state.device ||
      !preferences?.choiceMade ||
      !preferences.autoCheck ||
      state.phase !== "idle" ||
      state.busy ||
      state.details
    )
      return;
    // Native freshness starts when the catalog is saved. Count from completion
    // and catch up after an open confirmation without changing its target.
    const delay =
      state.nextCheckAt == null
        ? CHECK_INTERVAL_MS
        : Math.max(0, Math.min(CHECK_INTERVAL_MS, state.nextCheckAt - Date.now()));
    const timer = setTimeout(() => void controller.check(true), delay);
    return () => clearTimeout(timer);
  }, [
    controller,
    state.device,
    state.phase,
    state.busy,
    state.details,
    state.nextCheckAt,
    preferences?.choiceMade,
    preferences?.autoCheck,
  ]);
  useEffect(() => {
    let stopped = false;
    let unlisten;
    void api
      .onDisplayFirmwareProgress(controller.progress)
      .then((stop) => {
        if (stopped) stop();
        else unlisten = stop;
      })
      .catch(() => {
        /* The native completion result remains authoritative. */
      });
    return () => {
      stopped = true;
      unlisten?.();
      controller.connect(null);
    };
  }, [controller]);
  return useMemo(
    () => ({
      state,
      read: controller.read,
      summary: firmwareSummary(state),
      status: firmwareStatus(state),
      confirm: controller.confirm,
      dismiss: controller.dismiss,
      request: controller.request,
      openDetails: () =>
        controller.request({ action: "details", ...state.device, id: state.offer?.id }),
      check: () => controller.check(),
    }),
    [controller, state]
  );
}

export function firmwareErrorLabel({ error, errorStage, offer, phase }) {
  if (!error) return null;
  const label = {
    check: "Check Failed",
    download: "Download Failed",
    install: "Update Failed",
    cache: "Cache Error",
  }[errorStage ?? (phase === "failed" ? "install" : "check")];
  return offer?.ready && phase !== "failed" ? `${label} · Saved Update Ready` : label;
}

export function firmwareSummary(state) {
  const { offer, phase, installed, error, busy, device } = state;
  const messages = {
    checking: "Checking…",
    download: "Downloading…",
    install: "Installing…",
    reboot: "Waiting for Display…",
  };
  const results = {
    available: `v${offer?.version} ${offer?.ready ? "Ready" : "Available"}`,
    upToDate: "Up to Date",
    noRelease: "No Update Published",
    requiresPlvs: `Requires PLVS ${offer?.minimumPlvs}`,
  };
  return {
    displayId: device?.displayId,
    connectionId: device?.connectionId,
    id: offer?.id,
    busy,
    phase,
    progress: state.progress ?? null,
    downloading: phase === "download",
    checking: phase === "checking",
    failed: Boolean(error),
    message:
      messages[phase] ??
      firmwareErrorLabel(state) ??
      (installed ? `Firmware ${installed} Installed` : (results[offer?.status] ?? "Not Checked")),
  };
}

export function firmwareStatus(state) {
  if (!state.device || state.busy || state.phase === "checking" || state.failure) return null;
  const { offer } = state;
  const failure = firmwareErrorLabel(state);
  if (failure)
    return {
      phase: "error",
      text: `Firmware ${failure}`,
      action: offer?.id ? "firmware" : "check-firmware",
    };
  if (!offer?.id) return null;
  const phase = state.phase === "download" ? "downloading" : offer.ready ? "ready" : "available";
  const text = {
    downloading: "Downloading Firmware…",
    ready: "Firmware Update Ready",
    available: "Firmware Update Available",
  }[phase];
  return { phase, text, action: "firmware" };
}

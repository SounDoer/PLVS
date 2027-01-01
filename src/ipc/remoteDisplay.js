import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

// Only supported Workbenches subscribe. Invitations belong to their open
// popover and must never enter this snapshot or an application event.
let state;
let pending = Promise.resolve();
let poll;
let active = false;
const listeners = new Set();
function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function useRemoteStatus() {
  return useSyncExternalStore(subscribe, () => state);
}

// A scan can temporarily lose the single-device result. Manual help in
// that interval has no device and must leave the attachment decision alone.
let cableGuide;
let manualHelpOpen = false;
function guideVisible() {
  const plug = state?.usbGuide;
  if (!plug) return manualHelpOpen;
  return cableGuide?.open === true && cableGuide.generation === plug.generation;
}
export function useUsbGuide() {
  return useSyncExternalStore(subscribe, guideVisible);
}

export function setUsbGuideOpen(session, open) {
  if (!state?.windows || session !== state.session) return;
  if (state.usbGuide) cableGuide = { generation: state.usbGuide.generation, open };
  else manualHelpOpen = open;
  if (!open && setup?.session === session && setup.phase === "busy") setup = null;
  for (const listener of listeners) listener();
}

function followCable(next) {
  if (next?.session !== state?.session) {
    cableGuide = undefined;
    manualHelpOpen = false;
  }
  if (!next?.windows) return;
  const plug = next.usbGuide;
  if (next.approval || next.devices?.some(({ display }) => display?.path === "USB")) {
    manualHelpOpen = false;
    const generation = plug?.generation ?? cableGuide?.generation;
    if (generation !== undefined) cableGuide = { generation, open: false };
    return;
  }
  if (!plug) return;
  // Keep an already visible manual dialog open when the cable is identified.
  if (
    manualHelpOpen ||
    (plug.generation !== cableGuide?.generation &&
      ["service", "waiting", "repair"].includes(plug.stage))
  ) {
    cableGuide = { generation: plug.generation, open: true };
    manualHelpOpen = false;
  }
}

// Native dialogs take focus from the Workbench. Keep setup progress across
// Settings remounts without queueing a long installer behind Remote actions.
let setup;
export function useUsbSetup(session) {
  return useSyncExternalStore(subscribe, () =>
    session && setup?.session === session ? setup.phase : null
  );
}

export async function usbSetupAction(session, action) {
  if (!session || session !== state?.session || !state.windows) return "unavailable";
  if (action === "windowsUpdate" ? state.usbGuide?.stage !== "repair" : state.usbSupported)
    return "unavailable";
  if (setup?.phase === "installing") return "busy";
  const update = (phase) => {
    setup = { session, phase };
    for (const listener of listeners) listener();
  };
  if (action === "install") update("installing");
  const result = await invoke("remote_usb_setup", { session, action }).catch(() => "unavailable");
  if (action === "install") {
    update(state?.session === session && !state.usbSupported ? result : null);
  }
  return result;
}

export function remoteAction(action, token = null) {
  return enqueue(action, token, false);
}

export function remoteDisplayControl(action, token = null) {
  return enqueue(action, token, true);
}

function enqueue(action, token, returnStatus) {
  const next = pending.then(async () => {
    clearTimeout(poll);
    try {
      const result = await invoke("remote_display", { action, token });
      const { invitation, ...rest } = result ?? {};
      const status = result ? rest : null;
      if (JSON.stringify(status) !== JSON.stringify(state)) {
        followCable(status);
        state = status;
        if (
          setup &&
          setup.phase !== "installing" &&
          (setup.session !== status?.session || status.usbSupported)
        )
          setup = null;
        for (const listener of listeners) listener();
      }
      if (action === "issue" && returnStatus && invitation) {
        return {
          invitation,
          invitationId: status.invitationId,
          expiresInSeconds: status.expiresInSeconds,
        };
      }
      if (returnStatus) return status;
      if (action === "invite" || action === "showCode") {
        // The issuance response can be the first update after an older scan.
        return { invitation, completedCodes: status?.completedCodes };
      }
      if (action === "claimLive") {
        return (
          status?.devices?.some(({ assigned, display }) => {
            const claim = display?.controls?.pending;
            return assigned && !!display?.path && claim?.claimed === true && claim.token === token;
          }) ?? false
        );
      }
      return invitation;
    } finally {
      if (active && (state?.running || state?.enabled)) {
        // A restored opt-in can be waiting for its catalogue before the
        // host starts. Retry via status so a subsequent stop still wins.
        poll = setTimeout(refresh, state.running ? 300 : 3000);
      }
    }
  });
  pending = next.catch(() => {});
  return next;
}

function refresh() {
  remoteAction("status").catch((error) => {
    console.error(error);
    // Keep the settings entry visible if the paired-device store cannot be
    // opened at launch. An explicit retry surfaces the native error.
    if (state === undefined) {
      state = { running: false, unavailable: true };
      for (const listener of listeners) listener();
    }
  });
}
export function observePersonalDisplay() {
  active = true;
  refresh();
  return () => {
    active = false;
    clearTimeout(poll);
  };
}
export function publishPersonalDisplay(revision, clients, packet) {
  return invoke("remote_display_publish", { revision, clients, packet });
}

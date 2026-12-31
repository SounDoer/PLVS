import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

// Only the dev Workbench subscribes. Invitations belong to their open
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

// The Windows guide belongs to the sharing session, even with Settings closed.
let guideOpen = false;
let handledPlug;
export function useUsbGuide() {
  return useSyncExternalStore(subscribe, () => guideOpen);
}

export function setUsbGuideOpen(session, open) {
  if (!state?.windows || session !== state.session) return;
  guideOpen = open;
  if (state.usbGuide) handledPlug = state.usbGuide.generation;
  if (!open && setup?.session === session && setup.phase === "busy") setup = null;
  for (const listener of listeners) listener();
}

function followCable(next) {
  if (next?.session !== state?.session) {
    guideOpen = false;
    handledPlug = undefined;
  }
  if (!next?.windows) return;
  const plug = next.usbGuide;
  if (next.approval || next.devices?.some(({ display }) => display?.path === "USB")) {
    guideOpen = false;
    if (plug) handledPlug = plug.generation;
  } else if (!plug) {
    // An ambiguous scan can hide a still-attached device. A new attachment
    // gets a new generation, so keep the last dismissal within this session.
    if (state?.usbGuide) guideOpen = false;
  } else if (
    guideOpen ||
    (handledPlug !== plug.generation && ["service", "waiting", "repair"].includes(plug.stage))
  ) {
    guideOpen = true;
    handledPlug = plug.generation;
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
      if (active && state) {
        poll = setTimeout(refresh, 300);
      }
    }
  });
  pending = next.catch(() => {});
  return next;
}

function refresh() {
  remoteAction("status").catch(console.error);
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

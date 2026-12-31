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

// Keep the decision for one attachment separate from its current visibility.
// A failed or ambiguous scan temporarily has no generation. Opening help
// manually before plugging in also works, with an undefined generation.
let guide;
function guideVisible() {
  return guide?.open === true && guide.generation === state?.usbGuide?.generation;
}
export function useUsbGuide() {
  return useSyncExternalStore(subscribe, guideVisible);
}

export function setUsbGuideOpen(session, open) {
  if (!state?.windows || session !== state.session) return;
  guide = { generation: state.usbGuide?.generation, open };
  if (!open && setup?.session === session && setup.phase === "busy") setup = null;
  for (const listener of listeners) listener();
}

function followCable(next) {
  if (next?.session !== state?.session) guide = undefined;
  if (!next?.windows) return;
  const plug = next.usbGuide;
  if (next.approval || next.devices?.some(({ display }) => display?.path === "USB")) {
    guide = { generation: plug?.generation ?? guide?.generation, open: false };
  } else if (plug && plug.generation !== guide?.generation) {
    const manual = guide?.open && guide.generation === undefined;
    if (manual || ["service", "waiting", "repair"].includes(plug.stage)) {
      guide = { generation: plug.generation, open: true };
    }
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

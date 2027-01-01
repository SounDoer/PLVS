import { remoteDisplaySupported } from "../appSnapshot.js";
import { semanticFailure } from "../bridge/failures.js";
import { flushSync } from "react-dom";
import { writeClipboardText } from "../../ipc/clipboard.js";
import { requestScreenPower } from "../../hardwareDisplay/connection/screenPower.js";
import { assertExpectedRevision, unavailable, visibleControl } from "./shared.js";
import { remoteDisplayControl } from "../../ipc/remoteDisplay.js";
import { webDisplaySharing } from "../../ipc/webDisplayProbe.js";

// Project by inclusion. Both services also handle private invitations, and Remote
// includes peer commands and presentation data which are not Agent Control state.
function remoteStatus(status) {
  const running = !!status && status.running !== false;
  return {
    available: status?.unavailable !== true,
    enabled: status?.enabled ?? running,
    running,
    connection: status?.usbOnly ? "usbOnly" : "auto",
    connectionLocked: status?.forcedUsb === true,
    session: status?.session ?? null,
    devices: (status?.devices ?? []).map(({ selector, name, assigned, elsewhere, display }) => ({
      device: selector,
      name,
      assigned,
      elsewhere,
      route: display?.path ?? null,
    })),
    request: status?.approval ?? null,
    wireless: status?.wireless === true,
    invitationId: status?.invitationId ?? null,
    expiresInSeconds: status?.expiresInSeconds ?? null,
  };
}

function webStatus(status) {
  return {
    available: status.available === true,
    running: status.running === true,
    viewers: status.viewers ?? 0,
    session: status.session ?? null,
  };
}

function hardwareStatus(context) {
  const status = context.hardwareDisplayStatus;
  const summary = context.firmwareSummary;
  const current =
    summary?.connectionId != null &&
    summary.connectionId === status?.firmwareUpdate?.connectionId &&
    summary.displayId === status?.display?.id;
  return {
    available: context.hardwareDisplayAvailable === true,
    status: status?.id ?? "off",
    owner: context.hardwareDisplayWorkbench?.workspaceId ?? null,
    screenOn: status?.screen?.on ?? null,
    firmware: current
      ? {
          phase: ["idle", "checking", "download", "install", "reboot", "failed"].includes(
            summary.phase
          )
            ? summary.phase
            : null,
          progress:
            Number.isFinite(summary.progress) && summary.progress >= 0 && summary.progress <= 100
              ? summary.progress
              : null,
          offered: !!summary.id,
          checking: !!summary.checking,
          downloading: !!summary.downloading,
          busy: !!summary.busy,
          failed: !!summary.failed,
        }
      : null,
  };
}

/** @param {import("../bridge/types.js").BridgeContext} ctx */
async function inspect(ctx) {
  const supported = remoteDisplaySupported(ctx.snap.runtime);
  const [web, remote] = await Promise.all([
    webDisplaySharing()
      .then(webStatus)
      .catch(() => ({ available: false, error: "unavailable" })),
    supported
      ? remoteDisplayControl("status")
          .then(remoteStatus)
          .catch(() => ({ available: false, error: "unavailable" }))
      : { available: false },
  ]);
  const context = ctx.live().settingsContext;
  return {
    requestId: ctx.requestId,
    result: {
      revision: ctx.clock.current(),
      workspaceId: context.workspaceId,
      web,
      remote,
      hardware: {
        ...hardwareStatus(context),
        connection: ctx.live().desktopActions?.screenConnection ?? null,
      },
    },
  };
}

const actions = {
  "display.rotateWeb": "rotate",
  "display.revokeRemote": "revoke",
  "display.startWeb": "start",
  "display.stopWeb": "stopSession",
  "display.startRemote": "start",
  "display.stopRemote": "stop",
  "display.remoteConnection": "connection",
  "display.allow": "allow",
  "display.deny": "deny",
  "display.assign": "assign",
  "display.unassign": "unassign",
  "display.rename": "rename",
  "display.resetName": "rename",
  "display.forget": "forget",
};

/** @param {import("../bridge/types.js").BridgeContext} ctx */
async function change(ctx) {
  const { method, params } = ctx.request;
  assertExpectedRevision(ctx, "Workbench", { required: true });
  const web = method.endsWith("Web");
  if (!web && !remoteDisplaySupported(ctx.snap.runtime)) {
    throw semanticFailure(
      "controlUnavailable",
      "$.method",
      "Remote Display requires Windows or macOS.",
      -32012
    );
  }
  if (method === "display.remoteConnection" && !["auto", "usbOnly"].includes(params.mode)) {
    throw semanticFailure("invalidParams", "$.mode", "Choose auto or usbOnly.", -32602);
  }
  const action = method === "display.remoteConnection" ? params.mode : actions[method];
  try {
    const result = web
      ? { web: webStatus(await webDisplaySharing(action, params.session)) }
      : {
          remote: remoteStatus(
            await remoteDisplayControl(
              action,
              params.device !== undefined
                ? JSON.stringify({
                    session: params.session,
                    selector: params.device,
                    alias: method === "display.resetName" ? "" : params.name,
                  })
                : (params.request ?? params.invitationId ?? params.session)
            )
          ),
        };
    return { requestId: ctx.requestId, result: { revision: ctx.clock.current(), ...result } };
  } catch (error) {
    const warning = "Sharing stopped. Could not save the setting. Sharing may resume on restart.";
    if (method === "display.stopRemote" && String(error) === warning) {
      throw semanticFailure("controlUnavailable", "$.params", warning, -32012);
    }
    const busy = String(error) === "Remote Display is in use in another Workbench";
    throw semanticFailure(
      "controlUnavailable",
      "$.params",
      busy
        ? "Another Workbench owns Remote Display."
        : "Display action unavailable. Inspect the current session and request before acting.",
      -32012
    );
  }
}

async function invitation(ctx) {
  const { method, params } = ctx.request;
  assertExpectedRevision(ctx, "Workbench", { required: true });
  const remote = method.includes("Remote");
  if (remote && !remoteDisplaySupported(ctx.snap.runtime)) return unavailable();
  const reply = (result) => ({
    requestId: ctx.requestId,
    result: { revision: ctx.clock.current(), ...result },
  });
  if (method.endsWith("Qr")) {
    const key = remote ? "remoteQr" : "webQr";
    const surface =
      remote && ctx.live().uiNavigation?.activeControl?.(key)?.inDialog
        ? "remoteDisplay"
        : "settings";
    visibleControl(ctx, surface, key);
    const status = await (
      remote ? remoteDisplayControl("status") : webDisplaySharing("readSession", params.session)
    ).catch(() => null);
    assertExpectedRevision(ctx, "Workbench", { required: true });
    const control = visibleControl(ctx, surface, key);
    if (status?.session !== params.session || (remote && control.session !== params.session))
      return unavailable();
    const open = method.startsWith("display.show");
    if (remote && open && !control.open && status.invitationId)
      return unavailable("Revoke the active invitation first.");
    if (!remote) {
      try {
        await control.setQr({ session: params.session, show: open });
      } catch {
        return unavailable();
      }
    } else if (control.open !== open) flushSync(() => control.setOpen(open));
    return reply({ open });
  }
  try {
    if (remote) {
      const result = await remoteDisplayControl("issue", params.session);
      if (!result?.invitation || !result.invitationId) return unavailable();
      return reply({
        invitation: result.invitation,
        invitationId: result.invitationId,
        expiresInSeconds: result.expiresInSeconds,
      });
    }
    const status = await webDisplaySharing("readSession", params.session);
    if (!status?.url || status.session !== params.session) return unavailable();
    if (method === "display.webLink") return reply({ url: status.url });
    await writeClipboardText(status.url);
    return reply({ copied: true });
  } catch {
    return unavailable("Invitation unavailable. Inspect the sharing session again.");
  }
}

async function screenPower(ctx) {
  assertExpectedRevision(ctx, "Workbench", { required: true });
  const { connection, power } = ctx.request.params;
  const actions = ctx.live().desktopActions;
  const { display, screen } = actions?.screen ?? {};
  if (
    !screen ||
    !display?.id ||
    !actions.screenConnection ||
    connection !== actions.screenConnection ||
    !["on", "off"].includes(power)
  )
    return unavailable();
  await requestScreenPower(
    { displayId: display.id, connectionId: screen.connectionId, on: power === "on" },
    null
  ).catch(() => unavailable());
  return {
    requestId: ctx.requestId,
    result: { revision: ctx.clock.current(), screenOn: power === "on" },
  };
}

/** @type {Record<string, import("../bridge/types.js").HandlerEntry>} */
export const displayHandlers = {
  "display.inspect": { run: inspect },
  "display.screenPower": { run: screenPower },
  "display.webLink": { run: invitation },
  "display.copyWebLink": { run: invitation },
  "display.issueRemote": { run: invitation },
  "display.showWebQr": { run: invitation },
  "display.closeWebQr": { run: invitation },
  "display.showRemoteQr": { run: invitation },
  "display.closeRemoteQr": { run: invitation },
  ...Object.fromEntries(Object.keys(actions).map((method) => [method, { run: change }])),
};

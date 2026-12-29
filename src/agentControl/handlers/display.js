import { remoteDisplaySupported } from "../appSnapshot.js";
import { semanticFailure } from "../bridge/failures.js";
import { assertExpectedRevision } from "./shared.js";
import { remoteDisplayControl } from "../../ipc/remoteDisplay.js";
import { webDisplaySharing } from "../../ipc/webDisplayProbe.js";

// Project by inclusion. Both services also handle private invitations, and Remote
// includes peer commands and presentation data which are not Agent Control state.
function remoteStatus(status) {
  return {
    available: true,
    running: !!status,
    session: status?.session ?? null,
    paired: status ? status.paired === true : null,
    request: status?.approval ?? null,
    route: status?.path ?? null,
    wireless: status?.wireless === true,
  };
}

function webStatus(status) {
  return {
    available: status.available === true,
    running: status.running === true,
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
      hardware: hardwareStatus(context),
    },
  };
}

const actions = {
  "display.startWeb": "start",
  "display.stopWeb": "stopSession",
  "display.startRemote": "start",
  "display.stopRemote": "stop",
  "display.allow": "allow",
  "display.deny": "deny",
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
      "Remote Display requires the macOS dev app.",
      -32012
    );
  }
  const action = actions[method];
  try {
    const result = web
      ? { web: webStatus(await webDisplaySharing(action, params.session)) }
      : {
          remote: remoteStatus(
            await remoteDisplayControl(action, params.request ?? params.session)
          ),
        };
    return { requestId: ctx.requestId, result: { revision: ctx.clock.current(), ...result } };
  } catch (error) {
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

/** @type {Record<string, import("../bridge/types.js").HandlerEntry>} */
export const displayHandlers = {
  "display.inspect": { run: inspect },
  ...Object.fromEntries(Object.keys(actions).map((method) => [method, { run: change }])),
};

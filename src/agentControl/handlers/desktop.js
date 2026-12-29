import { flushSync } from "react-dom";
import { writeClipboardText } from "../../ipc/clipboard.js";
import { MODULE_CATALOG } from "../../workspace/moduleCatalog.js";
import { measurePlacementGeometry } from "../../workspace/panelPlacementGeometry.js";
import { placementRequest } from "../appSnapshot.js";
import { AGENT_CONTROL_PROMPT_STARTER } from "../promptStarter.js";
import { awaitWorkspacePersistence } from "../bridge/settlement.js";
import { assertExpectedRevision, unavailable, visibleControl } from "./shared.js";

async function close(ctx) {
  function prepare() {
    assertExpectedRevision(ctx, "Workbench", { required: true });
    const control = visibleControl(ctx, "closeConfirmation", "closeChoice");
    return control.prepare(ctx.request.params) ?? unavailable();
  }
  prepare();
  // A closing Workbench can take down its own transport. Revalidate at delivery.
  return {
    requestId: ctx.requestId,
    awaitDelivery: true,
    afterResponse: () => prepare()(),
    result: { revision: ctx.clock.current(), accepted: true },
  };
}

async function run(ctx) {
  assertExpectedRevision(ctx, "Workbench", { required: true });
  const { params, method } = ctx.request;
  const { desktopActions: actions, workspace, waitForWorkspacePersistenceEnqueue } = ctx.live();
  if (!actions) return unavailable();
  let result;
  if (method === "desktop.copyPrompt") {
    await writeClipboardText(AGENT_CONTROL_PROMPT_STARTER);
    result = { copied: true };
  } else if (method === "desktop.retryAutostart") {
    if (!actions.retryAutostart) return unavailable();
    await actions.retryAutostart();
    result = { attempted: true };
  } else {
    if (method === "desktop.showMissing") {
      if (!actions.stats) return unavailable();
      flushSync(() => actions.stats.onShowMissing());
      result = { accepted: true };
    } else {
      const notice = workspace.placementNotice;
      if (actions.docked || !actions.addPanel || !actions.confirmPinnedAdd) return unavailable();
      const add = method === "panel.add";
      if (
        add
          ? !Object.hasOwn(MODULE_CATALOG, params.moduleId)
          : !notice?.moduleId || placementRequest(notice)?.placement !== params.placement
      )
        return unavailable();
      const geometry = measurePlacementGeometry(workspace);
      flushSync(() =>
        add
          ? actions.addPanel(params.moduleId, geometry)
          : actions.confirmPinnedAdd(notice, geometry)
      );
      const current = ctx.live().workspace;
      const panelId = current.panelOrder.find((id) => !workspace.panelOrder.includes(id));
      const placement = placementRequest(current.placementNotice);
      if (!panelId && !placement)
        return unavailable("No space for a new panel. Inspect the current layout.");
      result = { added: !!panelId, panelId: panelId ?? null, placement };
    }
    const current = ctx.live().workspace;
    if (current !== workspace && current.panelsById !== workspace.panelsById)
      await awaitWorkspacePersistence(waitForWorkspacePersistenceEnqueue, current, method);
    await ctx.flush();
  }
  return { requestId: ctx.requestId, result: { ...result, revision: ctx.clock.current() } };
}

/** @type {Record<string,import("../bridge/types.js").HandlerEntry>} */
export const desktopHandlers = {
  "desktop.closeChoice": { run: close },
  "desktop.saveAndQuit": { run: close },
  "desktop.showMissing": { run },
  "desktop.retryAutostart": { run },
  "desktop.copyPrompt": { run },
  "panel.add": { run },
  "panel.confirmPlacement": { run },
};

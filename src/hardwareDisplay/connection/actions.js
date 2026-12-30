import { useMemo } from "react";
import { planDeviceAction } from "../protocol/content.js";

// The Workbench can reset or replace the native meter before the USB
// reader publishes the next measurement. Neither side alone identifies it.
export function useActionContext({
  generation,
  workbenchResetEpoch,
  liveClearTarget,
  liveLifecycle,
  snapshotActive,
  canClear,
  ready,
  blocked,
}) {
  const { selection, meter } = ready ? liveClearTarget() : {};
  return useMemo(
    () => ({
      generation,
      workbenchResetEpoch,
      selection,
      meter,
      liveLifecycle,
      snapshotActive,
      canClear,
      ready,
      blocked,
    }),
    [
      generation,
      workbenchResetEpoch,
      selection,
      meter,
      liveLifecycle,
      snapshotActive,
      canClear,
      ready,
      blocked,
    ]
  );
}

async function dispatch(request, now) {
  const context = now.actionContext;
  const changed = { outcome: 1, message: "State Changed" };
  if (!context.ready || context.blocked || !now.connection.delivery.accepts(request, context))
    return changed;
  const plan = planDeviceAction(request.action, now);
  if ("refuse" in plan) return { outcome: 1, message: plan.refuse };

  // The source selection changes synchronously, ahead of the File render.
  const target = now.liveClearTarget();
  if (
    target.selection.mode !== "live" ||
    target.selection !== context.selection ||
    target.meter !== context.meter
  )
    return changed;
  if (plan.run === "clear") {
    if ((await now.clearAll()) !== true) return { outcome: 1, message: "Clear refused" };
  } else {
    await now.onSourceTransportAction(plan.run);
  }
  return { outcome: 0, message: null };
}

export async function runDeviceAction(request, now, current) {
  const { sender } = now.connection;
  const result = await dispatch(request, now).catch((error) => ({
    outcome: 2,
    message: error instanceof Error ? error.message.slice(0, 40) : "Failed",
  }));
  // Never reply through a replacement connection or replay a failed action.
  if (current(sender)) {
    await sender({ type: "actionResult", request: request.request, ...result }).catch(() => {});
  }
}

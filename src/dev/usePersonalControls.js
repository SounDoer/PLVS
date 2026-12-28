import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { randomUuid } from "../lib/randomUuid.js";
import { remoteAction } from "../ipc/remoteDisplay.js";
import { displayLiveControls } from "../runtime/displayPresentation.js";
import { useMeterDisplayState, useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";

// A receipt authorizes one dispatch. Read the committed Workbench state again
// after the native claim, even when an older render saw an enabled button.
async function dispatch(token, current) {
  if ((await remoteAction("claimLive", token)) !== true) return;
  let accepted = false;
  try {
    const now = current.current;
    const request = now?.request;
    if (!request || request.token !== token || request.scope !== now.scope) return;
    // The source ref changes synchronously, before React commits File mode.
    // clearAll routes to the current source, so guard that last interval too.
    const target = now.liveClearTarget();
    if (
      target.selection.mode !== "live" ||
      target.selection !== now.selection ||
      target.meter !== now.meter
    )
      return;
    if (request.action === "clear" && now.canClear) {
      accepted = (await now.clearAll()) === true;
    } else if (now.primary && request.action === now.primary) {
      await now.onSourceTransportAction(now.primary);
      accepted = true;
    }
  } finally {
    await remoteAction(accepted ? "liveAccepted" : "liveRefused", token);
  }
}

export function usePersonalControls(status) {
  const { sourceMode, liveLifecycle, liveClearTarget, liveDeviceTransition, fileTaskBusy } =
    useMeterRuntime();
  const { selection, meter } = liveClearTarget();
  const { selectedOffset } = useMeterDisplayState();
  const { canClear, measurementResetEpoch, clearAll, onSourceTransportAction } = useSourceActions();
  const { paired, path, controls, revision } = status;
  const snapshotActive = selectedOffset >= 0;
  const allowed = !!path && paired && !status.request && !liveDeviceTransition && !fileTaskBusy;
  // Rotate even for a round trip through File or a new measurement with
  // identical buttons. Never tie this identity to the moving Live clock.
  const guard = useMemo(
    () => ({
      ...displayLiveControls({ sourceMode, liveLifecycle, snapshotActive, canClear }, allowed),
      scope: randomUuid(),
      revision,
      selection,
      meter,
      measurementResetEpoch,
    }),
    [
      sourceMode,
      liveLifecycle,
      snapshotActive,
      canClear,
      allowed,
      revision,
      selection,
      meter,
      measurementResetEpoch,
    ]
  );
  const current = useRef(null);
  const request = controls.pending;
  useLayoutEffect(() => {
    current.current = { ...guard, request, liveClearTarget, clearAll, onSourceTransportAction };
    return () => {
      current.current = null;
    };
  });
  const token = request?.token;
  useEffect(() => {
    if (token) void dispatch(token, current).catch(console.error);
  }, [token]);
  return {
    ticket: controls.ticket,
    result: controls.result,
    pending: !!request,
    scope: guard.scope,
    authorized: allowed,
    snapshotActive,
  };
}

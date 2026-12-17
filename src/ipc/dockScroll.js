import { emitTo, listen } from "@tauri-apps/api/event";
import { DOCK_ACCESSORY_SURFACES } from "../dock/accessoryProtocol.js";
import { createUiNavigationError } from "../uiNavigation/uiNavigationModel.js";
import { randomUuid } from "../lib/randomUuid.js";

const request = "dock-accessory://scroll-request";
const reply = "dock-accessory://scroll-result";

export function listenDockScroll(surface, run) {
  if (!window.__TAURI_INTERNALS__) return Promise.resolve(() => {});
  return listen(request, async ({ payload }) => {
    if (payload?.surface !== surface || Date.now() > payload.deadline) return;
    const response = { surface, id: payload.id };
    try {
      response.result = await run(payload.method, payload.params);
    } catch (error) {
      response.reason = error.reason ?? "uiNotSettled";
    }
    await emitTo("main", reply, response);
  });
}

export async function requestDockScroll(surface, method, params, beforeDispatch = null) {
  if (!DOCK_ACCESSORY_SURFACES.includes(surface))
    throw createUiNavigationError("surfaceUnavailable");
  const id = randomUuid();
  const timeout = 1200 + (params.durationMs ?? 0);
  let timer;
  let finish;
  const response = new Promise((resolve) => {
    finish = resolve;
  });
  const stop = await listen(reply, ({ payload }) => {
    if (payload?.id === id && payload.surface === surface) finish(payload);
  });
  try {
    timer = setTimeout(() => finish({ reason: "uiNotSettled" }), timeout);
    beforeDispatch?.();
    await emitTo(surface, request, { id, surface, method, params, deadline: Date.now() + 1200 });
    const value = await response;
    if (value.reason) throw createUiNavigationError(value.reason);
    return value.result;
  } finally {
    clearTimeout(timer);
    stop();
  }
}

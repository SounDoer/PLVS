import { randomUuid } from "../../lib/randomUuid.js";
import { targetId } from "../../hardwareDisplay/firmware/controller.js";
import { assertExpectedRevision, unavailable } from "./shared.js";

// Keep serials and package IDs private. A new connection, review or failure requires
// another inspection, even if the version and Workbench revision have not changed.
const handles = new WeakMap();
function handle(value) {
  if (!value) return null;
  if (!handles.has(value)) handles.set(value, randomUuid());
  return handles.get(value);
}

// A review handle belongs to this controller state and one visible presentation.
// Covering and uncovering the review changes uiGeneration even between inspections.
const reviews = new WeakMap();
function reviewHandle(state, navigation) {
  const ui = navigation?.inspectUi?.();
  const top = ui?.surfaces.filter((s) => s.kind !== "status").at(-1);
  const view = navigation?.activeControl?.("firmwareReview");
  if (
    !view?.id ||
    view.target !== targetId(state) ||
    top?.kind !== "update" ||
    top.busy ||
    ui.window?.form !== view.form ||
    (view.form === "normal" && ui.window.visible !== true)
  ) {
    reviews.delete(state);
    return null;
  }
  const current = reviews.get(state);
  if (current?.id !== view.id || current.generation !== ui.uiGeneration)
    reviews.set(state, { id: view.id, generation: ui.uiGeneration, handle: randomUuid() });
  return reviews.get(state).handle;
}

function project(current, navigation) {
  const state = current?.failure ?? current;
  if (!state?.device) return { available: false };
  const { device, offer } = state;
  const target = !targetId(state)
    ? null
    : state.details
      ? reviewHandle(state, navigation)
      : handle(state);
  return {
    available: true,
    connection: handle(device),
    model: device.model,
    version: device.firmware,
    phase: state.phase,
    progress: state.progress,
    busy: state.busy,
    installed: state.installed,
    errorStage: state.errorStage,
    reviewing: Boolean(state.details && target),
    detached: !!current.failure,
    target,
    offer: offer
      ? {
          status: offer.status,
          version: offer.version ?? null,
          ready: offer.ready === true,
          minimumPlvs: offer.minimumPlvs ?? null,
          notes: offer.notes ?? null,
        }
      : null,
  };
}

async function run(ctx) {
  const { method, params } = ctx.request;
  const controls = ctx.live().desktopActions?.firmware;
  const state = controls?.read();
  const inspection = project(state, ctx.live().uiNavigation);
  const reply = (result) => ({
    requestId: ctx.requestId,
    result: { revision: ctx.clock.current(), ...result },
  });
  if (method === "firmware.inspect") return reply(inspection);
  assertExpectedRevision(ctx, "Workbench", { required: true });
  if (!inspection.available || inspection.busy) return unavailable();
  if (method === "firmware.check") {
    if (
      inspection.connection !== params.connection ||
      !controls.request({ action: "check", ...state.device })
    )
      return unavailable();
  } else {
    if (!inspection.target || params.target !== inspection.target) return unavailable();
    const target = targetId(state.failure ?? state);
    const { reviewing } = inspection;
    if (method === "firmware.dismiss") {
      if (!reviewing) return unavailable();
      controls.dismiss();
    } else if (method === "firmware.stage" || method === "firmware.review") {
      if (
        inspection.detached ||
        inspection.reviewing ||
        state.phase !== "idle" ||
        state.offer.status !== "available" ||
        !controls.request({
          action: method === "firmware.stage" ? "stage" : "details",
          ...state.device,
          id: state.offer.id,
        })
      )
        return unavailable();
    } else {
      if (
        !reviewing ||
        inspection.detached ||
        state.offer.status !== "available" ||
        state.phase !== (method === "firmware.retry" ? "failed" : "idle") ||
        params.version !== state.offer.version
      )
        return unavailable();
      // confirm reserves synchronously. Never wait out a firmware transfer on the broker.
      void controls.confirm(target);
      if (!controls.read().busy) return unavailable();
    }
  }
  return reply({ accepted: true });
}

/** @type {Record<string,import("../bridge/types.js").HandlerEntry>} */
export const firmwareHandlers = Object.fromEntries(
  ["inspect", "check", "stage", "review", "dismiss", "install", "retry"].map((action) => [
    "firmware." + action,
    { run },
  ])
);

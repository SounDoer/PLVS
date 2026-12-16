import { requestDockScroll } from "../ipc/dockScroll.js";
import { createUiNavigationError } from "../uiNavigation/uiNavigationModel.js";

function surfaces(live) {
  const runtime = live().visual?.getRuntime?.();
  if (runtime?.windowForm !== "dock") return [];
  const geometry = runtime.accessoryGeometry;
  if (!geometry) return [];
  return [
    geometry.dockSettings?.visible && (geometry.dockSettings.windowLabel ?? "dock-settings"),
    geometry.dockEditor?.visible && "dock-editor",
    geometry.dockHeader?.visible && "dock-header",
    geometry.dockUpdate?.visible && "dock-update",
    geometry.dockImport?.visible && "dock-import",
  ].filter(Boolean);
}

export async function dockScrollTargets(live) {
  const results = await Promise.allSettled(
    surfaces(live).map(async (surface) => {
      const list = await requestDockScroll(surface, "ui.targets", {});
      return list.map((target) => ({ ...target, surface }));
    })
  );
  return results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
}

// Probe only. Never broadcast a mutation, even when several windows are mounted.
export async function locateDockTarget(live, target) {
  const results = await Promise.allSettled(
    surfaces(live).map(async (surface) => {
      const located = await requestDockScroll(surface, "ui.locate", { target });
      return located && { ...located, surface };
    })
  );
  const matches = results.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : []
  );
  if (matches.length > 1) throw createUiNavigationError("uiConflict");
  if (results.some((result) => result.status === "rejected"))
    throw createUiNavigationError("uiNotSettled");
  return matches[0];
}

export async function scrollDockTarget(live, method, params, check) {
  const located = await locateDockTarget(live, params.target);
  if (!located) throw createUiNavigationError("uiTargetNotFound");
  const checkOwner = () => {
    check();
    if (!surfaces(live).includes(located.surface))
      throw createUiNavigationError("surfaceUnavailable");
  };
  checkOwner();
  // Registering the reply listener yields to other UI changes.
  const result = await requestDockScroll(located.surface, method, params, checkOwner);
  return { ...result, surface: located.surface };
}

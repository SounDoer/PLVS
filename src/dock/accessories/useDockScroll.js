import { useEffect } from "react";
import { isTauri } from "../../ipc/env.js";
import { listenDockScroll } from "../../ipc/dockScroll.js";
import { isUiTargetId, locateUiTarget } from "../../uiNavigation/uiTargets.js";
import { readTargetScroll, scrollTargetInfo, scrollUiTarget } from "../../uiNavigation/uiScroll.js";
import { createUiNavigationError } from "../../uiNavigation/uiNavigationModel.js";

export async function handleDockScroll(method, params) {
  if (method === "ui.targets") return scrollTargetInfo();
  if (!isUiTargetId(params.target)) throw createUiNavigationError("uiTargetNotFound");
  if (method === "ui.locate") {
    const located = locateUiTarget(params.target);
    return located.found ? { ...located, scroll: readTargetScroll(params.target) } : null;
  }
  if (!["ui.scroll", "ui.reveal"].includes(method))
    throw createUiNavigationError("uiActionUnavailable");
  return scrollUiTarget(method, params);
}

export function useDockScroll(surface) {
  useEffect(() => {
    if (!isTauri()) return;
    const listening = listenDockScroll(surface, handleDockScroll);
    return () => {
      void listening.then((stop) => stop());
    };
  }, [surface]);
}

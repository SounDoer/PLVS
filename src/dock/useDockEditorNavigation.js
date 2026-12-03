import { useCallback, useEffect, useRef, useState } from "react";
import { useUiSurfaceRegistry } from "../uiNavigation/UiNavigationContext.jsx";
import { createUiNavigationError } from "../uiNavigation/uiNavigationModel.js";

const SURFACE_KINDS = new Set(["sourceGroup", "dropdown", "addPanel", "confirmation"]);

export function useDockEditorNavigation(session, visible) {
  const registry = useUiSurfaceRegistry();
  const [snapshot, setSnapshot] = useState(null);
  const [request, setRequest] = useState(null);
  const pending = useRef(null);
  const sequence = useRef(0);
  const run = useCallback(
    (kind, key, method, target = {}) =>
      new Promise((resolve, reject) => {
        if (!session || pending.current) {
          reject(createUiNavigationError(session ? "uiBusy" : "surfaceUnavailable", { kind }));
          return;
        }
        const id = ++sequence.current;
        const timeout = setTimeout(() => {
          pending.current = null;
          reject(createUiNavigationError("uiNotSettled", { kind }));
        }, 3500);
        pending.current = { id, session, resolve, reject, timeout };
        setRequest({ id, session, kind, key, method, target });
      }),
    [session]
  );
  const receive = useCallback(
    (type, payload) => {
      if (
        type === "editor-registry" &&
        session &&
        payload.session === session &&
        Array.isArray(payload.surfaces) &&
        Array.isArray(payload.targets)
      ) {
        setSnapshot(payload);
      }
      const waiting = pending.current;
      if (
        type === "editor-ui-result" &&
        waiting &&
        payload.session === waiting.session &&
        payload.id === waiting.id
      ) {
        pending.current = null;
        clearTimeout(waiting.timeout);
        if (payload.ok) waiting.resolve();
        else waiting.reject(createUiNavigationError("uiActionUnavailable", {}));
      }
    },
    [session]
  );
  const ready = Boolean(visible && session && snapshot?.session === session);
  useEffect(() => {
    if (!ready || !registry) return undefined;
    const disposers = [];
    for (const { id, descriptor } of snapshot.surfaces) {
      if (!SURFACE_KINDS.has(descriptor.kind)) continue;
      disposers.push(
        registry.registerUiSurface(id, descriptor, {
          current: {
            close: () => run("surface", id, "close"),
            cancel: () => run("surface", id, "cancel"),
            choices: descriptor.choices?.map((choice) => ({
              ...choice,
              run: () => run("surface", id, "decide", { choice: choice.id }),
            })),
          },
        })
      );
    }
    for (const key of snapshot.targets) {
      if (key !== "addPanel" && !/^(sourceGroup|dropdown):.+/.test(key)) continue;
      disposers.push(
        registry.registerUiTarget(key, {
          current: { show: (target) => run("target", key, "show", target) },
        })
      );
    }
    return () => disposers.forEach((dispose) => dispose());
  }, [ready, registry, run, snapshot]);
  useEffect(
    () => () => {
      const waiting = pending.current;
      pending.current = null;
      if (!waiting) return;
      clearTimeout(waiting.timeout);
      waiting.reject(createUiNavigationError("surfaceUnavailable", {}));
    },
    []
  );
  return { ready, request, receive, showPanelReset: () => run("target", "dockPanelReset", "show") };
}

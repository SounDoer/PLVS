import { useEffect, useMemo, useRef } from "react";
import { holdNavigationSurfaces } from "../../uiNavigation/navigationHold.js";

function createRegistry(session, action) {
  const surfaces = new Map();
  const targets = new Map();
  let scheduled = false;
  const report = () => {
    if (!session || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void action("editor-registry", {
        session,
        surfaces: [...surfaces].map(([id, { descriptor }]) => ({ id, descriptor })),
        targets: [...targets.keys()],
      });
    });
  };
  return {
    surfaces,
    targets,
    report,
    registerUiSurface(id, descriptor, actions) {
      surfaces.set(id, { descriptor, actions });
      report();
      return () => {
        surfaces.delete(id);
        report();
      };
    },
    updateUiSurface(id, descriptor) {
      const entry = surfaces.get(id);
      if (!entry) return;
      entry.descriptor = descriptor;
      report();
    },
    registerUiTarget(key, controller) {
      targets.set(key, controller);
      report();
      return () => {
        targets.delete(key);
        report();
      };
    },
  };
}

export function useDockEditorUiRegistry(session, request, action) {
  const handled = useRef(0);
  const registry = useMemo(() => createRegistry(session, action), [action, session]);
  useEffect(() => registry.report(), [registry]);
  useEffect(() => {
    if (!session || request?.session !== session || request.id <= handled.current) return;
    handled.current = request.id;
    const run = async () => {
      if (request.kind === "target") {
        const show = registry.targets.get(request.key)?.current?.show;
        if (!show) throw new Error("Control unavailable.");
        holdNavigationSurfaces();
        return show(request.target);
      }
      const actions = registry.surfaces.get(request.key)?.actions.current;
      if (request.method === "decide") {
        const choice = actions?.choices?.find(({ id }) => id === request.target.choice);
        if (!choice || choice.disabled) throw new Error("Choice unavailable.");
        return choice.run();
      }
      const callback = actions?.[request.method];
      if (!callback) throw new Error("Action unavailable.");
      return callback();
    };
    const reply = (ok) => action("editor-ui-result", { session, id: request.id, ok });
    void run().then(
      () => reply(true),
      () => reply(false)
    );
  }, [action, registry, request, session]);
  return registry;
}

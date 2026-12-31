import { workspaceElement, workspaceDividerPx } from "../workspace/panelPlacementGeometry.js";
import { useEffect, useLayoutEffect, useRef } from "react";
import { observeWebDisplay } from "../ipc/webDisplayProbe.js";

// Load the adapter only for a sharing Workbench. Dock Settings can stop it too.
export function useWebDisplayHost(data, workspace, interfaceSize, suspended) {
  const last = useRef(null);
  const host = useRef(null);
  // Keep the last normal size across Dock and sharing restarts. Rebind
  // when the workspace mounts again, even if the window size is unchanged.
  const extent = useRef(null);
  useLayoutEffect(() => {
    if (suspended || typeof ResizeObserver === "undefined") return;
    const root = workspaceElement();
    if (!root) return;
    function measure() {
      const { clientWidth: width, clientHeight: height } = root;
      if (!width || !height || !root.isConnected) return;
      const dividerPx = workspaceDividerPx();
      const old = extent.current;
      if (old?.width === width && old.height === height && old.dividerPx === dividerPx) return;
      extent.current = { width, height, dividerPx };
      if (last.current) {
        last.current = { ...last.current, extent: extent.current };
        host.current?.update(last.current);
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [suspended]);
  useEffect(() => {
    let revision = 0;
    const dispose = observeWebDisplay(({ running, session }) => {
      const current = ++revision;
      host.current?.close();
      host.current = null;
      if (!running || !session) return;
      import("../ipc/webDisplayHost.js")
        .then(({ startWebDisplayHost }) => {
          if (current !== revision) return;
          host.current = startWebDisplayHost(session);
          host.current.update(last.current);
        })
        .catch(console.error);
    });
    return () => {
      revision++;
      dispose?.();
      host.current?.close();
      host.current = null;
    };
  }, []);
  useEffect(() => {
    last.current = { data, workspace, interfaceSize, extent: extent.current };
    host.current?.update(last.current);
  });
}

import { useEffect, useRef } from "react";
import { observeWebDisplay } from "../ipc/webDisplayProbe.js";

// Load the adapter only for a sharing Workbench. Dock Settings can stop it too.
export function useWebDisplayHost(data, workspace, interfaceSize) {
  const last = useRef(null);
  const host = useRef(null);
  useEffect(() => {
    let revision = 0;
    const dispose = observeWebDisplay(({ running }) => {
      const current = ++revision;
      host.current?.close();
      host.current = null;
      if (!running) return;
      import("../ipc/webDisplayHost.js")
        .then(({ startWebDisplayHost }) => {
          if (current !== revision) return;
          host.current = startWebDisplayHost();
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
    last.current = { data, workspace, interfaceSize };
    host.current?.update(last.current);
  });
}

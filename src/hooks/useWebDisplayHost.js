import { useEffect, useRef } from "react";
import { probeWebDisplay } from "../ipc/webDisplayProbe.js";

// Load the adapter only when this dev Workbench actually has a listener.
export function useWebDisplayHost(data, workspace, interfaceSize) {
  const last = useRef(null);
  const host = useRef(null);
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let disposed = false;
    probeWebDisplay()
      .then(async (ids) => {
        if (disposed || ids == null) return;
        const { startWebDisplayHost } = await import("../ipc/webDisplayHost.js");
        if (disposed) return;
        host.current = startWebDisplayHost();
        host.current.update(last.current);
      })
      .catch(console.error);
    return () => {
      disposed = true;
      host.current?.close();
      host.current = null;
    };
  }, []);
  useEffect(() => {
    last.current = { data, workspace, interfaceSize };
    host.current?.update(last.current);
  });
}

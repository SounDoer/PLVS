import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { readLiveHistoryRange } from "../ipc/commands.js";
import {
  visualDemand,
  loadVisualChunks as readChunks,
  visualViews,
} from "../lib/archivedVisuals.js";

export { visualDemand };
export function loadVisualChunks(token, wanted, cache, signal) {
  return readChunks(token, wanted, cache, signal, readLiveHistoryRange);
}

function sameDemand(a, b) {
  return a.size === b.size && [...a.keys()].every((chunk) => b.has(chunk));
}

export function useArchivedVisuals(source, tokenRef, time, through) {
  const wanted = useMemo(() => visualDemand(source, time, through), [source, time, through]);
  const [result, setResult] = useState(null);
  const pending = useRef(null);
  const inFlight = useRef(Promise.resolve());
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
      setResult(null);
    },
    [source]
  );
  useLayoutEffect(() => {
    if (pending.current && sameDemand(pending.current.wanted, wanted)) return;
    pending.current?.abort();
    pending.current = null;
    if (!wanted.size) return;
    if (result?.source === source && sameDemand(result.wanted, wanted)) return;
    const controller = new AbortController();
    pending.current = { wanted, abort: () => controller.abort() };
    const finish = (chunks) => {
      if (controller.signal.aborted) return;
      pending.current = null;
      setResult({ source, wanted, chunks });
    };
    // Native reads cannot be interrupted. Keep a single request in flight
    // and skip intermediate targets that disappeared while it was running.
    const token = tokenRef.current;
    const cache = (result?.source === source && result.chunks) || new Map();
    inFlight.current = inFlight.current.then(async () => {
      if (controller.signal.aborted) return;
      try {
        finish(await loadVisualChunks(token, wanted, cache, controller.signal));
      } catch {
        finish(null);
      }
    });
  }, [source, wanted, result, tokenRef]);
  return useMemo(() => {
    return visualViews(
      wanted,
      result?.source === source && sameDemand(result.wanted, wanted),
      result
    );
  }, [source, wanted, result]);
}

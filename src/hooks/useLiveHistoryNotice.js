import { useState, useEffect } from "react";
import { onLiveHistoryStatus } from "../ipc/events.js";

const notices = {
  shortened: { kind: "warning", text: "Available history shortened. Low disk space." },
  paused: { kind: "warning", text: "History recording paused. Low disk space." },
  failed: { kind: "warning", text: "History recording unavailable." },
};

// Storage status is independent of transient notices. Recovery must never
// clear an unrelated transport or device error.
export function useLiveHistoryNotice(enabled, visible = true) {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const subscription = onLiveHistoryStatus((value) => {
      if (active) setStatus(notices[value] ?? null);
    });
    return () => {
      active = false;
      void subscription.then((stop) => stop());
    };
  }, [enabled]);
  // Keep listening during Off and File so recovery cannot leave a stale warning.
  return enabled && visible ? status : null;
}

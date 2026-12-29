import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./env.js";

export function webDisplaySharing(action = "status", session = undefined) {
  return invoke("web_display_sharing", { action, ...(session !== undefined && { session }) });
}

// Only signal the state change. The invitation never travels on the event bus.
export function observeWebDisplay(update) {
  if (!isTauri()) return;
  let disposed = false,
    revision = 0,
    off;
  async function refresh() {
    const current = ++revision;
    try {
      const status = await webDisplaySharing();
      if (!disposed && current === revision) update(status);
    } catch (error) {
      if (!disposed) console.error(error);
    }
  }
  listen("web-display-changed", refresh)
    .then((unsubscribe) => {
      if (disposed) unsubscribe();
      else {
        off = unsubscribe;
        void refresh();
      }
    })
    .catch(console.error);
  return () => {
    disposed = true;
    off?.();
  };
}

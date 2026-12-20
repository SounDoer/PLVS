import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export function liveSnapshot(expected = null, targetMs = null, offsetMs = null) {
  return invoke("live_snapshot", { expected, targetMs, offsetMs });
}

export function onLiveSnapshot(handler) {
  return listen("live-snapshot-changed", ({ payload }) => handler(payload));
}

import { invoke } from "@tauri-apps/api/core";
export function probeWebDisplay() {
  return invoke("web_display_publish", { clients: [], packet: null });
}

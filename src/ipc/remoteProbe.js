import { invoke } from "@tauri-apps/api/core";

export function observeRemoteProbe(update) {
  let stopped = false;
  let timer;
  async function check() {
    try {
      const status = await invoke("remote_probe_status");
      if (stopped || !status) return;
      const [name, connected] = status;
      update(connected ? name : null);
      timer = setTimeout(check, 400);
    } catch (error) {
      if (!stopped) {
        update(null);
        console.error(error);
      }
    }
  }
  void check();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function publishRemoteProbe(clients, packet) {
  return invoke("remote_probe_publish", { clients, packet });
}

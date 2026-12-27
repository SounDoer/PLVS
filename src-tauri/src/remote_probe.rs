//! Optional loopback sink for an independent display in an isolated dev Workbench.
//! This server has no guest pages, invitation, device commands or Library API.
use crate::web_display::server::{Audience, Server, ServerConfig};
use std::net::Ipv4Addr;
use std::sync::Arc;
use tauri::{AppHandle, Manager, Runtime};

struct Probe {
  preset: String,
  server: Server,
}

pub fn start<R: Runtime>(app: &AppHandle<R>) {
  let (Ok(port), Ok(preset)) = (
    std::env::var("PLVS_REMOTE_PORT"),
    std::env::var("PLVS_REMOTE_PRESET"),
  ) else {
    return;
  };
  let Some(port) = port.parse::<u16>().ok().filter(|p| *p != 0) else {
    log::warn!("Invalid Remote probe port");
    return;
  };
  if preset.trim().is_empty() {
    return;
  }
  let config = ServerConfig {
    bind: (Ipv4Addr::LOCALHOST, port).into(),
    max_clients: 2,
    require_invite: false,
    page_stats: false,
  };
  match Server::start(config, Arc::new(|_| None)) {
    Ok(server) => {
      app.manage(Probe { preset, server });
    }
    Err(error) => log::warn!("Cannot start Remote probe: {error}"),
  }
}

#[tauri::command]
pub fn remote_probe_status(window: tauri::WebviewWindow) -> Option<(String, bool)> {
  if window.label() != "main" {
    return None;
  }
  let probe = window.try_state::<Probe>()?;
  Some((probe.preset.clone(), probe.server.client_count() > 0))
}

#[tauri::command]
pub fn remote_probe_publish(
  window: tauri::WebviewWindow,
  clients: Vec<u64>,
  packet: Option<String>,
) -> Option<Audience> {
  if window.label() != "main" {
    return None;
  }
  let probe = window.try_state::<Probe>()?;
  Some(probe.server.publish(&clients, packet))
}

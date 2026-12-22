//! Dev-only browser delivery of the active Workbench presentation.

#![cfg_attr(not(feature = "dev-identity"), allow(dead_code))]

pub mod server;
pub mod websocket;

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, Runtime};

use server::{Asset, AssetSource, Server, ServerConfig};

const MAX_PAGES: usize = 4;

/// Managed state: the running server, if any.
#[derive(Default)]
pub struct WebDisplay {
  running: Mutex<Option<Server>>,
}

/// Polling with an empty audience also discovers joins during silence. No listener
/// returns None, so a normal desktop launch never needs a polling loop.
#[tauri::command]
pub fn web_display_publish(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, WebDisplay>,
  clients: Vec<u64>,
  packet: Option<String>,
) -> Result<Option<Vec<u64>>, String> {
  if window.label() != "main" || !cfg!(feature = "dev-identity") {
    return Ok(None);
  }
  let running = state
    .running
    .lock()
    .map_err(|_| "Web Display unavailable")?;
  Ok(
    running
      .as_ref()
      .map(|server| server.publish(&clients, packet)),
  )
}

/// Starts serving on `bind`, returning the bound address.
pub fn start<R: Runtime>(app: &AppHandle<R>, bind: SocketAddr) -> Result<SocketAddr, String> {
  let display = app.state::<WebDisplay>();
  let mut running = display
    .running
    .lock()
    .map_err(|_| "Web Display state is unavailable.".to_string())?;
  if let Some(current) = running.as_ref() {
    return Ok(current.address());
  }

  let server = Server::start(
    ServerConfig {
      bind,
      max_clients: MAX_PAGES,
    },
    asset_source(app.clone()),
  )
  .map_err(|error| format!("Web Display could not listen on {bind}: {error}"))?;

  let address = server.address();
  *running = Some(server);
  log::info!("Web Display is serving on http://{address}/");
  Ok(address)
}

#[allow(dead_code)] // The dev prototype has no stop control yet.
pub fn stop<R: Runtime>(app: &AppHandle<R>) {
  let Some(running) = app
    .state::<WebDisplay>()
    .running
    .lock()
    .ok()
    .and_then(|mut r| r.take())
  else {
    return;
  };
  running.stop();
  log::info!("Web Display stopped.");
}

/// Development only: `PLVS_WEB_DISPLAY_PORT=<port>` serves on loopback, and
/// `PLVS_WEB_DISPLAY_LAN=1` on every interface, which is how a phone reaches it. Nothing is
/// encrypted or paired yet, so this never runs in a stable or preview build.
#[cfg(feature = "dev-identity")]
pub fn start_from_environment<R: Runtime>(app: &AppHandle<R>) {
  let Some(port) = std::env::var("PLVS_WEB_DISPLAY_PORT")
    .ok()
    .and_then(|value| value.parse::<u16>().ok())
  else {
    return;
  };
  let lan = std::env::var("PLVS_WEB_DISPLAY_LAN").as_deref() == Ok("1");
  let host: std::net::IpAddr = if lan {
    std::net::Ipv4Addr::UNSPECIFIED.into()
  } else {
    std::net::Ipv4Addr::LOCALHOST.into()
  };
  if let Err(error) = start(app, (host, port).into()) {
    // Another Workbench may hold the port; each Workbench is its own process.
    log::warn!("{error}");
  }
}

fn asset_source<R: Runtime>(app: AppHandle<R>) -> AssetSource {
  Arc::new(move |path: &str| {
    // Tauri reads the embedded `dist/` in a bundle and the `dist/` folder in development, where
    // `npm run build:web-display` must have run.
    let asset = app.asset_resolver().get(path.to_string())?;
    // An unknown path resolves to the desktop's index.html; never serve that page here.
    let served_page = path.ends_with(".html");
    if asset.mime_type.starts_with("text/html") && !served_page {
      return None;
    }
    Some(Asset {
      bytes: asset.bytes,
      mime_type: asset.mime_type,
    })
  })
}

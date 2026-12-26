//! Read-only browser delivery of the active Workbench presentation.

#![cfg_attr(not(feature = "dev-identity"), allow(dead_code))]

pub mod server;
pub mod websocket;

use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, Runtime};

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
) -> Result<Option<server::Audience>, String> {
  if window.label() != "main" {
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

// Ask the OS which interface it would use. UDP connect does not send a
// datagram. Bind only that private IPv4 address, never all interfaces.
fn lan_address() -> Result<SocketAddr, String> {
  let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|e| e.to_string())?;
  for destination in [
    [192, 0, 2, 1],
    [192, 168, 1, 1],
    [10, 0, 0, 1],
    [172, 16, 0, 1],
  ] {
    if socket.connect((Ipv4Addr::from(destination), 9)).is_err() {
      continue;
    }
    if let Ok(SocketAddr::V4(addr)) = socket.local_addr() {
      if addr.ip().is_private() {
        return Ok((*addr.ip(), 0).into());
      }
    }
  }
  Err("Connect to a private IPv4 network to share this Workbench.".into())
}

#[derive(serde::Serialize)]
pub struct Sharing {
  available: bool,
  running: bool,
  url: Option<String>,
}

#[tauri::command]
pub fn web_display_sharing(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, WebDisplay>,
  action: String,
) -> Result<Sharing, String> {
  if !matches!(
    window.label(),
    "main" | crate::dock_accessories::DOCK_SETTINGS_LABEL
  ) {
    return Err("Only Workbench Settings can manage Web Display.".into());
  }
  if !cfg!(feature = "dev-identity") {
    if action != "status" {
      return Err("Web Display is unavailable in this build.".into());
    }
    return Ok(Sharing {
      available: false,
      running: false,
      url: None,
    });
  }
  let mut running = state
    .running
    .lock()
    .map_err(|_| "Web Display unavailable")?;
  match action.as_str() {
    "status" => {}
    "start" => {
      if running.is_none() {
        *running = Some(start(window.app_handle(), lan_address()?, true)?);
      }
    }
    "stop" => {
      if let Some(server) = running.take() {
        server.stop();
      }
    }
    _ => return Err("Unknown Web Display action.".into()),
  }
  let status = Sharing {
    available: true,
    running: running.is_some(),
    url: running.as_ref().map(Server::invitation),
  };
  drop(running);
  if action != "status" {
    let _ = window.emit("web-display-changed", ());
  }
  Ok(status)
}

fn start<R: Runtime>(
  app: &AppHandle<R>,
  bind: SocketAddr,
  require_invite: bool,
) -> Result<Server, String> {
  let assets = asset_source(app.clone());
  if assets("web-display/web-display.html").is_none() {
    return Err("The Web Display page is unavailable in this build.".into());
  }
  Server::start(
    ServerConfig {
      bind,
      max_clients: MAX_PAGES,
      require_invite,
      #[cfg(any(test, feature = "dev-identity"))]
      page_stats: !require_invite || std::env::var("PLVS_WEB_DISPLAY_STATS").as_deref() == Ok("1"),
    },
    assets,
  )
  .map_err(|error| format!("Could not start Web Display. {error}"))
}

// Local instrumentation only. LAN sharing always requires the Settings action.
#[cfg(feature = "dev-identity")]
pub fn start_from_environment<R: Runtime>(app: &AppHandle<R>) {
  let Some(port) = std::env::var("PLVS_WEB_DISPLAY_PORT")
    .ok()
    .and_then(|v| v.parse::<u16>().ok())
  else {
    return;
  };
  match start(app, (Ipv4Addr::LOCALHOST, port).into(), false) {
    Ok(server) => {
      *app.state::<WebDisplay>().running.lock().unwrap() = Some(server);
    }
    Err(error) => log::warn!("{error}"),
  }
}

fn asset_source<R: Runtime>(app: AppHandle<R>) -> AssetSource {
  Arc::new(move |path: &str| {
    // Tauri reads the embedded `dist/` in a bundle and the `dist/` folder in development, where
    // `npm run build:web-display` must have run.
    let asset = app.asset_resolver().get(path.to_string())?;
    // An unknown path resolves to the desktop's index.html; never serve that page here.
    let served_page = path.ends_with(".html");
    if asset.mime_type.starts_with("text/html")
      && (!served_page
        || !asset
          .bytes
          .windows(b"PLVS Web Display".len())
          .any(|v| v == b"PLVS Web Display"))
    {
      return None;
    }
    Some(Asset {
      bytes: asset.bytes,
      mime_type: asset.mime_type,
    })
  })
}

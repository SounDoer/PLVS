//! Read-only browser delivery of the active Workbench presentation.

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
pub(crate) fn web_display_publish(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, WebDisplay>,
  app: tauri::State<'_, crate::state::AppState>,
  live: Option<crate::engine::live_session::readers::LivePublication>,
  session: String,
  clients: Vec<u64>,
  packet: Option<String>,
) -> Result<Option<server::Audience>, String> {
  if window.label() != "main" {
    return Ok(None);
  }
  state.publish_view(&app.live, live, &session, &clients, packet)
}

// Ask the OS which interface it would use. UDP connect does not send a
// datagram. Bind only that private IPv4 address, never all interfaces.
pub(crate) fn lan_address() -> Result<SocketAddr, String> {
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
  viewers: usize,
  url: Option<String>,
  session: Option<String>,
}

#[tauri::command]
pub fn web_display_sharing(
  window: tauri::WebviewWindow,
  state: tauri::State<'_, WebDisplay>,
  action: String,
  session: Option<String>,
) -> Result<Sharing, String> {
  if !matches!(
    window.label(),
    "main" | crate::dock_accessories::DOCK_SETTINGS_LABEL
  ) {
    return Err("Only Workbench Settings can manage Web Display.".into());
  }
  let status = state.share(&action, session.as_deref(), || {
    start(window.app_handle(), lan_address()?, true)
  })?;
  if !matches!(action.as_str(), "status" | "readSession") {
    let _ = window.emit("web-display-changed", ());
  }
  Ok(status)
}

impl WebDisplay {
  fn publish_view(
    &self,
    source: &crate::engine::live_session::LiveSession,
    live: Option<crate::engine::live_session::readers::LivePublication>,
    session: &str,
    clients: &[u64],
    packet: Option<String>,
  ) -> Result<Option<server::Audience>, String> {
    // Release engine locks before inspecting sockets or enqueueing packets.
    if let Some(input) = live {
      if !source.accepts_publication("main", &input) {
        return Err("Live display changed".into());
      }
      if packet.is_some() && !source.meter_responsive(&input) {
        return Err("Live meter unresponsive".into());
      }
    }
    self.publish(session, clients, packet)
  }

  // Rotation can beat the frontend notification. Check under the same lock
  // for discovery and payloads so a retired host cannot learn new clients.
  fn publish(
    &self,
    session: &str,
    clients: &[u64],
    packet: Option<String>,
  ) -> Result<Option<server::Audience>, String> {
    let running = self.running.lock().map_err(|_| "Web Display unavailable")?;
    Ok(
      running
        .as_ref()
        .filter(|server| server.session() == session)
        .map(|server| server.publish(clients, packet)),
    )
  }

  // Opening Settings must not even probe the network. Resolve the LAN address
  // only when the user starts a new share.
  fn share(
    &self,
    action: &str,
    session: Option<&str>,
    open: impl FnOnce() -> Result<Server, String>,
  ) -> Result<Sharing, String> {
    let mut running = self.running.lock().map_err(|_| "Web Display unavailable")?;
    match action {
      "status" => {}
      "start" => {
        if running.is_none() {
          *running = Some(open()?);
        }
      }
      "rotate" | "readSession" => {
        if session.is_none() || running.as_ref().map(Server::session) != session {
          return Err("Web Display session changed".into());
        }
        if action == "rotate" {
          // Keep the existing listener and viewers on a failed replacement.
          if let Some(previous) = running.replace(open()?) {
            previous.stop();
          }
        }
      }
      "stop" | "stopSession" => {
        if action == "stopSession"
          && (session.is_none() || running.as_ref().map(Server::session) != session)
        {
          return Err("Web Display session changed".into());
        }
        if let Some(server) = running.take() {
          server.stop();
        }
      }
      _ => return Err("Unknown Web Display action.".into()),
    }
    Ok(Sharing {
      available: true,
      running: running.is_some(),
      viewers: running.as_ref().map_or(0, Server::client_count),
      url: running.as_ref().map(Server::invitation),
      session: running.as_ref().map(|server| server.session().to_owned()),
    })
  }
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
      page_stats: cfg!(feature = "dev-identity")
        && (!require_invite || std::env::var("PLVS_WEB_DISPLAY_STATS").as_deref() == Ok("1")),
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

#[cfg(test)]
mod desktop_probe;

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn all_identities_offer_sharing_without_listening_until_requested() {
    let state = WebDisplay::default();
    let unexpected = || panic!("unexpected listener start");
    let off = state.share("status", None, unexpected).unwrap();
    assert!(off.available && !off.running && off.url.is_none());
    assert!(state.share("invalid", None, unexpected).is_err());
    let open = || {
      Server::start(
        ServerConfig {
          bind: (Ipv4Addr::LOCALHOST, 0).into(),
          max_clients: MAX_PAGES,
          require_invite: true,
          page_stats: false,
        },
        Arc::new(|_| None),
      )
      .map_err(|e| e.to_string())
    };
    let on = state.share("start", None, open).unwrap();
    assert!(on.available && on.running);
    assert!(on.url.as_ref().unwrap().contains('#'));
    assert_eq!(state.share("status", None, unexpected).unwrap().url, on.url);
    assert_eq!(state.share("start", None, unexpected).unwrap().url, on.url);
    assert!(state
      .share("stopSession", Some("stale"), unexpected)
      .is_err());
    assert!(state.share("stopSession", None, unexpected).is_err());
    assert_eq!(state.share("status", None, unexpected).unwrap().url, on.url);
    assert_eq!(on.viewers, 0);
    assert!(state.share("rotate", Some("stale"), unexpected).is_err());
    assert!(state.share("readSession", None, unexpected).is_err());
    assert!(state
      .share("rotate", on.session.as_deref(), || Err("offline".into()))
      .is_err());
    assert_eq!(
      state
        .share("readSession", on.session.as_deref(), unexpected)
        .unwrap()
        .url,
      on.url
    );
    assert!(state
      .publish(on.session.as_deref().unwrap(), &[], None)
      .unwrap()
      .is_some());
    let replacement = state.share("rotate", on.session.as_deref(), open).unwrap();
    assert_ne!(on.url, replacement.url);
    assert!(state
      .share("readSession", on.session.as_deref(), unexpected)
      .is_err());
    let old = on.session.as_deref().unwrap();
    let current = replacement.session.as_deref().unwrap();
    assert!(state.publish(old, &[], None).unwrap().is_none());
    assert!(state
      .publish(old, &[1], Some("late".into()))
      .unwrap()
      .is_none());
    assert!(state.publish(current, &[], None).unwrap().is_some());
    let on = replacement;
    let stopped = state
      .share("stopSession", on.session.as_deref(), unexpected)
      .unwrap();
    assert!(state
      .share("stopSession", on.session.as_deref(), unexpected)
      .is_err());
    assert!(state
      .publish(on.session.as_deref().unwrap(), &[], None)
      .unwrap()
      .is_none());
    assert!(stopped.available && !stopped.running && stopped.url.is_none());
    assert!(!state.share("status", None, unexpected).unwrap().running);
  }
}

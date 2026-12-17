//! Remote Display: a Workbench serving its view to a browser on the LAN (an iPad or a phone).
//! The page is the desktop React app built by `vite.remote-display.config.js`; it mirrors this
//! Workbench's persisted state read-only and renders the frames this Workbench forwards.
//!
//! The prototype mirrors the desktop Live channel at the IPC boundary. It shares the desktop
//! delivery rate and analysis selection. Milestone 1 starts the server only
//! from the dev identity's environment (`start_from_environment`); the Settings switch, pairing
//! and the choice of Workbench come with milestone 2 (PLVS-Notebook
//! `projects/2026-12-16-ios-display/design.md`).

// Only the dev identity can start it in milestone 1.
#![cfg_attr(not(feature = "dev-identity"), allow(dead_code))]

pub mod server;
pub mod state;
pub mod websocket;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, Runtime};

use server::{Asset, AssetSource, Server, ServerConfig, StateSource};

const STATE_INTERVAL: Duration = Duration::from_secs(1);
const MAX_PAGES: usize = 4;

/// Managed state: the running server, if any.
#[derive(Default)]
pub struct RemoteDisplay {
  running: Mutex<Option<Server>>,
}

impl RemoteDisplay {
  /// Wrap both the initial desktop channel and its replacement after a webview reload.
  pub fn attach(&self, desktop: Channel<InvokeResponseBody>) -> Channel<InvokeResponseBody> {
    let Some(sink) = self
      .running
      .lock()
      .ok()
      .and_then(|r| r.as_ref().map(Server::frame_sink))
    else {
      return desktop;
    };
    Channel::new(move |body| {
      if let InvokeResponseBody::Raw(message) = &body {
        sink.publish(message.clone());
      }
      desktop.send(body)
    })
  }
}

/// Starts serving on `bind`, returning the bound address.
pub fn start<R: Runtime>(app: &AppHandle<R>, bind: SocketAddr) -> Result<SocketAddr, String> {
  let remote = app.state::<RemoteDisplay>();
  let mut running = remote
    .running
    .lock()
    .map_err(|_| "Remote Display state is unavailable.".to_string())?;
  if let Some(current) = running.as_ref() {
    return Ok(current.address());
  }

  let (identity_root, workspace_id) = app
    .state::<crate::persistence::commands::PersistenceRuntime>()
    .with_session_raw(|session| {
      Ok((
        session.identity_root().to_path_buf(),
        session.workspace_id().to_string(),
      ))
    })?;
  let server = Server::start(
    ServerConfig {
      bind,
      state_interval: STATE_INTERVAL,
      max_clients: MAX_PAGES,
    },
    asset_source(app.clone()),
    state_source(identity_root, workspace_id),
  )
  .map_err(|error| format!("Remote Display could not listen on {bind}: {error}"))?;

  let address = server.address();
  *running = Some(server);
  log::info!("Remote Display is serving on http://{address}/");
  Ok(address)
}

#[allow(dead_code)] // The Settings switch that stops it arrives with milestone 2.
pub fn stop<R: Runtime>(app: &AppHandle<R>) {
  let Some(running) = app
    .state::<RemoteDisplay>()
    .running
    .lock()
    .ok()
    .and_then(|mut r| r.take())
  else {
    return;
  };
  running.stop();
  log::info!("Remote Display stopped.");
}

/// Development only: `PLVS_REMOTE_DISPLAY_PORT=<port>` serves on loopback, and
/// `PLVS_REMOTE_DISPLAY_LAN=1` on every interface, which is how a phone reaches it. Nothing is
/// encrypted or paired yet, so this never runs in a stable or preview build.
#[cfg(feature = "dev-identity")]
pub fn start_from_environment<R: Runtime>(app: &AppHandle<R>) {
  let Some(port) = std::env::var("PLVS_REMOTE_DISPLAY_PORT")
    .ok()
    .and_then(|value| value.parse::<u16>().ok())
  else {
    return;
  };
  let lan = std::env::var("PLVS_REMOTE_DISPLAY_LAN").as_deref() == Ok("1");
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
    // `npm run build:remote-display` must have run.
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

fn state_source(identity_root: PathBuf, workspace_id: String) -> StateSource {
  // Reads files without the persistence session lock, as a peer Workbench's refresh does.
  Arc::new(move || {
    let hydrated = crate::persistence::hydrate_workspace(&identity_root, &workspace_id)?;
    Ok(state::mirrored_state(&hydrated, &workspace_id))
  })
}

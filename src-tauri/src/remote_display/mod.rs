//! Personal display for the dev identity. Never shares the Web Display audience.
#[cfg_attr(windows, path = "discovery_windows.rs")]
mod bonjour;
mod cable;
mod identity;
mod live;
mod transport;

use crate::web_display::server::Audience;
use base64::{
  engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
  Engine,
};
use identity::Identity;
use live::Controls;
use serde::Serialize;
use std::{
  io,
  net::TcpListener,
  path::PathBuf,
  sync::{Arc, Mutex},
  time::{Duration, Instant},
};
use tokio::sync::{mpsc, oneshot};
use tokio_rustls::TlsAcceptor;
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
fn nonce() -> String {
  Uuid::new_v4().to_string()
}

pub struct Manager {
  root: PathBuf,
  host: Mutex<Option<Host>>,
}
impl Manager {
  pub fn new(root: PathBuf) -> Self {
    Self {
      root,
      host: Mutex::new(None),
    }
  }
}

struct Host {
  shared: Arc<Shared>,
  job: tauri::async_runtime::JoinHandle<()>,
  _bonjour: Option<bonjour::Registration>,
}
impl Drop for Host {
  fn drop(&mut self) {
    self.shared.shutdown();
    self.job.abort();
  }
}

struct Shared {
  tls: TlsAcceptor,
  pin: [u8; 32],
  session: String,
  address: String,
  port: u16,
  state: Mutex<State>,
}

struct Invitation {
  agent_id: Option<String>,
  token: String,
  expires: Instant,
  claimed: bool,
}

struct Approval {
  id: String,
  device: cable::Device,
  reply: oneshot::Sender<bool>,
}

struct State {
  identity: Identity,
  closed: bool,
  invitation: Option<Invitation>,
  approval: Option<Approval>,
  declined: Option<cable::Device>,
  next: u64,
  peers: Vec<Peer>,
  revision: String,
  selected: Option<String>,
  request: Option<Request>,
  controls: Controls,
}

struct Peer {
  id: u64,
  usb: bool,
  send: mpsc::Sender<Arc<str>>,
}

#[derive(Clone, Serialize)]
struct Request {
  client: u64,
  token: String,
  preset: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
  session: String,
  revision: String,
  wireless: bool,
  usb_supported: bool,
  paired: bool,
  approval: Option<String>,
  invitation_id: Option<String>,
  expires_in_seconds: Option<u64>,
  path: Option<&'static str>,
  selected: Option<String>,
  request: Option<Request>,
  controls: Controls,
  #[serde(skip_serializing_if = "Option::is_none")]
  invitation: Option<serde_json::Value>,
}

impl Shared {
  fn new(identity: Identity, address: String, port: u16) -> io::Result<Arc<Self>> {
    Ok(Arc::new(Self {
      tls: identity.tls()?,
      pin: identity.pin(),
      session: nonce(),
      address,
      port,
      state: Mutex::new(State {
        identity,
        closed: false,
        invitation: None,
        approval: None,
        declined: None,
        next: 0,
        peers: vec![],
        revision: nonce(),
        selected: None,
        request: None,
        controls: Controls::new(),
      }),
    }))
  }

  fn shutdown(&self) {
    if let Ok(mut state) = self.state.lock() {
      state.closed = true;
      state.approval = None;
      state.invitation = None;
      state.request = None;
      state.peers.clear();
    }
  }

  fn status(&self, action: &str, token: Option<&str>) -> Result<Status> {
    let mut state = self
      .state
      .lock()
      .map_err(|_| "Remote Display unavailable")?;
    let mut invitation = None;
    match action {
      "status" | "start" => (),
      "issue" | "showCode"
        if token != Some(self.session.as_str())
          || state
            .invitation
            .as_ref()
            .is_some_and(|i| i.expires > Instant::now()) =>
      {
        return Err("Remote invitation unavailable".into())
      }
      "revoke"
        if token.is_some()
          && state
            .invitation
            .as_ref()
            .is_some_and(|i| i.agent_id.as_deref() == token && i.expires > Instant::now()) =>
      {
        state.invitation = None;
      }
      "invite" | "issue" | "showCode" if self.port != 0 && state.identity.paired().is_none() => {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| "Cannot create invitation")?;
        let value = URL_SAFE_NO_PAD.encode(bytes);
        state.invitation = Some(Invitation {
          agent_id: (action == "issue").then(nonce),
          token: value.clone(),
          expires: Instant::now() + Duration::from_secs(120),
          claimed: false,
        });
        invitation = Some(
          serde_json::json!({"address": self.address, "port":self.port, "pin":STANDARD.encode(self.pin),"invite":value}),
        );
      }
      "dismiss" => {
        if state
          .invitation
          .as_ref()
          .is_some_and(|code| Some(code.token.as_str()) == token)
        {
          state.invitation = None;
        }
      }
      "allow" | "deny" => {
        if !state
          .approval
          .as_ref()
          .is_some_and(|a| Some(a.id.as_str()) == token)
        {
          return Err("USB request expired".into());
        }
        if let Some(approval) = state.approval.take() {
          approval
            .reply
            .send(action == "allow")
            .map_err(|_| "USB request expired")?;
          if action == "deny" {
            state.declined = Some(approval.device);
          }
        }
      }
      "claimLive" | "liveAccepted" | "liveRefused" => state.resolve_live(action, token)?,
      "accept" | "reject" => {
        if let Some(req) = state
          .request
          .as_ref()
          .filter(|r| Some(r.token.as_str()) == token)
          .cloned()
        {
          if action == "accept" && state.peers.iter().any(|p| p.id == req.client) {
            state.selected = req.preset;
          }
          state.request = None;
          state.revision = nonce();
        }
      }
      _ => return Err("Remote Display action unavailable".into()),
    }
    let now = Instant::now();
    let active = state.invitation.as_ref().filter(|code| code.expires > now);
    Ok(Status {
      invitation_id: active.and_then(|i| i.agent_id.clone()),
      expires_in_seconds: active.map(|i| (i.expires - now).as_millis().div_ceil(1000) as u64),
      session: self.session.clone(),
      revision: state.revision.clone(),
      wireless: self.port != 0,
      usb_supported: cfg!(target_os = "macos"),
      paired: state.identity.paired().is_some(),
      approval: state.approval.as_ref().map(|a| a.id.clone()),
      path: state
        .peers
        .iter()
        .max_by_key(|p| p.usb)
        .map(|p| if p.usb { "USB" } else { "Wi-Fi" }),
      selected: state.selected.clone(),
      request: state.request.clone(),
      controls: state.controls.clone(),
      invitation,
    })
  }

  fn publish(&self, revision: &str, clients: &[u64], packet: Option<String>) -> Option<Audience> {
    let state = self.state.lock().ok()?;
    if state.closed || state.revision != revision {
      return None;
    }
    let mut deferred = vec![];
    let mut ids = vec![];
    let data = packet.map(Arc::<str>::from);
    for peer in &state.peers {
      if let Some(data) = data.as_ref().filter(|_| clients.contains(&peer.id)) {
        match peer.send.try_send(data.clone()) {
          Ok(()) => (),
          Err(mpsc::error::TrySendError::Full(_)) => deferred.push(peer.id),
          Err(mpsc::error::TrySendError::Closed(_)) => continue,
        }
      }
      ids.push(peer.id);
    }
    Some(if deferred.is_empty() {
      Audience::Ready(ids)
    } else {
      Audience::Partial {
        clients: ids,
        deferred,
      }
    })
  }
}

fn listen(identity: &Identity) -> Option<TcpListener> {
  let addr = crate::web_display::lan_address().ok()?;
  // Remote remembers the last endpoint. Prefer a stable dynamic-range port
  // per Windows identity so reconnects also work on networks filtering mDNS.
  // If it is busy, let Windows choose a free port for QR and discovery.
  if cfg!(windows) {
    let pin = identity.pin();
    let mut preferred = addr;
    preferred.set_port(0xc000 | u16::from_be_bytes([pin[0], pin[1]]));
    if let Ok(listener) = TcpListener::bind(preferred) {
      return Some(listener);
    }
  }
  TcpListener::bind(addr).ok()
}

impl Manager {
  fn control(&self, action: &str, token: Option<&str>) -> Result<Option<Status>> {
    let mut host = self.host.lock().map_err(|_| "Remote Display unavailable")?;
    if action == "start" && host.is_none() {
      let identity = Identity::open(&self.root).map_err(|e| e.to_string())?;
      let listener = listen(&identity);
      let endpoint = listener.as_ref().and_then(|l| l.local_addr().ok());
      let shared = Shared::new(
        identity,
        endpoint.map(|a| a.ip().to_string()).unwrap_or_default(),
        endpoint.map_or(0, |a| a.port()),
      )
      .map_err(|e| e.to_string())?;
      let registration = endpoint.and_then(|a| {
        let label = format!(
          "PLVS-{:016x}",
          u64::from_be_bytes(shared.pin[..8].try_into().ok()?)
        );
        bonjour::Registration::start(&label, a)
      });
      let job = tauri::async_runtime::spawn(transport::run(shared.clone(), listener));
      *host = Some(Host {
        shared,
        job,
        _bonjour: registration,
      });
    }
    if matches!(action, "allow" | "deny" | "issue" | "revoke") && host.is_none() {
      return Err("USB request expired".into());
    }
    if matches!(action, "stop" | "forget") {
      let current = host.as_ref().ok_or("Remote Display stopped")?;
      if token != Some(&current.shared.session) {
        return Err("Remote Display session changed".into());
      }
      if action == "forget" {
        let mut state = current
          .shared
          .state
          .lock()
          .map_err(|_| "Remote Display unavailable")?;
        if state.identity.paired().is_none() {
          return Err("No paired device".into());
        }
        state.identity.store(None).map_err(|e| e.to_string())?;
        state.closed = true;
      }
      *host = None;
    }
    host
      .as_ref()
      .map(|h| h.shared.status(action, token))
      .transpose()
  }
}

#[tauri::command]
pub fn remote_display(
  window: tauri::WebviewWindow,
  manager: tauri::State<'_, Manager>,
  action: String,
  token: Option<String>,
) -> Result<Option<Status>> {
  if window.label() != "main" {
    return Err("Open Remote Display in the Workbench".into());
  }
  manager.control(&action, token.as_deref())
}

#[tauri::command]
pub fn remote_display_publish(
  window: tauri::WebviewWindow,
  manager: tauri::State<'_, Manager>,
  revision: String,
  clients: Vec<u64>,
  packet: Option<String>,
) -> Option<Audience> {
  if window.label() != "main" {
    return None;
  }
  manager
    .host
    .lock()
    .ok()?
    .as_ref()?
    .shared
    .publish(&revision, &clients, packet)
}

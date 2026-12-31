//! Personal display for the dev identity. Never shares the Web Display audience.
#[cfg_attr(windows, path = "discovery_windows.rs")]
mod bonjour;
mod cable;
mod identity;
mod live;
mod network;
#[cfg(windows)]
pub(crate) mod setup;
mod transport;
#[cfg(windows)]
mod usb_driver;

use crate::web_display::server::Audience;
use base64::{
  engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
  Engine,
};
use identity::{Identity, Pairing, Transaction};
use live::Controls;
use serde::Serialize;
use std::{
  io,
  net::SocketAddr,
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
  workspace: String,
  host: Mutex<Option<Host>>,
}
impl Manager {
  pub fn new(root: PathBuf, workspace: String) -> Self {
    Self {
      root,
      workspace,
      host: Mutex::new(None),
    }
  }
}

struct Host {
  shared: Arc<Shared>,
  job: tauri::async_runtime::JoinHandle<()>,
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
  endpoint: Option<SocketAddr>,
  bound_power: Option<u64>,
  network_revision: u64,
  completed_codes: u64,
  network_pending: bool,
  usb_only: bool,
  usb_available: bool,
  #[cfg(windows)]
  usb_driver: usb_driver::Monitor,
  discovery_failed: bool,
  closed: bool,
  invitation: Option<Invitation>,
  approval: Option<Approval>,
  declined: Option<cable::Device>,
  next: u64,
  live_claim: Option<String>,
  displays: Vec<Display>,
}

#[derive(Clone, Serialize)]
struct Display {
  #[serde(skip)]
  generation: String,
  #[serde(skip)]
  peers: Vec<Peer>,
  path: Option<&'static str>,
  connection: String,
  revision: String,
  selected: Option<String>,
  request: Option<Request>,
  controls: Controls,
}

impl Display {
  fn new(pair: &Pairing, workspace: &str) -> Self {
    Self {
      generation: pair.generation.clone(),
      peers: vec![],
      path: None,
      connection: nonce(),
      revision: nonce(),
      selected: pair.selections.get(workspace).cloned(),
      request: None,
      controls: Controls::new(),
    }
  }

  fn retire(&mut self, keep: impl Fn(&Peer) -> bool) {
    let current = self.peers.last().map(|p| p.id);
    self.peers.retain(keep);
    if self.peers.last().map(|p| p.id) != current {
      self.controls = Controls::new();
      self.request = None;
      self.path = self
        .peers
        .last()
        .map(|p| if p.usb { "USB" } else { "Wi-Fi" });
    }
  }

  fn ready(&self, wireless: bool) -> bool {
    self.peers.last().is_some_and(|p| p.usb || wireless)
  }
}

impl State {
  fn observe_cables(&mut self, devices: Option<&[cable::Device]>) {
    self.usb_available = devices.is_some();
    #[cfg(windows)]
    self
      .usb_driver
      .inventory(devices.map(|list| !list.is_empty()));
    // Losing the provider cancels approval but cannot prove a denied device was unplugged.
    if self
      .approval
      .as_ref()
      .is_some_and(|approval| !matches!(devices, Some([only]) if *only == approval.device))
    {
      self.approval = None;
    }
    if let Some(devices) = devices {
      let _ = cable::candidate(devices, &mut self.declined);
    }
  }

  fn sync(&mut self) -> io::Result<Transaction> {
    let guard = self
      .identity
      .refresh()
      .inspect_err(|_| self.displays.clear())?;
    self
      .displays
      .retain(|d| self.identity.assigned(&d.generation).is_some());
    Ok(guard)
  }
  // A suspended runtime can resume an IPC claim or a pairing handshake
  // before the background network sampler has had a chance to run.
  fn wireless_ready(&self) -> bool {
    self.endpoint.is_some()
      && self
        .bound_power
        .is_none_or(|at_bind| at_bind == crate::audio::system_power::transitions())
  }
}

#[derive(Clone)]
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
  wireless: bool,
  network_revision: u64,
  completed_codes: u64,
  network_pending: bool,
  usb_only: bool,
  discovery_failed: bool,
  usb_supported: bool,
  #[cfg(windows)]
  usb_guide: Option<usb_driver::Guide>,
  windows: bool,
  devices: Vec<DeviceStatus>,
  approval: Option<String>,
  invitation_id: Option<String>,
  expires_in_seconds: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  invitation: Option<serde_json::Value>,
}

#[derive(Serialize)]
struct DeviceStatus {
  id: String,
  generation: String,
  name: String,
  alias: String,
  assigned: bool,
  elsewhere: bool,
  display: Option<Display>,
}

#[derive(serde::Deserialize)]
struct Edit {
  session: String,
  generation: String,
  alias: Option<String>,
  #[serde(rename = "expectedAlias")]
  expected_alias: Option<String>,
}

impl State {
  fn devices(&self) -> Vec<DeviceStatus> {
    let mut used = std::collections::HashSet::new();
    self
      .identity
      .devices()
      .iter()
      .map(|item| {
        let mut name = item.label().to_owned();
        for n in 2.. {
          if used.insert(name.clone()) {
            break;
          }
          name = format!("{} {n}", item.label());
        }
        let assigned = item.assignment.as_ref() == Some(&self.identity.workspace);
        DeviceStatus {
          id: item.id.clone(),
          generation: item.generation.clone(),
          name,
          alias: item.alias.clone(),
          assigned,
          elsewhere: !assigned && item.assignment.is_some(),
          display: self
            .displays
            .iter()
            .find(|d| d.generation == item.generation)
            .map(|d| {
              let mut snapshot = d.clone();
              snapshot.peers.clear();
              snapshot
            }),
        }
      })
      .collect()
  }

  fn edit(&mut self, guard: &Transaction, action: &str, edit: Edit) -> Result<()> {
    let index = self
      .identity
      .devices()
      .iter()
      .position(|p| p.generation == edit.generation)
      .ok_or("Device changed. Check the pairing and try again.")?;
    let workspace = self.identity.workspace.clone();
    let assigned = self.identity.devices()[index].assignment.as_ref() == Some(&workspace);
    if action == "assign" && assigned {
      // Repeating an assignment must not retire the active reader.
      return Ok(());
    }
    if action == "unassign" && !assigned {
      return Err("Device is assigned elsewhere".into());
    }
    // A Settings draft can go stale between the final poll and this locked write.
    if action == "rename"
      && edit
        .expected_alias
        .as_ref()
        .is_some_and(|old| old != &self.identity.devices()[index].alias)
    {
      return Err("Device changed. Check its current name before renaming it again.".into());
    }
    let alias = edit.alias.as_deref().unwrap_or("").trim();
    if alias.encode_utf16().count() > 64 || alias.contains(char::is_control) {
      return Err("Invalid device name".into());
    }
    self
      .identity
      .update(guard, |pairs| match action {
        "forget" => {
          pairs.remove(index);
        }
        "rename" => pairs[index].alias = alias.into(),
        _ => {
          pairs[index].generation = nonce();
          pairs[index].assignment = (action == "assign").then_some(workspace);
        }
      })
      .map_err(|e| e.to_string())?;
    self
      .displays
      .retain(|d| self.identity.assigned(&d.generation).is_some());
    Ok(())
  }

  fn select(&mut self, guard: &Transaction, action: &str, token: Option<&str>) -> Result<()> {
    let wireless = self.wireless_ready();
    let Some(display) = self.displays.iter_mut().find(|d| {
      if action == "fallback" {
        return Some(d.revision.as_str()) == token && d.request.is_none();
      }
      d.request
        .as_ref()
        .is_some_and(|r| Some(r.token.as_str()) == token)
    }) else {
      return Ok(());
    };
    let request = display.request.take();
    let accept = action == "fallback"
      || (action == "accept"
        && display.ready(wireless)
        && display.peers.last().map(|p| p.id) == request.as_ref().map(|r| r.client));
    display.revision = nonce();
    if accept {
      let selected = request.and_then(|r| r.preset);
      let workspace = self.identity.workspace.clone();
      self
        .identity
        .update(guard, |pairs| {
          let item = pairs
            .iter_mut()
            .find(|p| p.generation == display.generation)
            .unwrap();
          if let Some(id) = &selected {
            item.selections.insert(workspace, id.clone());
          } else {
            item.selections.remove(&workspace);
          }
        })
        .map_err(|e| e.to_string())?;
      display.selected = selected;
    }
    Ok(())
  }
}

impl Shared {
  fn new(identity: Identity, endpoint: Option<SocketAddr>) -> io::Result<Arc<Self>> {
    Ok(Arc::new(Self {
      tls: identity.tls()?,
      pin: identity.pin(),
      session: nonce(),
      state: Mutex::new(State {
        identity,
        endpoint,
        bound_power: None,
        network_revision: 0,
        completed_codes: 0,
        network_pending: endpoint.is_none(),
        usb_only: false,
        usb_available: cfg!(target_os = "macos"),
        #[cfg(windows)]
        usb_driver: usb_driver::Monitor::default(),
        discovery_failed: false,
        closed: false,
        invitation: None,
        approval: None,
        declined: None,
        next: 0,
        live_claim: None,
        displays: vec![],
      }),
    }))
  }

  fn shutdown(&self) {
    if let Ok(mut state) = self.state.lock() {
      state.closed = true;
      state.approval = None;
      state.invitation = None;
      state.displays.clear();
    }
  }

  fn status(&self, action: &str, token: Option<&str>) -> Result<Status> {
    let mut state = self
      .state
      .lock()
      .map_err(|_| "Remote Display unavailable")?;
    // A completed dispatch must release the Workbench even if the pairing
    // store cannot be refreshed or its original reader no longer exists.
    if matches!(action, "liveAccepted" | "liveRefused") {
      state.finish_live(token, action == "liveAccepted")?;
    }
    let guard = state.sync().map_err(|e| e.to_string())?;
    let mut invitation = None;
    match action {
      "status" | "start" | "liveAccepted" | "liveRefused" => (),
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
      "invite" | "issue" | "showCode" if state.wireless_ready() => {
        let endpoint = state.endpoint.ok_or("No local network")?;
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
          serde_json::json!({"address": endpoint.ip(), "port":endpoint.port(), "pin":STANDARD.encode(self.pin),"invite":value}),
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
      "claimLive" => state.claim_live(token)?,
      "accept" | "reject" | "fallback" => state.select(&guard, action, token)?,
      "forget" | "assign" | "unassign" | "rename" => {
        let edit: Edit = serde_json::from_str(token.unwrap_or("")).map_err(|_| "Invalid device")?;
        if edit.session != self.session {
          return Err("Remote Display session changed".into());
        }
        state.edit(&guard, action, edit)?;
      }
      _ => return Err("Remote Display action unavailable".into()),
    }
    let now = Instant::now();
    let active = state.invitation.as_ref().filter(|code| code.expires > now);
    Ok(Status {
      invitation_id: active.and_then(|i| i.agent_id.clone()),
      expires_in_seconds: active.map(|i| (i.expires - now).as_millis().div_ceil(1000) as u64),
      session: self.session.clone(),
      wireless: state.wireless_ready(),
      network_revision: state.network_revision,
      completed_codes: state.completed_codes,
      network_pending: state.network_pending,
      usb_only: state.usb_only,
      discovery_failed: state.discovery_failed,
      usb_supported: state.usb_available,
      #[cfg(windows)]
      usb_guide: state.usb_driver.guide(now),
      windows: cfg!(windows),
      devices: state.devices(),
      approval: state.approval.as_ref().map(|a| a.id.clone()),
      invitation,
    })
  }

  fn publish(&self, revision: &str, clients: &[u64], packet: Option<String>) -> Option<Audience> {
    let mut state = self.state.lock().ok()?;
    let _guard = state.sync().ok()?;
    let display = state.displays.iter().find(|d| d.revision == revision)?;
    if state.closed || !display.ready(state.wireless_ready()) {
      return None;
    }
    let mut deferred = vec![];
    let mut ids = vec![];
    let data = packet.map(Arc::<str>::from);
    for peer in &display.peers {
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

impl Manager {
  fn control(&self, action: &str, token: Option<&str>) -> Result<Option<Status>> {
    let mut host = self.host.lock().map_err(|_| "Remote Display unavailable")?;
    if action == "start" && host.is_none() {
      let identity =
        Identity::for_workspace(&self.root, &self.workspace).map_err(|e| e.to_string())?;
      let shared = Shared::new(identity, None).map_err(|e| e.to_string())?;
      let job = tauri::async_runtime::spawn(network::run(shared.clone()));
      *host = Some(Host { shared, job });
    }
    if matches!(
      action,
      "allow"
        | "deny"
        | "issue"
        | "revoke"
        | "forget"
        | "showCode"
        | "assign"
        | "unassign"
        | "rename"
    ) && host.is_none()
    {
      return Err("Remote Display stopped".into());
    }
    if action == "stop" {
      let current = host.as_ref().ok_or("Remote Display stopped")?;
      if token != Some(&current.shared.session) {
        return Err("Remote Display session changed".into());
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

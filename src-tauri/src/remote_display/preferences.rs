//! Workspace-local consent is separate from both portable settings and the
//! identity-wide pairing catalogue. An idle manager never starts either transport.
use super::{network, nonce, DeviceStatus, Edit, Host, Identity, Manager, Result, Shared, Status};
use crate::persistence::{commands::PersistenceRuntime, WorkspaceValue};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preferences {
  enabled: bool,
  usb_only: bool,
}

pub(super) struct Runtime {
  pub(super) host: Option<Host>,
  preferences: Option<Preferences>,
  idle_session: String,
}

impl Default for Runtime {
  fn default() -> Self {
    Self {
      host: None,
      preferences: None,
      idle_session: nonce(),
    }
  }
}

pub(super) fn forced_usb() -> bool {
  cfg!(feature = "dev-identity")
    && std::env::var_os("PLVS_REMOTE_USB_ONLY").as_deref() == Some(std::ffi::OsStr::new("1"))
}

impl Manager {
  fn prepare(&self, usb_only: bool) -> Result<std::sync::Arc<Shared>> {
    let identity =
      Identity::for_workspace(&self.root, &self.workspace).map_err(|e| e.to_string())?;
    let shared = Shared::new(identity, None).map_err(|e| e.to_string())?;
    {
      let mut state = shared
        .state
        .lock()
        .map_err(|_| "Remote Display unavailable")?;
      state.usb_only = usb_only;
      state.network_pending = !usb_only;
    }
    Ok(shared)
  }

  fn idle_devices(&self, edit: Option<(&str, Edit)>) -> Result<Vec<DeviceStatus>> {
    let path = if cfg!(windows) {
      "identity.dpapi"
    } else {
      "identity.json"
    };
    if !self
      .root
      .join("remote-display")
      .join(path)
      .try_exists()
      .map_err(|e| e.to_string())?
    {
      return if edit.is_none() {
        Ok(vec![])
      } else {
        Err("Device changed".into())
      };
    }
    let (mut identity, guard) =
      Identity::load_workspace(&self.root, &self.workspace, false).map_err(|e| e.to_string())?;
    if let Some((action, edit)) = edit {
      identity.edit(&guard, action, edit)?;
    }
    Ok(identity.rows(&[]))
  }

  #[cfg(test)]
  pub(super) fn control(&self, action: &str, token: Option<&str>) -> Result<Option<Status>> {
    self.apply(action, token, None)
  }

  pub(super) fn apply(
    &self,
    action: &str,
    token: Option<&str>,
    storage: Option<&PersistenceRuntime>,
  ) -> Result<Option<Status>> {
    self.apply_with(action, token, storage, network::run)
  }

  fn apply_with<F: std::future::Future<Output = ()> + Send + 'static>(
    &self,
    action: &str,
    token: Option<&str>,
    storage: Option<&PersistenceRuntime>,
    serve: impl FnOnce(std::sync::Arc<Shared>, watch::Receiver<bool>) -> F,
  ) -> Result<Option<Status>> {
    let mut runtime = self
      .runtime
      .lock()
      .map_err(|_| "Remote Display unavailable")?;
    let forced = forced_usb();
    let prefs = match runtime.preferences {
      Some(prefs) => prefs,
      None => {
        let prefs: Preferences = match storage {
          Some(store) => store
            .workspace_value(WorkspaceValue::RemoteDisplay)?
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default(),
          None => Preferences {
            enabled: runtime.host.is_some(),
            usb_only: false,
          },
        };
        runtime.preferences = Some(prefs);
        prefs
      }
    };
    let session = runtime
      .host
      .as_ref()
      .map_or(&runtime.idle_session, |h| &h.shared.session);
    let mut next = prefs;
    match action {
      "start" => next.enabled = true,
      "stop" if (runtime.host.is_some() || prefs.enabled) && token == Some(session) => {
        next.enabled = false
      }
      "stop" => return Err("Remote Display session changed".into()),
      "usbOnly" | "auto" => {
        if forced || token != Some(session) {
          return Err("Remote Display session changed".into());
        }
        next.usb_only = action == "usbOnly";
      }
      _ => {}
    }
    let usb_only = next.usb_only || forced;
    let prepared = if next.enabled && runtime.host.is_none() {
      match self.prepare(usb_only) {
        Ok(shared) => Some(shared),
        // A restored opt-in can outlive access to the pairing catalogue.
        // Keep its idle session usable for stop without starting transports.
        Err(_) if action == "status" => None,
        Err(error) => return Err(error),
      }
    } else {
      None
    };
    if next != prefs {
      if let Some(store) = storage {
        if let Err(error) =
          store.save_workspace_value(WorkspaceValue::RemoteDisplay, &serde_json::json!(next))
        {
          // A disk error must never leave the current sharing session running
          // after the user stops it, or allow polling to reopen it.
          if action == "stop" {
            runtime.host = None;
            runtime.idle_session = nonce();
            runtime.preferences = Some(next);
            return Err(
              "Sharing stopped. Could not save the setting. Sharing may resume on restart.".into(),
            );
          }
          return Err(error);
        }
      }
      runtime.preferences = Some(next);
    }
    if let Some(shared) = prepared {
      let (mode, rx) = watch::channel(usb_only);
      let job = tauri::async_runtime::spawn(serve(shared.clone(), rx));
      runtime.host = Some(Host { shared, job, mode });
    } else if action == "stop" {
      runtime.host = None;
      runtime.idle_session = nonce();
    }
    if let Some(host) = &runtime.host {
      if prefs.usb_only != next.usb_only {
        let mut state = host
          .shared
          .state
          .lock()
          .map_err(|_| "Remote Display unavailable")?;
        state.usb_only = usb_only;
        state.retire_wireless();
        state.network_pending = !usb_only;
        state.network_revision += 1;
        host.mode.send_replace(usb_only);
      }
      let action = if matches!(action, "usbOnly" | "auto") {
        "status"
      } else {
        action
      };
      return host.shared.status(action, token).map(Some);
    }
    let edit = match action {
      "forget" | "rename" => {
        let edit: Edit = serde_json::from_str(token.unwrap_or("")).map_err(|_| "Invalid device")?;
        if edit.session != runtime.idle_session {
          return Err("Remote Display session changed".into());
        }
        Some((action, edit))
      }
      "status" | "stop" | "usbOnly" | "auto" => None,
      _ => return Err("Remote Display stopped".into()),
    };
    let devices = if next.enabled {
      // Preparation already failed. Do not retry the catalogue in this poll.
      None
    } else if edit.is_some() {
      Some(self.idle_devices(edit)?)
    } else {
      // Failure to list devices must not mask a successful stop.
      self.idle_devices(None).ok()
    };
    Ok(Some(Status {
      enabled: next.enabled,
      unavailable: devices.is_none(),
      session: runtime.idle_session.clone(),
      usb_only,
      forced_usb: forced,
      devices: devices.unwrap_or_default(),
      ..Status::default()
    }))
  }
}

#[test]
fn workbench_consent_survives_restart_and_never_crosses_roots() {
  use crate::persistence::WorkspacePersistenceSession;
  let root = tempfile::tempdir().unwrap();
  let other = tempfile::tempdir().unwrap();
  let open = |dir: &std::path::Path, workspace: &str| {
    let storage = PersistenceRuntime::default();
    storage
      .install(WorkspacePersistenceSession::open(dir, workspace).unwrap())
      .unwrap();
    let manager = Manager::new(dir.to_owned(), workspace.to_owned());
    move |action: &str, token: Option<&str>| {
      manager
        .apply_with(action, token, Some(&storage), |_, _| std::future::pending())
        .map(|s| s.unwrap())
    }
  };
  let initial = open(root.path(), "default");
  let idle = initial("status", None).unwrap();
  assert!(!idle.running && !idle.usb_only && !root.path().join("remote-display").exists());
  assert!(!initial("usbOnly", Some(&idle.session)).unwrap().running);
  let active = initial("start", None).unwrap();
  assert!(active.running && active.usb_only && !active.wireless && !active.network_pending);
  assert!(initial("auto", Some(&idle.session)).is_err());
  drop(initial);
  let restored = open(root.path(), "default");
  let status = restored("status", None).unwrap();
  assert!(status.running && status.usb_only && !status.wireless);
  assert_ne!(status.session, active.session);
  assert!(restored("stop", Some(&active.session)).is_err());
  for (dir, workspace) in [(root.path(), "second"), (other.path(), "default")] {
    let untouched = open(dir, workspace)("status", None).unwrap();
    assert!(!untouched.running && !untouched.usb_only);
  }
  let auto = restored("auto", Some(&status.session)).unwrap();
  assert!(auto.running && !auto.usb_only && auto.network_pending);
  assert_eq!(status.session, auto.session);
  let cable = restored("usbOnly", Some(&auto.session)).unwrap();
  assert!(!cable.network_pending && !cable.wireless);
  assert!(!restored("stop", Some(&cable.session)).unwrap().running);
  drop(restored);
  let stopped = open(root.path(), "default")("status", None).unwrap();
  assert!(!stopped.running && stopped.usb_only);

  let previous = open(root.path(), "default")("start", None).unwrap();
  let catalogue = root.path().join("remote-display/catalog");
  let stamp = std::fs::read(&catalogue).unwrap();
  std::fs::write(&catalogue, [1]).unwrap();
  let incomplete = open(root.path(), "default")("status", None).unwrap();
  assert!(incomplete.enabled && incomplete.unavailable && !incomplete.running);
  std::fs::write(&catalogue, stamp).unwrap();
  // An older host can also block startup after consent has been saved.
  let lease = std::fs::OpenOptions::new()
    .read(true)
    .write(true)
    .open(root.path().join("remote-display/owner"))
    .unwrap();
  lease.try_lock().unwrap();
  let blocked = open(root.path(), "default");
  let pending = blocked("status", None).unwrap();
  assert!(pending.enabled && pending.unavailable && !pending.running && pending.usb_only);
  assert!(blocked("stop", Some(&previous.session)).is_err());
  let off = blocked("stop", Some(&pending.session)).unwrap();
  assert!(!off.enabled && off.unavailable && !off.running && off.usb_only);
  assert_ne!(off.session, pending.session);
  assert!(blocked("stop", Some(&pending.session)).is_err());
  drop(lease);
  assert!(!blocked("status", None).unwrap().running);
  drop(blocked);
  let reopened = open(root.path(), "default")("status", None).unwrap();
  assert!(!reopened.enabled && !reopened.unavailable && !reopened.running && reopened.usb_only);
}

#[test]
fn a_failed_catalogue_refresh_keeps_the_running_session_stoppable() {
  let dir = tempfile::tempdir().unwrap();
  let manager = Manager::new(dir.path().to_owned(), "default".into());
  let apply = |action, token| {
    manager
      .apply_with(action, token, None, |_, _| std::future::pending())
      .map(|s| s.unwrap())
  };
  let active = apply("start", None).unwrap();
  // A partial transaction stamp prevents refresh under the catalogue lock.
  std::fs::write(dir.path().join("remote-display/catalog"), [1]).unwrap();
  let failed = apply("status", None).unwrap();
  assert!(failed.enabled && failed.running && failed.unavailable);
  assert_eq!(failed.session, active.session);
  assert!(failed.devices.is_empty() && failed.invitation.is_none());
  assert!(apply("issue", Some(&failed.session)).is_err());
  let stopped = apply("stop", Some(&failed.session)).unwrap();
  assert!(!stopped.running && !stopped.enabled);
}

#[test]
fn stop_closes_transports_even_if_consent_cannot_be_saved() {
  let dir = tempfile::tempdir().unwrap();
  let manager = Manager::new(dir.path().to_owned(), "default".into());
  let started = manager
    .apply_with("start", None, None, |_, _| std::future::pending())
    .unwrap()
    .unwrap();
  let storage = PersistenceRuntime::default();
  assert!(manager
    .apply("stop", Some(&started.session), Some(&storage))
    .is_err());
  assert!(manager.runtime.lock().unwrap().host.is_none());
  let current = manager
    .apply_with("status", None, Some(&storage), |_, _| {
      std::future::pending()
    })
    .unwrap()
    .unwrap();
  assert!(!current.running);
}

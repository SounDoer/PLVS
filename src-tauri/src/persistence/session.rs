use std::{path::Path, sync::Mutex};

use serde_json::{Map, Value};

use super::{
  hydrate_workspace, workspace::WorkspaceLease, HydratedWorkspace, LibraryRepository,
  WorkspaceStore,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceDomain {
  Settings,
  Workspace,
  Presets,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceValue {
  CaptureDeviceId,
  WindowBounds,
  DockState,
  #[cfg(any(windows, target_os = "macos"))]
  RemoteDisplay,
}

impl WorkspaceValue {
  fn key(self) -> &'static str {
    match self {
      Self::CaptureDeviceId => "captureDeviceId",
      Self::WindowBounds => "windowBounds",
      Self::DockState => "dockState",
      #[cfg(any(windows, target_os = "macos"))]
      Self::RemoteDisplay => "remoteDisplay",
    }
  }
}

impl WorkspaceDomain {
  fn key(self) -> &'static str {
    match self {
      Self::Settings => "plvs:settings",
      Self::Workspace => "plvs:workspace",
      Self::Presets => "plvs:presets",
    }
  }
}

#[derive(Debug)]
pub struct WorkspacePersistenceSession {
  identity_root: std::path::PathBuf,
  workspace_id: String,
  store: WorkspaceStore,
  _lease: WorkspaceLease,
  library: LibraryRepository,
  state: Mutex<Map<String, Value>>,
}

impl WorkspacePersistenceSession {
  pub fn open(identity_root: &Path, workspace_id: &str) -> Result<Self, String> {
    let store = WorkspaceStore::open(identity_root, workspace_id)?;
    let lease = store.acquire_lease()?;
    let state = store.load()?.unwrap_or_else(|| Value::Object(Map::new()));
    let state = state
      .as_object()
      .cloned()
      .ok_or_else(|| "Workspace state must be a JSON object.".to_string())?;
    let library = LibraryRepository::open(identity_root).map_err(|error| error.to_string())?;
    let session = Self {
      identity_root: identity_root.to_path_buf(),
      workspace_id: workspace_id.to_string(),
      store,
      _lease: lease,
      library,
      state: Mutex::new(state),
    };
    crate::profile::recover_configuration_import(&session)?;
    Ok(session)
  }

  pub fn hydrate(&self) -> Result<HydratedWorkspace, String> {
    hydrate_workspace(&self.identity_root, &self.workspace_id)
  }

  pub fn identity_root(&self) -> &Path {
    &self.identity_root
  }

  pub fn workspace_id(&self) -> &str {
    &self.workspace_id
  }

  pub fn library(&self) -> &LibraryRepository {
    &self.library
  }

  pub fn save_instance_domain(&self, domain: WorkspaceDomain, value: &Value) -> Result<(), String> {
    self.save_state_value(domain.key(), Self::instance_domain_value(domain, value)?)
  }

  fn instance_domain_value(domain: WorkspaceDomain, value: &Value) -> Result<Value, String> {
    let mut domain_value = value
      .as_object()
      .cloned()
      .ok_or_else(|| "Workspace domain value must be a JSON object.".to_string())?;
    match domain {
      WorkspaceDomain::Settings => {
        domain_value.remove("askToSendCrashReports");
        domain_value.remove("updatePreferences");
        domain_value.remove("quickTour");
        domain_value.remove("hardwareDisplay");
        if let Some(profiles) = domain_value
          .get_mut("loudnessProfiles")
          .and_then(Value::as_object_mut)
        {
          profiles.remove("profiles");
        }
      }
      WorkspaceDomain::Presets => {
        domain_value.remove("list");
      }
      WorkspaceDomain::Workspace => {}
    }

    Ok(Value::Object(domain_value))
  }

  // Read the leased Workspace directly. Reload must not depend on a
  // second hydration of the shared Library or global preferences.
  pub(crate) fn live_measurement_settings(&self) -> Result<Map<String, Value>, String> {
    let state = self
      .state
      .lock()
      .map_err(|_| "Workspace persistence session is unavailable.".to_string())?;
    let settings = state.get(WorkspaceDomain::Settings.key());
    Ok(
      [
        "channelLabelOverrides",
        "dialogueVadEngine",
        "liveDialogueDetection",
      ]
      .into_iter()
      .filter_map(|key| Some((key.to_owned(), settings?.get(key)?.clone())))
      .collect(),
    )
  }

  pub(crate) fn workspace_snapshot(&self) -> Result<Map<String, Value>, String> {
    self
      .state
      .lock()
      .map(|state| state.clone())
      .map_err(|_| "Workspace persistence session is unavailable.".to_string())
  }

  pub(crate) fn replace_workspace_snapshot(&self, next: Map<String, Value>) -> Result<(), String> {
    self.update_workspace(|state| {
      *state = next;
      Ok(())
    })
  }

  pub(crate) fn save_configuration_workspace(
    &self,
    values: &Map<String, Value>,
  ) -> Result<(), String> {
    self.update_workspace(|next| {
      let empty = Value::Object(Map::new());
      for domain in [
        WorkspaceDomain::Settings,
        WorkspaceDomain::Workspace,
        WorkspaceDomain::Presets,
      ] {
        let value = values.get(domain.key()).unwrap_or(&empty);
        next.insert(
          domain.key().to_string(),
          Self::instance_domain_value(domain, value)?,
        );
      }
      next.insert(
        "windowBounds".into(),
        values.get("windowBounds").cloned().unwrap_or(Value::Null),
      );
      next.insert(
        "captureDeviceId".into(),
        values
          .get("captureDeviceId")
          .cloned()
          .unwrap_or_else(|| Value::String("default".into())),
      );
      Ok(())
    })
  }

  pub fn save_workspace_value(&self, key: WorkspaceValue, value: &Value) -> Result<(), String> {
    self.save_state_value(key.key(), value.clone())
  }

  pub fn workspace_value(&self, key: WorkspaceValue) -> Result<Option<Value>, String> {
    self
      .state
      .lock()
      .map(|state| state.get(key.key()).cloned())
      .map_err(|_| "Workspace persistence session is unavailable.".to_string())
  }

  fn save_state_value(&self, key: &str, value: Value) -> Result<(), String> {
    self.update_workspace(|state| {
      state.insert(key.to_string(), value);
      Ok(())
    })
  }

  fn update_workspace(
    &self,
    update: impl FnOnce(&mut Map<String, Value>) -> Result<(), String>,
  ) -> Result<(), String> {
    let mut state = self
      .state
      .lock()
      .map_err(|_| "Workspace persistence session is unavailable.".to_string())?;
    let mut next = state.clone();
    update(&mut next)?;
    self.store.save(&Value::Object(next.clone()))?;
    *state = next;
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn live_reload_reads_current_workspace_rules_including_removals() {
    let root = tempfile::tempdir().unwrap();
    let session = WorkspacePersistenceSession::open(root.path(), "default").unwrap();
    let rules = json!({
      "channelLabelOverrides": { "2": ["R", "L"] },
      "dialogueVadEngine": "silero",
      "liveDialogueDetection": false
    });
    let mut settings = rules.clone();
    settings["referenceLufs"] = json!(-18);
    session
      .save_instance_domain(WorkspaceDomain::Settings, &settings)
      .unwrap();
    assert_eq!(
      Value::Object(session.live_measurement_settings().unwrap()),
      rules
    );
    session
      .save_instance_domain(WorkspaceDomain::Settings, &json!({}))
      .unwrap();
    assert!(session.live_measurement_settings().unwrap().is_empty());
  }
}

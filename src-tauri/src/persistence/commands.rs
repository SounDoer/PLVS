use std::{collections::BTreeMap, sync::Mutex};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use super::{
  GlobalPreference, HydratedWorkspace, LibraryCollection, LibraryError, LibraryItem,
  WorkspaceDomain, WorkspacePersistenceSession, WorkspaceValue,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PersistenceErrorReason {
  Conflict,
  FirmwareBusy,
  Storage,
  Unavailable,
  InvalidDomain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistenceCommandError {
  pub reason: PersistenceErrorReason,
  pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryMutationResult {
  pub item: LibraryItem,
  pub collection_revision: i64,
}

impl PersistenceCommandError {
  fn firmware_guard(message: String) -> Self {
    if message == crate::hardware_display::firmware_cache::BUSY {
      Self {
        reason: PersistenceErrorReason::FirmwareBusy,
        message,
      }
    } else {
      Self::storage(message)
    }
  }

  fn unavailable() -> Self {
    Self {
      reason: PersistenceErrorReason::Unavailable,
      message: "Multi-instance persistence is not ready.".to_string(),
    }
  }

  fn storage(message: String) -> Self {
    Self {
      reason: PersistenceErrorReason::Storage,
      message,
    }
  }
}

impl From<LibraryError> for PersistenceCommandError {
  fn from(error: LibraryError) -> Self {
    match error {
      LibraryError::Conflict(message) => Self {
        reason: PersistenceErrorReason::Conflict,
        message,
      },
      LibraryError::Storage(message) => Self::storage(message),
    }
  }
}

#[derive(Debug, Default)]
pub struct PersistenceRuntime {
  session: Mutex<Option<WorkspacePersistenceSession>>,
}

impl PersistenceRuntime {
  pub(crate) fn release_session(&self) -> Result<(), String> {
    self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?
      .take();
    Ok(())
  }

  pub fn install(&self, session: WorkspacePersistenceSession) -> Result<(), String> {
    let mut current = self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?;
    if current.is_some() {
      return Err("Persistence runtime is already installed.".to_string());
    }
    *current = Some(session);
    Ok(())
  }

  pub fn is_installed(&self) -> bool {
    self
      .session
      .lock()
      .map(|session| session.is_some())
      .unwrap_or(false)
  }

  pub fn identity_root(&self) -> Result<std::path::PathBuf, String> {
    self.with_session_raw(|session| Ok(session.identity_root().to_path_buf()))
  }

  pub fn workspace_value(&self, key: WorkspaceValue) -> Result<Option<Value>, String> {
    let current = self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?;
    current
      .as_ref()
      .ok_or_else(|| "Multi-instance persistence is not ready.".to_string())?
      .workspace_value(key)
  }

  pub fn save_workspace_value(&self, key: WorkspaceValue, value: &Value) -> Result<(), String> {
    let current = self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?;
    current
      .as_ref()
      .ok_or_else(|| "Multi-instance persistence is not ready.".to_string())?
      .save_workspace_value(key, value)
  }

  pub fn global_preference(&self, key: &str) -> Result<Option<GlobalPreference>, String> {
    let current = self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?;
    current
      .as_ref()
      .ok_or_else(|| "Multi-instance persistence is not ready.".to_string())?
      .library()
      .read_global_preference(key)
      .map_err(|error| error.to_string())
  }

  pub fn save_global_preference(
    &self,
    key: &str,
    value: &Value,
  ) -> Result<GlobalPreference, String> {
    let current = self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?;
    let session = current
      .as_ref()
      .ok_or_else(|| "Multi-instance persistence is not ready.".to_string())?;
    let expected_revision = session
      .library()
      .read_global_preference(key)
      .map_err(|error| error.to_string())?
      .map(|preference| preference.revision)
      .unwrap_or(0);
    session
      .library()
      .set_global_preference(key, expected_revision, value)
      .map_err(|error| error.to_string())
  }

  pub(crate) fn with_session_raw<T>(
    &self,
    action: impl FnOnce(&WorkspacePersistenceSession) -> Result<T, String>,
  ) -> Result<T, String> {
    let current = self
      .session
      .lock()
      .map_err(|_| "Persistence runtime is unavailable.".to_string())?;
    action(
      current
        .as_ref()
        .ok_or_else(|| "Multi-instance persistence is not ready.".to_string())?,
    )
  }

  fn with_session<T>(
    &self,
    action: impl FnOnce(&WorkspacePersistenceSession) -> Result<T, PersistenceCommandError>,
  ) -> Result<T, PersistenceCommandError> {
    let current = self
      .session
      .lock()
      .map_err(|_| PersistenceCommandError::unavailable())?;
    action(
      current
        .as_ref()
        .ok_or_else(PersistenceCommandError::unavailable)?,
    )
  }
}

#[tauri::command]
pub fn persistence_hydrate(
  runtime: State<'_, PersistenceRuntime>,
) -> Result<HydratedWorkspace, PersistenceCommandError> {
  runtime.with_session(|session| session.hydrate().map_err(PersistenceCommandError::storage))
}

#[tauri::command]
pub fn persistence_save_domain(
  runtime: State<'_, PersistenceRuntime>,
  domain: String,
  value: Value,
) -> Result<(), PersistenceCommandError> {
  let domain = match domain.as_str() {
    "settings" => WorkspaceDomain::Settings,
    "workspace" => WorkspaceDomain::Workspace,
    "presets" => WorkspaceDomain::Presets,
    _ => {
      return Err(PersistenceCommandError {
        reason: PersistenceErrorReason::InvalidDomain,
        message: format!("Unknown workspace persistence domain: {domain}"),
      })
    }
  };
  runtime.with_session(|session| {
    session
      .save_instance_domain(domain, &value)
      .map_err(PersistenceCommandError::storage)
  })
}

#[tauri::command]
pub fn persistence_save_workspace_value(
  runtime: State<'_, PersistenceRuntime>,
  key: String,
  value: Value,
) -> Result<(), PersistenceCommandError> {
  let key = match key.as_str() {
    "captureDeviceId" => WorkspaceValue::CaptureDeviceId,
    "windowBounds" => WorkspaceValue::WindowBounds,
    "dockState" => WorkspaceValue::DockState,
    _ => {
      return Err(PersistenceCommandError {
        reason: PersistenceErrorReason::InvalidDomain,
        message: format!("Unknown workspace persistence value: {key}"),
      })
    }
  };
  runtime.with_session(|session| {
    session
      .save_workspace_value(key, &value)
      .map_err(PersistenceCommandError::storage)
  })
}

#[tauri::command]
pub fn persistence_save_global_preferences(
  runtime: State<'_, PersistenceRuntime>,
  values: BTreeMap<String, Value>,
  expected_revisions: BTreeMap<String, i64>,
) -> Result<BTreeMap<String, i64>, PersistenceCommandError> {
  const ALLOWED: [&str; 10] = [
    "keyboardShortcuts",
    "clearShortcut",
    "clearGlobal",
    "agentControlEnabled",
    "askToSendCrashReports",
    "openAtLogin",
    "starterItemsSeeded",
    "quickTour",
    "updatePreferences",
    "hardwareDisplay",
  ];
  if values.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
    return Err(PersistenceCommandError {
      reason: PersistenceErrorReason::InvalidDomain,
      message: "Unknown global preference key.".to_string(),
    });
  }
  let _idle = if values.contains_key(super::HARDWARE_DISPLAY_KEY) {
    let root = runtime
      .identity_root()
      .map_err(PersistenceCommandError::storage)?;
    Some(
      crate::hardware_display::firmware_cache::idle_guard(&root)
        .map_err(PersistenceCommandError::firmware_guard)?,
    )
  } else {
    None
  };
  runtime.with_session(|session| {
    session
      .library()
      .set_global_preferences(&expected_revisions, &values)
      .map(|preferences| {
        preferences
          .into_iter()
          .map(|(key, preference)| (key, preference.revision))
          .collect()
      })
      .map_err(Into::into)
  })
}

#[tauri::command]
pub fn persistence_library_create(
  runtime: State<'_, PersistenceRuntime>,
  kind: String,
  id: String,
  document: Value,
) -> Result<LibraryMutationResult, PersistenceCommandError> {
  runtime.with_session(|session| {
    let item = session
      .library()
      .create(&kind, &id, &document)
      .map_err(PersistenceCommandError::from)?;
    let collection_revision = session
      .library()
      .collection_revision(&kind)
      .map_err(PersistenceCommandError::from)?;
    Ok(LibraryMutationResult {
      item,
      collection_revision,
    })
  })
}

#[tauri::command]
pub fn persistence_library_update(
  runtime: State<'_, PersistenceRuntime>,
  kind: String,
  id: String,
  expected_revision: i64,
  document: Value,
) -> Result<LibraryMutationResult, PersistenceCommandError> {
  runtime.with_session(|session| {
    let item = session
      .library()
      .update(&kind, &id, expected_revision, &document)
      .map_err(PersistenceCommandError::from)?;
    let collection_revision = session
      .library()
      .collection_revision(&kind)
      .map_err(PersistenceCommandError::from)?;
    Ok(LibraryMutationResult {
      item,
      collection_revision,
    })
  })
}

#[tauri::command]
pub fn persistence_library_delete(
  runtime: State<'_, PersistenceRuntime>,
  kind: String,
  id: String,
  expected_revision: i64,
) -> Result<i64, PersistenceCommandError> {
  runtime.with_session(|session| {
    session
      .library()
      .delete(&kind, &id, expected_revision)
      .map_err(Into::into)
  })
}

#[tauri::command]
pub fn persistence_library_reorder(
  runtime: State<'_, PersistenceRuntime>,
  kind: String,
  ordered_ids: Vec<String>,
  expected_collection_revision: i64,
) -> Result<i64, PersistenceCommandError> {
  runtime.with_session(|session| {
    let ordered_ids: Vec<&str> = ordered_ids.iter().map(String::as_str).collect();
    session
      .library()
      .reorder(&kind, &ordered_ids, expected_collection_revision)
      .map_err(Into::into)
  })
}

#[tauri::command]
pub fn persistence_library_append(
  runtime: State<'_, PersistenceRuntime>,
  additions: BTreeMap<String, Vec<Value>>,
  expected_revisions: BTreeMap<String, i64>,
  expected_item_revisions: BTreeMap<String, BTreeMap<String, i64>>,
) -> Result<BTreeMap<String, i64>, PersistenceCommandError> {
  if additions
    .keys()
    .chain(expected_revisions.keys())
    .any(|kind| {
      !matches!(
        kind.as_str(),
        "preset" | "theme" | "loudnessProfile" | "sourceMix"
      )
    })
  {
    return Err(PersistenceCommandError {
      reason: PersistenceErrorReason::InvalidDomain,
      message: "Unknown Library kind.".to_string(),
    });
  }
  runtime.with_session(|session| {
    session
      .library()
      .append_collections(&additions, &expected_revisions, &expected_item_revisions)
      .map_err(Into::into)
  })
}

#[tauri::command]
pub fn persistence_library_replace(
  runtime: State<'_, PersistenceRuntime>,
  kind: String,
  documents: Vec<Value>,
  expected_collection_revision: i64,
  expected_item_revisions: BTreeMap<String, i64>,
) -> Result<LibraryCollection, PersistenceCommandError> {
  runtime.with_session(|session| {
    session
      .library()
      .replace_collection(
        &kind,
        &documents,
        expected_collection_revision,
        &expected_item_revisions,
      )
      .map_err(Into::into)
  })
}

#[cfg(test)]
mod firmware_tests {
  use super::*;
  #[test]
  fn competing_workbench_display_save_has_a_non_retryable_reason() {
    let root = tempfile::tempdir().unwrap();
    let _owner = crate::hardware_display::firmware_cache::idle_guard(root.path()).unwrap();
    let failure = crate::hardware_display::firmware_cache::idle_guard(root.path())
      .map_err(PersistenceCommandError::firmware_guard)
      .unwrap_err();
    assert_eq!(
      serde_json::to_value(failure).unwrap()["reason"],
      "firmwareBusy"
    );
    assert_eq!(
      PersistenceCommandError::firmware_guard("filesystem error".into()).reason,
      PersistenceErrorReason::Storage
    );
  }
}

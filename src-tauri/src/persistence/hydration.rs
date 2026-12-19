use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::{LibraryRepository, WorkspaceStore};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HydratedWorkspace {
  pub settings: Value,
  pub workspace: Value,
  pub presets: Value,
  pub themes: Value,
  pub source_mixes: Value,
  pub capture_device_id: Value,
  pub window_bounds: Value,
  pub dock_state: Value,
  pub global_preferences: BTreeMap<String, Value>,
  pub global_preference_revisions: BTreeMap<String, i64>,
  pub library_item_revisions: BTreeMap<String, BTreeMap<String, i64>>,
  pub library_collection_revisions: BTreeMap<String, i64>,
}

pub fn hydrate_workspace(
  identity_root: &std::path::Path,
  workspace_id: &str,
) -> Result<HydratedWorkspace, String> {
  let state = WorkspaceStore::open(identity_root, workspace_id)?
    .load()?
    .unwrap_or_else(|| json!({}));
  let state = state
    .as_object()
    .ok_or_else(|| "Workspace state must be a JSON object.".to_string())?;
  let repository = LibraryRepository::open(identity_root).map_err(|error| error.to_string())?;

  let mut global_preferences = BTreeMap::new();
  let mut global_preference_revisions = BTreeMap::new();
  for key in [
    "keyboardShortcuts",
    "clearShortcut",
    "clearGlobal",
    "agentControlEnabled",
    "askToSendCrashReports",
    "openAtLogin",
    "starterItemsSeeded",
    "updatePreferences",
    "quickTour",
    "hardwareDisplay",
  ] {
    if let Some(preference) = repository
      .read_global_preference(key)
      .map_err(|error| error.to_string())?
    {
      global_preference_revisions.insert(key.to_string(), preference.revision);
      global_preferences.insert(key.to_string(), preference.value);
    }
  }

  let collections = repository
    .collections(&["preset", "theme", "loudnessProfile", "sourceMix"])
    .map_err(|error| error.to_string())?;
  let preset_items = &collections["preset"].items;
  let theme_items = &collections["theme"].items;
  let profile_items = &collections["loudnessProfile"].items;
  let source_mixes = json!({ "list": collections["sourceMix"].items.iter().map(|item| &item.document).collect::<Vec<_>>() });

  let mut settings = object_at(state, "plvs:settings");
  // New workspaces always store their choice, including the default and Off.
  settings.entry("historyRetentionSec").or_insert(json!(3600));
  if let Some(preference) = global_preferences.get("quickTour") {
    settings.insert("quickTour".to_string(), preference.clone());
  }
  if let Some(preferences) = global_preferences.get("updatePreferences") {
    settings.insert("updatePreferences".to_string(), preferences.clone());
  }
  if let Some(consent) = global_preferences.get("askToSendCrashReports") {
    settings.insert("askToSendCrashReports".to_string(), consent.clone());
  }
  // One display for the whole app: every Workbench reads and writes the same choice.
  if let Some(display) = global_preferences.get("hardwareDisplay") {
    settings.insert("hardwareDisplay".to_string(), display.clone());
  }
  let mut loudness_profiles = settings
    .remove("loudnessProfiles")
    .and_then(|value| value.as_object().cloned())
    .unwrap_or_default();
  // An empty library with no recorded selection has never been touched by the frontend (first
  // run, or after Reset to Default). Leaving `profiles` out is its signal to seed the starter
  // profile; an emptied library always carries `active`, so it stays empty. `active` is per
  // workspace, though, so a new workspace beside an emptied library would seed again: the
  // installation-wide marker, which only Reset clears, is what keeps it empty there.
  let starter_items_seeded =
    global_preferences.get("starterItemsSeeded") == Some(&Value::Bool(true));
  if !profile_items.is_empty() || loudness_profiles.contains_key("active") || starter_items_seeded {
    loudness_profiles.insert(
      "profiles".to_string(),
      Value::Array(
        profile_items
          .iter()
          .map(|item| item.document.clone())
          .collect(),
      ),
    );
  }
  settings.insert(
    "loudnessProfiles".to_string(),
    Value::Object(loudness_profiles),
  );

  let mut presets = object_at(state, "plvs:presets");
  presets.insert(
    "list".to_string(),
    Value::Array(
      preset_items
        .iter()
        .map(|item| item.document.clone())
        .collect(),
    ),
  );

  let theme_order: Vec<Value> = theme_items
    .iter()
    .map(|item| Value::String(item.id.clone()))
    .collect();
  let theme_documents: Map<String, Value> = theme_items
    .iter()
    .map(|item| (item.id.clone(), item.document.clone()))
    .collect();

  let mut library_item_revisions = BTreeMap::new();
  let mut library_collection_revisions = BTreeMap::new();
  for (kind, collection) in collections {
    library_item_revisions.insert(
      kind.clone(),
      collection
        .items
        .into_iter()
        .map(|item| (item.id, item.revision))
        .collect(),
    );
    library_collection_revisions.insert(kind, collection.collection_revision);
  }

  Ok(HydratedWorkspace {
    settings: Value::Object(settings),
    workspace: Value::Object(object_at(state, "plvs:workspace")),
    presets: Value::Object(presets),
    themes: json!({ "themes": theme_documents, "order": theme_order }),
    source_mixes,
    capture_device_id: state
      .get("captureDeviceId")
      .cloned()
      .unwrap_or_else(|| json!("default")),
    window_bounds: state.get("windowBounds").cloned().unwrap_or(Value::Null),
    dock_state: state.get("dockState").cloned().unwrap_or(Value::Null),
    global_preferences,
    global_preference_revisions,
    library_item_revisions,
    library_collection_revisions,
  })
}

fn object_at(state: &Map<String, Value>, key: &str) -> Map<String, Value> {
  state
    .get(key)
    .and_then(Value::as_object)
    .cloned()
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn source_mixes_are_shared_but_the_selected_source_is_per_workspace() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let id = "mix-10000000-0000-4000-8000-000000000000";
    let mix = json!({ "id": id, "name": "Reference" });
    LibraryRepository::open(root)
      .unwrap()
      .create("sourceMix", id, &mix)
      .unwrap();
    WorkspaceStore::open(root, "default")
      .unwrap()
      .save(&json!({"captureDeviceId": id}))
      .unwrap();

    let first = hydrate_workspace(root, "default").unwrap();
    let second = hydrate_workspace(root, "other").unwrap();
    assert_eq!(first.capture_device_id, id);
    assert_eq!(second.capture_device_id, "default");
    assert_eq!(first.source_mixes, json!({ "list": [mix] }));
    assert_eq!(first.source_mixes, second.source_mixes);
    assert_eq!(second.library_item_revisions["sourceMix"][id], 1);
  }
}

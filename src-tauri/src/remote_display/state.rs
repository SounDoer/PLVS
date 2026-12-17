//! The persisted state a Remote Display page mirrors, and the messages that carry it.
//!
//! Keys are named as in `window.__PLVS_INITIAL_STATE__`, so the page installs a snapshot where
//! the desktop's injected boot state lives and its persistence layer reads it unchanged
//! (`src/persistence/remoteDisplayBackend.js`). The mirror follows the Workspace by comparing
//! successive hydrations, which also catches Library writes made by other Workbenches.

use serde_json::{json, Map, Value};

use crate::persistence::HydratedWorkspace;

/// Persisted domains, then the boot values that some of them are read together with.
pub const MIRRORED_KEYS: [&str; 7] = [
  "plvs:settings",
  "plvs:workspace",
  "plvs:presets",
  "plvs:themes",
  "plvs:sourceMixes",
  "globalPreferences",
  "workspaceId",
];

/// The state a page needs to render this Workspace as its desktop window does.
pub fn mirrored_state(hydrated: &HydratedWorkspace, workspace_id: &str) -> Map<String, Value> {
  let global_preferences =
    serde_json::to_value(&hydrated.global_preferences).unwrap_or_else(|_| json!({}));
  Map::from_iter([
    ("plvs:settings".into(), hydrated.settings.clone()),
    ("plvs:workspace".into(), hydrated.workspace.clone()),
    ("plvs:presets".into(), hydrated.presets.clone()),
    ("plvs:themes".into(), hydrated.themes.clone()),
    ("plvs:sourceMixes".into(), hydrated.source_mixes.clone()),
    ("globalPreferences".into(), global_preferences),
    ("workspaceId".into(), Value::String(workspace_id.into())),
  ])
}

pub fn snapshot_message(state: &Map<String, Value>) -> String {
  json!({ "type": "snapshot", "state": state }).to_string()
}

pub fn changed_message(key: &str, value: &Value) -> String {
  json!({ "type": "changed", "key": key, "value": value }).to_string()
}

/// What the pages were last sent. Every page gets the same snapshot when it connects and the
/// same changes afterwards, so one mirror serves all of them.
#[derive(Debug, Default)]
pub struct StateMirror {
  sent: Map<String, Value>,
}

impl StateMirror {
  pub fn new(state: Map<String, Value>) -> Self {
    Self { sent: state }
  }

  pub fn state(&self) -> &Map<String, Value> {
    &self.sent
  }

  /// Takes the latest state and returns each key whose value differs from what was sent, in
  /// `MIRRORED_KEYS` order. A key that disappeared is reported as `null`.
  pub fn update(&mut self, next: Map<String, Value>) -> Vec<(String, Value)> {
    let mut changes = Vec::new();
    for key in MIRRORED_KEYS {
      let before = self.sent.get(key).unwrap_or(&Value::Null);
      let after = next.get(key).unwrap_or(&Value::Null);
      if before != after {
        changes.push((key.to_string(), after.clone()));
      }
    }
    self.sent = next;
    changes
  }
}

#[cfg(test)]
mod tests {
  use std::collections::BTreeMap;

  use super::*;

  fn hydrated() -> HydratedWorkspace {
    HydratedWorkspace {
      settings: json!({ "referenceLufs": -23 }),
      workspace: json!({ "panelOrder": ["loudness"] }),
      presets: json!({ "list": [] }),
      themes: json!({ "themes": {}, "order": [] }),
      source_mixes: json!({ "list": [] }),
      capture_device_id: json!("secret-device"),
      window_bounds: json!({ "x": 1 }),
      dock_state: Value::Null,
      global_preferences: BTreeMap::from([("quickTour".into(), json!({ "done": true }))]),
      global_preference_revisions: BTreeMap::new(),
      library_item_revisions: BTreeMap::new(),
      library_collection_revisions: BTreeMap::new(),
    }
  }

  #[test]
  fn mirrors_exactly_the_keys_the_page_reads() {
    let state = mirrored_state(&hydrated(), "studio");
    let keys: Vec<&str> = state.keys().map(String::as_str).collect();
    let mut expected = MIRRORED_KEYS.to_vec();
    expected.sort_unstable();
    assert_eq!(keys, expected);
    assert_eq!(state["plvs:settings"], json!({ "referenceLufs": -23 }));
    assert_eq!(
      state["globalPreferences"],
      json!({ "quickTour": { "done": true } })
    );
    assert_eq!(state["workspaceId"], json!("studio"));
  }

  #[test]
  fn leaves_out_the_device_and_window_values() {
    let snapshot = snapshot_message(&mirrored_state(&hydrated(), "studio"));
    assert!(!snapshot.contains("secret-device"));
    assert!(!snapshot.contains("captureDeviceId"));
    assert!(!snapshot.contains("windowBounds"));
  }

  #[test]
  fn messages_use_the_names_the_page_reads() {
    let state = mirrored_state(&hydrated(), "studio");
    let snapshot: Value = serde_json::from_str(&snapshot_message(&state)).unwrap();
    assert_eq!(snapshot["type"], "snapshot");
    assert_eq!(snapshot["state"]["plvs:workspace"], state["plvs:workspace"]);
    let changed: Value =
      serde_json::from_str(&changed_message("plvs:themes", &json!({ "order": ["a"] }))).unwrap();
    assert_eq!(
      changed,
      json!({ "type": "changed", "key": "plvs:themes", "value": { "order": ["a"] } })
    );
  }

  #[test]
  fn reports_only_the_keys_that_changed() {
    let mut mirror = StateMirror::new(mirrored_state(&hydrated(), "studio"));
    assert!(mirror
      .update(mirrored_state(&hydrated(), "studio"))
      .is_empty());

    let mut next = hydrated();
    next.themes = json!({ "themes": { "a": {} }, "order": ["a"] });
    next.capture_device_id = json!("another-device");
    let changes = mirror.update(mirrored_state(&next, "studio"));
    assert_eq!(
      changes,
      vec![(
        "plvs:themes".to_string(),
        json!({ "themes": { "a": {} }, "order": ["a"] })
      )]
    );
    assert_eq!(mirror.state()["plvs:themes"]["order"], json!(["a"]));
  }

  #[test]
  fn reports_a_key_that_disappeared_as_null() {
    let mut mirror = StateMirror::new(mirrored_state(&hydrated(), "studio"));
    let mut next = mirrored_state(&hydrated(), "studio");
    next.remove("plvs:presets");
    assert_eq!(
      mirror.update(next),
      vec![("plvs:presets".to_string(), Value::Null)]
    );
  }
}

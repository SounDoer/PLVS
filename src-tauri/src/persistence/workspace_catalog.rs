use std::{
  fs,
  io::ErrorKind,
  path::{Path, PathBuf},
};

use atomic_write_file::AtomicWriteFile;
use rusqlite::{Connection, TransactionBehavior};

use super::library::HARDWARE_DISPLAY_KEY;
use super::{LibraryRepository, WorkspacePersistenceSession, WorkspaceStore};

fn deferred_quits_directory(identity_root: &Path) -> PathBuf {
  identity_root
    .join("runtime")
    .join("deferred-workbench-quits")
}

#[derive(Debug, Clone)]
pub struct WorkspaceCatalog {
  identity_root: PathBuf,
  repository: LibraryRepository,
}

impl WorkspaceCatalog {
  /// Records a committed native exit when the shared Library is temporarily unable to retire it.
  pub(crate) fn defer_quit(
    identity_root: &Path,
    workspace_id: &str,
    ready_peers: &[String],
  ) -> Result<(), String> {
    if ready_peers.is_empty() {
      return Ok(());
    }
    WorkspaceStore::open(identity_root, workspace_id)?;
    let directory = deferred_quits_directory(identity_root);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let mut file = AtomicWriteFile::open(directory.join(format!("{workspace_id}.json")))
      .map_err(|error| error.to_string())?;
    serde_json::to_writer(&mut file, ready_peers).map_err(|error| error.to_string())?;
    file.commit().map_err(|error| error.to_string())
  }

  /// Startup holds the lifecycle lock. The peer snapshot came from the native quit and still
  /// has to match a saved Workspace before it can authorize retirement.
  pub(crate) fn retry_deferred_quits(&self) -> Result<(), String> {
    let entries = match fs::read_dir(deferred_quits_directory(&self.identity_root)) {
      Ok(entries) => entries,
      Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
      Err(error) => return Err(error.to_string()),
    };
    for entry in entries {
      let path = entry.map_err(|error| error.to_string())?.path();
      if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
        continue;
      }
      let workspace_id = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| "Invalid deferred Workbench quit filename.".to_string())?;
      WorkspaceStore::open(&self.identity_root, workspace_id)?;
      let peers: Vec<String> =
        serde_json::from_reader(fs::File::open(&path).map_err(|error| error.to_string())?)
          .map_err(|error| error.to_string())?;
      self.retire_after_exit(workspace_id, |saved| {
        Ok(peers.iter().any(|peer| saved.contains(peer)))
      })?;
      fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    Ok(())
  }

  pub fn open(identity_root: &Path) -> Result<Self, String> {
    let repository = LibraryRepository::open(identity_root).map_err(|error| error.to_string())?;
    Ok(Self {
      identity_root: identity_root.to_path_buf(),
      repository,
    })
  }

  pub fn restore_set(&self) -> Result<Vec<String>, String> {
    let connection = self
      .repository
      .connection()
      .map_err(|error| error.to_string())?;
    let mut statement = connection
      .prepare(
        "SELECT workspace_id
         FROM workspace_restore_set
         ORDER BY position ASC",
      )
      .map_err(|error| format!("Unable to read workspace restore set: {error}"))?;
    let restore_set = statement
      .query_map([], |row| row.get::<_, String>(0))
      .map_err(|error| format!("Unable to query workspace restore set: {error}"))?
      .collect::<Result<Vec<_>, _>>()
      .map_err(|error| format!("Unable to decode workspace restore set: {error}"))?;
    Ok(restore_set)
  }

  /// Clear a display choice only after its Workbench has exited and cannot be restored.
  /// The committed retirement can precede removal of the exiting instance from the registry.
  pub(crate) fn clear_retired_display_workbench(
    &self,
    workspace_id: &str,
    is_running: bool,
  ) -> Result<(), String> {
    if is_running {
      return Ok(());
    }
    let connection = self
      .repository
      .connection()
      .map_err(|error| error.to_string())?;
    Self::clear_display_choice(&connection, workspace_id)
  }

  fn clear_display_choice(connection: &Connection, workspace_id: &str) -> Result<(), String> {
    connection
      .execute(
        "UPDATE global_preferences
         SET revision = revision + 1,
             value_json = json_set(value_json, '$.workbenchId', NULL, '$.workbenchName', NULL)
         WHERE preference_key = ?1 AND json_extract(value_json, '$.workbenchId') = ?2
           AND NOT EXISTS (SELECT 1 FROM workspace_restore_set WHERE workspace_id = ?2)",
        [HARDWARE_DISPLAY_KEY, workspace_id],
      )
      .map(|_| ())
      .map_err(|error| error.to_string())
  }

  pub fn allocate_blank_workbench(&self) -> Result<(String, WorkspacePersistenceSession), String> {
    let saved_workspaces = self.restore_set()?;
    let (workspace_id, store) = loop {
      let candidate = format!("workspace-{}", random_uuid()?);
      if saved_workspaces.contains(&candidate) {
        continue;
      }
      let store = WorkspaceStore::open(&self.identity_root, &candidate)?;
      if store.reserve_new_directory()? {
        break (candidate, store);
      }
    };
    let opening = (|| {
      // Seed the new default explicitly. Older workspaces omitted their one-hour default.
      store.save(&serde_json::json!({"plvs:settings": {"historyRetentionSec": 600}}))?;
      let session = WorkspacePersistenceSession::open(&self.identity_root, &workspace_id)?;
      let mut connection = self
        .repository
        .connection()
        .map_err(|error| error.to_string())?;
      let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("Unable to lock workspace restore set: {error}"))?;
      transaction
        .execute(
          "INSERT INTO workspace_restore_set (workspace_id, position)
         SELECT ?1, COALESCE(MAX(position) + 1, 0) FROM workspace_restore_set",
          [&workspace_id],
        )
        .map_err(|error| format!("Unable to add workspace to restore set: {error}"))?;
      transaction
        .execute(
          "UPDATE workspace_registry_state SET revision = revision + 1 WHERE singleton = 1",
          [],
        )
        .map_err(|error| format!("Unable to advance workspace registry revision: {error}"))?;
      transaction
        .commit()
        .map_err(|error| format!("Unable to commit workspace allocation: {error}"))?;
      Ok::<_, String>(session)
    })();
    match opening {
      Ok(session) => Ok((workspace_id, session)),
      Err(error) => {
        // A session is dropped before cleanup. On an uncertain database error, keep its files
        // unless the catalog confirms that the Workspace was never published.
        if self
          .restore_set()
          .is_ok_and(|ids| !ids.contains(&workspace_id))
        {
          if let Err(cleanup_error) = store.remove_directory() {
            log::warn!("Unable to clean failed Workbench allocation: {cleanup_error}");
          }
        }
        Err(error)
      }
    }
  }

  // Legacy migration is the only path that creates a Workspace with this reserved old ID.
  pub(super) fn register_migrated_workspace(&self, workspace_id: &str) -> Result<(), String> {
    self
      .repository
      .connection()
      .map_err(|error| error.to_string())?
      .execute(
        "INSERT INTO workspace_restore_set (workspace_id, position) VALUES (?1, 0)",
        [workspace_id],
      )
      .map_err(|error| format!("Unable to register legacy Workspace: {error}"))?;
    Ok(())
  }

  /// Called at the end of an explicit individual quit, with startup and other exits serialized.
  /// When there is no other live, restorable Workbench, keep this one for the next launch.
  pub(crate) fn retire_after_exit(
    &self,
    workspace_id: &str,
    has_live_peer: impl FnOnce(&[String]) -> Result<bool, String>,
  ) -> Result<bool, String> {
    let mut connection = self
      .repository
      .connection()
      .map_err(|error| error.to_string())?;
    let tx = connection
      .transaction_with_behavior(TransactionBehavior::Immediate)
      .map_err(|error| error.to_string())?;
    let saved_peers = {
      let mut statement = tx
        .prepare("SELECT workspace_id FROM workspace_restore_set WHERE workspace_id <> ?1")
        .map_err(|error| error.to_string())?;
      let rows = statement
        .query_map([workspace_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
      rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?
    };
    // Sample liveness after obtaining the write lock so a blocked write cannot rely on old PIDs.
    if !has_live_peer(&saved_peers)? {
      return Ok(false);
    }
    let removed = tx
      .execute(
        "DELETE FROM workspace_restore_set WHERE workspace_id = ?1",
        [workspace_id],
      )
      .map_err(|error| error.to_string())?;
    if removed == 0 {
      return Ok(false);
    }
    Self::clear_display_choice(&tx, workspace_id)?;
    // Gaps in the restore order are fine: launches read it in position order.
    tx.execute(
      "INSERT INTO retired_workspace_cleanup (workspace_id) VALUES (?1)",
      [workspace_id],
    )
    .map_err(|error| error.to_string())?;
    tx.execute(
      "DELETE FROM configuration_commits WHERE workspace_id = ?1",
      [workspace_id],
    )
    .map_err(|error| error.to_string())?;
    tx.execute(
      "UPDATE workspace_registry_state SET revision = revision + 1 WHERE singleton = 1",
      [],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(true)
  }

  /// Retry only committed retirements. An old directory alone gives no authority to delete it.
  /// The caller holds the workspace lifecycle lock and has released any retiring session.
  pub(crate) fn clean_retired_workspaces(&self) -> Result<(), String> {
    let connection = self
      .repository
      .connection()
      .map_err(|error| error.to_string())?;
    let mut statement = connection
      .prepare(
        "SELECT workspace_id FROM retired_workspace_cleanup
       WHERE workspace_id NOT IN (SELECT workspace_id FROM workspace_restore_set)",
      )
      .map_err(|error| error.to_string())?;
    let queued = statement
      .query_map([], |row| row.get::<_, String>(0))
      .map_err(|error| error.to_string())?
      .collect::<Result<Vec<_>, _>>()
      .map_err(|error| error.to_string())?;
    for workspace_id in queued {
      let store = WorkspaceStore::open(&self.identity_root, &workspace_id)?;
      match store.remove_directory() {
        Ok(()) => {
          connection
            .execute(
              "DELETE FROM retired_workspace_cleanup WHERE workspace_id = ?1",
              [&workspace_id],
            )
            .map_err(|error| error.to_string())?;
        }
        Err(error) => log::warn!("Unable to clean retired Workbench {workspace_id}: {error}"),
      }
    }
    Ok(())
  }
}

fn random_uuid() -> Result<String, String> {
  let mut bytes = [0_u8; 16];
  getrandom::fill(&mut bytes)
    .map_err(|error| format!("Unable to allocate workspace identity: {error}"))?;
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  Ok(format!(
    "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
    bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8],
    bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
  ))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_workspace_allocation_failure_does_not_register_a_restore_entry() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    std::fs::write(root.path().join("workspaces"), "not a directory").unwrap();
    assert!(catalog.allocate_blank_workbench().is_err());
    assert!(catalog.restore_set().unwrap().is_empty());
  }

  #[test]
  fn rejected_catalog_write_cleans_the_prepared_workspace() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    catalog
      .repository
      .connection()
      .unwrap()
      .execute_batch(
        "CREATE TRIGGER reject_new_workbench BEFORE INSERT ON workspace_restore_set
       BEGIN SELECT RAISE(ABORT, 'test rejected the allocation'); END;",
      )
      .unwrap();
    let error = catalog.allocate_blank_workbench().unwrap_err();
    assert!(error.contains("test rejected the allocation"));
    assert!(catalog.restore_set().unwrap().is_empty());
    assert!(std::fs::read_dir(root.path().join("workspaces"))
      .unwrap()
      .next()
      .is_none());
  }

  #[test]
  fn retires_legacy_default_and_keeps_the_last_live_workspace() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    catalog.register_migrated_workspace("default").unwrap();
    let (first, _) = catalog.allocate_blank_workbench().unwrap();
    let (last, _) = catalog.allocate_blank_workbench().unwrap();
    let old = WorkspaceStore::open(root.path(), "default").unwrap();
    old.save(&serde_json::json!({"oldLayout": true})).unwrap();
    let orphan = WorkspaceStore::open(root.path(), "old-untracked").unwrap();
    orphan.save(&serde_json::json!({"keep": true})).unwrap();
    assert!(catalog
      .retire_after_exit("default", |peers| Ok(peers.contains(&first)))
      .unwrap());
    assert!(!catalog
      .retire_after_exit(&first, |peers| Ok(peers.iter().any(|id| id == "default")))
      .unwrap());
    assert!(old.load().unwrap().is_some());

    let reopened = WorkspaceCatalog::open(root.path()).unwrap();
    reopened.clean_retired_workspaces().unwrap();
    reopened.clean_retired_workspaces().unwrap();
    assert!(old.load().unwrap().is_none());
    assert!(orphan.load().unwrap().is_some());
    assert_eq!(reopened.restore_set().unwrap(), [first, last]);
  }

  #[test]
  fn repeated_individual_quits_leave_only_the_saved_workbench_directory() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    let (remaining, _) = catalog.allocate_blank_workbench().unwrap();
    WorkspaceStore::open(root.path(), &remaining)
      .unwrap()
      .save(&serde_json::json!({"keep": true}))
      .unwrap();
    for _ in 0..19 {
      let (id, _) = catalog.allocate_blank_workbench().unwrap();
      WorkspaceStore::open(root.path(), &id)
        .unwrap()
        .save(&serde_json::json!({"keep": false}))
        .unwrap();
      assert!(catalog
        .retire_after_exit(&id, |peers| Ok(peers.contains(&remaining)))
        .unwrap());
      catalog.clean_retired_workspaces().unwrap();
    }
    assert_eq!(
      catalog.restore_set().unwrap(),
      std::slice::from_ref(&remaining)
    );
    let directories = std::fs::read_dir(root.path().join("workspaces"))
      .unwrap()
      .map(|entry| entry.unwrap().file_name().into_string().unwrap())
      .collect::<Vec<_>>();
    assert_eq!(directories, [remaining]);
  }

  #[test]
  fn startup_retries_an_exit_that_could_not_update_the_catalog() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    let (quitting, _) = catalog.allocate_blank_workbench().unwrap();
    let (remaining, _) = catalog.allocate_blank_workbench().unwrap();
    WorkspaceCatalog::defer_quit(root.path(), &quitting, std::slice::from_ref(&remaining)).unwrap();
    drop(catalog);

    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    catalog.retry_deferred_quits().unwrap();
    catalog.clean_retired_workspaces().unwrap();
    catalog.retry_deferred_quits().unwrap();
    assert_eq!(catalog.restore_set().unwrap(), [remaining]);
    assert!(!root.path().join("workspaces").join(quitting).exists());
  }

  #[test]
  fn display_forgets_only_an_exited_workbench_that_cannot_be_restored() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    let (chosen, _) = catalog.allocate_blank_workbench().unwrap();
    let original = serde_json::json!({
      "enabled": false,
      "displayId": "screen",
      "displayModel": "Display",
      "workbenchId": chosen,
      "workbenchName": "Playback (2)",
    });
    let repository = &catalog.repository;
    let selected = repository
      .set_global_preference(HARDWARE_DISPLAY_KEY, 0, &original)
      .unwrap();
    let read = || {
      repository
        .read_global_preference(HARDWARE_DISPLAY_KEY)
        .unwrap()
        .unwrap()
    };

    // An offline Workbench in the restore set can still reopen with its original ID.
    catalog
      .clear_retired_display_workbench(&chosen, false)
      .unwrap();
    assert_eq!(read(), selected);
    assert!(!catalog.retire_after_exit(&chosen, |_| Ok(false)).unwrap());
    assert_eq!(read(), selected);

    let (replacement_id, _) = catalog.allocate_blank_workbench().unwrap();
    assert!(catalog
      .retire_after_exit(&chosen, |peers| Ok(peers.contains(&replacement_id)))
      .unwrap());
    // Retirement clears the saved choice without a frontend inventory poll.
    let cleared = read();
    assert_eq!(cleared.revision, selected.revision + 1);
    assert_eq!(
      cleared.value,
      serde_json::json!({
        "enabled": false,
        "displayId": "screen",
        "displayModel": "Display",
        "workbenchId": null,
        "workbenchName": null,
      })
    );
    let reopened = WorkspaceCatalog::open(root.path()).unwrap();
    assert_eq!(
      reopened
        .repository
        .read_global_preference(HARDWARE_DISPLAY_KEY)
        .unwrap(),
      Some(cleared.clone())
    );

    let mut replacement = original;
    replacement["workbenchId"] = serde_json::json!(replacement_id);
    let reselected = repository
      .set_global_preference(HARDWARE_DISPLAY_KEY, cleared.revision, &replacement)
      .unwrap();
    catalog
      .clear_retired_display_workbench(&chosen, false)
      .unwrap();
    assert_eq!(read(), reselected);
  }

  #[test]
  fn a_pending_display_selection_cannot_save_after_its_workbench_retires() {
    let root = tempfile::tempdir().unwrap();
    let catalog = WorkspaceCatalog::open(root.path()).unwrap();
    let (quitting, _) = catalog.allocate_blank_workbench().unwrap();
    let (remaining, _) = catalog.allocate_blank_workbench().unwrap();
    let key = HARDWARE_DISPLAY_KEY.to_string();
    let setting = |workbench_id: &str| {
      serde_json::json!({
        "enabled": false,
        "workbenchId": workbench_id,
      })
    };
    let original = catalog
      .repository
      .set_global_preference(&key, 0, &setting(&remaining))
      .unwrap();
    assert!(catalog
      .retire_after_exit(&quitting, |saved| Ok(saved.contains(&remaining)))
      .unwrap());
    let expected = [(key.clone(), original.revision)].into();
    let pending = [(key.clone(), setting(&quitting))].into();
    assert!(matches!(
      catalog
        .repository
        .set_global_preferences(&expected, &pending),
      Err(super::super::LibraryError::Conflict(_))
    ));
    assert_eq!(
      catalog.repository.read_global_preference(&key).unwrap(),
      Some(original)
    );
  }
}

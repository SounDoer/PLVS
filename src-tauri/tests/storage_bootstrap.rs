use app_lib::persistence::{
  open_ordinary_launch_workspace, prepare_identity_storage, WorkspaceCatalog, WorkspaceStore,
};

#[test]
fn fresh_identity_allocates_one_empty_workspace_on_first_launch() {
  let app_data =
    std::env::temp_dir().join(format!("plvs-storage-bootstrap-{}", std::process::id()));
  let legacy = app_data.join("plvs-settings.json");

  let prepared = prepare_identity_storage(&app_data, &legacy).expect("prepare fresh storage");
  assert_eq!(prepared.root, app_data.join("multi-instance"));
  assert!(!prepared.migrated_legacy);
  let catalog = WorkspaceCatalog::open(&prepared.root).unwrap();
  assert!(catalog.restore_set().unwrap().is_empty());
  let (workspace_id, session) = open_ordinary_launch_workspace(&prepared.root, false).unwrap();
  assert!(workspace_id.starts_with("workspace-"));
  assert!(WorkspaceStore::open(&prepared.root, &workspace_id)
    .unwrap()
    .load()
    .unwrap()
    .is_some());
  assert_eq!(catalog.restore_set().unwrap(), [workspace_id]);
  let hydrated = session.hydrate().unwrap();
  assert_eq!(hydrated.capture_device_id, "default");
  assert_eq!(hydrated.settings["quickTour"], "pending");
  assert_eq!(hydrated.global_preferences["quickTour"], "pending");
  drop(session);

  let reopened = prepare_identity_storage(&app_data, &legacy).unwrap();
  assert_eq!(reopened.root, prepared.root);
  assert!(!reopened.migrated_legacy);
  let _ = std::fs::remove_dir_all(app_data);
}

#[test]
fn simultaneous_first_launches_converge_on_one_complete_store() {
  let app_data = std::env::temp_dir().join(format!(
    "plvs-storage-bootstrap-race-{}",
    std::process::id()
  ));
  let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
  let handles: Vec<_> = (0..8)
    .map(|_| {
      let app_data = app_data.clone();
      let barrier = barrier.clone();
      std::thread::spawn(move || {
        barrier.wait();
        prepare_identity_storage(&app_data, &app_data.join("plvs-settings.json"))
      })
    })
    .collect();

  for handle in handles {
    let prepared = handle.join().unwrap().expect("first launch converges");
    assert_eq!(prepared.root, app_data.join("multi-instance"));
  }
  assert!(WorkspaceCatalog::open(&app_data.join("multi-instance"))
    .unwrap()
    .restore_set()
    .unwrap()
    .is_empty());
  let _ = std::fs::remove_dir_all(app_data);
}

#[test]
fn an_additional_ordinary_launch_gets_a_new_internal_workspace() {
  let app_data = std::env::temp_dir().join(format!(
    "plvs-storage-bootstrap-ordinary-{}",
    std::process::id()
  ));
  let prepared = prepare_identity_storage(&app_data, &app_data.join("missing.json")).unwrap();
  let (first_id, first) = open_ordinary_launch_workspace(&prepared.root, false).unwrap();
  let (second_id, second) = open_ordinary_launch_workspace(&prepared.root, true).unwrap();

  assert!(first_id.starts_with("workspace-"));
  assert!(second_id.starts_with("workspace-"));
  assert_ne!(first_id, second_id);
  assert_eq!(
    WorkspaceCatalog::open(&prepared.root)
      .unwrap()
      .restore_set()
      .unwrap(),
    vec![first_id, second_id]
  );

  drop(first);
  drop(second);
  let _ = std::fs::remove_dir_all(app_data);
}

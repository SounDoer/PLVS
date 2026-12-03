use app_lib::persistence::WorkspaceCatalog;

fn temp_root() -> std::path::PathBuf {
  std::env::temp_dir().join(format!("plvs-workspace-catalog-{}", std::process::id()))
}

#[test]
fn new_catalog_allocates_workspaces_in_restore_order() {
  let root = tempfile::tempdir().unwrap();
  let catalog = WorkspaceCatalog::open(root.path()).unwrap();
  assert!(catalog.restore_set().unwrap().is_empty());

  let (first, _) = catalog.allocate_blank_workbench().unwrap();
  let (second, _) = catalog.allocate_blank_workbench().unwrap();
  assert_ne!(first, second);
  assert!(first.starts_with("workspace-"));
  assert!(second.starts_with("workspace-"));

  let reopened = WorkspaceCatalog::open(root.path()).unwrap();
  assert_eq!(reopened.restore_set().unwrap(), [first, second]);
}

#[test]
fn simultaneous_secondary_launches_receive_distinct_workspaces() {
  let root = temp_root().with_extension("concurrent");
  let catalog = WorkspaceCatalog::open(&root).unwrap();
  let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
  let handles: Vec<_> = (0..8)
    .map(|_| {
      let catalog = catalog.clone();
      let barrier = barrier.clone();
      std::thread::spawn(move || {
        barrier.wait();
        catalog.allocate_blank_workbench().unwrap().0
      })
    })
    .collect();
  let mut allocated: Vec<_> = handles
    .into_iter()
    .map(|handle| handle.join().unwrap())
    .collect();
  allocated.sort();
  allocated.dedup();

  assert_eq!(allocated.len(), 8);
  assert_eq!(catalog.restore_set().unwrap().len(), 8);
  let _ = std::fs::remove_dir_all(root);
}

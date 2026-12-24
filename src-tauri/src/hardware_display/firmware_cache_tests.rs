use super::*;
use plvs_firmware_verifier::firmware_key;
use reqwest::{redirect::Policy, Url};
use serde_json::Value;
use tempfile::tempdir;

fn fixture() -> (Value, Feed) {
  let data: Value = serde_json::from_str(include_str!(
    "../../firmware-verifier/tests/fixtures/release.json"
  ))
  .unwrap();
  let key = firmware_key(data["publicKey"].as_str().unwrap()).unwrap();
  let feed = Feed::new(
    Url::parse("https://example.invalid/catalog.json").unwrap(),
    Url::parse("https://example.invalid/releases/").unwrap(),
    key,
    Policy::none(),
  )
  .unwrap();
  (data, feed)
}

fn candidate(feed: &Feed, ledger: &Ledger, model: &str) -> Candidate {
  feed
    .resolve(&ledger.catalog(feed).unwrap().unwrap(), model, "0.6.0", 7)
    .unwrap()
    .1
    .unwrap()
}

#[tokio::test]
async fn offline_restore_reverifies_packages_and_obeys_signed_withdrawals() {
  let (data, feed) = fixture();
  let identity = tempdir().unwrap();
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let key = receipt(MODELS[0], "private-device-id", "0.6.0");
  let ledger = cache
    .refresh(
      &feed,
      key.clone(),
      Some(data["catalog"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  assert!(ledger.fresh(&key));
  assert!(!ledger.fresh(&receipt(MODELS[0], "another-device", "0.6.0")));
  assert!(!ledger.fresh(&receipt(MODELS[0], "private-device-id", "0.5.0")));
  assert!(!ledger.fresh(&receipt(MODELS[1], "private-device-id", "0.6.0")));
  assert!(!fs::read_to_string(cache.root.join("ledger.json"))
    .unwrap()
    .contains("private-device-id"));
  for model in MODELS {
    let c = candidate(&feed, &ledger, model);
    let bytes = data["packages"][model].as_str().unwrap().as_bytes();
    cache.stage(&feed, &c, bytes, true).unwrap();
  }
  let partial = cache.root.join(".partial-interrupted");
  fs::write(&partial, b"partial").unwrap();
  drop(cache);
  let cache = Cache::acquire(identity.path()).await.unwrap();
  assert!(!partial.exists());
  let ledger = cache.ledger().unwrap();
  let c = candidate(&feed, &ledger, MODELS[0]);
  let package = cache.load(&feed, &c).unwrap().unwrap();
  assert_eq!(package.model, MODELS[0]);
  assert_eq!(package.version, "0.7.0");
  assert!(cache
    .refresh(&feed, key.clone(), Some(b"tampered"))
    .is_err());
  assert!(cache.load(&feed, &c).unwrap().is_some());
  // A 404 is not a signed withdrawal.
  cache.refresh(&feed, key.clone(), None).unwrap();
  assert!(cache.load(&feed, &c).unwrap().is_some());
  cache
    .refresh(
      &feed,
      key.clone(),
      Some(data["partial"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  assert!(cache.path(MODELS[0]).unwrap().exists());
  assert!(!cache.path(MODELS[1]).unwrap().exists());
  cache
    .refresh(
      &feed,
      key,
      Some(data["withdrawal"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  assert!(cache.load(&feed, &c).unwrap().is_none());
  assert!(cache
    .ledger()
    .unwrap()
    .catalog(&feed)
    .unwrap()
    .unwrap()
    .get(MODELS[0])
    .is_none());

  // Failure to delete one model must not leave the peer authorized or on disk.
  let ledger = cache
    .refresh(
      &feed,
      "retry".into(),
      Some(data["catalog"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  let peer = candidate(&feed, &ledger, MODELS[1]);
  cache
    .stage(
      &feed,
      &peer,
      data["packages"][MODELS[1]].as_str().unwrap().as_bytes(),
      false,
    )
    .unwrap();
  fs::create_dir(cache.path(MODELS[0]).unwrap()).unwrap();
  assert!(cache
    .refresh(
      &feed,
      "retry".into(),
      Some(data["withdrawal"].as_str().unwrap().as_bytes())
    )
    .is_err());
  assert!(!cache.path(MODELS[1]).unwrap().exists());
  assert!(cache
    .ledger()
    .unwrap()
    .catalog(&feed)
    .unwrap()
    .unwrap()
    .get(MODELS[1])
    .is_none());
}

#[tokio::test]
async fn failed_replacement_keeps_verified_bytes_and_clearing_preserves_manual_downloads() {
  let (data, feed) = fixture();
  let identity = tempdir().unwrap();
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let ledger = cache
    .refresh(
      &feed,
      "key".into(),
      Some(data["catalog"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  let auto = candidate(&feed, &ledger, MODELS[0]);
  let manual = candidate(&feed, &ledger, MODELS[1]);
  let bytes = data["packages"][MODELS[0]].as_str().unwrap().as_bytes();
  cache.stage(&feed, &auto, bytes, true).unwrap();
  cache
    .stage(
      &feed,
      &manual,
      data["packages"][MODELS[1]].as_str().unwrap().as_bytes(),
      false,
    )
    .unwrap();
  let mut wrong = auto.clone();
  let replacement = data["crossSigned"].as_str().unwrap().as_bytes();
  wrong.digest = hash(replacement);
  assert!(matches!(
    cache.stage(&feed, &wrong, replacement, true),
    Err(InstallFailure::Check(_))
  ));
  assert!(cache.load(&feed, &wrong).unwrap().is_none());
  assert!(cache.load(&feed, &auto).unwrap().is_some());
  drop(cache);
  let root = identity.path();
  let open = || crate::persistence::WorkspacePersistenceSession::open(root, "default").unwrap();
  let prefs = |auto| serde_json::json!({"choiceMade":true,"autoCheck":true,"autoDownload":auto});
  let session = open();
  let enabled = session
    .library()
    .set_global_preference("updatePreferences", 0, &prefs(true))
    .unwrap();
  recover_at_startup(&session).unwrap();
  let cache = Cache::acquire(root).await.unwrap();
  assert!(cache.load(&feed, &auto).unwrap().is_some());
  let automatic_file = cache.path(MODELS[0]).unwrap();
  drop(cache);
  session
    .library()
    .set_global_preference("updatePreferences", enabled.revision, &prefs(false))
    .unwrap();
  drop(session);
  assert!(automatic_file.exists());
  assert!(!root.join("firmware").join(CLEAR_REQUEST).exists());
  let abandoned = root.join("firmware/.partial-abandoned");
  fs::write(&abandoned, b"partial bytes").unwrap();
  let busy = reserve_install(root).unwrap();
  recover_at_startup(&open()).unwrap();
  assert!(automatic_file.exists());
  assert!(abandoned.exists());
  drop(busy);
  assert!(!abandoned.exists());
  assert!(!automatic_file.exists());
  let cache = Cache::acquire(root).await.unwrap();
  cache.clear_automatic().unwrap();
  assert!(cache.load(&feed, &auto).unwrap().is_none());
  assert!(cache.load(&feed, &manual).unwrap().is_some());
  cache.stage(&feed, &auto, bytes, true).unwrap();
  drop(cache);
  let cache = Cache::acquire(root).await.unwrap();
  assert!(cache.load_for_use(&feed, &auto, true).unwrap().is_some());
  cache.clear_automatic().unwrap();
  assert!(cache.load(&feed, &auto).unwrap().is_some());
  let path = cache.path(MODELS[1]).unwrap();
  let mut damaged = fs::read(&path).unwrap();
  damaged[10] ^= 1;
  fs::write(&path, damaged).unwrap();
  assert!(cache.load(&feed, &manual).unwrap().is_none());
  File::create(&path)
    .unwrap()
    .set_len(MAX_PACKAGE_BYTES as u64 + 2)
    .unwrap();
  assert!(cache.load(&feed, &manual).unwrap().is_none());
  assert!(!path.exists());
  let ledger_path = cache.root.join("ledger.json");
  fs::write(&ledger_path, b"damaged").unwrap();
  assert!(cache.ledger().is_err());
  cache
    .refresh(
      &feed,
      "key".into(),
      Some(data["catalog"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  assert!(cache.ledger().unwrap().catalog(&feed).unwrap().is_some());
}

#[tokio::test]
async fn checks_expire_after_twelve_hours_and_workbench_writers_serialize() {
  let identity = tempdir().unwrap();
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let mut ledger = Ledger::default();
  ledger.checked.insert("expired".into(), now() - FRESH_SECS);
  ledger.checked.insert("future".into(), now() + 3600);
  assert!(!ledger.fresh("expired"));
  assert!(!ledger.fresh("future"));
  assert!(lock(&cache.root.join("staging.lock")).unwrap().is_none());
  for i in 0..30 {
    cache
      .save_receipt(&mut ledger, format!("receipt-{i}"))
      .unwrap();
  }
  assert_eq!(cache.ledger().unwrap().checked.len(), MAX_RECEIPTS);
  drop(cache);
  assert!(Cache::acquire(identity.path()).await.is_ok());
}

// Signed with disposable Tauri test keys. The fixture contains only public material.
fn replacement() -> (Value, Feed) {
  let data: Value = serde_json::from_str(include_str!("firmware_cache_fixture.json")).unwrap();
  let key = firmware_key(data["publicKey"].as_str().unwrap()).unwrap();
  let feed = Feed::new(
    Url::parse("https://example.invalid/catalog.json").unwrap(),
    Url::parse("https://example.invalid/releases/").unwrap(),
    key,
    Policy::none(),
  )
  .unwrap();
  (data, feed)
}

fn signed<'a>(data: &'a Value, field: &str) -> &'a [u8] {
  data[field].as_str().unwrap().as_bytes()
}

#[tokio::test]
async fn failed_new_download_restores_the_signed_previous_offer_for_offline_confirmation() {
  use std::io::{BufRead, BufReader};
  use std::net::TcpListener;

  let (data, feed) = replacement();
  let model = MODELS[0];
  let identity = tempdir().unwrap();
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let key = receipt(model, "device", "0.6.0");
  let ledger = cache
    .refresh(&feed, key.clone(), Some(signed(&data, "old")))
    .unwrap();
  let old = candidate(&feed, &ledger, model);
  cache
    .stage(&feed, &old, signed(&data, "oldPackage"), true)
    .unwrap();

  let listener = TcpListener::bind("127.0.0.1:0").unwrap();
  let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
  let online = Feed::new(
    url.clone(),
    url,
    firmware_key(data["publicKey"].as_str().unwrap()).unwrap(),
    Policy::none(),
  )
  .unwrap();
  let body = data["new"].as_str().unwrap().to_string();
  let server = std::thread::spawn(move || {
    for index in 0..2 {
      let mut connection = BufReader::new(listener.accept().unwrap().0);
      let mut line = String::new();
      while connection.read_line(&mut line).unwrap() > 0 && line != "\r\n" {
        line.clear();
      }
      if index == 0 {
        write!(
          connection.get_mut(),
          "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
          body.len(),
          body
        )
        .unwrap();
      } else {
        connection
          .get_mut()
          .write_all(b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
          .unwrap();
      }
    }
  });
  let bytes = online.catalog_bytes().await.unwrap();
  let ledger = cache
    .refresh(&online, key.clone(), bytes.as_deref())
    .unwrap();
  let (offer, next) = cache
    .resolve(&ledger, &online, model, "0.6.0", 7, Lookup::Latest)
    .unwrap();
  assert!(matches!(offer, Offer::Available{version,ready:false,..} if version=="0.8.0"));
  let next = next.unwrap();
  assert!(online
    .fetch(&next, |_| {})
    .await
    .unwrap_err()
    .contains("503"));
  server.join().unwrap();
  drop(cache);
  // Reopen with a fresh connection and no server. Repeated signed checks must retain
  // the only complete file until a valid replacement can be atomically published.
  let cache = Cache::acquire(identity.path()).await.unwrap();
  for ledger in [
    cache.ledger().unwrap(),
    cache.refresh(&feed, key.clone(), bytes.as_deref()).unwrap(),
  ] {
    assert!(ledger.fresh(&key));
    let (offer, restored) = cache
      .resolve(&ledger, &feed, model, "0.6.0", 8, Lookup::Cached)
      .unwrap();
    assert!(
      matches!(offer,Offer::Available{version,ready:true,notes,..} if version=="0.7.0" && notes=="0.7.0")
    );
    assert_eq!(restored.unwrap().connection_id, 8);
    let (_, confirmed) = cache
      .resolve(
        &ledger,
        &feed,
        model,
        "0.6.0",
        8,
        Lookup::Confirmed(&old.id()),
      )
      .unwrap();
    let selected = confirmed.unwrap();
    assert_eq!(selected.id(), old.id());
    assert_eq!(
      cache.load(&feed, &selected).unwrap().unwrap().version,
      "0.7.0"
    );
    let (_, newer) = cache
      .resolve(&ledger, &feed, model, "0.7.0", 8, Lookup::Cached)
      .unwrap();
    assert_eq!(newer.unwrap().id(), next.id());
  }
  let ledger = cache.ledger().unwrap();
  cache
    .stage(&feed, &next, signed(&data, "newPackage"), true)
    .unwrap();
  let (offer, restored) = cache
    .resolve(&ledger, &feed, model, "0.6.0", 8, Lookup::Cached)
    .unwrap();
  assert!(matches!(offer,Offer::Available{version,ready:true,..} if version=="0.8.0"));
  assert_eq!(restored.unwrap().id(), next.id());
  assert!(cache.load(&feed, &old).unwrap().is_none());

  // Restoring a signed predecessor withdraws the newer download even though
  // the catalog still contains this model. Another Workbench sees the change.
  let refresh = |key: &str, entry: &str| {
    cache
      .refresh(&feed, key.into(), Some(signed(&data, entry)))
      .unwrap()
  };
  let reverted = refresh("peer", "old");
  assert!(!cache.path(model).unwrap().exists());
  let (offer, current) = cache
    .resolve(&reverted, &feed, model, "0.6.0", 9, Lookup::Cached)
    .unwrap();
  assert!(matches!(offer, Offer::Available { ready: false, .. }));
  assert_eq!(current.unwrap().id(), old.id());
  assert!(cache
    .resolve(&reverted, &feed, model, "0.8.0", 9, Lookup::Cached)
    .unwrap()
    .1
    .is_none());

  // An already downloaded predecessor is still explicitly authorized. Keep
  // its bytes if the new download never finished before the rollback.
  cache
    .stage(&feed, &old, signed(&data, "oldPackage"), false)
    .unwrap();
  refresh("peer", "new");
  refresh("peer", "old");
  drop(cache);
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let (offer, current) = cache
    .resolve(
      &cache.ledger().unwrap(),
      &feed,
      model,
      "0.6.0",
      10,
      Lookup::Cached,
    )
    .unwrap();
  assert!(matches!(offer, Offer::Available { ready: true, .. }));
  assert_eq!(current.unwrap().id(), old.id());
}

#[tokio::test]
async fn retained_metadata_cannot_override_withdrawal_incompatibility_or_broken_signatures() {
  let (data, feed) = replacement();
  let model = MODELS[0];
  for reason in [
    "withdrawal",
    "rollback",
    "blockedNew",
    "changed",
    "brokenSignature",
    "blockedOld",
  ] {
    let identity = tempdir().unwrap();
    let cache = Cache::acquire(identity.path()).await.unwrap();
    let refresh = |field| {
      cache
        .refresh(&feed, "key".into(), Some(signed(&data, field)))
        .unwrap()
    };
    let old = candidate(&feed, &refresh("old"), model);
    cache
      .stage(&feed, &old, signed(&data, "oldPackage"), false)
      .unwrap();
    if reason == "changed" || reason == "blockedOld" {
      refresh(reason);
    }
    let mut ledger = refresh("new");
    match reason {
      "withdrawal" => {
        refresh(reason);
        assert!(!cache.path(model).unwrap().exists());
        // Restoring a stale file cannot invent a matching signed ledger entry.
        cache
          .stage(&feed, &old, signed(&data, "oldPackage"), false)
          .unwrap();
        ledger = refresh("new");
      }
      "blockedNew" | "rollback" => {
        ledger = refresh(reason);
        assert!(ledger.retained.is_empty());
        ledger = refresh("new");
      }
      "brokenSignature" => {
        ledger
          .retained
          .insert(model.into(), data["wrongKey"].as_str().unwrap().into());
        cache.save_receipt(&mut ledger, "key".into()).unwrap();
        assert!(cache
          .resolve(&ledger, &feed, model, "0.6.0", 9, Lookup::Cached)
          .is_err());
        continue;
      }
      _ => {}
    }
    assert!(ledger.retained.is_empty(), "{reason}");
    let (_, candidate) = cache
      .resolve(
        &ledger,
        &feed,
        model,
        "0.6.0",
        9,
        Lookup::Confirmed(&old.id()),
      )
      .unwrap();
    assert_ne!(candidate.unwrap().id(), old.id(), "{reason}");
  }
}

#[tokio::test]
async fn cleanup_preserves_manual_packages_and_waits_for_both_leases() {
  let (data, feed) = fixture();
  for order in ["install", "staging", "concurrent"] {
    let identity = tempdir().unwrap();
    let root = identity.path();
    let before = Cache::acquire(root).await.unwrap();
    let ledger = before
      .refresh(&feed, "key".into(), Some(signed(&data, "catalog")))
      .unwrap();
    let automatic = candidate(&feed, &ledger, MODELS[0]);
    let manual = candidate(&feed, &ledger, MODELS[1]);
    let bytes = |model: &str| data["packages"][model].as_str().unwrap().as_bytes();
    before
      .stage(&feed, &automatic, bytes(MODELS[0]), true)
      .unwrap();
    before
      .stage(&feed, &manual, bytes(MODELS[1]), false)
      .unwrap();
    let automatic_path = before.path(MODELS[0]).unwrap();
    let marker = before.root.join(CLEAR_REQUEST);
    let reservation = reserve_install(root).unwrap();
    // A second Workbench disables automatic updates even before the install can
    // take the staging lock. No timeout is involved in recording that request.
    Cache::request_cleanup(root).unwrap();
    drop(before);
    assert!(marker.exists());
    assert!(automatic_path.exists());
    let install = Cache::for_install(&reservation).await.unwrap();
    let target = if order == "install" {
      &automatic
    } else {
      &manual
    };
    assert!(install.load(&feed, target).unwrap().is_some());
    Cache::request_cleanup(root).unwrap();
    assert!(automatic_path.exists());
    if order == "concurrent" {
      let barrier = std::sync::Barrier::new(2);
      std::thread::scope(|scope| {
        scope.spawn(|| {
          barrier.wait();
          drop(install);
        });
        barrier.wait();
        drop(reservation);
      });
    } else if order == "install" {
      drop(reservation);
      assert!(automatic_path.exists());
      drop(install);
    } else {
      drop(install);
      assert!(automatic_path.exists());
      drop(reservation);
    }
    assert!(!marker.exists());
    assert!(!automatic_path.exists());
    let restored = Cache::acquire(root).await.unwrap();
    assert!(restored.load(&feed, &manual).unwrap().is_some());
    let (offer, _) = restored
      .resolve(&ledger, &feed, MODELS[0], "0.6.0", 8, Lookup::Cached)
      .unwrap();
    assert!(matches!(offer, Offer::Available { ready: false, .. }));
  }
}

#[tokio::test]
async fn a_pending_cleanup_survives_restart_and_retryable_storage_errors() {
  let (data, feed) = fixture();
  let identity = tempdir().unwrap();
  let root = identity.path();
  let cache = Cache::acquire(root).await.unwrap();
  let ledger = cache
    .refresh(&feed, "key".into(), Some(signed(&data, "catalog")))
    .unwrap();
  let auto = candidate(&feed, &ledger, MODELS[1]);
  cache
    .stage(
      &feed,
      &auto,
      data["packages"][MODELS[1]].as_str().unwrap().as_bytes(),
      true,
    )
    .unwrap();
  let broken = cache.path(MODELS[0]).unwrap();
  let marker = cache.root.join(CLEAR_REQUEST);
  drop(cache);
  // Simulate a stopped process after recording its intent but before the final unlock.
  fs::write(&marker, []).unwrap();
  fs::create_dir(&broken).unwrap();
  assert!(Cache::acquire(root).await.is_err());
  assert!(marker.exists());
  fs::remove_dir(&broken).unwrap();
  let recovered = Cache::acquire(root).await.unwrap();
  assert!(!marker.exists());
  assert!(recovered.load(&feed, &auto).unwrap().is_none());
}

#[tokio::test]
async fn failed_atomic_publication_leaves_verified_packages_usable_and_can_be_retried() {
  let (data, feed) = fixture();
  let identity = tempdir().unwrap();
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let ledger = cache
    .refresh(&feed, "key".into(), Some(signed(&data, "catalog")))
    .unwrap();
  let first = candidate(&feed, &ledger, MODELS[0]);
  let next = candidate(&feed, &ledger, MODELS[1]);
  let bytes = |model: &str| data["packages"][model].as_str().unwrap().as_bytes();
  cache.stage(&feed, &first, bytes(MODELS[0]), false).unwrap();
  let target = cache.path(MODELS[1]).unwrap();
  fs::create_dir(&target).unwrap();
  assert!(matches!(
    cache.stage(&feed, &next, bytes(MODELS[1]), true),
    Err(InstallFailure::Cache(_))
  ));
  assert!(cache.load(&feed, &first).unwrap().is_some());
  assert!(!fs::read_dir(&cache.root).unwrap().any(|entry| {
    entry
      .unwrap()
      .file_name()
      .to_string_lossy()
      .starts_with(".partial-")
  }));
  fs::remove_dir(&target).unwrap();
  cache.stage(&feed, &next, bytes(MODELS[1]), true).unwrap();
  assert!(cache.load(&feed, &next).unwrap().is_some());
  assert!(cache.load(&feed, &first).unwrap().is_some());
}

#[cfg(windows)]
#[tokio::test]
async fn locked_file_preserves_the_previous_offline_package_for_the_same_model_after_restart() {
  use std::os::windows::fs::OpenOptionsExt;
  use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

  let (data, feed) = replacement();
  let model = MODELS[0];
  let identity = tempdir().unwrap();
  let cache = Cache::acquire(identity.path()).await.unwrap();
  let key = receipt(model, "device", "0.6.0");
  let ledger = cache
    .refresh(&feed, key.clone(), Some(signed(&data, "old")))
    .unwrap();
  let old = candidate(&feed, &ledger, model);
  cache
    .stage(&feed, &old, signed(&data, "oldPackage"), false)
    .unwrap();
  let path = cache.path(model).unwrap();
  let original = fs::read(&path).unwrap();
  let ledger = cache
    .refresh(&feed, key, Some(signed(&data, "new")))
    .unwrap();
  let next = candidate(&feed, &ledger, model);

  // Another reader allows reads but denies replacement of this model's file.
  let reader = OpenOptions::new()
    .read(true)
    .share_mode(FILE_SHARE_READ)
    .open(&path)
    .unwrap();
  assert!(matches!(
    cache.stage(&feed, &next, signed(&data, "newPackage"), true),
    Err(InstallFailure::Cache(_))
  ));
  assert_eq!(fs::read(&path).unwrap(), original);
  drop(reader);
  drop(cache);

  let cache = Cache::acquire(identity.path()).await.unwrap();
  cache.clear_automatic().unwrap();
  assert_eq!(fs::read(&path).unwrap(), original);
  let ledger = cache.ledger().unwrap();
  let (offer, previous) = cache
    .resolve(&ledger, &feed, model, "0.6.0", 8, Lookup::Cached)
    .unwrap();
  assert!(matches!(offer, Offer::Available { ready: true, .. }));
  let previous = previous.unwrap();
  assert_eq!(previous.id(), old.id());
  assert_eq!(
    cache.load(&feed, &previous).unwrap().unwrap().version,
    "0.7.0"
  );

  let (_, retry) = cache
    .resolve(&ledger, &feed, model, "0.6.0", 8, Lookup::Latest)
    .unwrap();
  let next = retry.unwrap();
  cache
    .stage(&feed, &next, signed(&data, "newPackage"), true)
    .unwrap();
  assert_eq!(cache.load(&feed, &next).unwrap().unwrap().version, "0.8.0");
  assert!(cache.load(&feed, &previous).unwrap().is_none());
}

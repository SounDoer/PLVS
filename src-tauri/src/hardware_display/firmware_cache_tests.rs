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
  assert!(cache.stage(&feed, &wrong, replacement, true).is_err());
  assert!(cache.load(&feed, &wrong).unwrap().is_none());
  assert!(cache.load(&feed, &auto).unwrap().is_some());
  cache.clear_automatic().unwrap();
  assert!(cache.load(&feed, &auto).unwrap().is_none());
  assert!(cache.load(&feed, &manual).unwrap().is_some());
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

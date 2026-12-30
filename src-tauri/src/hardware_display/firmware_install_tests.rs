//! Exercise the signed feed, cache, confirmation and transfer on an isolated USB link.
//! The harness supplies the signed bytes and drives the requests in place of the UI.

use super::*;
use crate::hardware_display::link::tests::FirmwareRig;
use crate::hardware_display::message::{field, uint};
use plvs_firmware_verifier::{hash, MODELS};
use reqwest::{redirect::Policy, Url};
use serde_json::Value as Json;
use tempfile::tempdir;

fn signed_release() -> (Json, Feed) {
  let data: Json = serde_json::from_str(include_str!(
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

// The real transfer waits for each ACK. Relay one request at a time to the stand-in
// display so a new request cannot race the previous tick on a fast worker.
fn install(
  rig: &mut FirmwareRig,
  connection: u64,
  before: &Hello,
  package: Package,
) -> (u64, Hello) {
  let chunk = before.firmware_chunk_bytes.unwrap() as usize;
  let build = package.build;
  let expected = package.digest;
  let version = package.version.clone();
  let size = package.image.len();
  assert!(size > chunk && !size.is_multiple_of(chunk));
  let mut received = Vec::new();
  std::thread::scope(|scope| {
    let (commands, requests) = mpsc::channel();
    let worker = scope.spawn(move || {
      let mut progress = Vec::new();
      transfer(|n| progress.push(n), &commands, connection, package, chunk).unwrap();
      assert_eq!(progress.last(), Some(&100));
      assert!(progress.windows(2).all(|w| w[0] < w[1]));
      request(&commands, connection, 3, vec![]).unwrap();
    });
    for operation in std::iter::once(1)
      .chain(std::iter::repeat_n(2, size.div_ceil(chunk)))
      .chain([3])
    {
      let frame = rig.operation(requests.recv_timeout(RESPONSE_TIMEOUT).unwrap());
      assert_eq!(frame.conn, Some(connection));
      assert_eq!(uint(field(&frame.body, 0)), Some(operation));
      match operation {
        1 => {
          assert_eq!(
            field(&frame.body, 1).and_then(Value::as_text),
            Some(before.model.as_str())
          );
          assert_eq!(uint(field(&frame.body, 2)), Some(size as u64));
          assert_eq!(
            field(&frame.body, 3),
            Some(&Value::Bytes(expected.to_vec()))
          );
        }
        2 => {
          assert_eq!(uint(field(&frame.body, 1)), Some(received.len() as u64));
          let bytes = field(&frame.body, 2).and_then(Value::as_bytes).unwrap();
          assert_eq!(bytes.len(), chunk.min(size - received.len()));
          received.extend_from_slice(bytes);
        }
        3 => {
          assert_eq!(received.len(), size);
          assert_eq!(hash(&received), expected);
        }
        _ => unreachable!(),
      }
      rig.acknowledge(frame.seq, received.len());
    }
    worker.join().unwrap();
  });
  let status = LinkStatus::default();
  status.current.lock().unwrap().event = Some(rig.restart(&version));
  verify_reboot(&status, 0, connection, before, &version, build).unwrap()
}

#[test]
fn wrong_write_offset_stops_transfer_and_cancel_allows_the_same_display_to_reconnect() {
  for reject_begin in [true, false] {
    reject_offset_and_reconnect(reject_begin);
  }
}

fn reject_offset_and_reconnect(reject_begin: bool) {
  let model = MODELS[0];
  let (mut rig, event) = FirmwareRig::connect(model);
  let (connection, hello) = identity(&event).unwrap();
  let chunk = hello.firmware_chunk_bytes.unwrap() as usize;
  let (data, feed) = signed_release();
  let bytes = data["packages"][model].as_str().unwrap().as_bytes();
  let package = Package::verify(
    bytes,
    &feed.key,
    feed.channel(),
    model,
    &semver::Version::new(0, 7, 0),
    &hash(bytes),
  )
  .unwrap();
  let root = tempdir().unwrap();
  let state = HardwareDisplayState::default();
  let reservation = Reservation::acquire(&state, root.path()).unwrap();
  let resumed = std::thread::scope(|scope| {
    let (commands, requests) = mpsc::channel();
    let worker = scope.spawn(move || {
      let _reservation = reservation;
      let error = transfer(
        |_| panic!("unconfirmed bytes counted as progress"),
        &commands,
        connection,
        package,
        chunk,
      )
      .unwrap_err();
      assert!(error.contains("unexpected firmware write offset"));
      request_abort(&commands, connection).unwrap();
    });
    let next = || requests.recv_timeout(RESPONSE_TIMEOUT).unwrap();
    let replies = if reject_begin {
      vec![(1, 1), (4, 0)]
    } else {
      vec![(1, 0), (2, chunk - 1), (4, 0)]
    };
    for (operation, offset) in replies {
      let frame = rig.operation(next());
      assert_eq!(frame.conn, Some(connection));
      assert_eq!(uint(field(&frame.body, 0)), Some(operation));
      assert!(state.ensure_idle().is_err());
      rig.acknowledge(frame.seq, offset);
    }
    worker.join().unwrap();
    rig.recover_after_abort(next(), &hello.firmware)
  });
  let (fresh, display) = identity(&resumed).unwrap();
  assert_ne!(fresh, connection);
  assert_eq!(display, hello);
  assert!(state.ensure_idle().is_ok());
  let _retry = Reservation::acquire(&state, root.path()).unwrap();
}

async fn round_trip(model: &'static str, automatic: bool) {
  let (data, feed) = signed_release();
  let root = tempdir().unwrap();
  let cache = Cache::acquire(root.path()).await.unwrap();
  let (_, event) = FirmwareRig::connect(model);
  let (connection, hello) = identity(&event).unwrap();
  let key = receipt(model, &hello.device_id, &hello.firmware);
  let ledger = cache
    .refresh(
      &feed,
      key.clone(),
      Some(data["catalog"].as_str().unwrap().as_bytes()),
    )
    .unwrap();
  assert!(ledger.fresh(&key));
  let (offer, candidate) = cache
    .resolve(
      &ledger,
      &feed,
      model,
      &hello.firmware,
      connection,
      Lookup::Latest,
    )
    .unwrap();
  let candidate = candidate.unwrap();
  let id = candidate.id();
  assert!(matches!(offer,Offer::Available{ready:false,id:ref digest,..} if digest==&id));
  // Manual staging starts with confirmation. Automatic staging has no permission to install.
  if !automatic {
    let (_, confirmed) = cache
      .resolve(
        &ledger,
        &feed,
        model,
        &hello.firmware,
        connection,
        Lookup::Confirmed(&id),
      )
      .unwrap();
    assert_eq!(confirmed.unwrap().id(), id);
  }
  let other = MODELS.into_iter().find(|&m| m != model).unwrap();
  let bytes = |m: &str| data["packages"][m].as_str().unwrap().as_bytes();
  assert!(cache
    .stage(&feed, &candidate, bytes(other), automatic)
    .is_err());
  assert!(cache.load(&feed, &candidate).unwrap().is_none());
  cache
    .stage(&feed, &candidate, bytes(model), automatic)
    .unwrap();
  if !automatic {
    cache.clear_automatic().unwrap();
  }
  let original = Authorization {
    candidate,
    serial: hello.device_id.clone(),
    installed: hello.firmware.clone(),
    coordinator: 1,
  };
  assert!(original.matches(&id, connection, hello, 1));
  drop(cache);

  // A process restart and a new serial connection require a fresh local authorization.
  let cache = Cache::acquire(root.path()).await.unwrap();
  let ledger = cache.ledger().unwrap();
  let (mut rig, event) = FirmwareRig::connect(model);
  let (current, hello) = identity(&event).unwrap();
  assert_ne!(current, connection);
  assert!(!original.matches(&id, current, hello, 1));
  let (offer, candidate) = cache
    .resolve(
      &ledger,
      &feed,
      model,
      &hello.firmware,
      current,
      Lookup::Cached,
    )
    .unwrap();
  assert!(matches!(offer,Offer::Available{ready:true,id:ref digest,..} if digest==&id));
  let auth = Authorization {
    candidate: candidate.unwrap(),
    serial: hello.device_id.clone(),
    installed: hello.firmware.clone(),
    coordinator: 2,
  };
  assert!(auth.matches(&id, current, hello, 2));
  let (_, approved) = cache
    .resolve(
      &ledger,
      &feed,
      model,
      &hello.firmware,
      current,
      Lookup::Confirmed(&id),
    )
    .unwrap();
  let approved = approved
    .filter(|c| c.id() == id && c.version == auth.candidate.version)
    .unwrap();
  let package = cache.load(&feed, &approved).unwrap().unwrap();
  assert_eq!(package.model, model);
  use std::fmt::Write;
  let mut digest = String::new();
  for byte in package.digest {
    write!(digest, "{byte:02x}").unwrap();
  }
  assert_eq!(digest, data["imageDigests"][model]);
  let (next, installed) = install(&mut rig, current, hello, package);
  assert_ne!(next, current);
  assert_eq!(installed.firmware, "0.7.0");
  cache.remove(model).unwrap();
  assert!(cache.load(&feed, &approved).unwrap().is_none());
  let (offer, candidate) = cache
    .resolve(
      &ledger,
      &feed,
      model,
      &installed.firmware,
      next,
      Lookup::Cached,
    )
    .unwrap();
  assert!(matches!(offer, Offer::UpToDate));
  assert!(candidate.is_none());
}

#[tokio::test]
async fn manual_downloads_install_offline_after_restart_on_both_models() {
  for model in MODELS {
    round_trip(model, false).await;
  }
}

#[tokio::test]
async fn automatic_downloads_require_fresh_confirmation_before_offline_transfer_on_both_models() {
  for model in MODELS {
    round_trip(model, true).await;
  }
}

#[tokio::test]
async fn signed_withdrawal_revokes_both_confirmations_before_any_usb_command() {
  let (data, feed) = signed_release();
  let root = tempdir().unwrap();
  let cache = Cache::acquire(root.path()).await.unwrap();
  let signed = |name: &str| data[name].as_str().unwrap().as_bytes();
  let ledger = cache
    .refresh(&feed, "fixture".into(), Some(signed("catalog")))
    .unwrap();
  let mut pending = vec![];
  for (i, model) in MODELS.into_iter().enumerate() {
    let (_, event) = FirmwareRig::connect(model);
    let (id, hello) = identity(&event).unwrap();
    let (_, candidate) = cache
      .resolve(&ledger, &feed, model, &hello.firmware, id, Lookup::Latest)
      .unwrap();
    let candidate = candidate.unwrap();
    cache
      .stage(
        &feed,
        &candidate,
        data["packages"][model].as_str().unwrap().as_bytes(),
        i == 0,
      )
      .unwrap();
    pending.push((candidate, hello.firmware.clone()));
  }
  // Keep the payload valid JSON so only the signature can detect its altered bytes.
  let mut envelope: Json = serde_json::from_slice(signed("withdrawal")).unwrap();
  envelope["payload"] = Json::String(format!("{} ", envelope["payload"].as_str().unwrap()));
  let tampered = serde_json::to_vec(&envelope).unwrap();
  assert!(cache
    .refresh(&feed, "fixture".into(), Some(&tampered))
    .is_err());
  for (candidate, _) in &pending {
    assert!(cache.load(&feed, candidate).unwrap().is_some());
  }
  let partial = cache
    .refresh(&feed, "fixture".into(), Some(signed("partial")))
    .unwrap();
  for (candidate, installed) in &pending {
    let (_, still_offered) = cache
      .resolve(
        &partial,
        &feed,
        &candidate.model,
        installed,
        candidate.connection_id,
        Lookup::Confirmed(&candidate.id()),
      )
      .unwrap();
    assert_eq!(still_offered.is_some(), candidate.model == MODELS[0]);
    assert_eq!(
      cache.load(&feed, candidate).unwrap().is_some(),
      candidate.model == MODELS[0]
    );
  }
  cache
    .refresh(&feed, "fixture".into(), Some(signed("withdrawal")))
    .unwrap();
  drop(cache);
  let cache = Cache::acquire(root.path()).await.unwrap();
  let ledger = cache.ledger().unwrap();
  for (candidate, installed) in pending {
    let id = candidate.id();
    for lookup in [Lookup::Cached, Lookup::Confirmed(&id)] {
      let (offer, authorized) = cache
        .resolve(
          &ledger,
          &feed,
          &candidate.model,
          &installed,
          candidate.connection_id,
          lookup,
        )
        .unwrap();
      assert!(matches!(offer, Offer::NoRelease));
      assert!(authorized.is_none());
    }
    assert!(cache.load(&feed, &candidate).unwrap().is_none());
  }
}

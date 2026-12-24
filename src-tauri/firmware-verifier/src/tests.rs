use super::*;
use serde_json::{json, Value};

fn fixture() -> Value {
  serde_json::from_str(include_str!("../tests/fixtures/release.json")).unwrap()
}

fn payload(signed: &Value) -> Value {
  let envelope: Value = serde_json::from_str(signed.as_str().unwrap()).unwrap();
  serde_json::from_str(envelope["payload"].as_str().unwrap()).unwrap()
}

#[test]
fn signed_catalog_and_packages_are_bound_to_the_same_firmware_key() {
  let data = fixture();
  let key = firmware_key(data["publicKey"].as_str().unwrap()).unwrap();
  let wrong = firmware_key(data["wrongKey"].as_str().unwrap()).unwrap();
  let catalog = data["catalog"].as_str().unwrap();
  let verified = Catalog::verify(catalog.as_bytes(), &key, Channel::Stable).unwrap();
  assert!(Catalog::verify(catalog.as_bytes(), &wrong, Channel::Stable).is_err());
  assert!(Catalog::verify(
    catalog
      .replace("Firmware changes.", "Firmware changes!")
      .as_bytes(),
    &key,
    Channel::Stable
  )
  .is_err());
  let unsigned = json!({"payload":payload(&data["catalog"]).to_string()}).to_string();
  assert!(Catalog::verify(unsigned.as_bytes(), &key, Channel::Stable).is_err());
  for model in MODELS {
    let release = verified.get(model).unwrap();
    let package = data["packages"][model].as_str().unwrap();
    let check = |bytes: &[u8], key: &PublicKey, model: &str| {
      Package::verify(
        bytes,
        key,
        Channel::Stable,
        model,
        &release.version,
        &hash(bytes),
      )
    };
    assert_eq!(hash(package.as_bytes()), release.digest);
    assert!(check(package.as_bytes(), &key, model).is_ok());
    assert!(check(package.as_bytes(), &wrong, model).is_err());
    let other = if model == GUITION_7 {
      GUITION_10
    } else {
      GUITION_7
    };
    assert!(check(package.as_bytes(), &key, other).is_err());
    assert!(check(package.replace("0.7.0", "0.7.1").as_bytes(), &key, model).is_err());
    let altered = format!("{package}\n");
    assert!(Package::verify(
      altered.as_bytes(),
      &key,
      Channel::Stable,
      model,
      &release.version,
      &release.digest
    )
    .is_err());
    let unsigned = json!({"payload":payload(&data["packages"][model]).to_string()}).to_string();
    assert!(check(unsigned.as_bytes(), &key, model).is_err());
  }
  let cross_signed = data["crossSigned"].as_str().unwrap().as_bytes();
  let release = verified.get(GUITION_10).unwrap();
  let check = |k: &PublicKey| {
    Package::verify(
      cross_signed,
      k,
      Channel::Stable,
      GUITION_10,
      &release.version,
      &hash(cross_signed),
    )
  };
  assert!(check(&wrong).is_ok());
  assert!(check(&key).is_err());
}

#[test]
fn a_signed_withdrawal_may_remove_one_or_both_boards() {
  let data = fixture();
  let key = firmware_key(data["publicKey"].as_str().unwrap()).unwrap();
  for name in ["partial", "withdrawal"] {
    let verified = Catalog::verify(
      data[name].as_str().unwrap().as_bytes(),
      &key,
      Channel::Stable,
    )
    .unwrap();
    assert_eq!(verified.get(GUITION_7).is_some(), name == "partial");
    assert!(verified.get(GUITION_10).is_none());
  }
}

#[test]
fn rejects_asset_names_outside_the_expected_release() {
  let mut catalog = payload(&fixture()["catalog"]);
  for bad_name in [
    "../v0.28.0/latest.json".into(),
    format!("PLVS-{GUITION_7}-0.7.0-initial.bin"),
    format!("PLVS-{GUITION_10}-0.7.0.plvsfw"),
    format!("PLVS-{GUITION_7}-0.7.1.plvsfw"),
    format!("{GUITION_7}-0.7.0.plvsfw"),
    format!("plvs-{GUITION_7}-0.7.0.plvsfw"),
    format!("PLVS-{GUITION_7}-0.7.0.bin"),
  ] {
    catalog["boards"][GUITION_7]["asset"] = json!(bad_name);
    assert!(Catalog::parse(&catalog.to_string(), Channel::Stable).is_err());
  }
}

#[test]
fn rejects_duplicate_model_keys_and_nonstable_versions() {
  let original = payload(&fixture()["catalog"]);
  let entry = &original["boards"][GUITION_7];
  let mut future = original.clone();
  let mut other = entry.clone();
  other["asset"] = json!(format!(
    "PLVS-other-board-{}.plvsfw",
    entry["version"].as_str().unwrap()
  ));
  future["boards"]["other-board"] = other;
  let preserved = Catalog::parse(&future.to_string(), Channel::Stable).unwrap();
  assert!(preserved.get("other-board").is_none());
  assert!(preserved.get(GUITION_7).is_some());
  let duplicate =
    format!(r#"{{"format":1,"boards":{{"{GUITION_7}":{entry},"{GUITION_7}":{entry}}}}}"#);
  assert!(Catalog::parse(&duplicate, Channel::Stable).is_err());
  for version in ["0.7.0-beta.1", "0.7.0+build", "v0.7.0", "0.7"] {
    let mut catalog = original.clone();
    catalog["boards"][GUITION_7]["version"] = json!(version);
    catalog["boards"][GUITION_7]["asset"] = json!(format!("PLVS-{GUITION_7}-{version}.plvsfw"));
    assert!(Catalog::parse(&catalog.to_string(), Channel::Stable).is_err());
  }
}

#[test]
fn cumulative_notes_are_limited_by_utf8_bytes_per_board_and_total_envelope_size() {
  let mut catalog = payload(&fixture()["catalog"]);
  for model in MODELS {
    catalog["boards"][model]["notes"] = json!("é".repeat(2000));
  }
  Catalog::parse(&catalog.to_string(), Channel::Stable).unwrap();
  for model in MODELS {
    let mut overflow = catalog.clone();
    overflow["boards"][model]["notes"] = json!("é".repeat(2000) + "x");
    assert!(Catalog::parse(&overflow.to_string(), Channel::Stable).is_err());
  }
  for limit in [MAX_CATALOG_BYTES, MAX_PACKAGE_BYTES] {
    let mut bytes = br#"{"payload":"ok"}"#.to_vec();
    bytes.resize(limit, b' ');
    assert!(envelope(&bytes, limit).is_ok());
    bytes.push(b' ');
    assert!(envelope(&bytes, limit).is_err());
  }
}

#[test]
fn image_must_be_the_expected_application_with_an_intact_appended_hash() {
  let mut payload = payload(&fixture()["packages"][GUITION_7]);
  let image = STANDARD.decode(payload["image"].as_str().unwrap()).unwrap();
  let mut accepts = |image: &[u8]| {
    payload["image"] = json!(STANDARD.encode(image));
    Package::parse(&payload.to_string(), Channel::Stable).is_ok()
  };
  let with_digest = |mut bytes: Vec<u8>| {
    let last = bytes.len() - 1;
    bytes[last] = bytes[32..last].iter().fold(0xef, |sum, byte| sum ^ byte);
    let digest = hash(&bytes);
    bytes.extend_from_slice(&digest);
    bytes
  };
  let contents = &image[..image.len() - 32];
  assert!(accepts(&image));
  for index in [0, 1, 12, 15, 17, 23, 32, 48, 80, 320] {
    let mut bad = contents.to_vec();
    bad[index] ^= 1;
    assert!(!accepts(&with_digest(bad)));
  }
  let mut size = contents.to_vec();
  size[3] = 0x30;
  assert!(!accepts(&with_digest(size)));
  let mut ambiguous = contents.to_vec();
  ambiguous[399..399 + GUITION_10.len()].copy_from_slice(GUITION_10.as_bytes());
  assert!(!accepts(&with_digest(ambiguous)));
  let mut altered = image.clone();
  altered[255] ^= 1;
  assert!(!accepts(&altered));
  assert!(!accepts(&[]));
  let mut merged = vec![0xff; 0x20000];
  merged.extend_from_slice(&image);
  assert!(!accepts(&merged));
  let mut max = contents.to_vec();
  max.resize(MAX_IMAGE_BYTES - 32, 0);
  max[28..32].copy_from_slice(&((MAX_IMAGE_BYTES - 80) as u32).to_le_bytes());
  assert!(accepts(&with_digest(max.clone())));
  max.push(0);
  assert!(!accepts(&with_digest(max)));
}

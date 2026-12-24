//! Two temporary Tauri signing identities produced the fixture. Only public keys,
//! signatures and synthetic data survive. No signing secrets or hardware are needed.

use std::fs;
use std::process::Command;

use plvs_firmware_verifier::{firmware_key, Catalog, Channel, Package, GUITION_7, MODELS};
use serde_json::Value;
use tempfile::tempdir;

fn initial(app: &[u8]) -> Vec<u8> {
  let mut bytes = vec![0xff; 0x20000];
  use base64::{engine::general_purpose::STANDARD, Engine};
  let data: Value = serde_json::from_str(include_str!("fixtures/release.json")).unwrap();
  let boot = STANDARD
    .decode(data["bootloader"].as_str().unwrap())
    .unwrap();
  bytes[0x2000..0x2000 + boot.len()].copy_from_slice(&boot);
  for (entry, (kind, subtype, offset, size)) in bytes[0x9000..0xa000]
    .as_chunks_mut::<32>()
    .0
    .iter_mut()
    .zip([
      (1, 0, 0x12000u32, 0x2000u32),
      (0, 16, 0x20000, 0x400000),
      (0, 17, 0x420000, 0x400000),
    ])
  {
    entry[..4].copy_from_slice(&[0xaa, 0x50, kind, subtype]);
    entry[4..8].copy_from_slice(&offset.to_le_bytes());
    entry[8..12].copy_from_slice(&size.to_le_bytes());
  }
  bytes.extend_from_slice(app);
  bytes
}

#[test]
fn verifies_the_six_assets_as_a_set_bound_to_the_approved_build() {
  let data: Value = serde_json::from_str(include_str!("fixtures/release.json")).unwrap();
  let tmp = tempdir().unwrap();
  let dir = tmp.path().join("assets");
  fs::create_dir(&dir).unwrap();
  let public_key = tmp.path().join("firmware.pub");
  let catalog = tmp.path().join("catalog.json");
  let key_text = data["publicKey"].as_str().unwrap();
  let signed = data["catalog"].as_str().unwrap();
  let key = firmware_key(key_text).unwrap();
  let releases = Catalog::verify(signed.as_bytes(), &key, Channel::Stable).unwrap();
  fs::write(&public_key, key_text).unwrap();
  fs::write(&catalog, signed).unwrap();
  for model in MODELS {
    let release = releases.get(model).unwrap();
    let bytes = data["packages"][model].as_str().unwrap().as_bytes();
    let package = Package::verify(
      bytes,
      &key,
      Channel::Stable,
      model,
      &release.version,
      &release.digest,
    )
    .unwrap();
    fs::write(dir.join(&release.asset), bytes).unwrap();
    fs::write(
      dir.join(format!("PLVS-{model}-0.7.0-initial.bin")),
      initial(&package.image),
    )
    .unwrap();
  }
  let sums = dir.join("SHA256SUMS.txt");
  let sig = dir.join("SHA256SUMS.txt.sig");
  fs::write(&sums, data["checksums"].as_str().unwrap()).unwrap();
  fs::write(&sig, data["signature"].as_str().unwrap()).unwrap();
  let run = |version: &str, incorrect_digest: bool| {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_plvs-firmware-verifier"));
    cmd
      .arg("--public-key")
      .arg(&public_key)
      .arg("--assets")
      .arg(&dir)
      .arg("--catalog")
      .arg(&catalog)
      .arg("--version")
      .arg(version);
    for model in MODELS {
      let digest = if incorrect_digest && model == GUITION_7 {
        "0".repeat(64)
      } else {
        data["imageDigests"][model].as_str().unwrap().to_owned()
      };
      cmd.arg("--image-sha256").arg(format!("{model}={digest}"));
    }
    let output = cmd.output().unwrap();
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["verified"].as_bool(), Some(output.status.success()));
    report
  };
  let verify = || run("0.7.0", false);
  let report = verify();
  assert_eq!(report["verified"], true, "{report}");
  for model in MODELS {
    assert_eq!(
      report["boards"][model]["imageSha256"],
      data["imageDigests"][model]
    );
  }
  assert_eq!(run("0.7.1", false)["verified"], false);
  assert_eq!(run("0.7.0", true)["verified"], false);
  for path in [
    &sig,
    &sums,
    &catalog,
    &public_key,
    &dir.join(format!("PLVS-{GUITION_7}-0.7.0.plvsfw")),
    &dir.join(format!("PLVS-{GUITION_7}-0.7.0-initial.bin")),
  ] {
    let original = fs::read(path).unwrap();
    let mut changed = original.clone();
    changed[0] ^= 1;
    fs::write(path, changed).unwrap();
    assert_eq!(
      verify()["verified"],
      false,
      "Unexpected acceptance for {}",
      path.display()
    );
    fs::write(path, original).unwrap();
  }
  let mut altered = fs::read(&sig).unwrap();
  altered[100] = if altered[100] == b'A' { b'B' } else { b'A' };
  fs::write(&sig, altered).unwrap();
  assert_eq!(verify()["verified"], false);
  fs::write(&sig, data["signature"].as_str().unwrap()).unwrap();
  for name in ["withdrawal", "partial"] {
    fs::write(&catalog, data[name].as_str().unwrap()).unwrap();
    assert_eq!(verify()["verified"], false);
  }
  fs::write(&catalog, signed).unwrap();
  fs::remove_file(&sig).unwrap();
  assert_eq!(verify()["verified"], false);
  fs::write(&sig, data["signature"].as_str().unwrap()).unwrap();
  fs::write(dir.join("unexpected"), "").unwrap();
  assert_eq!(verify()["verified"], false);
}

#[test]
fn authenticates_catalog_before_building_on_the_previous_rollout() {
  let data: Value = serde_json::from_str(include_str!("fixtures/release.json")).unwrap();
  let dir = tempdir().unwrap();
  fs::write(dir.path().join("key"), data["publicKey"].as_str().unwrap()).unwrap();
  for (field, valid) in [
    ("catalog", true),
    ("withdrawal", true),
    ("crossSigned", false),
  ] {
    fs::write(dir.path().join("catalog"), data[field].as_str().unwrap()).unwrap();
    let result = Command::new(env!("CARGO_BIN_EXE_plvs-firmware-verifier"))
      .current_dir(dir.path())
      .args([
        "--catalog-only",
        "--public-key",
        "key",
        "--catalog",
        "catalog",
      ])
      .output()
      .unwrap();
    assert_eq!(result.status.success(), valid);
    assert_eq!(
      serde_json::from_slice::<Value>(&result.stdout).unwrap()["verified"],
      valid
    );
  }
}

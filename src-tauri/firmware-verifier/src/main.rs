//! Verify a private build before the hardware runner is allowed to open a USB port.

use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use plvs_firmware_verifier::{
  firmware_key, hash, valid_bootloader, verify_detached, Catalog, Channel, Package,
  MAX_CATALOG_BYTES, MAX_IMAGE_BYTES, MAX_PACKAGE_BYTES, MODELS,
};
use semver::Version;
use serde_json::{json, Value};

const APP: usize = 0x20000;

struct Inputs {
  public_key: PathBuf,
  catalog: PathBuf,
  assets: PathBuf,
  version: Version,
  digests: BTreeMap<String, String>,
}

fn valid_digest(s: &str) -> bool {
  s.len() == 64
    && s
      .bytes()
      .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}

impl Inputs {
  fn read() -> Result<Self, String> {
    let mut args = env::args_os().skip(1);
    let mut values = BTreeMap::new();
    let mut digests = BTreeMap::new();
    while let Some(arg) = args.next() {
      let flag = arg.into_string().map_err(|_| "Invalid option.")?;
      let value = args
        .next()
        .ok_or_else(|| format!("Missing value for {flag}."))?;
      match flag.as_str() {
        "--public-key" | "--catalog" | "--assets" | "--version" => {
          if values.insert(flag.clone(), value).is_some() {
            return Err(format!("Duplicate option {flag}."));
          }
        }
        "--image-sha256" => {
          let (model, digest) = value
            .to_str()
            .and_then(|s| s.split_once('='))
            .ok_or("Expected MODEL=SHA256.")?;
          if !MODELS.contains(&model)
            || !valid_digest(digest)
            || digests
              .insert(model.to_owned(), digest.to_owned())
              .is_some()
          {
            return Err("Invalid or duplicate model image digest.".into());
          }
        }
        _ => return Err(format!("Unknown option {flag}.")),
      }
    }
    if digests.len() != MODELS.len() {
      return Err("Pass one --image-sha256 MODEL=SHA256 for each supported model.".into());
    }
    let version = values
      .get("--version")
      .and_then(|v| v.to_str())
      .and_then(|v| Version::parse(v).ok())
      .filter(|v| v.pre.is_empty() && v.build.is_empty())
      .ok_or("Expected --version with a stable SemVer.")?;
    Ok(Self {
      public_key: values
        .remove("--public-key")
        .ok_or("Missing --public-key.")?
        .into(),
      catalog: values
        .remove("--catalog")
        .ok_or("Missing --catalog.")?
        .into(),
      assets: values.remove("--assets").ok_or("Missing --assets.")?.into(),
      version,
      digests,
    })
  }
}

fn read(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
  let io_error = |e: std::io::Error| format!("{}: {e}", path.display());
  let meta = fs::symlink_metadata(path).map_err(io_error)?;
  if !meta.file_type().is_file() || meta.len() > limit as u64 {
    return Err(format!("Invalid input file {}.", path.display()));
  }
  let mut bytes = Vec::new();
  fs::File::open(path)
    .map_err(io_error)?
    .take(limit as u64 + 1)
    .read_to_end(&mut bytes)
    .map_err(io_error)?;
  if bytes.len() != meta.len() as usize {
    return Err(format!(
      "Input file changed while reading {}.",
      path.display()
    ));
  }
  Ok(bytes)
}

fn text(bytes: &[u8]) -> Result<&str, String> {
  std::str::from_utf8(bytes).map_err(|e| e.to_string())
}

fn checksum(data: &[u8]) -> String {
  use std::fmt::Write;
  hash(data)
    .iter()
    .fold(String::with_capacity(64), |mut result, byte| {
      write!(result, "{byte:02x}").unwrap();
      result
    })
}

fn checksums(bytes: &[u8]) -> Result<BTreeMap<&str, &str>, String> {
  let content = text(bytes)?
    .strip_suffix('\n')
    .ok_or("Expected LF-terminated checksums.")?;
  let mut sums = BTreeMap::new();
  for line in content.split('\n') {
    let (digest, name) = line.split_once("  ").ok_or("Malformed checksum entry.")?;
    if !valid_digest(digest) || sums.insert(name, digest).is_some() {
      return Err("Invalid or duplicate checksum.".into());
    }
  }
  if sums.len() != MODELS.len() * 2 {
    return Err("Expected four binary checksums.".into());
  }
  Ok(sums)
}

fn verify_initial(initial: &[u8], package: &Package) -> Result<(), String> {
  if initial.len() != APP + package.image.len()
    || !initial[..0x2000].iter().all(|&b| b == 0xff)
    || !valid_bootloader(&initial[0x2000..0x9000])
    || !initial[0x12000..0x14000].iter().all(|&b| b == 0xff)
  {
    return Err("Invalid initial image layout, bootloader or OTA metadata.".into());
  }
  let mut partitions = Vec::new();
  for entry in initial[0x9000..0xa000].as_chunks::<32>().0 {
    if entry[..2] != [0xaa, 0x50] {
      break;
    }
    let kind = (entry[2], entry[3]);
    let offset = u32::from_le_bytes(entry[4..8].try_into().unwrap());
    let size = u32::from_le_bytes(entry[8..12].try_into().unwrap());
    if kind.0 == 0 || kind == (1, 0) {
      partitions.push((kind, offset, size));
    }
  }
  if partitions
    != [
      ((1, 0), 0x12000, 0x2000),
      ((0, 16), APP as u32, 0x400000),
      ((0, 17), 0x420000, 0x400000),
    ]
  {
    return Err("Unexpected application partitions or OTA offsets.".into());
  }
  if initial[APP..] != package.image || hash(&initial[APP..]) != package.digest {
    return Err("The initial image and signed package contain different applications.".into());
  }
  Ok(())
}

fn verify(input: Inputs) -> Result<Value, String> {
  let encoded = read(&input.public_key, 4096)?;
  let key = firmware_key(text(&encoded)?)?;
  let signed = read(&input.catalog, MAX_CATALOG_BYTES)?;
  let catalog = Catalog::verify(&signed, &key, Channel::Stable)?;
  let mut names = BTreeSet::from(["SHA256SUMS.txt".to_owned(), "SHA256SUMS.txt.sig".to_owned()]);
  for model in MODELS {
    let prefix = format!("PLVS-{model}-{}", input.version);
    names.insert(format!("{prefix}.plvsfw"));
    names.insert(format!("{prefix}-initial.bin"));
  }
  for entry in fs::read_dir(&input.assets).map_err(|e| e.to_string())? {
    let name = entry.map_err(|e| e.to_string())?.file_name();
    if !names.remove(name.to_str().ok_or("Invalid asset filename.")?) {
      return Err("Unexpected file in the assets directory.".into());
    }
  }
  if !names.is_empty() {
    return Err(format!("Missing firmware assets {names:?}."));
  }
  let sums = read(&input.assets.join("SHA256SUMS.txt"), 4096)?;
  let sig = read(&input.assets.join("SHA256SUMS.txt.sig"), 4096)?;
  verify_detached(&sums, text(&sig)?, &key)?;
  let hashes = checksums(&sums)?;
  let mut boards = BTreeMap::new();
  let mut notes = None;
  for model in MODELS {
    let release = catalog
      .get(model)
      .ok_or_else(|| format!("Missing release for {model}."))?;
    if release.version != input.version
      || notes
        .replace(&release.notes)
        .is_some_and(|old| old != &release.notes)
      || release.notes.trim().is_empty()
    {
      return Err(
        "Expected the approved version and identical release notes for both boards.".into(),
      );
    }
    let initial_name = format!("PLVS-{model}-{}-initial.bin", input.version);
    let bytes = read(&input.assets.join(&release.asset), MAX_PACKAGE_BYTES)?;
    let initial = read(&input.assets.join(&initial_name), APP + MAX_IMAGE_BYTES)?;
    let package_hash = checksum(&bytes);
    let initial_hash = checksum(&initial);
    if hashes.get(release.asset.as_str()).copied() != Some(package_hash.as_str())
      || hashes.get(initial_name.as_str()).copied() != Some(initial_hash.as_str())
    {
      return Err(format!("Missing or mismatched checksum for {model}."));
    }
    let package = Package::verify(
      &bytes,
      &key,
      Channel::Stable,
      model,
      &release.version,
      &release.digest,
    )?;
    let image_hash = checksum(&package.image);
    if input.digests[model] != image_hash {
      return Err(format!(
        "The application for {model} differs from the build record."
      ));
    }
    verify_initial(&initial, &package)?;
    boards.insert(
      model,
      json!({
        "imageSha256":image_hash, "packageSha256":package_hash, "initialSha256":initial_hash,
        "imageBytes":package.image.len(), "packageBytes":bytes.len(), "initialBytes":initial.len(),
        "minimumPlvs":release.minimum_plvs,
      }),
    );
  }
  Ok(
    json!({"verified":true,"version":input.version,"boards":boards,"catalogSha256":checksum(&signed),"checksumsSha256":checksum(&sums),"signatureSha256":checksum(&sig),"publicKeyFileSha256":checksum(&encoded)}),
  )
}

fn run() -> Result<Value, String> {
  let args: Vec<_> = env::args_os().skip(1).collect();
  if args.first().is_some_and(|arg| arg == "--catalog-only") {
    if args.len() != 5 || args[1] != "--public-key" || args[3] != "--catalog" {
      return Err("Expected --catalog-only --public-key FILE --catalog FILE.".into());
    }
    let key_bytes = read(Path::new(&args[2]), 4096)?;
    let key = firmware_key(text(&key_bytes)?)?;
    let bytes = read(Path::new(&args[4]), MAX_CATALOG_BYTES)?;
    Catalog::verify(&bytes, &key, Channel::Stable)?;
    return Ok(json!({"verified":true,"catalogSha256":checksum(&bytes)}));
  }
  Inputs::read().and_then(verify)
}

fn main() -> ExitCode {
  match run() {
    Ok(report) => {
      println!("{report}");
      ExitCode::SUCCESS
    }
    Err(error) => {
      println!("{}", json!({"verified":false,"error":error}));
      ExitCode::FAILURE
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn checksum_list_has_exactly_four_distinct_binaries() {
    let data: Value = serde_json::from_str(include_str!("../tests/fixtures/release.json")).unwrap();
    let sums = data["checksums"].as_str().unwrap();
    let mut lines: Vec<_> = sums.split_inclusive('\n').collect();
    assert!(checksums(sums.as_bytes()).is_ok());
    assert!(checksums(lines[..3].concat().as_bytes()).is_err());
    assert!(checksums(format!("{sums}{}  extra\n", "0".repeat(64)).as_bytes()).is_err());
    lines[0] = lines[1];
    assert!(checksums(lines.concat().as_bytes()).is_err());
    assert!(checksums(sums.replace("  ", " ").as_bytes()).is_err());
  }

  #[test]
  fn checks_the_initial_application_offset_and_exact_bytes_even_after_signing() {
    let mut initial = vec![0xff; APP + 256];
    use base64::{engine::general_purpose::STANDARD, Engine};
    let data: Value = serde_json::from_str(include_str!("../tests/fixtures/release.json")).unwrap();
    let boot = STANDARD
      .decode(data["bootloader"].as_str().unwrap())
      .unwrap();
    initial[0x2000..0x2000 + boot.len()].copy_from_slice(&boot);
    for (index, (kind, subtype, offset, size)) in [
      (1, 0, 0x12000u32, 0x2000u32),
      (0, 16, 0x20000, 0x400000),
      (0, 17, 0x420000, 0x400000),
    ]
    .into_iter()
    .enumerate()
    {
      let i = 0x9000 + index * 32;
      initial[i..i + 4].copy_from_slice(&[0xaa, 0x50, kind, subtype]);
      initial[i + 4..i + 8].copy_from_slice(&offset.to_le_bytes());
      initial[i + 8..i + 12].copy_from_slice(&size.to_le_bytes());
    }
    let image = initial[APP..].to_vec();
    let mut package = Package {
      build: None,
      model: MODELS[0].into(),
      version: "0.7.0".into(),
      digest: hash(&image),
      image,
    };
    verify_initial(&initial, &package).unwrap();
    for index in [
      0x2000,
      0x2001,
      0x200c,
      0x201c,
      0x2020,
      0x203f,
      0x2040,
      0x2060,
      0x9024,
      0x12000,
      APP,
      APP + 255,
    ] {
      initial[index] ^= 1;
      assert!(verify_initial(&initial, &package).is_err());
      initial[index] ^= 1;
    }
    let mut truncated = initial.clone();
    truncated[0x2018..0x9000].fill(0xff);
    assert!(verify_initial(&truncated, &package).is_err());
    package.digest[0] ^= 1;
    assert!(verify_initial(&initial, &package).is_err());
    assert!(verify_initial(&initial[..APP], &package).is_err());
  }
}

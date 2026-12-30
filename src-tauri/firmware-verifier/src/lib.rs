//! PLVS Firmware format 1. Shared by the desktop updater and the offline release verifier.
//! Only authenticated catalog entries and packages are returned to callers.

use std::collections::BTreeMap;
use std::fmt;

use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{de, Deserialize, Deserializer};
use sha2::{Digest, Sha256};

pub const GUITION_7: &str = "guition-jc1060p470c-i-w-y-lcd2";
pub const GUITION_10: &str = "guition-jc8012p4a1c-i-w-y-lcd2";
pub const MODELS: [&str; 2] = [GUITION_7, GUITION_10];
pub const MAX_IMAGE_BYTES: usize = 3 * 1024 * 1024;
pub const MAX_PACKAGE_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_CATALOG_BYTES: usize = 64 * 1024;
const MAX_NOTES_BYTES: usize = 4000;

pub fn hash(data: &[u8]) -> [u8; 32] {
  Sha256::digest(data).into()
}

fn decode_text(encoded: &str) -> Result<String, String> {
  let bytes = STANDARD.decode(encoded.trim()).map_err(|e| e.to_string())?;
  String::from_utf8(bytes).map_err(|e| e.to_string())
}

// Compare actual key material. Neither the public comment nor the key ID identifies a key.
fn key_material(encoded: &str) -> Result<[u8; 32], String> {
  let text = decode_text(encoded)?;
  let mut lines = text.lines();
  let comment = lines.next().ok_or("Missing public key comment.")?;
  let line = lines.next().ok_or("Missing public key.")?;
  if !comment.starts_with("untrusted comment: ") || lines.next().is_some() {
    return Err("Invalid Tauri public key.".into());
  }
  let data = STANDARD.decode(line).map_err(|e| e.to_string())?;
  let raw: [u8; 42] = data.try_into().map_err(|_| "Invalid public key length.")?;
  if &raw[..2] != b"Ed" {
    return Err("Unsupported public key algorithm.".into());
  }
  Ok(raw[10..].try_into().unwrap())
}

pub fn firmware_key(encoded: &str) -> Result<PublicKey, String> {
  let desktop: serde_json::Value =
    serde_json::from_str(include_str!("../../tauri.conf.json")).map_err(|e| e.to_string())?;
  let updater = desktop["plugins"]["updater"]["pubkey"]
    .as_str()
    .ok_or("Missing desktop updater public key.")?;
  if key_material(encoded)? == key_material(updater)? {
    return Err("PLVS Firmware requires a dedicated public key.".into());
  }
  PublicKey::decode(&decode_text(encoded)?).map_err(|e| e.to_string())
}

pub fn verify_detached(bytes: &[u8], encoded: &str, key: &PublicKey) -> Result<(), String> {
  verify(bytes, &decode_text(encoded)?, key)
}

fn verify(bytes: &[u8], signature: &str, key: &PublicKey) -> Result<(), String> {
  if !signature.starts_with("untrusted comment: ") || signature.lines().count() != 4 {
    return Err("Invalid firmware signature format.".into());
  }
  key
    .verify(
      bytes,
      &Signature::decode(signature).map_err(|e| e.to_string())?,
      false,
    )
    .map_err(|e| format!("The firmware signature could not be verified: {e}"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
  payload: String,
  signature: Option<String>,
}

fn envelope(bytes: &[u8], max: usize) -> Result<Envelope, String> {
  if bytes.len() > max {
    return Err("The firmware file exceeded its size limit.".into());
  }
  serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

impl Envelope {
  fn verify(self, key: &PublicKey) -> Result<String, String> {
    let signature = self.signature.ok_or("The firmware file is unsigned.")?;
    verify(self.payload.as_bytes(), &signature, key)?;
    Ok(self.payload)
  }
}

#[derive(Clone, Copy)]
pub enum Channel {
  Stable,
  #[cfg(feature = "development")]
  Development,
}

impl Channel {
  fn valid(self, version: &Version) -> bool {
    if !version.build.is_empty() {
      return false;
    }
    match self {
      Self::Stable => version.pre.is_empty(),
      #[cfg(feature = "development")]
      Self::Development => true,
    }
  }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Release {
  pub version: Version,
  pub minimum_plvs: Version,
  pub asset: String,
  #[serde(rename = "sha256", deserialize_with = "read_digest")]
  pub digest: [u8; 32],
  pub notes: String,
}

fn read_digest<'de, D: Deserializer<'de>>(de: D) -> Result<[u8; 32], D::Error> {
  STANDARD
    .decode(String::deserialize(de)?)
    .map_err(de::Error::custom)?
    .try_into()
    .map_err(|_| de::Error::custom("Invalid firmware package checksum."))
}

// serde's standard map deserializer silently keeps the last value of a duplicate key.
fn read_boards<'de, D: Deserializer<'de>>(de: D) -> Result<BTreeMap<String, Release>, D::Error> {
  struct Boards;
  impl<'de> de::Visitor<'de> for Boards {
    type Value = BTreeMap<String, Release>;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
      f.write_str("a board map with unique model IDs")
    }
    fn visit_map<A: de::MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
      let mut boards = BTreeMap::new();
      while let Some((model, release)) = map.next_entry::<String, Release>()? {
        // A rollout must preserve unrelated signed entries. Only the two allowlisted
        // models below are eligible for a package or a USB connection.
        if model.is_empty()
          || model.len() > 96
          || !model
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
          || boards.insert(model, release).is_some()
        {
          return Err(de::Error::custom(
            "Invalid or duplicate model in firmware catalog.",
          ));
        }
      }
      Ok(boards)
    }
  }
  de.deserialize_map(Boards)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CatalogPayload {
  format: u32,
  #[serde(deserialize_with = "read_boards")]
  boards: BTreeMap<String, Release>,
}

pub struct Catalog(BTreeMap<String, Release>);

impl Catalog {
  pub fn verify(bytes: &[u8], key: &PublicKey, channel: Channel) -> Result<Self, String> {
    let payload = envelope(bytes, MAX_CATALOG_BYTES)?.verify(key)?;
    Self::parse(&payload, channel)
  }

  fn parse(payload: &str, channel: Channel) -> Result<Self, String> {
    let catalog: CatalogPayload = serde_json::from_str(payload).map_err(|e| e.to_string())?;
    if catalog.format != 1 {
      return Err("This firmware release catalog format is unsupported.".into());
    }
    for (model, release) in &catalog.boards {
      if !channel.valid(&release.version)
        || !Channel::Stable.valid(&release.minimum_plvs)
        || release.asset != format!("PLVS-{model}-{}.plvsfw", release.version)
        || release.notes.len() > MAX_NOTES_BYTES
      {
        return Err("The firmware release entry is invalid.".into());
      }
    }
    // Signed withdrawals may remove one or both boards and restore a previous offer.
    Ok(Self(catalog.boards))
  }

  pub fn get(&self, model: &str) -> Option<&Release> {
    MODELS.contains(&model).then(|| self.0.get(model)).flatten()
  }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Payload {
  format: u32,
  model: String,
  version: String,
  image: String,
}

/// Optional on firmware predating the build marker. Never infer it from SemVer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum FirmwareBuild {
  #[serde(rename = "stable/normal")]
  Stable,
  #[serde(rename = "dev/normal")]
  Dev,
  #[serde(rename = "dev/performance")]
  Performance,
}

impl FirmwareBuild {
  pub fn from_hello(value: &str) -> Option<Self> {
    match value {
      "stable/normal" => Some(Self::Stable),
      "dev/normal" => Some(Self::Dev),
      "dev/performance" => Some(Self::Performance),
      _ => None,
    }
  }

  fn from_image(image: &[u8], channel: Channel) -> Result<Option<Self>, String> {
    let stable = contains(image, "stable/normal\0");
    let dev = contains(image, "dev/normal\0");
    if contains(image, "dev/performance\0")
      || contains(image, "PERF n=")
      || (dev && (stable || matches!(channel, Channel::Stable)))
    {
      return Err("The firmware build is not eligible for this update.".into());
    }
    Ok(if stable {
      Some(Self::Stable)
    } else if dev {
      Some(Self::Dev)
    } else {
      None
    })
  }
}

pub struct Package {
  pub model: String,
  pub version: String,
  pub image: Vec<u8>,
  pub build: Option<FirmwareBuild>,
  pub digest: [u8; 32],
}

impl Package {
  pub fn verify(
    bytes: &[u8],
    key: &PublicKey,
    channel: Channel,
    model: &str,
    version: &Version,
    digest: &[u8; 32],
  ) -> Result<Self, String> {
    let file = envelope(bytes, MAX_PACKAGE_BYTES)?;
    if &hash(bytes) != digest {
      return Err("The firmware download did not match its published checksum.".into());
    }
    let package = Self::parse(&file.verify(key)?, channel)?;
    if package.model != model || package.version != version.to_string() {
      return Err("The downloaded firmware does not match the selected update.".into());
    }
    Ok(package)
  }

  #[cfg(feature = "development")]
  pub fn bench(bytes: &[u8], key: Option<&PublicKey>) -> Result<Self, String> {
    let file = envelope(bytes, MAX_PACKAGE_BYTES)?;
    if file.signature.is_some() {
      return Self::parse(
        &file.verify(key.ok_or("Missing firmware verification key.")?)?,
        Channel::Development,
      );
    }
    let package = Self::parse(&file.payload, Channel::Development)?;
    if !Version::parse(&package.version)
      .unwrap()
      .pre
      .as_str()
      .starts_with("dev.")
    {
      return Err("Unsigned packages require a development firmware version.".into());
    }
    Ok(package)
  }

  fn parse(payload: &str, channel: Channel) -> Result<Self, String> {
    let payload: Payload = serde_json::from_str(payload).map_err(|e| e.to_string())?;
    if payload.format != 1 || !MODELS.contains(&payload.model.as_str()) {
      return Err("The firmware package format or board model is unsupported.".into());
    }
    let version = Version::parse(&payload.version).map_err(|_| "Invalid firmware version.")?;
    if !channel.valid(&version) {
      return Err("Unsupported firmware version for this channel.".into());
    }
    let image = STANDARD.decode(payload.image).map_err(|e| e.to_string())?;
    if image.len() > MAX_IMAGE_BYTES
      || !valid_application(&image, &payload.version)
      || MODELS
        .iter()
        .any(|model| contains(&image, &format!("{model}\0")) != (*model == payload.model))
      || !contains(&image[112..], &format!("{}\0", payload.version))
    {
      return Err("The package does not contain a matching ESP32-P4 application.".into());
    }
    Ok(Self {
      model: payload.model,
      version: payload.version,
      build: FirmwareBuild::from_image(&image, channel)?,
      digest: hash(&image),
      image,
    })
  }
}

fn contains(bytes: &[u8], text: &str) -> bool {
  bytes.windows(text.len()).any(|w| w == text.as_bytes())
}

// Bootloaders can end before the partition table. Their trailing erased bytes must
// not conceal a second image or any other content.
pub fn valid_bootloader(region: &[u8]) -> bool {
  valid_image(region, true)
}

fn valid_image(image: &[u8], boot: bool) -> bool {
  if image.len() < 24
    || image[0] != 0xe9
    || image[3] >> 4 != 4
    || image[12..14] != 18u16.to_le_bytes()
    || image[15..17] != 300u16.to_le_bytes()
    || image[17..19] != 399u16.to_le_bytes()
    || image[23] != 1
    || !(1..=16).contains(&image[1])
  {
    return false;
  }
  let entry = u32::from_le_bytes(image[4..8].try_into().unwrap());
  let mut executable = false;
  let mut checksum = 0xef;
  let mut offset = 24;
  for _ in 0..image[1] {
    let Some(header) = image.get(offset..offset + 8) else {
      return false;
    };
    let address = u32::from_le_bytes(header[..4].try_into().unwrap());
    let size = u32::from_le_bytes(header[4..8].try_into().unwrap());
    executable |= entry >= address && entry - address < size;
    offset += 8;
    if size as usize > image.len() - offset {
      return false;
    }
    let end = offset + size as usize;
    for byte in &image[offset..end] {
      checksum ^= *byte;
    }
    offset = end;
  }
  let digest = (offset / 16 + 1) * 16;
  let Some(padding) = image.get(digest + 32..) else {
    return false;
  };
  image[digest - 1] == checksum
    && hash(&image[..digest]) == image[digest..digest + 32]
    && if boot {
      executable && padding.iter().all(|&b| b == 0xff)
    } else {
      padding.is_empty()
    }
}

fn valid_application(image: &[u8], version: &str) -> bool {
  if image.len() < 32 + 256 + 32 || !valid_image(image, false) {
    return false;
  }
  let field_matches = |field: &[u8], value: &str| {
    field
      .split_at_checked(value.len())
      .is_some_and(|(prefix, tail)| prefix == value.as_bytes() && tail.first() == Some(&0))
  };
  image[32..36] == 0xabcd5432u32.to_le_bytes()
    && field_matches(&image[48..80], version)
    && field_matches(&image[80..112], "plvs_display_p4")
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod build_tests {
  use super::*;

  #[test]
  fn stable_updates_accept_legacy_images_but_never_dev_builds() {
    let read = |image: &[u8]| FirmwareBuild::from_image(image, Channel::Stable);
    assert_eq!(read(b"legacy").unwrap(), None);
    assert_eq!(
      read(b"stable/normal\0").unwrap(),
      Some(FirmwareBuild::Stable)
    );
    for image in [
      b"dev/normal\0".as_slice(),
      b"dev/performance\0",
      b"PERF n=",
      b"stable/normal\0dev/normal\0",
    ] {
      assert!(read(image).is_err());
    }
  }
}

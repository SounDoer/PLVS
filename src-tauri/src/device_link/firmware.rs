//! Local firmware packages and their transfer over the existing Hardware Display link.

use std::fs::File;
use std::io::Read;
use std::sync::{mpsc, Arc};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use ciborium::Value;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use super::link::{Command, LinkEvent};
use super::message::int_map;
use super::{DeviceLinkState, LinkStatus};

const MAX_IMAGE_BYTES: usize = 3 * 1024 * 1024;
const MAX_PACKAGE_BYTES: usize = 5 * 1024 * 1024;
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(3);
const RESTART_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FilePackage {
  payload: String,
  signature: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Payload {
  format: u32,
  model: String,
  version: String,
  image: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
  model: String,
  version: String,
  fingerprint: String,
  signed: bool,
}

struct Package {
  info: PackageInfo,
  image: Vec<u8>,
  digest: Vec<u8>,
}

fn release_key() -> Result<PublicKey, String> {
  let config: serde_json::Value =
    serde_json::from_str(include_str!("../../tauri.conf.json")).map_err(|e| e.to_string())?;
  let encoded = config["plugins"]["updater"]["pubkey"]
    .as_str()
    .ok_or("The firmware signing key is unavailable.")?;
  let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
  let text = std::str::from_utf8(&bytes).map_err(|e| e.to_string())?;
  PublicKey::decode(text).map_err(|e| e.to_string())
}

fn load(path: &str) -> Result<Package, String> {
  let file = File::open(path).map_err(|e| e.to_string())?;
  if !file.metadata().map_err(|e| e.to_string())?.is_file() {
    return Err("Select a firmware package file.".into());
  }
  let mut bytes = Vec::new();
  file
    .take(MAX_PACKAGE_BYTES as u64 + 1)
    .read_to_end(&mut bytes)
    .map_err(|e| e.to_string())?;
  if bytes.len() > MAX_PACKAGE_BYTES {
    return Err("The firmware package is too large.".into());
  }
  let file: FilePackage = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
  if let Some(signature) = &file.signature {
    release_key()?
      .verify(
        file.payload.as_bytes(),
        &Signature::decode(signature).map_err(|e| e.to_string())?,
        false,
      )
      .map_err(|e| format!("The firmware signature could not be verified: {e}"))?;
  } else if !cfg!(feature = "dev-identity") {
    return Err("The firmware package is unsigned.".into());
  }
  let payload: Payload = serde_json::from_str(&file.payload).map_err(|e| e.to_string())?;
  if payload.format != 1 || payload.model.is_empty() || payload.model.len() > 128 {
    return Err("The firmware package format or board model is unsupported.".into());
  }
  let version =
    semver::Version::parse(&payload.version).map_err(|_| "Invalid firmware version.")?;
  if file.signature.is_none() && !version.pre.as_str().starts_with("dev.") {
    return Err("Unsigned packages require a development firmware version.".into());
  }
  let image = STANDARD.decode(payload.image).map_err(|e| e.to_string())?;
  if image.first() != Some(&0xe9) || image.len() > MAX_IMAGE_BYTES {
    return Err("The package does not contain a supported application image.".into());
  }
  Ok(Package {
    info: PackageInfo {
      model: payload.model,
      version: payload.version,
      fingerprint: STANDARD.encode(Sha256::digest(&bytes)),
      signed: file.signature.is_some(),
    },
    digest: Sha256::digest(&image).to_vec(),
    image,
  })
}

#[tauri::command]
pub async fn device_firmware_inspect(path: String) -> Result<PackageInfo, String> {
  tauri::async_runtime::spawn_blocking(move || load(&path).map(|package| package.info))
    .await
    .map_err(|error| error.to_string())?
}

fn request(
  commands: &mpsc::Sender<Command>,
  connection_id: u64,
  operation: u64,
  fields: Vec<(u64, Value)>,
) -> Result<u64, String> {
  let (result, reply) = mpsc::channel();
  let mut body = vec![(0, operation.into())];
  body.extend(fields);
  commands
    .send(Command::Firmware {
      connection_id,
      operation,
      body: int_map(body),
      result,
    })
    .map_err(|_| "The Hardware Display is disconnected.")?;
  reply
    .recv_timeout(RESPONSE_TIMEOUT)
    .map_err(|_| "The display did not acknowledge the firmware request.")?
}

fn transfer(
  mut on_progress: impl FnMut(u64),
  commands: &mpsc::Sender<Command>,
  connection_id: u64,
  package: Package,
  chunk_bytes: usize,
) -> Result<(), String> {
  let size = package.image.len();
  request(
    commands,
    connection_id,
    1,
    vec![
      (1, package.info.model.into()),
      (2, (size as u64).into()),
      (3, Value::Bytes(package.digest)),
    ],
  )?;
  let mut progress = 0;
  for (index, chunk) in package.image.chunks(chunk_bytes).enumerate() {
    let offset = index * chunk_bytes;
    let written = request(
      commands,
      connection_id,
      2,
      vec![
        (1, (offset as u64).into()),
        (2, Value::Bytes(chunk.to_vec())),
      ],
    )?;
    if written != (offset + chunk.len()) as u64 {
      return Err("The display reported an unexpected firmware write offset.".into());
    }
    let next = 100 * written / size as u64;
    if next != progress {
      progress = next;
      on_progress(progress);
    }
  }
  Ok(())
}

fn verify_reboot(
  status: &LinkStatus,
  run: u64,
  connection: u64,
  serial: &str,
  model: &str,
  version: &str,
) -> Result<(), String> {
  let current = status.current.lock().map_err(|error| error.to_string())?;
  let (current, _) = status
    .changed
    .wait_timeout_while(current, RESTART_TIMEOUT, |current| {
      current.run == run
        && !matches!(&current.event,
        Some(LinkEvent::Connected { connection_id, .. }) if *connection_id != connection)
    })
    .map_err(|error| error.to_string())?;
  if current.run == run {
    if let Some(LinkEvent::Connected {
      connection_id,
      hello,
      ..
    }) = &current.event
    {
      if *connection_id != connection && hello.device_id == serial && hello.model == model {
        if hello.firmware == version {
          return Ok(());
        }
        return Err(format!(
          "The display restarted with firmware {}, expected {version}.",
          hello.firmware
        ));
      }
    }
  }
  Err("The updated display did not reconnect with the expected version.".into())
}

#[tauri::command]
pub async fn device_firmware_install(
  app: AppHandle,
  state: State<'_, DeviceLinkState>,
  path: String,
  fingerprint: String,
  display_id: String,
  connection_id: u64,
) -> Result<(), String> {
  let commands = state
    .running
    .lock()
    .map_err(|error| error.to_string())?
    .as_ref()
    .ok_or("This Workbench does not drive the Hardware Display.")?
    .commands
    .clone();
  let status = Arc::clone(&state.status);
  let reservation = Arc::clone(&state.firmware_update);
  tauri::async_runtime::spawn_blocking(move || {
    let _guard = reservation
      .try_lock()
      .map_err(|_| "A firmware update is already running.")?;
    let package = load(&path)?;
    if package.info.fingerprint != fingerprint {
      return Err("The package changed. Select it again.".into());
    }
    let (run, chunk_bytes) = {
      let current = status.current.lock().map_err(|error| error.to_string())?;
      let Some(LinkEvent::Connected {
        connection_id: observed,
        hello,
        ..
      }) = &current.event
      else {
        return Err("The Hardware Display is disconnected.".into());
      };
      if *observed != connection_id
        || hello.device_id != display_id
        || hello.model != package.info.model
      {
        return Err("The connected display does not match this firmware package.".into());
      }
      if hello.firmware == package.info.version {
        return Err("The display is already running this version.".into());
      }
      let chunk_bytes = hello
        .firmware_chunk_bytes
        .ok_or("This display does not support USB self-update.")?;
      (current.run, chunk_bytes as usize)
    };
    let model = package.info.model.clone();
    let version = package.info.version.clone();
    if let Err(error) = transfer(
      |progress| {
        let _ = app.emit("device-firmware-progress", (connection_id, progress));
      },
      &commands,
      connection_id,
      package,
      chunk_bytes,
    ) {
      let _ = request(&commands, connection_id, 4, vec![]);
      let _ = commands.send(Command::ResumeAfterFirmware { connection_id });
      return Err(error);
    }
    let finish = request(&commands, connection_id, 3, vec![]);
    // The device may reset after committing the image but before the final acknowledgement
    // reaches the host. A fresh, matching Hello is the definitive result.
    match verify_reboot(&status, run, connection_id, &display_id, &model, &version) {
      Ok(()) => Ok(()),
      Err(error) => {
        if finish.is_err() {
          let _ = request(&commands, connection_id, 4, vec![]);
        }
        let _ = commands.send(Command::ResumeAfterFirmware { connection_id });
        Err(error)
      }
    }
  })
  .await
  .map_err(|error| error.to_string())?
}

#[cfg(all(test, feature = "dev-identity"))]
mod tests {
  use super::*;

  #[test]
  fn configured_release_key_decodes() {
    release_key().expect("valid PLVS signing key");
  }

  #[test]
  #[ignore = "writes a locally prepared package to the explicitly named development board"]
  fn usb_firmware_package_updates_physical_display() {
    let serial = std::env::var("PLVS_TEST_FIRMWARE_SERIAL").unwrap();
    let package = load(&std::env::var("PLVS_TEST_FIRMWARE_PACKAGE").unwrap()).unwrap();
    let version = package.info.version.clone();
    let model = package.info.model.clone();
    let status = Arc::new(LinkStatus::default());
    struct Capture(
      Arc<LinkStatus>,
      mpsc::Sender<(u64, super::super::message::Hello)>,
    );
    impl super::super::link::Sink for Capture {
      fn emit(&self, event: LinkEvent) {
        let mut current = self.0.current.lock().unwrap();
        if let LinkEvent::Connected {
          connection_id,
          hello,
          ..
        } = &event
        {
          let _ = self.1.send((*connection_id, hello.clone()));
        }
        current.event = Some(event);
        self.0.changed.notify_all();
      }
    }
    let (commands, receiver) = mpsc::channel();
    let (connected, hello) = mpsc::channel();
    let board = serial.clone();
    let sink = Capture(Arc::clone(&status), connected);
    let worker = std::thread::spawn(move || {
      super::super::link::run(
        Some(board),
        "PLVS Firmware Test".into(),
        receiver,
        Box::new(sink),
      );
    });
    let checked = (|| {
      let (connection, hello) = hello
        .recv_timeout(RESTART_TIMEOUT)
        .map_err(|error| error.to_string())?;
      if hello.device_id != serial || hello.model != model || hello.firmware == version {
        return Err("The connected board or starting firmware did not match the test.".into());
      }
      let chunk = hello
        .firmware_chunk_bytes
        .ok_or("The board cannot self-update.")? as usize;
      eprintln!(
        "Installing {version} on {} from {}",
        hello.model, hello.firmware
      );
      transfer(|_| {}, &commands, connection, package, chunk)?;
      let finish = request(&commands, connection, 3, vec![]);
      eprintln!("Finish acknowledgement: {finish:?}");
      verify_reboot(&status, 0, connection, &serial, &model, &version)
    })();
    let _ = commands.send(Command::Stop);
    worker.join().unwrap();
    checked.unwrap();
  }
}

//! Firmware packages and their transfer over the existing Hardware Display link.

use std::sync::{mpsc, Arc};
use std::time::Duration;

use ciborium::Value;
use minisign_verify::PublicKey;
use plvs_firmware_verifier::{firmware_key, Package, MAX_PACKAGE_BYTES};
use tauri::{AppHandle, Emitter, State};

use super::firmware_catalog::{Candidate, Feed, Offer};
use super::link::{Command, LinkEvent};
use super::message::int_map;
use super::{HardwareDisplayState, LinkStatus};

const RESPONSE_TIMEOUT: Duration = Duration::from_secs(3);
const RESTART_TIMEOUT: Duration = Duration::from_secs(20);

// Populate only after the dedicated production key and its recovery procedure are approved.
// Keep this independent of the desktop updater and never trust a fixture in a shipped app.
const FIRMWARE_PUBLIC_KEY: Option<&str> = None;

pub(super) fn release_key() -> Result<PublicKey, String> {
  firmware_key(FIRMWARE_PUBLIC_KEY.ok_or("The PLVS Firmware public key is not configured.")?)
}

/// A locally prepared package, for the bench test that installs one on a named board.
#[cfg(all(test, feature = "dev-identity"))]
fn load(path: &str) -> Result<Package, String> {
  use std::io::Read;
  let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
  if !file.metadata().map_err(|e| e.to_string())?.is_file() {
    return Err("Select a firmware package file.".into());
  }
  let mut bytes = Vec::new();
  file
    .take(MAX_PACKAGE_BYTES as u64 + 1)
    .read_to_end(&mut bytes)
    .map_err(|e| e.to_string())?;
  let key = match std::env::var("PLVS_DEV_FIRMWARE_PUBLIC_KEY") {
    Ok(encoded) => Some(firmware_key(&encoded)?),
    Err(_) => FIRMWARE_PUBLIC_KEY.map(firmware_key).transpose()?,
  };
  Package::bench(&bytes, key.as_ref())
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
      (1, package.model.into()),
      (2, (size as u64).into()),
      (3, Value::Bytes(package.digest.to_vec())),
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

fn observed_display(
  state: &HardwareDisplayState,
  display_id: &str,
  connection_id: u64,
) -> Result<super::message::Hello, String> {
  let current = state
    .status
    .current
    .lock()
    .map_err(|error| error.to_string())?;
  match &current.event {
    Some(LinkEvent::Connected {
      connection_id: observed,
      hello,
      trial_id: None,
      ..
    }) if *observed == connection_id
      && hello.device_id == display_id
      && hello.firmware_chunk_bytes.is_some() =>
    {
      Ok(hello.clone())
    }
    _ => Err("The Hardware Display connection changed or does not support updates.".into()),
  }
}

#[tauri::command]
pub async fn hardware_display_firmware_check(
  state: State<'_, HardwareDisplayState>,
  display_id: String,
  connection_id: u64,
) -> Result<Offer, String> {
  super::ensure_available()?;
  let hello = observed_display(&state, &display_id, connection_id)?;
  let (offer, candidate) = Feed::configured()?
    .check(&hello.model, &hello.firmware, connection_id)
    .await?;
  observed_display(&state, &display_id, connection_id)?;
  *state
    .firmware_candidate
    .lock()
    .map_err(|error| error.to_string())? = candidate;
  Ok(offer)
}

async fn download(feed: &Feed, candidate: &Candidate) -> Result<Package, String> {
  let bytes = feed
    .fetch(candidate.asset.clone(), MAX_PACKAGE_BYTES)
    .await?;
  Package::verify(
    &bytes,
    &feed.key,
    feed.channel(),
    &candidate.model,
    &candidate.version,
    &candidate.digest,
  )
}

#[tauri::command]
pub async fn hardware_display_firmware_install_online(
  app: AppHandle,
  state: State<'_, HardwareDisplayState>,
  id: String,
  display_id: String,
  connection_id: u64,
) -> Result<(), String> {
  super::ensure_available()?;
  let hello = observed_display(&state, &display_id, connection_id)?;
  let candidate = state
    .firmware_candidate
    .lock()
    .map_err(|error| error.to_string())?
    .as_ref()
    .filter(|offer| {
      offer.id() == id && offer.model == hello.model && offer.connection_id == connection_id
    })
    .cloned()
    .ok_or("The available update changed. Check for updates again.")?;
  let installed =
    semver::Version::parse(&hello.firmware).map_err(|_| "Invalid current firmware version.")?;
  if candidate.version <= installed {
    return Err("The display is already running this version or a newer one.".into());
  }
  let package = download(&Feed::configured()?, &candidate).await?;
  install(app, &state, package, display_id, connection_id).await
}

async fn install(
  app: AppHandle,
  state: &HardwareDisplayState,
  package: Package,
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
      if *observed != connection_id || hello.device_id != display_id || hello.model != package.model
      {
        return Err("The connected display does not match this firmware package.".into());
      }
      if hello.firmware == package.version {
        return Err("The display is already running this version.".into());
      }
      let chunk_bytes = hello
        .firmware_chunk_bytes
        .ok_or("This display does not support USB self-update.")?;
      (current.run, chunk_bytes as usize)
    };
    let model = package.model.clone();
    let version = package.version.clone();
    if let Err(error) = transfer(
      |progress| {
        let _ = app.emit(
          "hardware-display-firmware-progress",
          (connection_id, progress),
        );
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

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn firmware_trust_is_separate_from_the_desktop_and_fails_closed_until_provisioned() {
    let desktop: serde_json::Value =
      serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert!(firmware_key(desktop["plugins"]["updater"]["pubkey"].as_str().unwrap()).is_err());
    match FIRMWARE_PUBLIC_KEY {
      Some(_) => {
        release_key().expect("valid dedicated PLVS Firmware signing key");
      }
      None => assert!(release_key().is_err()),
    }
  }

  #[cfg(feature = "dev-identity")]
  #[tokio::test]
  #[ignore = "writes a locally prepared package to the explicitly named development board"]
  async fn usb_firmware_package_updates_physical_display() {
    let serial = std::env::var("PLVS_TEST_FIRMWARE_SERIAL").unwrap();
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
        None,
        "PLVS Firmware Test".into(),
        receiver,
        Box::new(sink),
        &Arc::new(super::super::link::PortOpening::default()),
        |_, _, _| unreachable!("the firmware test targets a chosen USB serial"),
      );
    });
    let checked = async {
      let (connection, hello) = hello
        .recv_timeout(RESTART_TIMEOUT)
        .map_err(|error| error.to_string())?;
      let package = if let Ok(path) = std::env::var("PLVS_TEST_FIRMWARE_PACKAGE") {
        load(&path)?
      } else {
        let feed = Feed::configured()?;
        let (_, candidate) = feed
          .check(&hello.model, &hello.firmware, connection)
          .await?;
        let candidate = candidate.ok_or("The signed catalog did not offer a compatible update.")?;
        eprintln!("Online catalog offers {}", candidate.version);
        download(&feed, &candidate).await?
      };
      let version = package.version.clone();
      let model = package.model.clone();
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
    }
    .await;
    let _ = commands.send(Command::Stop);
    worker.join().unwrap();
    checked.unwrap();
  }
}

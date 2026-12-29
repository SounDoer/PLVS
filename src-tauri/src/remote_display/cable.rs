//! Require a unique cable for enrollment. Paired devices can stream concurrently. Never use usbmux network sync.
#[cfg(target_os = "macos")]
use plist::{Dictionary, Value};
#[cfg(target_os = "macos")]
use std::io::{self, Cursor};
#[cfg(target_os = "macos")]
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(target_os = "macos")]
use tokio::net::UnixStream;

// Only macOS inventory and the simulated test fixture can construct a device.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Device(u32, String);

#[cfg(windows)]
pub(super) async fn attached() -> Option<Device> {
  None
}

#[cfg(target_os = "macos")]
async fn request(operation: &str, device: Option<&Device>) -> io::Result<(UnixStream, Value)> {
  let mut raw = UnixStream::connect("/var/run/usbmuxd").await?;
  let mut fields = Dictionary::new();
  fields.insert("MessageType".into(), operation.into());
  fields.insert("ProgName".into(), "PLVS".into());
  fields.insert("ClientVersionString".into(), "PLVS Remote".into());
  fields.insert("kLibUSBMuxVersion".into(), 3.into());
  if let Some(Device(id, _)) = device {
    fields.insert("DeviceID".into(), (*id).into());
    fields.insert("PortNumber".into(), 49683u16.to_be().into());
  }
  let mut body = Vec::new();
  Value::Dictionary(fields)
    .to_writer_xml(&mut body)
    .map_err(io::Error::other)?;
  for word in [16 + body.len() as u32, 1, 8, 1] {
    raw.write_u32_le(word).await?;
  }
  raw.write_all(&body).await?;
  let length = raw.read_u32_le().await?;
  if !(17..=4194304).contains(&length)
    || raw.read_u32_le().await? != 1
    || raw.read_u32_le().await? != 8
    || raw.read_u32_le().await? != 1
  {
    return Err(io::Error::other("Unexpected cable response"));
  }
  body.resize((length - 16) as usize, 0);
  raw.read_exact(&mut body).await?;
  let value = Value::from_reader(Cursor::new(body)).map_err(io::Error::other)?;
  Ok((raw, value))
}

#[cfg(target_os = "macos")]
fn wired_devices(value: &Value) -> Option<Vec<Device>> {
  let mut devices = Vec::new();
  for entry in value.as_dictionary()?.get("DeviceList")?.as_array()? {
    let entry = entry.as_dictionary()?;
    let props = entry.get("Properties")?.as_dictionary()?;
    if props.get("ConnectionType")?.as_string()? != "USB" {
      continue;
    }
    let id = entry
      .get("DeviceID")?
      .as_unsigned_integer()?
      .try_into()
      .ok()?;
    let serial = props.get("SerialNumber")?.as_string()?;
    if serial.trim().is_empty() {
      return None;
    }
    devices.push(Device(id, serial.into()));
  }
  Some(devices)
}

#[cfg(target_os = "macos")]
pub(super) async fn inventory() -> Option<Vec<Device>> {
  wired_devices(&request("ListDevices", None).await.ok()?.1)
}

#[cfg(any(target_os = "macos", test))]
pub(super) fn candidate(devices: &[Device], declined: &mut Option<Device>) -> Option<Device> {
  // Only a successful inventory can establish that a refused cable was unplugged.
  if declined.as_ref().is_some_and(|d| !devices.contains(d)) {
    *declined = None;
  }
  match devices {
    [device] if declined.as_ref() != Some(device) => Some(device.clone()),
    _ => None,
  }
}

#[cfg(target_os = "macos")]
pub(super) async fn attached() -> Option<Device> {
  candidate(&inventory().await?, &mut None)
}

#[cfg(target_os = "macos")]
pub(super) async fn open(device: &Device) -> Option<UnixStream> {
  let (raw, value) = request("Connect", Some(device)).await.ok()?;
  let result = value.as_dictionary()?;
  if result.get("MessageType")?.as_string()? != "Result"
    || result.get("Number")?.as_unsigned_integer()? != 0
    || !inventory().await?.contains(device)
  {
    return None;
  }
  Some(raw)
}

#[cfg(test)]
pub(super) fn simulated() -> Device {
  Device(1, "loopback".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
  use super::*;
  #[tokio::test]
  #[ignore = "requires exactly one wired Apple device"]
  async fn unique_wired_attachment() {
    let device = attached().await.expect("Expected a single USB attachment");
    assert!(attached().await == Some(device));
  }

  #[test]
  fn refuse_ambiguous_cables_and_network_sync() {
    let entry = |kind: &str| {
      plist::to_value(&serde_json::json!({"DeviceID":42,"Properties":{"ConnectionType":kind,"SerialNumber":"sample"}})).unwrap()
    };
    let inventory = |entries| {
      let mut d = Dictionary::new();
      d.insert("DeviceList".into(), Value::Array(entries));
      Value::Dictionary(d)
    };
    let network = wired_devices(&inventory(vec![entry("Network")])).unwrap();
    let single = wired_devices(&inventory(vec![entry("Network"), entry("USB")])).unwrap();
    let multiple = wired_devices(&inventory(vec![entry("USB"), entry("USB")])).unwrap();
    let mut declined = None;
    assert!(candidate(&network, &mut declined).is_none());
    assert!(candidate(&multiple, &mut declined).is_none());
    declined = candidate(&single, &mut declined);
    assert_eq!(declined.as_ref().unwrap().0, 42);
    assert!(candidate(&multiple, &mut declined).is_none());
    assert!(wired_devices(&inventory(vec![Value::Boolean(false)])).is_none());
    assert!(candidate(&single, &mut declined).is_none());
    assert!(candidate(&network, &mut declined).is_none());
    assert!(candidate(&single, &mut declined).is_some());
  }
}

//! Connect only to a unique wired device. Never use usbmux network sync.
use plist::{Dictionary, Value};
use std::io::{self, Cursor};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Device(u32, String);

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

fn unique_device(value: &Value) -> Option<Device> {
  let mut entries = value
    .as_dictionary()?
    .get("DeviceList")?
    .as_array()?
    .iter()
    .filter_map(Value::as_dictionary)
    .filter(|entry| {
      entry
        .get("Properties")
        .and_then(Value::as_dictionary)
        .and_then(|v| v.get("ConnectionType"))
        .and_then(Value::as_string)
        == Some("USB")
    });
  let first = entries.next()?;
  if entries.next().is_some() {
    return None;
  }
  let id = first
    .get("DeviceID")?
    .as_unsigned_integer()?
    .try_into()
    .ok()?;
  let serial = first
    .get("Properties")?
    .as_dictionary()?
    .get("SerialNumber")?
    .as_string()?;
  (!serial.trim().is_empty()).then(|| Device(id, serial.into()))
}

pub(super) async fn attached() -> Option<Device> {
  unique_device(&request("ListDevices", None).await.ok()?.1)
}

pub(super) async fn open(device: &Device) -> Option<UnixStream> {
  let (raw, value) = request("Connect", Some(device)).await.ok()?;
  let result = value.as_dictionary()?;
  if result.get("MessageType")?.as_string()? != "Result"
    || result.get("Number")?.as_unsigned_integer()? != 0
    || attached().await.as_ref() != Some(device)
  {
    return None;
  }
  Some(raw)
}

#[cfg(test)]
pub(super) fn simulated() -> Device {
  Device(1, "loopback".into())
}

#[cfg(test)]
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
    assert!(unique_device(&inventory(vec![entry("Network")])).is_none());
    assert!(unique_device(&inventory(vec![entry("USB"), entry("USB")])).is_none());
    assert_eq!(
      unique_device(&inventory(vec![entry("Network"), entry("USB")]))
        .unwrap()
        .0,
      42
    );
  }
}

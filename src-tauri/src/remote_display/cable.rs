//! Require a unique cable for enrollment. Paired devices can stream concurrently. Never use usbmux network sync.
use plist::{Dictionary, Value};
use std::io::{self, Cursor};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(windows)]
use tokio::net::TcpStream as Stream;
#[cfg(target_os = "macos")]
use tokio::net::UnixStream as Stream;

#[cfg(windows)]
pub(super) mod windows;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Device(u32, String);

async fn request(operation: &str, device: Option<&Device>) -> io::Result<(Stream, Value)> {
  #[cfg(target_os = "macos")]
  let mut raw = Stream::connect("/var/run/usbmuxd").await?;
  #[cfg(windows)]
  let mut raw = windows::connect().await?;
  let value = exchange(&mut raw, operation, device).await?;
  Ok((raw, value))
}

async fn exchange(
  raw: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin),
  operation: &str,
  device: Option<&Device>,
) -> io::Result<Value> {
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
  Value::from_reader(Cursor::new(body)).map_err(io::Error::other)
}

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

pub(super) async fn inventory() -> Option<Vec<Device>> {
  wired_devices(&request("ListDevices", None).await.ok()?.1)
}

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

pub(super) async fn attached() -> Option<Device> {
  candidate(&inventory().await?, &mut None)
}

pub(super) async fn is_only_attachment(device: &Device) -> bool {
  #[cfg(test)]
  if *device == simulated() {
    return true;
  }
  attached().await.as_ref() == Some(device)
}

pub(super) async fn open(device: &Device) -> Option<Stream> {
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

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn connect_uses_the_remote_port_and_leaves_the_tunnel_intact() {
    let (mut host, mut provider) = tokio::io::duplex(4096);
    let device = Device(23, "wired".into());
    let client = async {
      let reply = exchange(&mut host, "Connect", Some(&device)).await.unwrap();
      assert_eq!(
        reply.as_dictionary().unwrap()["Number"].as_unsigned_integer(),
        Some(0)
      );
      assert_eq!(host.read_u8().await.unwrap(), 42);
    };
    let server = async {
      let length = provider.read_u32_le().await.unwrap();
      for expected in [1, 8, 1] {
        assert_eq!(provider.read_u32_le().await.unwrap(), expected);
      }
      let mut body = vec![0; length as usize - 16];
      provider.read_exact(&mut body).await.unwrap();
      let request = Value::from_reader(Cursor::new(body)).unwrap();
      let fields = request.as_dictionary().unwrap();
      assert_eq!(fields["MessageType"].as_string(), Some("Connect"));
      assert_eq!(fields["DeviceID"].as_unsigned_integer(), Some(23));
      assert_eq!(fields["PortNumber"].as_unsigned_integer(), Some(0x13c2));
      let mut response = vec![];
      plist::to_writer_xml(
        &mut response,
        &serde_json::json!({"MessageType":"Result","Number":0}),
      )
      .unwrap();
      for word in [16 + response.len() as u32, 1, 8, 1] {
        provider.write_u32_le(word).await.unwrap();
      }
      provider.write_all(&response).await.unwrap();
      provider.write_u8(42).await.unwrap();
    };
    tokio::join!(client, server);
  }

  #[tokio::test]
  async fn malformed_mux_header_never_opens_a_tunnel() {
    for header in [[16u32, 1, 8, 1], [4194305, 1, 8, 1], [64, 1, 8, 2]] {
      let (mut host, mut provider) = tokio::io::duplex(4096);
      for word in header {
        provider.write_u32_le(word).await.unwrap();
      }
      provider.shutdown().await.unwrap();
      let err = exchange(&mut host, "ListDevices", None).await.unwrap_err();
      assert_eq!(err.kind(), io::ErrorKind::Other);
    }
  }

  #[tokio::test]
  #[ignore = "requires an Apple USBMux provider, with or without a connected device"]
  async fn local_provider_returns_a_valid_inventory() {
    tokio::time::timeout(std::time::Duration::from_secs(8), inventory())
      .await
      .expect("USB inventory timed out")
      .expect("Apple USB provider unavailable or invalid inventory");
  }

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

//! CBOR messages of the device protocol (draft 1): the envelope, the device's Hello and
//! DeviceStatus, and the content messages the frontend asks to send.
//!
//! The frontend describes content as JSON; this module maps it to the protocol's integer keys.
//! Readings are rounded to float32 and encoded in the shortest lossless width; unavailable
//! readings become CBOR `null`.

use std::collections::BTreeMap;

use ciborium::Value;
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;

pub const PROTOCOL_VERSION: u64 = 1;

pub mod kind {
  pub const HELLO: u64 = 1;
  pub const WELCOME: u64 = 2;
  pub const INCOMPATIBLE: u64 = 3;
  pub const CONFIG: u64 = 4;
  pub const STATE: u64 = 5;
  pub const MEASURE: u64 = 6;
  pub const KEEP_ALIVE: u64 = 7;
  pub const ACTION: u64 = 8;
  pub const ACTION_RESULT: u64 = 9;
  pub const DEVICE_STATUS: u64 = 10;
}

/// A decoded message from the device.
#[derive(Debug, Clone, PartialEq)]
pub struct Envelope {
  pub kind: u64,
  pub seq: u64,
  pub conn: Option<u64>,
  pub body: Value,
}

/// The device's Hello (protocol draft, section 3).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
  pub protocol: u64,
  pub firmware: String,
  pub model: String,
  pub device_id: String,
  pub resolution: Option<[u64; 2]>,
  pub modules: Vec<String>,
  pub max_channels: Option<u64>,
  /// Layout limits the display reports; absent from older firmware.
  pub max_panels: Option<u64>,
  pub max_nodes: Option<u64>,
  pub max_children: Option<u64>,
}

/// The device's once-a-second DeviceStatus, passed to the frontend for diagnostics.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
  pub uptime_ms: u64,
  pub frames_ok: u64,
  pub frames_bad: u64,
  pub render_fps: f64,
  pub stale_measures: u64,
}

/// A Header action requested by the device.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
  pub request: u64,
  /// `liveStart`, `liveStop`, `liveClear` or `snapshotClear`; `None` for an unknown number.
  pub action: Option<&'static str>,
}

/// Content the frontend asks the link to send.
#[derive(Debug, Clone, Deserialize)]
#[serde(
  tag = "type",
  rename_all = "camelCase",
  rename_all_fields = "camelCase"
)]
pub enum Outgoing {
  Config {
    revision: u32,
    theme: BTreeMap<String, u32>,
    layout: Json,
    panels: Json,
    channels: Vec<String>,
    notice: Option<String>,
    /// Set instead of a layout when the display cannot show this one.
    #[serde(default)]
    layout_error: Option<String>,
  },
  State {
    generation: u32,
    running: bool,
    elapsed_ms: u64,
    view: u8,
    snapshot_ms: Option<u64>,
  },
  Measure {
    generation: u32,
    peak: Vec<Option<f64>>,
    rms: Vec<Option<f64>>,
    /// Keyed by stat id; JSON object keys arrive as strings.
    stats: BTreeMap<String, Option<f64>>,
    status: BTreeMap<String, u8>,
  },
  ActionResult {
    request: u64,
    /// 0 done, 1 refused, 2 failed.
    outcome: u8,
    message: Option<String>,
  },
}

fn int(n: u64) -> Value {
  Value::Integer(n.into())
}

fn int_map(pairs: Vec<(u64, Value)>) -> Value {
  Value::Map(pairs.into_iter().map(|(k, v)| (int(k), v)).collect())
}

/// A reading: float32 precision, `null` when unavailable or not finite.
fn reading(value: Option<f64>) -> Value {
  match value {
    Some(v) if v.is_finite() => Value::Float((v as f32) as f64),
    _ => Value::Null,
  }
}

/// Converts frontend JSON (Config's text-keyed maps) to CBOR without changing its shape.
pub fn json_to_cbor(value: &Json) -> Value {
  match value {
    Json::Null => Value::Null,
    Json::Bool(b) => Value::Bool(*b),
    Json::Number(n) => match (n.as_u64(), n.as_i64()) {
      (Some(u), _) => int(u),
      (None, Some(i)) => Value::Integer(i.into()),
      _ => reading(n.as_f64()),
    },
    Json::String(s) => Value::Text(s.clone()),
    Json::Array(items) => Value::Array(items.iter().map(json_to_cbor).collect()),
    Json::Object(map) => Value::Map(
      map
        .iter()
        .map(|(k, v)| (Value::Text(k.clone()), json_to_cbor(v)))
        .collect(),
    ),
  }
}

impl Outgoing {
  /// The message type and body for this content.
  pub fn to_message(&self) -> (u64, Value) {
    match self {
      Outgoing::Config {
        revision,
        theme,
        layout,
        panels,
        channels,
        notice,
        layout_error,
      } => {
        let theme = Value::Map(
          theme
            .iter()
            .map(|(role, rgb)| (Value::Text(role.clone()), int(u64::from(*rgb))))
            .collect(),
        );
        let channels = Value::Array(channels.iter().map(|c| Value::Text(c.clone())).collect());
        let mut body = vec![
          (0, int(u64::from(*revision))),
          (1, theme),
          (2, json_to_cbor(layout)),
          (3, json_to_cbor(panels)),
          (4, channels),
        ];
        if let Some(notice) = notice {
          body.push((5, Value::Text(notice.clone())));
        }
        if let Some(error) = layout_error {
          body.push((6, Value::Text(error.clone())));
        }
        (kind::CONFIG, int_map(body))
      }
      Outgoing::State {
        generation,
        running,
        elapsed_ms,
        view,
        snapshot_ms,
      } => {
        let mut body = vec![
          (0, int(u64::from(*generation))),
          (1, Value::Bool(*running)),
          (2, int(*elapsed_ms)),
          (3, int(u64::from(*view))),
        ];
        if let Some(ms) = snapshot_ms {
          body.push((5, int(*ms)));
        }
        (kind::STATE, int_map(body))
      }
      Outgoing::Measure {
        generation,
        peak,
        rms,
        stats,
        status,
      } => {
        let series =
          |values: &[Option<f64>]| Value::Array(values.iter().map(|v| reading(*v)).collect());
        let id = |key: &String| key.parse::<u64>().ok();
        let stats = int_map(
          stats
            .iter()
            .filter_map(|(key, v)| Some((id(key)?, reading(*v))))
            .collect(),
        );
        let status = int_map(
          status
            .iter()
            .filter_map(|(key, s)| Some((id(key)?, int(u64::from(*s)))))
            .collect(),
        );
        let body = vec![
          (0, int(u64::from(*generation))),
          (1, series(peak)),
          (2, series(rms)),
          (3, stats),
          (4, status),
          (5, int_map(vec![])),
        ];
        (kind::MEASURE, int_map(body))
      }
      Outgoing::ActionResult {
        request,
        outcome,
        message,
      } => {
        let message = message.clone().map(Value::Text).unwrap_or(Value::Null);
        (
          kind::ACTION_RESULT,
          int_map(vec![
            (0, int(*request)),
            (1, int(u64::from(*outcome))),
            (2, message),
          ]),
        )
      }
    }
  }
}

/// Encodes an envelope. `conn` is omitted for Welcome and Incompatible, which precede a connection.
pub fn encode(kind: u64, seq: u64, conn: Option<u64>, body: Value) -> Vec<u8> {
  let mut pairs = vec![(0, int(kind)), (1, int(seq))];
  if let Some(conn) = conn {
    pairs.push((2, int(conn)));
  }
  pairs.push((3, body));
  let mut out = Vec::new();
  // Writing to a Vec cannot fail.
  ciborium::into_writer(&int_map(pairs), &mut out).expect("CBOR encoding into memory");
  out
}

fn field(map: &Value, key: u64) -> Option<&Value> {
  map.as_map()?.iter().find_map(|(k, v)| {
    let k: u64 = k.as_integer()?.try_into().ok()?;
    (k == key).then_some(v)
  })
}

fn uint(value: Option<&Value>) -> Option<u64> {
  value?.as_integer()?.try_into().ok()
}

fn text(value: Option<&Value>) -> String {
  value
    .and_then(Value::as_text)
    .unwrap_or_default()
    .to_owned()
}

/// Decodes an envelope; `None` if it is not a map with an integer type.
pub fn decode(bytes: &[u8]) -> Option<Envelope> {
  let root: Value = ciborium::from_reader(bytes).ok()?;
  Some(Envelope {
    kind: uint(field(&root, 0))?,
    seq: uint(field(&root, 1)).unwrap_or(0),
    conn: uint(field(&root, 2)),
    body: field(&root, 3).cloned().unwrap_or(Value::Map(vec![])),
  })
}

pub fn parse_hello(body: &Value) -> Hello {
  Hello {
    protocol: uint(field(body, 0)).unwrap_or(0),
    firmware: text(field(body, 1)),
    model: text(field(body, 2)),
    device_id: text(field(body, 3)),
    resolution: field(body, 4)
      .and_then(Value::as_array)
      .and_then(|items| Some([uint(items.first())?, uint(items.get(1))?])),
    modules: field(body, 5)
      .and_then(Value::as_array)
      .map(|items| {
        items
          .iter()
          .filter_map(Value::as_text)
          .map(str::to_owned)
          .collect()
      })
      .unwrap_or_default(),
    max_channels: uint(field(body, 6)),
    max_panels: uint(field(body, 7)),
    max_nodes: uint(field(body, 9)),
    max_children: uint(field(body, 10)),
  }
}

pub fn parse_device_status(body: &Value) -> DeviceStatus {
  DeviceStatus {
    uptime_ms: uint(field(body, 0)).unwrap_or(0),
    frames_ok: uint(field(body, 1)).unwrap_or(0),
    frames_bad: uint(field(body, 2)).unwrap_or(0),
    render_fps: field(body, 3).and_then(Value::as_float).unwrap_or(0.0),
    stale_measures: uint(field(body, 4)).unwrap_or(0),
  }
}

pub fn parse_action(body: &Value) -> Option<Action> {
  let action = match uint(field(body, 1))? {
    1 => Some("liveStart"),
    2 => Some("liveStop"),
    3 => Some("liveClear"),
    4 => Some("snapshotClear"),
    _ => None,
  };
  Some(Action {
    request: uint(field(body, 0))?,
    action,
  })
}

pub fn welcome(conn: u64, host: &str) -> Value {
  int_map(vec![
    (0, int(PROTOCOL_VERSION)),
    (1, int(conn)),
    (2, Value::Text(host.to_owned())),
  ])
}

pub fn incompatible(device_protocol: u64) -> Value {
  let update = if device_protocol < PROTOCOL_VERSION {
    "device"
  } else {
    "host"
  };
  int_map(vec![
    (0, int(PROTOCOL_VERSION)),
    (1, Value::Text(update.to_owned())),
  ])
}

pub fn keep_alive(generation: u64) -> Value {
  int_map(vec![(0, int(generation))])
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn measure_uses_integer_keys_short_floats_and_null() {
    let measure: Outgoing = serde_json::from_value(serde_json::json!({
      "type": "measure",
      "generation": 3,
      "peak": [-12.5, null],
      "rms": [-20.25, -21.0],
      "stats": { "1": -23.4, "3": null },
      "status": { "3": 0 }
    }))
    .unwrap();
    let (kind, body) = measure.to_message();
    assert_eq!(kind, kind::MEASURE);
    let bytes = encode(kind, 7, Some(0xDEAD_BEEF), body);
    let envelope = decode(&bytes).unwrap();
    assert_eq!(envelope.kind, kind::MEASURE);
    assert_eq!(envelope.conn, Some(0xDEAD_BEEF));
    let peak = field(&envelope.body, 1).unwrap().as_array().unwrap();
    assert_eq!(peak[0], Value::Float(-12.5));
    assert_eq!(peak[1], Value::Null);
    let stats = field(&envelope.body, 3).unwrap();
    assert_eq!(field(stats, 1), Some(&Value::Float((-23.4f32) as f64)));
    assert_eq!(field(stats, 3), Some(&Value::Null));
    // -12.5 fits a half-precision float: 1 initial byte + 2.
    let mut one = Vec::new();
    ciborium::into_writer(&Value::Float(-12.5), &mut one).unwrap();
    assert!(
      one.len() <= 3,
      "floats are not encoded in their shortest form: {one:?}"
    );
  }

  #[test]
  fn config_keeps_text_keys_inside_its_maps() {
    let config: Outgoing = serde_json::from_value(serde_json::json!({
      "type": "config",
      "revision": 1,
      "theme": { "background": 0x101214 },
      "layout": { "split": "row", "ratios": [0.36, 0.64], "children": [{ "panel": 1 }, { "panel": 2 }] },
      "panels": [{ "id": 1, "module": "levelMeter", "controls": { "mode": "peak" } }],
      "channels": ["L", "R"],
      "notice": null
    }))
    .unwrap();
    let (_, body) = config.to_message();
    let layout = field(&body, 2).unwrap().as_map().unwrap();
    assert!(layout
      .iter()
      .any(|(k, v)| k == &Value::Text("split".into()) && v == &Value::Text("row".into())));
    assert!(field(&body, 5).is_none());
  }

  #[test]
  fn reads_hello_status_and_actions() {
    let hello = int_map(vec![
      (0, int(1)),
      (1, Value::Text("0.3.0".into())),
      (2, Value::Text("waveshare-esp32-s3-touch-lcd-5".into())),
      (3, Value::Text("94:A9:90:F3:F7:78".into())),
      (4, Value::Array(vec![int(800), int(480)])),
      (5, Value::Array(vec![Value::Text("levelMeter".into())])),
      (7, int(32)),
      (9, int(64)),
      (10, int(8)),
    ]);
    let parsed = parse_hello(&hello);
    assert_eq!(parsed.device_id, "94:A9:90:F3:F7:78");
    assert_eq!(parsed.modules, vec!["levelMeter"]);
    assert_eq!(parsed.resolution, Some([800, 480]));
    assert_eq!(
      (parsed.max_panels, parsed.max_nodes, parsed.max_children),
      (Some(32), Some(64), Some(8))
    );
    assert_eq!(parsed.max_channels, None);
    let action = parse_action(&int_map(vec![(0, int(5)), (1, int(3))])).unwrap();
    assert_eq!(action.action, Some("liveClear"));
    assert_eq!(
      parse_action(&int_map(vec![(0, int(6)), (1, int(9))]))
        .unwrap()
        .action,
      None
    );
    assert_eq!(
      incompatible(0),
      int_map(vec![(0, int(1)), (1, Value::Text("device".into()))])
    );
  }
}

//! CBOR messages of the device protocol (draft 1): the envelope, the device's Hello and
//! DeviceStatus, and the content messages the frontend asks to send.
//!
//! The frontend describes content as JSON; this module maps it to the protocol's integer keys.
//! Readings are rounded to float32 and encoded in the shortest lossless width; unavailable
//! readings become CBOR `null`.

use std::collections::BTreeMap;

use ciborium::Value;
use plvs_firmware_verifier::FirmwareBuild;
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
  pub const HISTORY: u64 = 11;
  pub const PANEL_DATA: u64 = 12;
  pub const PANEL_ROWS: u64 = 13;
  pub const PART: u64 = 14;
  pub const SCREEN_POWER: u64 = 15;
  pub const FIRMWARE_UPDATE: u64 = 16;
  pub const FIRMWARE_UPDATE_RESULT: u64 = 17;
  pub const STATS_SCROLL: u64 = 18;
  pub const SCREENSHOT: u64 = 19;
  pub const SCREENSHOT_CHUNK: u64 = 20;
  pub const GOODBYE: u64 = 21;
}

/// Bytes of rows (and palette) per PanelRows message, within the 4 KB frame limit.
const PANEL_ROWS_BUDGET: usize = 3200;
/// Rows per PanelRows message at most: the display reads up to 32 sequence numbers (small rows,
/// such as the Waveform's, would otherwise fill a message with hundreds).
const PANEL_ROWS_MAX: usize = 32;

/// Bytes of the whole message in each Part, within the 4 KB frame limit.
const PART_BYTES: usize = 3800;

/// Rows per History message: 3.2 KB of values, within the 4 KB frame limit.
pub const HISTORY_CHUNK_ROWS: usize = 800;
/// An unavailable history value.
pub const HISTORY_MISSING: i16 = i16::MIN;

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
  #[serde(skip_serializing_if = "Option::is_none")]
  pub screenshot: Option<bool>,
  #[serde(skip)]
  pub(super) screenshot_format: Option<super::ScreenshotFormat>,
  pub protocol: u64,
  pub firmware: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub firmware_build: Option<FirmwareBuild>,
  pub model: String,
  pub device_id: String,
  pub resolution: Option<[u64; 2]>,
  pub modules: Vec<String>,
  pub max_channels: Option<u64>,
  /// Layout limits the display reports; absent from older firmware.
  pub max_panels: Option<u64>,
  pub max_nodes: Option<u64>,
  pub max_children: Option<u64>,
  /// The longest message the display joins from Parts; absent from firmware that cannot.
  pub max_message: Option<u64>,
  /// The panel area below the Header, and the gap between panels, in pixels.
  pub body: Option<[u64; 2]>,
  pub gap: Option<u64>,
  /// From a panel's frame to its plot (left, top, right, bottom), by kind of panel.
  pub insets: BTreeMap<String, [u64; 4]>,
  /// The same with the Config's `axes` off (Hide Axes & Labels); absent from firmware that
  /// always shows them.
  pub insets_bare: BTreeMap<String, [u64; 4]>,
  /// What the link may send: bytes a second, and bytes at once.
  pub link: Option<[u64; 2]>,
  /// Panels of one module the display draws, and channels of one, where fewer than the limits.
  pub module_panels: Option<BTreeMap<String, u64>>,
  pub module_channels: Option<BTreeMap<String, u64>>,
  /// Frames received intact and damaged since the display booted; small after a restart.
  pub frames: Option<[u64; 2]>,
  /// ESP-IDF reset cause for the current boot. A reconnect may reuse that boot.
  #[serde(skip)]
  pub reset_reason: Option<u64>,
  /// Maximum application-update chunk. An absent capability forbids updates.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub firmware_chunk_bytes: Option<u64>,
  /// Update-only transport revision, negotiated independently of the display protocol.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub firmware_protocol: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub chip: Option<[u64; 2]>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub ota: Option<(u64, String, bool)>,
  /// Maximum width in pixels of a 24-row File Header alpha mask.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub file_name_image_width: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub interface_sizing: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub chart_start: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub shared_typography: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub positioned_time_ticks: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub approximate_stats: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub dashboard: Option<bool>,
}

impl Hello {
  pub(super) fn update_slot(&self) -> Option<u64> {
    if self.firmware_protocol != Some(1) || !matches!(self.chip, Some([300..=399, 16_777_216])) {
      return None;
    }
    let (slot, state, rollback) = self.ota.as_ref()?;
    match (*slot, state.as_str(), *rollback) {
      // Blank OTA metadata is valid only for the initial image at the first slot.
      (0x20000, "initial", false) | (0x20000 | 0x420000, "valid", _) => Some(*slot),
      _ => None,
    }
  }
}

/// The device's once-a-second DeviceStatus, passed to the frontend for diagnostics.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
  #[serde(skip)]
  pub reported_uptime_ms: Option<u64>,
  #[serde(skip)]
  pub reported_render_fps: Option<f64>,
  pub uptime_ms: u64,
  pub frames_ok: u64,
  pub frames_bad: u64,
  pub render_fps: f64,
  pub stale_measures: u64,
  /// The last Config the display took; absent from older firmware.
  pub config_revision: Option<u64>,
  /// Free bytes on the display: internal RAM and its least since boot, then PSRAM likewise.
  pub memory: Option<[u64; 4]>,
  /// The actual backlight state, absent on displays without screen power control.
  pub screen_on: Option<bool>,
  /// The cached File Header image, zero when empty, absent on older firmware.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub file_name_image_id: Option<u32>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub state_revision: Option<u32>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub generation: Option<u32>,
}

/// A Header action requested by the device.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
  pub request: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub state_revision: Option<u32>,
  /// `liveStart`, `liveStop`, `liveClear` or `snapshotClear`; `None` for an unknown number.
  pub action: Option<&'static str>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceHeader {
  file: bool,
  name: String,
  status: String,
  value: String,
  busy: bool,
  can_clear: bool,
  warning: bool,
  #[serde(default)]
  name_placeholder: bool,
  #[serde(default)]
  name_image_id: Option<u32>,
  #[serde(default)]
  name_image: Option<FileNameImage>,
}

#[derive(Debug, Clone, Deserialize)]
struct FileNameImage {
  width: u16,
  pixels: Vec<u8>,
}

const FILE_NAME_IMAGE_MAX_WIDTH: u64 = 460;
const FILE_NAME_IMAGE_HEIGHT: usize = 24;

impl FileNameImage {
  fn to_cbor(&self) -> Option<Value> {
    let width = u64::from(self.width);
    ((1..=FILE_NAME_IMAGE_MAX_WIDTH).contains(&width)
      && self.pixels.len() == usize::from(self.width).div_ceil(4) * FILE_NAME_IMAGE_HEIGHT)
      .then(|| Value::Array(vec![int(width), Value::Bytes(self.pixels.clone())]))
  }
}

/// Row streams still valid when the frontend issued this layout.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowBoundary {
  pub first_new: u64,
  pub retained: Vec<u64>,
}

impl RowBoundary {
  pub fn accepts(&self, epoch: u64) -> bool {
    epoch >= self.first_new || self.retained.contains(&epoch)
  }
}

/// Box the optional, infrequent dashboard to keep the per-frame command queue small.
#[derive(Debug, Clone, Deserialize)]
pub struct Dashboard {
  rows: [u32; 4],
  labels: Option<Json>,
  masks: Option<[Option<FileNameImage>; 4]>,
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
    /// Host-side Polar Sample layout tokens, keyed by wire panel. Kept off the wire.
    #[serde(default)]
    polar_layouts: Vec<(u64, u32)>,
    /// Host-only queue boundary. Never encoded in the device Config.
    #[serde(default)]
    row_boundary: Option<RowBoundary>,
    theme: BTreeMap<String, u32>,
    layout: Json,
    panels: Json,
    channels: Vec<String>,
    notice: Option<String>,
    /// Set instead of a layout when the display cannot show this one.
    #[serde(default)]
    layout_error: Option<String>,
    /// Whether panels show their axes and labels (the desktop's Hide Axes & Labels off). Absent
    /// means shown, as firmware from before it draws them.
    #[serde(default)]
    axes: Option<bool>,
    #[serde(default)]
    interface_sizes: Option<[u8; 7]>,
    #[serde(default)]
    chart_start: Option<u8>,
    dashboard: Option<Box<Dashboard>>,
  },
  State {
    generation: u32,
    state_revision: Option<u32>,
    running: bool,
    elapsed_ms: u64,
    view: u8,
    snapshot_ms: Option<u64>,
    /// Config revision (slot zero) and normalized cursor positions by panel slot.
    #[serde(default)]
    selection_positions: Vec<[u32; 2]>,
    #[serde(default)]
    header: Option<DeviceHeader>,
  },
  Measure {
    generation: u32,
    peak: Vec<Option<f64>>,
    rms: Vec<Option<f64>>,
    /// Keyed by stat id; JSON object keys arrive as strings.
    stats: BTreeMap<String, Option<f64>>,
    status: BTreeMap<String, u8>,
    #[serde(default)]
    dialogue_active: Option<bool>,
    #[serde(default)]
    hidden_stats: Option<u16>,
    #[serde(default)]
    approximate_stats: Option<u16>,
    #[serde(default)]
    dialogue_off: bool,
  },
  ActionResult {
    request: u64,
    /// 0 done, 1 refused, 2 failed.
    outcome: u8,
    message: Option<String>,
  },
  /// Loudness history rows from sequence number `start`, any number of them; the link splits
  /// them into History messages and paces those (see `history_chunks`).
  History {
    generation: u32,
    start: u64,
    momentary: Vec<Option<f64>>,
    short_term: Vec<Option<f64>>,
    #[serde(default)]
    times: Vec<u64>,
  },
  /// One heavy panel's frame: `data` keeps its text-keyed shape, and each of `curves` (one byte
  /// per value) becomes a CBOR byte string in the same map.
  PanelData {
    generation: u32,
    panel: u64,
    /// A host-only update between regular panel frames. It uses spare link budget.
    #[serde(default)]
    extra_frame: bool,
    /// The matching host-side layout token, for Polar Sample only.
    #[serde(default)]
    polar_layout: Option<u32>,
    /// Host-side sample stream epoch. Changes on entering or leaving a Snapshot.
    #[serde(default)]
    polar_epoch: Option<u32>,
    data: BTreeMap<String, Json>,
    #[serde(default)]
    curves: BTreeMap<String, Vec<u8>>,
  },
  /// History rows of one panel, each `row_bytes` long, with their sequence numbers; any number of
  /// them. The link splits them into PanelRows messages and paces those (see `panel_rows_chunks`).
  PanelRows {
    generation: u32,
    panel: u64,
    epoch: u64,
    seqs: Vec<u64>,
    /// Each row's time, ms from the epoch's oldest backfill row.
    #[serde(default)]
    times: Vec<u64>,
    row_bytes: usize,
    rows: Vec<u8>,
    palette: Option<Vec<u8>>,
    /// Rows of the past rather than new rows: the link sends them only from budget nothing else
    /// needs, so filling one panel's past never costs another panel a frame. Not sent itself.
    #[serde(default)]
    backfill: bool,
  },
}

/// Splits panel rows into PanelRows message bodies within the frame limit; the palette rides on
/// the first. An empty epoch also travels so the receiver can clear a previous image.
#[allow(clippy::too_many_arguments)] // The fields of one PanelRows message.
pub fn panel_rows_chunks(
  generation: u32,
  panel: u64,
  epoch: u64,
  seqs: &[u64],
  times: &[u64],
  row_bytes: usize,
  rows: &[u8],
  palette: Option<&[u8]>,
) -> Vec<Value> {
  let row_bytes = row_bytes.max(1);
  let count = seqs.len().min(rows.len() / row_bytes);
  let mut chunks = Vec::new();
  let mut from = 0;
  let mut palette = palette;
  while from < count || chunks.is_empty() {
    let budget = PANEL_ROWS_BUDGET - palette.map_or(0, |p| p.len().min(PANEL_ROWS_BUDGET / 2));
    let take = (budget / row_bytes)
      .clamp(1, PANEL_ROWS_MAX)
      .min(count - from);
    let to = from + take;
    let mut body = vec![
      (0, int(u64::from(generation))),
      (1, int(panel)),
      (2, int(epoch)),
      (
        3,
        Value::Array(seqs[from..to].iter().map(|s| int(*s)).collect()),
      ),
      (4, int(row_bytes as u64)),
      (
        5,
        Value::Bytes(rows[from * row_bytes..to * row_bytes].to_vec()),
      ),
      (
        7,
        Value::Array(
          times
            .get(from..to)
            .unwrap_or(&[])
            .iter()
            .map(|t| int(*t))
            .collect(),
        ),
      ),
    ];
    if let Some(p) = palette.take() {
      body.push((6, Value::Bytes(p.to_vec())));
    }
    chunks.push(int_map(body));
    from = to;
  }
  chunks
}

/// A history value in hundredths of an LU; unavailable and non-finite values are `HISTORY_MISSING`.
pub fn history_value(value: Option<f64>) -> i16 {
  match value {
    Some(v) if v.is_finite() => (v * 100.0).round().clamp(-32767.0, 32767.0) as i16,
    _ => HISTORY_MISSING,
  }
}

fn packed(values: &[i16]) -> Value {
  Value::Bytes(values.iter().flat_map(|v| v.to_le_bytes()).collect())
}

/// Splits history rows into History message bodies of at most `HISTORY_CHUNK_ROWS` rows.
pub fn history_chunks(
  generation: u32,
  start: u64,
  momentary: &[Option<f64>],
  short_term: &[Option<f64>],
  times: &[u64],
) -> Vec<Value> {
  let rows = momentary.len().min(short_term.len());
  // Irregular rows need four extra bytes each. Keep the whole frame below 4096 bytes.
  let timed = times.len() == rows;
  let limit = if timed
    && times
      .windows(2)
      .any(|p| p[0].checked_add(100) != Some(p[1]))
  {
    480
  } else {
    HISTORY_CHUNK_ROWS
  };
  (0..rows)
    .step_by(limit)
    .map(|from| {
      let to = (from + limit).min(rows);
      let m: Vec<i16> = momentary[from..to]
        .iter()
        .map(|v| history_value(*v))
        .collect();
      let st: Vec<i16> = short_term[from..to]
        .iter()
        .map(|v| history_value(*v))
        .collect();
      let mut fields = vec![
        (0, int(u64::from(generation))),
        (1, int(start + from as u64)),
        (2, packed(&m)),
        (3, packed(&st)),
      ];
      if timed {
        let chunk = &times[from..to];
        fields.push((4, int(u64::from(chunk[0] as u32))));
        if chunk
          .windows(2)
          .any(|p| p[0].checked_add(100) != Some(p[1]))
        {
          fields.push((
            5,
            Value::Bytes(
              chunk
                .iter()
                .flat_map(|&t| (t as u32).to_le_bytes())
                .collect(),
            ),
          ));
        }
      }
      int_map(fields)
    })
    .collect()
}

pub(super) fn int(n: u64) -> Value {
  Value::Integer(n.into())
}

pub(super) fn int_map(pairs: Vec<(u64, Value)>) -> Value {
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
  pub fn without_dashboard_masks(&self) -> Option<Self> {
    let Self::Config {
      dashboard: Some(dashboard),
      ..
    } = self
    else {
      return None;
    };
    dashboard.masks.as_ref()?;
    let mut config = self.clone();
    if let Self::Config {
      dashboard: Some(dashboard),
      ..
    } = &mut config
    {
      dashboard.masks = None;
    }
    Some(config)
  }

  /// A Config that explains instead of showing its layout.
  pub fn without_layout(&self, error: &str) -> Outgoing {
    let mut config = self.clone();
    if let Outgoing::Config {
      layout,
      panels,
      polar_layouts,
      layout_error,
      ..
    } = &mut config
    {
      *layout = Json::Null;
      *panels = Json::Array(vec![]);
      polar_layouts.clear();
      *layout_error = Some(error.to_owned());
    }
    config
  }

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
        axes,
        interface_sizes,
        chart_start,
        dashboard,
        ..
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
        if let Some(axes) = axes {
          body.push((7, Value::Bool(*axes)));
        }
        if let Some(sizes) = interface_sizes {
          body.push((
            8,
            Value::Array(sizes.iter().map(|n| int(u64::from(*n))).collect()),
          ));
        }
        if let Some(left) = chart_start {
          body.push((9, int(u64::from(*left))));
        }
        if let Some(dashboard) = dashboard {
          body.push((
            10,
            Value::Array(dashboard.rows.iter().map(|n| int(u64::from(*n))).collect()),
          ));
          if let Some(labels) = &dashboard.labels {
            body.push((11, json_to_cbor(labels)));
            if let Some(masks) = &dashboard.masks {
              body.push((
                12,
                Value::Array(
                  masks
                    .iter()
                    .map(|mask| {
                      mask
                        .as_ref()
                        .and_then(FileNameImage::to_cbor)
                        .unwrap_or(Value::Null)
                    })
                    .collect(),
                ),
              ));
            }
          }
        }
        (kind::CONFIG, int_map(body))
      }
      Outgoing::State {
        generation,
        state_revision,
        running,
        elapsed_ms,
        view,
        snapshot_ms,
        selection_positions,
        header,
      } => {
        let mut body = vec![
          (0, int(u64::from(*generation))),
          (1, Value::Bool(*running)),
          (2, int(*elapsed_ms)),
          (3, int(u64::from(*view))),
        ];
        if let Some(revision) = state_revision {
          body.push((9, int(u64::from(*revision))));
        }
        if let Some(ms) = snapshot_ms {
          body.push((5, int(*ms)));
        }
        if let Some(header) = header {
          let mut fields = vec![
            (0, Value::Bool(header.file)),
            (1, Value::Text(header.name.clone())),
            (2, Value::Text(header.status.clone())),
            (3, Value::Text(header.value.clone())),
            (4, Value::Bool(header.busy)),
            (5, Value::Bool(header.can_clear)),
            (6, Value::Bool(header.warning)),
            (7, Value::Bool(header.name_placeholder)),
          ];
          if let Some(id) = header.name_image_id.filter(|id| *id != 0) {
            fields.push((8, int(u64::from(id))));
            if let Some(image) = header.name_image.as_ref().and_then(FileNameImage::to_cbor) {
              fields.push((9, image));
            }
          }
          body.push((7, int_map(fields)));
        }
        if *view == 1
          && (2..=33).contains(&selection_positions.len())
          && matches!(selection_positions.first(), Some([0, _]))
          && selection_positions[1..]
            .iter()
            .all(|[id, pos]| (1..=32).contains(id) && *pos <= 1_000_002)
        {
          body.push((
            8,
            int_map(
              selection_positions
                .iter()
                .map(|[id, pos]| (u64::from(*id), int(u64::from(*pos))))
                .collect(),
            ),
          ));
        }
        (kind::STATE, int_map(body))
      }
      Outgoing::Measure {
        generation,
        peak,
        rms,
        stats,
        status,
        dialogue_active,
        hidden_stats,
        approximate_stats,
        dialogue_off,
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
        let mut body = vec![
          (0, int(u64::from(*generation))),
          (1, series(peak)),
          (2, series(rms)),
          (3, stats),
          (4, status),
          (5, int_map(vec![])),
        ];
        if let Some(active) = dialogue_active {
          body.push((6, Value::Bool(*active)));
        }
        if let Some(mask) = hidden_stats {
          body.push((7, int(u64::from(*mask))));
        }
        if let Some(mask) = approximate_stats {
          body.push((9, int(u64::from(*mask))));
        }
        if *dialogue_off {
          body.push((8, Value::Bool(true)));
        }
        (kind::MEASURE, int_map(body))
      }
      Outgoing::History {
        generation,
        start,
        momentary,
        short_term,
        times,
      } => {
        // Callers send History through `history_chunks`; this is the single-message form.
        let body = history_chunks(*generation, *start, momentary, short_term, times)
          .into_iter()
          .next()
          .unwrap_or_else(|| int_map(vec![(0, int(u64::from(*generation))), (1, int(*start))]));
        (kind::HISTORY, body)
      }
      Outgoing::PanelRows {
        generation,
        panel,
        epoch,
        seqs,
        times,
        row_bytes,
        rows,
        palette,
        ..
      } => {
        // Callers send PanelRows through `panel_rows_chunks`; this is the single-message form.
        let body = panel_rows_chunks(
          *generation,
          *panel,
          *epoch,
          seqs,
          times,
          *row_bytes,
          rows,
          palette.as_deref(),
        )
        .into_iter()
        .next()
        .unwrap_or_else(|| int_map(vec![(0, int(u64::from(*generation))), (1, int(*panel))]));
        (kind::PANEL_ROWS, body)
      }
      Outgoing::PanelData {
        generation,
        panel,
        data,
        curves,
        ..
      } => {
        let mut entries: Vec<(Value, Value)> = data
          .iter()
          .map(|(k, v)| (Value::Text(k.clone()), json_to_cbor(v)))
          .collect();
        entries.extend(
          curves
            .iter()
            .map(|(k, bytes)| (Value::Text(k.clone()), Value::Bytes(bytes.clone()))),
        );
        (
          kind::PANEL_DATA,
          int_map(vec![
            (0, int(u64::from(*generation))),
            (1, int(*panel)),
            (2, Value::Map(entries)),
          ]),
        )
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

/// Splits an encoded message too long for one frame into the bodies of Part messages.
pub fn parts(id: u64, message: &[u8]) -> Vec<Value> {
  let count = message.len().div_ceil(PART_BYTES);
  message
    .chunks(PART_BYTES)
    .enumerate()
    .map(|(index, bytes)| {
      int_map(vec![
        (0, int(id)),
        (1, int(index as u64)),
        (2, int(count as u64)),
        (3, Value::Bytes(bytes.to_vec())),
      ])
    })
    .collect()
}

pub(super) fn field(map: &Value, key: u64) -> Option<&Value> {
  map.as_map()?.iter().find_map(|(k, v)| {
    let k: u64 = k.as_integer()?.try_into().ok()?;
    (k == key).then_some(v)
  })
}

pub(super) fn uint(value: Option<&Value>) -> Option<u64> {
  value?.as_integer()?.try_into().ok()
}

fn text(value: Option<&Value>) -> String {
  value
    .and_then(Value::as_text)
    .unwrap_or_default()
    .to_owned()
}

fn uints<const N: usize>(value: Option<&Value>) -> Option<[u64; N]> {
  let items = value?.as_array()?;
  let numbers: Vec<u64> = items.iter().map_while(|item| uint(Some(item))).collect();
  numbers.try_into().ok()
}

/// A text-keyed map; entries whose value does not read are left out.
fn text_map<T>(
  value: Option<&Value>,
  read: impl Fn(Option<&Value>) -> Option<T>,
) -> Option<BTreeMap<String, T>> {
  let entries = value?.as_map()?.iter();
  Some(
    entries
      .filter_map(|(k, v)| Some((k.as_text()?.to_owned(), read(Some(v))?)))
      .collect(),
  )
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

impl Hello {
  pub fn boot_reason(&self) -> String {
    let Some(code) = self.reset_reason else {
      return "not reported".into();
    };
    // esp_reset_reason_t in ESP-IDF 5.5.5. Preserve unknown codes for newer firmware.
    let name = match code {
      0 => "UNKNOWN",
      1 => "POWERON",
      2 => "EXT",
      3 => "SW",
      4 => "PANIC",
      5 => "INT_WDT",
      6 => "TASK_WDT",
      7 => "WDT",
      8 => "DEEPSLEEP",
      9 => "BROWNOUT",
      10 => "SDIO",
      11 => "USB",
      12 => "JTAG",
      13 => "EFUSE",
      14 => "PWR_GLITCH",
      15 => "CPU_LOCKUP",
      _ => return format!("unrecognized ({code})"),
    };
    format!("ESP_RST_{name} ({code})")
  }
}

fn screenshot_format(body: &Value) -> Option<super::ScreenshotFormat> {
  if !field(body, 28)?.as_bool()? {
    return None;
  }
  let model = field(body, 2)?.as_text()?;
  let [w, h] = field(body, 4)?.as_array()?.as_slice() else {
    return None;
  };
  let rotation = uint(field(body, 29))?;
  // Bound frame allocations to known panel configurations before sending a request.
  let (native_width, native_height) = match (model, uint(Some(w))?, uint(Some(h))?, rotation) {
    (super::GUITION_7, 1024, 600, 0) => (1024, 600),
    (super::GUITION_10, 1280, 800, 270) => (800, 1280),
    _ => return None,
  };
  Some(super::ScreenshotFormat {
    native_width,
    native_height,
    clockwise: rotation as u16,
  })
}

pub fn parse_hello(body: &Value) -> Hello {
  let screenshot_format = screenshot_format(body);
  let chip = uints(field(body, 32));
  let mut hello = Hello {
    chip,
    screenshot: screenshot_format.map(|_| true),
    screenshot_format,
    reset_reason: uint(field(body, 23)),
    protocol: uint(field(body, 0)).unwrap_or(0),
    firmware: text(field(body, 1)),
    firmware_build: field(body, 34)
      .and_then(Value::as_text)
      .and_then(FirmwareBuild::from_hello),
    interface_sizing: field(body, 22).and_then(Value::as_bool),
    chart_start: field(body, 24).and_then(Value::as_bool),
    shared_typography: field(body, 25).and_then(Value::as_bool),
    positioned_time_ticks: field(body, 26).and_then(Value::as_bool),
    approximate_stats: field(body, 27).and_then(Value::as_bool),
    dashboard: field(body, 33).and_then(Value::as_bool),
    firmware_chunk_bytes: uint(field(body, 20)).filter(|n| (1..=2048).contains(n)),
    firmware_protocol: uint(field(body, 30)),
    ota: field(body, 31).and_then(|value| {
      let [slot, state, rollback] = value.as_array()?.as_slice() else {
        return None;
      };
      let state = state.as_text()?;
      if !matches!(state, "initial" | "valid" | "unknown") {
        return None;
      }
      Some((uint(Some(slot))?, state.to_owned(), rollback.as_bool()?))
    }),
    file_name_image_width: uint(field(body, 21))
      .filter(|n| (1..=FILE_NAME_IMAGE_MAX_WIDTH).contains(n)),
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
    max_message: uint(field(body, 11)),
    body: uints(field(body, 12)),
    gap: uint(field(body, 13)),
    insets: text_map(field(body, 14), uints::<4>).unwrap_or_default(),
    insets_bare: text_map(field(body, 19), uints::<4>).unwrap_or_default(),
    link: uints(field(body, 16)),
    module_panels: text_map(field(body, 17), uint),
    module_channels: text_map(field(body, 18), uint),
    frames: field(body, 8)
      .and_then(Value::as_array)
      .and_then(|items| Some([uint(items.first())?, uint(items.get(1))?])),
  };
  if hello.update_slot().is_none() {
    hello.firmware_chunk_bytes = None;
  }
  hello
}

pub(super) fn screen_power(on: bool) -> Value {
  int_map(vec![(0, Value::Bool(on))])
}

/// Fixed-width Dev Performance counters. Never forward opaque USB data to the recorder.
pub(super) fn performance(body: &Value) -> Option<[u32; 36]> {
  let items = field(body, 11)?.as_array()?;
  let mut sample = [0; 36];
  if items.len() != sample.len() {
    return None;
  }
  for (out, item) in sample.iter_mut().zip(items) {
    *out = uint(Some(item))?.try_into().ok()?;
  }
  (sample[0] != 0 && sample[6] <= 6).then_some(sample)
}

pub fn parse_device_status(body: &Value) -> DeviceStatus {
  let reported_uptime_ms = uint(field(body, 0));
  let reported_render_fps = field(body, 3)
    .and_then(Value::as_float)
    .filter(|v| v.is_finite() && *v >= 0.);
  DeviceStatus {
    reported_uptime_ms,
    reported_render_fps,
    uptime_ms: reported_uptime_ms.unwrap_or(0),
    frames_ok: uint(field(body, 1)).unwrap_or(0),
    frames_bad: uint(field(body, 2)).unwrap_or(0),
    render_fps: reported_render_fps.unwrap_or(0.0),
    stale_measures: uint(field(body, 4)).unwrap_or(0),
    config_revision: uint(field(body, 5)),
    memory: uints(field(body, 6)),
    screen_on: match field(body, 7) {
      Some(Value::Bool(on)) => Some(*on),
      _ => None,
    },
    file_name_image_id: uint(field(body, 8)).and_then(|id| u32::try_from(id).ok()),
    state_revision: uint(field(body, 9)).and_then(|id| u32::try_from(id).ok()),
    generation: uint(field(body, 10)).and_then(|id| u32::try_from(id).ok()),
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
    // A malformed context must never fall back to the legacy action path.
    state_revision: match field(body, 2) {
      None => None,
      value => Some(u32::try_from(uint(value)?).ok()?),
    },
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

/// The side to update when a display speaks another protocol: `"device"` or `"host"`.
pub fn side_to_update(device_protocol: u64) -> &'static str {
  if device_protocol < PROTOCOL_VERSION {
    "device"
  } else {
    "host"
  }
}

pub fn incompatible(device_protocol: u64, update_only: bool) -> Value {
  let mut fields = vec![
    (0, int(PROTOCOL_VERSION)),
    (1, Value::Text(side_to_update(device_protocol).to_owned())),
  ];
  if update_only {
    fields.push((2, int(1)));
  }
  int_map(fields)
}

pub fn keep_alive(generation: u64) -> Value {
  int_map(vec![(0, int(generation))])
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn file_name_image_fits_one_frame_and_uses_a_byte_string() {
    use super::super::codec::MAX_FRAME;

    let pixels = vec![0b01101100_u8; 115 * FILE_NAME_IMAGE_HEIGHT];
    let state = serde_json::json!({
      "type": "state",
      "generation": 3,
      "running": false,
      "elapsedMs": 0,
      "view": 0,
      "header": {
        "file": true, "name": "字".repeat(70), "status": "Duration", "value": "00:00:30",
        "busy": false, "canClear": false, "warning": false,
        "nameImageId": 9, "nameImage": { "width": 460, "pixels": pixels },
      }
    });
    let outgoing: Outgoing = serde_json::from_value(state.clone()).unwrap();
    let (kind, body) = outgoing.to_message();
    let wire = encode(kind, 7, Some(1), body);
    assert!(wire.len() + 4 <= MAX_FRAME);
    let envelope = decode(&wire).unwrap();
    let header = field(&envelope.body, 7).unwrap();
    assert_eq!(uint(field(header, 8)), Some(9));
    let image = field(header, 9).and_then(Value::as_array).unwrap();
    assert_eq!(uint(image.first()), Some(460));
    assert_eq!(image[1], Value::Bytes(pixels));

    let mut invalid = state;
    invalid["header"]["nameImage"]["width"] = serde_json::json!(461);
    let outgoing: Outgoing = serde_json::from_value(invalid).unwrap();
    let (_, body) = outgoing.to_message();
    assert!(field(field(&body, 7).unwrap(), 9).is_none());
  }

  #[test]
  fn snapshot_positions_are_bound_to_config_and_absent_in_live() {
    let encode = |view, positions: Vec<[u32; 2]>| {
      let state: Outgoing = serde_json::from_value(serde_json::json!({
        "type":"state","generation":3,"running":false,"elapsedMs":0,
        "view":view,"snapshotMs":1200,"selectionPositions":positions,
      }))
      .unwrap();
      state.to_message().1
    };
    let positions = vec![[0, 43], [1, 0], [2, 123457], [32, 1000002]];
    let body = encode(1, positions.clone());
    let map = field(&body, 8).unwrap();
    for [slot, pos] in &positions {
      assert_eq!(uint(field(map, u64::from(*slot))), Some(u64::from(*pos)));
    }
    assert!(field(&body, 6).is_none());
    assert!(field(&encode(0, positions), 8).is_none());
    assert!(field(&encode(1, vec![[0, 43], [33, 0]]), 8).is_none());
    assert!(field(&encode(1, vec![[0, 43], [1, 1000003]]), 8).is_none());
  }

  #[test]
  fn file_name_image_status_distinguishes_legacy_empty_and_cached() {
    assert_eq!(
      parse_device_status(&int_map(vec![])).file_name_image_id,
      None
    );
    let status = |id| parse_device_status(&int_map(vec![(8, int(id))])).file_name_image_id;
    assert_eq!(status(0), Some(0));
    assert_eq!(status(9), Some(9));
    assert_eq!(status(u64::from(u32::MAX) + 1), None);
  }

  #[test]
  fn measure_uses_integer_keys_short_floats_and_null() {
    let measure: Outgoing = serde_json::from_value(serde_json::json!({
      "type": "measure",
      "generation": 3,
      "peak": [-12.5, null],
      "rms": [-20.25, -21.0],
      "stats": { "1": -23.4, "3": null },
      "status": { "3": 0 },
      "dialogueActive": true,
      "hiddenStats": 16386,
      "approximateStats": 8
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
    assert_eq!(field(&envelope.body, 6), Some(&Value::Bool(true)));
    assert_eq!(field(&envelope.body, 7), Some(&int(16386)));
    assert_eq!(field(&envelope.body, 9), Some(&int(8)));
    assert_eq!(field(&envelope.body, 8), None);
    let off: Outgoing = serde_json::from_value(serde_json::json!({
      "type": "measure", "generation": 3, "peak": [], "rms": [],
      "stats": {"9": null}, "status": {}, "dialogueOff": true, "dialogueActive": false
    }))
    .unwrap();
    let (_, off_body) = off.to_message();
    assert_eq!(field(&off_body, 8), Some(&Value::Bool(true)));
    assert_eq!(field(&off_body, 6), Some(&Value::Bool(false)));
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
  fn history_packs_hundredths_and_splits_into_chunks() {
    let rows = HISTORY_CHUNK_ROWS + 2;
    let mut momentary = vec![Some(-23.456); rows];
    momentary[1] = None;
    momentary[2] = Some(f64::NEG_INFINITY);
    let short_term = vec![Some(-18.0); rows];
    let mut times: Vec<_> = (1..=rows as u64).map(|i| i * 100).collect();
    let chunks = history_chunks(4, 1000, &momentary, &short_term, &times);
    assert_eq!(uint(field(&chunks[1], 4)), Some(80100));
    assert!(field(&chunks[0], 5).is_none());
    times[rows - 1] -= 57;
    let irregular = history_chunks(4, 1000, &momentary, &short_term, &times);
    let packed = field(irregular.last().unwrap(), 5)
      .unwrap()
      .as_bytes()
      .unwrap();
    assert!(packed.ends_with(&80143u32.to_le_bytes()));
    assert_eq!(chunks.len(), 2);
    assert_eq!(uint(field(&chunks[0], 0)), Some(4));
    assert_eq!(uint(field(&chunks[0], 1)), Some(1000));
    assert_eq!(
      uint(field(&chunks[1], 1)),
      Some(1000 + HISTORY_CHUNK_ROWS as u64)
    );
    let m = field(&chunks[0], 2).unwrap().as_bytes().unwrap();
    assert_eq!(m.len(), HISTORY_CHUNK_ROWS * 2);
    assert_eq!(i16::from_le_bytes([m[0], m[1]]), -2346);
    assert_eq!(i16::from_le_bytes([m[2], m[3]]), HISTORY_MISSING);
    assert_eq!(i16::from_le_bytes([m[4], m[5]]), HISTORY_MISSING);
    let st = field(&chunks[1], 3).unwrap().as_bytes().unwrap();
    assert_eq!(st.len(), 4);
    assert_eq!(i16::from_le_bytes([st[0], st[1]]), -1800);
    // The whole envelope stays within the 4 KB frame limit (with the 4-byte CRC).
    let bytes = encode(
      kind::HISTORY,
      u64::from(u32::MAX),
      Some(u64::from(u32::MAX)),
      chunks[0].clone(),
    );
    assert!(bytes.len() + 4 <= 4096, "{} bytes", bytes.len());
  }

  #[test]
  fn panel_data_sends_curves_as_byte_strings_beside_its_fields() {
    let frame: Outgoing = serde_json::from_value(serde_json::json!({
      "type": "panelData",
      "generation": 2,
      "panel": 4,
      "data": { "x": [0.0, 1.0], "range": [-96, -12] },
      "curves": { "line": [0, 127, 254] }
    }))
    .unwrap();
    let (kind, body) = frame.to_message();
    assert_eq!(kind, kind::PANEL_DATA);
    assert_eq!(uint(field(&body, 1)), Some(4));
    let data = field(&body, 2).unwrap().as_map().unwrap();
    let get = |name: &str| {
      data
        .iter()
        .find(|(k, _)| k == &Value::Text(name.into()))
        .map(|(_, v)| v.clone())
    };
    assert_eq!(get("line"), Some(Value::Bytes(vec![0, 127, 254])));
    assert!(get("x").unwrap().as_array().is_some());
  }

  #[test]
  fn the_largest_spectrum_frame_fits_a_message() {
    // Two curves with fills over the 958-band grid, and five Peak Labels.
    let curve = vec![254u8; 958];
    let message: Outgoing = serde_json::from_value(serde_json::json!({
      "type": "panelData", "generation": u32::MAX, "panel": 255,
      "data": {
        "x": [-0.123456789, 1.123456789], "range": [-96.5, -12.25],
        "peakText": ["10.5 kHz", "10.5 kHz", "10.5 kHz", "10.5 kHz", "10.5 kHz"],
      },
      "curves": {
        "line": curve, "lineB": curve, "fill": curve, "fillB": curve, "peaks": vec![255u8; 15],
      },
    }))
    .unwrap();
    let (kind, body) = message.to_message();
    let bytes = encode(kind, u64::from(u32::MAX), Some(u64::from(u32::MAX)), body);
    assert!(bytes.len() + 4 <= 4096, "{} bytes", bytes.len());
  }

  #[test]
  fn panel_rows_read_the_backfill_mark_and_default_to_new_rows() {
    let read = |extra: serde_json::Value| -> Outgoing {
      let mut value = serde_json::json!({
        "type": "panelRows", "generation": 1, "panel": 2, "epoch": 3, "seqs": [9],
        "times": [0], "rowBytes": 1, "rows": [7], "palette": null,
      });
      value
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
      serde_json::from_value(value).unwrap()
    };
    let backfill_of = |o: Outgoing| match o {
      Outgoing::PanelRows { backfill, .. } => backfill,
      _ => panic!("not PanelRows"),
    };
    assert!(backfill_of(read(serde_json::json!({ "backfill": true }))));
    assert!(!backfill_of(read(serde_json::json!({}))));
  }

  #[test]
  fn panel_rows_split_within_the_frame_limit_with_the_palette_first() {
    let row_bytes = 256;
    let seqs: Vec<u64> = (100..130).collect();
    let rows = vec![7u8; seqs.len() * row_bytes];
    let palette = vec![1u8; 768];
    let chunks = panel_rows_chunks(3, 4, 5, &seqs, &[], row_bytes, &rows, Some(&palette));
    let rows_in = |c: &Value| field(c, 3).unwrap().as_array().unwrap().len();
    assert_eq!(chunks.iter().map(rows_in).sum::<usize>(), seqs.len());
    assert!(field(&chunks[0], 6).is_some());
    assert!(chunks[1..].iter().all(|c| field(c, 6).is_none()));
    assert_eq!(
      uint(field(&chunks[1], 3).unwrap().as_array().unwrap().first()),
      Some(100 + rows_in(&chunks[0]) as u64)
    );
    for chunk in &chunks {
      let bytes = encode(
        kind::PANEL_ROWS,
        u64::from(u32::MAX),
        Some(u64::from(u32::MAX)),
        chunk.clone(),
      );
      assert!(bytes.len() + 4 <= 4096, "{} bytes", bytes.len());
    }
    // A palette alone still travels.
    assert_eq!(
      panel_rows_chunks(3, 4, 5, &[], &[], row_bytes, &[], Some(&palette)).len(),
      1
    );
    // Small rows (a Waveform's, 4 bytes) stop at the 32 sequence numbers the display reads.
    let small: Vec<u64> = (0..100).collect();
    let small_chunks = panel_rows_chunks(3, 4, 5, &small, &[], 4, &vec![0u8; 400], None);
    assert_eq!(
      small_chunks.iter().map(rows_in).collect::<Vec<_>>(),
      [32, 32, 32, 4]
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
      "notice": null,
      "chartStart": 36,
      "interfaceSizes": [14, 14, 15, 16, 15, 21, 28]
    }))
    .unwrap();
    let (_, body) = config.to_message();
    let layout = field(&body, 2).unwrap().as_map().unwrap();
    assert!(layout
      .iter()
      .any(|(k, v)| k == &Value::Text("split".into()) && v == &Value::Text("row".into())));
    assert!(field(&body, 5).is_none());
    assert_eq!(field(&body, 9), Some(&int(36)));
    assert_eq!(uints(field(&body, 8)), Some([14, 14, 15, 16, 15, 21, 28]));
  }

  #[test]
  fn dashboard_masks_use_bytes_and_legacy_configs_omit_the_extension() {
    let mut input = serde_json::json!({
      "type": "config", "revision": 2, "theme": {}, "layout": null, "panels": [], "channels": [],
      "dashboard": {"rows": [3, 34, 56, 1],
      "labels": ["Mic", "", "", "Test", "Stereo", false, [["LRA", "1.0", "LU"]]],
      "masks": [null, null, {"width":1,"pixels":[]}, {"width":4,"pixels":vec![255;24]}]}
    });
    let encode = |value: &Json| {
      serde_json::from_value::<Outgoing>(value.clone())
        .unwrap()
        .to_message()
        .1
    };
    let body = encode(&input);
    assert_eq!(uints(field(&body, 10)), Some([3, 34, 56, 1]));
    assert_eq!(
      field(&body, 11),
      Some(&json_to_cbor(&input["dashboard"]["labels"]))
    );
    let masks = field(&body, 12).unwrap().as_array().unwrap();
    assert_eq!(masks[2], Value::Null);
    assert_eq!(
      masks[3],
      Value::Array(vec![int(4), Value::Bytes(vec![255; 24])])
    );
    input["dashboard"] = Json::Null;
    let legacy = encode(&input);
    assert!((10..=12).all(|key| field(&legacy, key).is_none()));
  }

  #[test]
  fn parts_fit_a_frame_and_join_to_the_message() {
    let message: Vec<u8> = (0..PART_BYTES * 2 + 5).map(|i| i as u8).collect();
    let bodies = parts(u64::from(u32::MAX), &message);
    assert_eq!(bodies.len(), 3);
    let mut joined = Vec::new();
    for (index, body) in bodies.iter().enumerate() {
      assert_eq!(uint(field(body, 0)), Some(u64::from(u32::MAX)));
      assert_eq!(uint(field(body, 1)), Some(index as u64));
      assert_eq!(uint(field(body, 2)), Some(3));
      joined.extend_from_slice(field(body, 3).unwrap().as_bytes().unwrap());
      let bytes = encode(
        kind::PART,
        u64::from(u32::MAX),
        Some(u64::from(u32::MAX)),
        body.clone(),
      );
      assert!(bytes.len() + 4 <= 4096, "{} bytes", bytes.len());
    }
    assert_eq!(joined, message);
    assert_eq!(parts(1, &message[..PART_BYTES]).len(), 1);
  }

  #[test]
  fn boot_reason_is_optional_and_preserves_unknown_codes() {
    let reason = |value| parse_hello(&int_map(vec![(23, value)])).boot_reason();
    assert_eq!(parse_hello(&int_map(vec![])).boot_reason(), "not reported");
    assert_eq!(reason(Value::Bool(true)), "not reported");
    assert_eq!(reason(int(0)), "ESP_RST_UNKNOWN (0)");
    assert_eq!(reason(int(4)), "ESP_RST_PANIC (4)");
    assert_eq!(reason(int(9)), "ESP_RST_BROWNOUT (9)");
    assert_eq!(reason(int(99)), "unrecognized (99)");
  }

  #[test]
  fn reads_the_geometry_budget_and_limits_a_hello_reports() {
    let ints = |values: &[u64]| Value::Array(values.iter().map(|v| int(*v)).collect());
    let entry = |name: &str, value: Value| (Value::Text(name.into()), value);
    let parsed = parse_hello(&int_map(vec![
      (0, int(1)),
      (12, ints(&[784, 416])),
      (13, int(4)),
      (
        14,
        Value::Map(vec![
          entry("chart", ints(&[40, 34, 12, 22])),
          entry("short", ints(&[1, 2])),
          entry("text", Value::Text("no".into())),
        ]),
      ),
      (16, ints(&[200_000, 12_000])),
      (
        17,
        Value::Map(vec![entry("waveform", int(4)), entry("bad", Value::Null)]),
      ),
      (18, Value::Map(vec![entry("waveform", int(8))])),
      (19, Value::Map(vec![entry("chart", ints(&[8, 8, 8, 8]))])),
      (22, Value::Bool(true)),
      (24, Value::Bool(true)),
      (25, Value::Bool(true)),
      (26, Value::Bool(true)),
      (27, Value::Bool(true)),
      (33, Value::Bool(true)),
    ]));
    assert_eq!(parsed.body, Some([784, 416]));
    assert_eq!(parsed.interface_sizing, Some(true));
    assert_eq!(parsed.chart_start, Some(true));
    assert_eq!(parsed.shared_typography, Some(true));
    assert_eq!(parsed.positioned_time_ticks, Some(true));
    assert_eq!(parsed.approximate_stats, Some(true));
    assert_eq!(parsed.dashboard, Some(true));
    assert_eq!(parse_hello(&int_map(vec![(33, int(1))])).dashboard, None);
    assert_eq!(parsed.gap, Some(4));
    assert_eq!(
      parsed.insets,
      BTreeMap::from([("chart".to_owned(), [40, 34, 12, 22])])
    );
    assert_eq!(
      parsed.insets_bare,
      BTreeMap::from([("chart".to_owned(), [8, 8, 8, 8])])
    );
    assert_eq!(parsed.link, Some([200_000, 12_000]));
    let one = |count| Some(BTreeMap::from([("waveform".to_owned(), count)]));
    assert_eq!(parsed.module_panels, one(4));
    assert_eq!(parsed.module_channels, one(8));
  }

  #[test]
  fn only_supported_chip_and_flash_revisions_advertise_the_update_path() {
    assert_eq!(
      parse_hello(&int_map(vec![(20, int(1024))])).firmware_chunk_bytes,
      None
    );
    for (revision, flash, accepted) in [
      (299, 16, false),
      (300, 16, true),
      (302, 16, true),
      (399, 16, true),
      (400, 16, false),
      (302, 8, false),
      (302, 32, false),
    ] {
      let hello = parse_hello(&int_map(vec![
        (20, int(1024)),
        (30, int(1)),
        (
          31,
          Value::Array(vec![int(0x20000), "initial".into(), false.into()]),
        ),
        (32, Value::Array(vec![int(revision), int(flash << 20)])),
      ]));
      assert_eq!(hello.firmware_chunk_bytes, accepted.then_some(1024));
    }
  }

  #[test]
  fn reads_hello_status_and_actions() {
    let hello = int_map(vec![
      (0, int(1)),
      (1, Value::Text("0.3.0".into())),
      (2, Value::Text("guition-jc1060p470c-i-w-y-lcd2".into())),
      (3, Value::Text("94:A9:90:F3:F7:78".into())),
      (4, Value::Array(vec![int(1024), int(600)])),
      (5, Value::Array(vec![Value::Text("levelMeter".into())])),
      (7, int(32)),
      (9, int(64)),
      (10, int(8)),
      (11, int(65_536)),
      (30, int(1)),
      (
        31,
        Value::Array(vec![int(0x20000), "valid".into(), true.into()]),
      ),
    ]);
    let parsed = parse_hello(&hello);
    assert_eq!(parsed.device_id, "94:A9:90:F3:F7:78");
    assert_eq!(parsed.firmware_protocol, Some(1));
    assert_eq!(parsed.ota, Some((0x20000, "valid".into(), true)));
    assert_eq!(parsed.modules, vec!["levelMeter"]);
    assert_eq!(parsed.model, super::super::GUITION_7);
    assert_eq!(parsed.resolution, Some([1024, 600]));
    assert_eq!(
      (parsed.max_panels, parsed.max_nodes, parsed.max_children),
      (Some(32), Some(64), Some(8))
    );
    assert_eq!(parsed.max_message, Some(65_536));
    assert_eq!(parsed.max_channels, None);
    // Firmware from before it reported its geometry.
    assert_eq!((parsed.body, parsed.gap, parsed.link), (None, None, None));
    assert!(parsed.insets.is_empty() && parsed.insets_bare.is_empty());
    assert!(parsed.module_panels.is_none());
    let status = |pairs| parse_device_status(&int_map(pairs)).config_revision;
    assert_eq!(status(vec![(0, int(1)), (5, int(7))]), Some(7));
    assert_eq!(status(vec![(0, int(1))]), None);
    let memory = Value::Array(vec![
      int(90_000),
      int(80_000),
      int(5_000_000),
      int(4_000_000),
    ]);
    assert_eq!(
      parse_device_status(&int_map(vec![(6, memory)])).memory,
      Some([90_000, 80_000, 5_000_000, 4_000_000])
    );
    let action = parse_action(&int_map(vec![(0, int(5)), (1, int(3))])).unwrap();
    assert_eq!(action.action, Some("liveClear"));
    assert_eq!(
      parse_action(&int_map(vec![(0, int(6)), (1, int(9))]))
        .unwrap()
        .action,
      None
    );
    assert_eq!(
      incompatible(0, false),
      int_map(vec![(0, int(1)), (1, Value::Text("device".into()))])
    );
  }
}

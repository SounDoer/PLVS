//! A record of a long run for `scripts/hardware-display-report.mjs`: one JSON line for each status the
//! link logs, each Dev Performance sample and each connection change. Written only when `PLVS_HARDWARE_DISPLAY_RECORD`
//! names a file.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

const ENV: &str = "PLVS_HARDWARE_DISPLAY_RECORD";

#[derive(Clone, Default)]
pub struct Recorder(Option<Arc<Mutex<File>>>);

impl Recorder {
  pub fn from_env() -> Self {
    let Some(path) = std::env::var_os(ENV).filter(|p| !p.is_empty()) else {
      return Recorder(None);
    };
    Self::open(std::path::Path::new(&path))
  }

  pub(super) fn enabled(&self) -> bool {
    self.0.is_some()
  }

  pub(super) fn open(path: &std::path::Path) -> Self {
    match OpenOptions::new().create(true).append(true).open(path) {
      Ok(file) => Recorder(Some(Arc::new(Mutex::new(file)))),
      Err(e) => {
        log::warn!("Hardware Display: cannot record ({:?})", e.kind());
        Recorder(None)
      }
    }
  }

  /// Adds one line: `fields`, an object, with the kind and the time.
  pub fn add(&self, kind: &str, mut fields: Value) {
    let Some(file) = &self.0 else { return };
    let now = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .map(|d| d.as_millis() as u64)
      .unwrap_or(0);
    fields["type"] = json!(kind);
    fields["at"] = json!(now);
    if let Ok(mut file) = file.lock() {
      // A record that cannot be written must not disturb the link.
      let _ = writeln!(file, "{fields}");
    }
  }
}

//! On-demand, process-local hardware evidence for the existing opt-in Feedback attachment.
//! Keep the projections here explicit. Never serialize a raw Hello, event, error or USB frame.

use super::message::{DeviceStatus, Hello};
use super::{LinkEvent, LinkStatus};
use plvs_firmware_verifier::MODELS;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Default)]
pub(super) struct Snapshot {
  state: Option<&'static str>,
  device: Value,
  compatibility: Value,
  mode: Option<&'static str>,
  opens: u32,
  last_error: Value,
  latest: Option<DeviceStatus>,
  reset_reason: Option<String>,
  target: Option<String>,
  outcome: Option<&'static str>,
  stage: Option<&'static str>,
  failure: Option<&'static str>,
  preserve_failure: bool,
}

fn version(text: &str) -> Option<String> {
  let v = semver::Version::parse(text).ok()?;
  // Prerelease and build strings can contain free-form identifiers.
  Some(format!("{}.{}.{}", v.major, v.minor, v.patch))
}

impl Snapshot {
  pub(super) fn observe(&mut self, event: &LinkEvent) {
    match event {
      LinkEvent::Searching { code, .. } => {
        self.state = Some("searching");
        self.last_error = json!(code);
        self.latest = None;
      }
      LinkEvent::Opened { .. } => {
        self.state = Some("opened");
        self.latest = None;
      }
      LinkEvent::Disconnected { .. } => {
        self.state = Some("disconnected");
        self.latest = None;
        self.last_error = json!("connectionLost");
      }
      LinkEvent::Incompatible {
        hello,
        connection_id,
        ..
      } => {
        self.connected(hello);
        self.state = Some("incompatible");
        self.mode = connection_id.map(|_| "updateOnly");
        self.last_error = json!("protocolMismatch");
      }
      LinkEvent::Connected { hello, .. } => self.connected(hello),
      LinkEvent::DeviceStatus { status, .. } => self.latest = Some(status.clone()),
      _ => {}
    }
  }

  fn connected(&mut self, h: &Hello) {
    self.opens = self.opens.saturating_add(1);
    self.state = Some("connected");
    self.latest = None;
    self.mode = Some("display");
    self.reset_reason = h.reset_reason.map(|_| h.boot_reason());
    self.device = json!({
      "model":MODELS.contains(&h.model.as_str()).then_some(&h.model),
      "firmware":version(&h.firmware),
      "firmwareBuild":h.firmware_build,
      "resolution":h.resolution,
    });
    self.compatibility = json!({
      "usbProtocol":h.protocol,
      "chipRevision":h.chip.map(|c|c[0]),
      "flashBytes":h.chip.map(|c|c[1]),
      "capabilities":{
        "firmwareProtocol":h.firmware_protocol,"firmwareChunkBytes":h.firmware_chunk_bytes,
        "interfaceSizing":h.interface_sizing,"chartStart":h.chart_start,
        "sharedTypography":h.shared_typography,"positionedTimeTicks":h.positioned_time_ticks,
        "approximateStats":h.approximate_stats,"screenshot":h.screenshot,
        "maxPanels":h.max_panels,"maxChannels":h.max_channels,
      },
    });
  }

  pub(super) fn export(&self) -> Value {
    let Some(state) = self.state else {
      return json!({"status":"notActive"});
    };
    let latest = self.latest.as_ref();
    let rendering =
      latest.and_then(
        |device| match (device.screen_on, device.reported_render_fps) {
          (Some(false), _) => Some("screenOff"),
          (_, Some(fps)) if fps > 0. => Some("rendering"),
          (_, Some(_)) => Some("idle"),
          _ => None,
        },
      );
    json!({
      "status":"ok","missingValues":"null means unavailable or unsupported",
      "device":self.device,"compatibility":self.compatibility,
      "connection":{"state":state,"reconnectCount":self.opens.saturating_sub(1),"lastErrorCode":self.last_error},
      "display":{"refreshHz":latest.and_then(|d|d.reported_render_fps),"rendering":rendering,
        "mode":matches!(state,"connected"|"incompatible").then_some(self.mode).flatten()},
      "stability":{"uptimeMs":latest.and_then(|d|d.reported_uptime_ms),
        "memory":latest.and_then(|d|d.memory),"resetReason":self.reset_reason},
      "update":{"installedVersion":self.device.get("firmware"),"targetVersion":self.target,
        "lastOutcome":self.outcome,"failureStage":self.stage,"failureCode":self.failure}
    })
  }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Trigger {
  Automatic,
  Manual,
  Install,
}

impl Trigger {
  pub(super) fn discovery(automatic: bool) -> Self {
    if automatic {
      Self::Automatic
    } else {
      Self::Manual
    }
  }
}

// Record a bounded stage and outcome on every return path, including cancelled I/O.
pub(super) struct Attempt {
  status: Arc<LinkStatus>,
  stage: &'static str,
  completed: bool,
  trigger: Trigger,
  target: Option<String>,
}

impl Attempt {
  pub(super) fn begin(status: &Arc<LinkStatus>, stage: &'static str, trigger: Trigger) -> Self {
    Self {
      status: status.clone(),
      stage,
      completed: false,
      trigger,
      target: None,
    }
  }
  pub(super) fn stage(&mut self, stage: &'static str) {
    self.stage = stage;
  }
  pub(super) fn target(&mut self, target: Option<&str>) {
    self.target = target.and_then(version);
  }

  // Publish target and outcome together. A reconnect can trigger automatic discovery
  // and staging while the user is still looking at a failed installation.
  fn record(&self, write: impl FnOnce(&mut Snapshot)) {
    if let Ok(mut state) = self.status.current.lock() {
      let snapshot = &mut state.diagnostics;
      if self.trigger == Trigger::Automatic && snapshot.preserve_failure {
        return;
      }
      snapshot.target.clone_from(&self.target);
      snapshot.preserve_failure = self.trigger == Trigger::Install && !self.completed;
      write(snapshot);
    }
  }

  pub(super) fn finish(&mut self, outcome: &'static str) {
    self.completed = true;
    self.record(|snapshot| {
      snapshot.outcome = Some(outcome);
      snapshot.failure = None;
      snapshot.stage = None;
    });
  }
}

impl Drop for Attempt {
  fn drop(&mut self) {
    if self.completed {
      return;
    }
    self.record(|snapshot| {
      snapshot.outcome = Some("failed");
      snapshot.stage = Some(self.stage);
      snapshot.failure = Some(match self.stage {
        "check" => "catalogUnavailable",
        "download" => "downloadFailed",
        "verify" => "verificationFailed",
        "reboot" => "reconnectFailed",
        "install" => "transferFailed",
        _ => "unavailable",
      });
    });
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::feedback_diagnostics::{bound_export, sanitize_log};
  use crate::hardware_display::message::{int_map, parse_device_status, parse_hello};
  use ciborium::Value as Cbor;

  #[test]
  fn final_attachment_omits_identity_raw_errors_and_custom_content_even_on_failure() {
    let status = Arc::new(LinkStatus::default());
    let mut event = LinkEvent::Connected {
      port: "/dev/private-port".into(),
      connection_id: 45,
      trial_id: None,
      hello: parse_hello(&int_map(vec![
        (0, 1u64.into()),
        (1, "0.3.0+private-preset".into()),
        (2, MODELS[0].into()),
        (3, "11:22:33:44:55:66".into()),
        (5, Cbor::Array(vec!["private-workbench".into()])),
        (23, 3u64.into()),
      ])),
    };
    {
      let mut state = status.current.lock().unwrap();
      let snapshot = &mut state.diagnostics;
      assert_eq!(snapshot.export()["status"], "notActive");
      snapshot.observe(&event);
      snapshot.observe(&LinkEvent::DeviceStatus {
        connection_id: 45,
        status: parse_device_status(&int_map(vec![])),
      });
      assert!(snapshot.export()["display"]["refreshHz"].is_null());
      snapshot.observe(&LinkEvent::Disconnected {
        reason: "private serial and audio data".into(),
      });
      assert_eq!(snapshot.export()["connection"]["state"], "disconnected");
      assert!(snapshot.export()["stability"]["uptimeMs"].is_null());
      if let LinkEvent::Connected { connection_id, .. } = &mut event {
        *connection_id = 46;
      }
      snapshot.observe(&event);
      snapshot.observe(&LinkEvent::DeviceStatus {
        connection_id: 46,
        status: parse_device_status(&int_map(vec![
          (0, 10u64.into()),
          (3, Cbor::Float(60.)),
          (7, true.into()),
        ])),
      });
    }
    assert_eq!(
      status.current.lock().unwrap().diagnostics.export()["display"]["refreshHz"],
      60.
    );
    {
      let mut attempt = Attempt::begin(&status, "verify", Trigger::Install);
      attempt.target(Some("0.4.0"));
    }
    // The failed attempt must survive a reconnect, a cached check, an automatic
    // download of a different target, and a failed background refresh.
    status.current.lock().unwrap().diagnostics.observe(&event);
    let mut check = Attempt::begin(&status, "check", Trigger::Automatic);
    check.target(Some("0.5.0"));
    check.finish("available");
    let mut download = Attempt::begin(&status, "verify", Trigger::Automatic);
    download.target(Some("0.5.0"));
    download.finish("ready");
    drop(Attempt::begin(&status, "check", Trigger::Automatic));
    let snapshot = status.current.lock().unwrap().diagnostics.export();
    assert_eq!(snapshot["update"]["failureCode"], "verificationFailed");
    assert_eq!(snapshot["update"]["targetVersion"], "0.4.0");
    assert_eq!(snapshot["device"]["firmware"], "0.3.0");
    assert_eq!(snapshot["connection"]["reconnectCount"], 2);
    assert!(snapshot["display"]["refreshHz"].is_null());
    let report = bound_export(json!({"hardwareDisplay":snapshot,"logs":{"lines":[
      sanitize_log("Hardware Display: private-preset\\nraw USB bytes"),
      sanitize_log("USB ID 11:22:33:44:55:66"),
      sanitize_log("app_lib::hardware_display private-workbench"),
    ]}}))
    .to_string();
    for forbidden in [
      "private",
      "11:22",
      "raw USB",
      "deviceId",
      "fileNameImage",
      "audio data",
      "connectionId",
    ] {
      assert!(!report.contains(forbidden));
    }
    let mut retry = Attempt::begin(&status, "verify", Trigger::Install);
    retry.target(Some("0.5.0"));
    retry.finish("installed");
    let updated = status.current.lock().unwrap().diagnostics.export();
    assert_eq!(updated["update"]["lastOutcome"], "installed");
    assert_eq!(updated["update"]["targetVersion"], "0.5.0");
    assert!(updated["update"]["failureCode"].is_null());

    drop(Attempt::begin(&status, "check", Trigger::discovery(false)));
    let failed = status.current.lock().unwrap().diagnostics.export();
    assert_eq!(failed["update"]["failureCode"], "catalogUnavailable");
    let mut background = Attempt::begin(&status, "verify", Trigger::discovery(true));
    background.target(Some("0.6.0"));
    background.finish("ready");
    let recovered = status.current.lock().unwrap().diagnostics.export();
    assert_eq!(recovered["update"]["lastOutcome"], "ready");
    assert_eq!(recovered["update"]["targetVersion"], "0.6.0");
    assert!(recovered["update"]["failureCode"].is_null());
  }
}

//! The meter worker is the sole writer during capture. Stopped changes run under
//! the source transition guard after the previous worker has joined.
use super::delivery::Port;
use crate::audio::capture::MeterResetKind;
use serde::Serialize;
use std::sync::{Arc, Weak};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputFormat {
  pub sample_rate: u32,
  pub channels: u16,
  pub roles: Option<Vec<String>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Boundary {
  pub stream_id: Option<u32>,
  pub measurement_id: u64,
  pub dropped_chunks: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub possible_interruptions: Option<u64>,
  pub reset_version: u64,
  // Coalesced notifications can span both kinds of peak reset in silence.
  // Readers compare each stamp to their last applied reset version.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub true_peak_reset: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub sample_peak_reset: Option<u64>,
  pub request_id: u32,
  // Ordered frame and loss messages preceding this reset on this reader.
  pub after_messages: u64,
}

struct Outcome {
  id: u32,
  kind: MeterResetKind,
  result: Result<Boundary, String>,
}

#[derive(Default)]
pub(crate) struct Control {
  current: Boundary,
  pub(super) resumed: bool,
  pub(super) history_pending: bool,
  pub(super) sample_peak_after: u64,
  pub(super) true_peak_after: u64,
  pub(super) format: Option<InputFormat>,
  listeners: Vec<Weak<Port>>,
  deferred_clear: bool,
  last: Option<Outcome>,
}

impl Control {
  pub(super) fn listen(&mut self, port: &Arc<Port>) {
    self.listeners.retain(|p| p.strong_count() != 0);
    port.observe(self.current.stream_id);
    self.listeners.push(Arc::downgrade(port));
  }

  fn changed(&mut self) {
    self.listeners.retain(|p| {
      let Some(port) = p.upgrade() else {
        return false;
      };
      port.changed(self.current.stream_id);
      true
    });
  }

  pub fn open_input(
    &mut self,
    stream_id: u32,
    resumed: bool,
    sample_rate: u32,
    channels: u16,
    roles: Option<Vec<String>>,
    history_pending: bool,
  ) -> Boundary {
    let boundary = self.open(stream_id, resumed);
    self.history_pending = history_pending;
    self.format = Some(InputFormat {
      sample_rate,
      channels,
      roles,
    });
    boundary
  }

  // A quiet Linux App keeps the old archive available to its original
  // owner. Readers of the new measurement must wait for publication.
  pub fn history_published(&mut self) {
    if self.history_pending {
      self.history_pending = false;
      self.changed();
    }
  }

  pub fn report_loss(&mut self, chunks: u64) -> Boundary {
    self.current.dropped_chunks = self.current.dropped_chunks.saturating_add(chunks);
    self.current
  }

  #[cfg(windows)]
  pub fn report_interruptions(&mut self, count: u64) -> Boundary {
    self.current.possible_interruptions = Some(
      self
        .current
        .possible_interruptions
        .unwrap_or_default()
        .saturating_add(count),
    );
    self.current
  }

  pub fn last_request(&self) -> u32 {
    self
      .last
      .as_ref()
      .map_or(self.current.request_id, |last| last.id)
  }

  pub fn inspect(&self) -> Boundary {
    self.current
  }

  pub fn open(&mut self, stream_id: u32, resumed: bool) -> Boundary {
    self.resumed = resumed;
    if !resumed || self.current.measurement_id == 0 {
      self.clear_measurement();
    }
    self.current.stream_id = Some(stream_id);
    self.current.request_id = 0;
    self.current.after_messages = 0;
    self.last = None;
    self.changed();
    self.current
  }

  pub fn close(&mut self, id: u32) {
    if self.current.stream_id == Some(id) {
      self.current.stream_id = None;
      self.last = None;
      self.changed();
    }
  }

  // A File document may disappear before React returns to Live. The
  // Workbench must remember the reset for the lifetime of the paused meter.
  pub fn defer_clear(&mut self) -> Result<(), String> {
    if self.current.stream_id.is_some() {
      return Err("Wait for Live capture to stop.".into());
    }
    self.deferred_clear = true;
    Ok(())
  }

  pub fn deferred_clear(&self) -> bool {
    self.deferred_clear
  }

  pub fn clear_stopped(&mut self) {
    self.clear_measurement();
    self.changed();
  }

  fn clear_measurement(&mut self) {
    self.history_pending = false;
    self.sample_peak_after = 0;
    self.true_peak_after = 0;
    self.format = None;
    self.deferred_clear = false;
    self.current = Boundary {
      measurement_id: self.current.measurement_id + 1,
      reset_version: self.current.reset_version + 1,
      ..Default::default()
    };
    self.last = None;
  }

  // Desktop serializes requests. Keep only the last outcome, including a failed
  // validation. Older retries cannot be applied again after cache replacement.
  pub fn reset(
    &mut self,
    stream: u32,
    id: u32,
    kind: MeterResetKind,
    after_messages: u64,
    apply: impl FnOnce(&MeterResetKind) -> Result<u64, String>,
  ) -> Result<Boundary, String> {
    if self.current.stream_id != Some(stream) || id == 0 {
      return Err("Invalid Live reset target".into());
    }
    if let Some(last) = &self.last {
      if last.id == id && last.kind == kind {
        return last.result.clone();
      }
      if last.id >= id {
        return Err("Stale or conflicting Live reset".into());
      }
    }
    let result = apply(&kind).map(|history_sequence| {
      self.current.reset_version += 1;
      match kind {
        MeterResetKind::History | MeterResetKind::Rules { .. } => {
          self.history_pending = false;
          self.sample_peak_after = 0;
          self.true_peak_after = 0;
          self.current.measurement_id += 1;
          self.current.dropped_chunks = 0;
          self.current.possible_interruptions = None;
          self.current.true_peak_reset = None;
          self.current.sample_peak_reset = None;
        }
        MeterResetKind::TruePeakMax => {
          self.true_peak_after = history_sequence;
          self.current.true_peak_reset = Some(self.current.reset_version)
        }
        MeterResetKind::SamplePeakMax => {
          self.sample_peak_after = history_sequence;
          self.current.sample_peak_reset = Some(self.current.reset_version)
        }
      }
      self.current.request_id = id;
      self.current.after_messages = after_messages;
      self.changed();
      self.current
    });
    self.last = Some(Outcome {
      id,
      kind,
      result: result.clone(),
    });
    result
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use MeterResetKind::*;

  #[test]
  fn loss_survives_stop_and_rejoin_but_not_measurement_reset() {
    let mut state = Control::default();
    state.open(1, false);
    assert_eq!(state.report_loss(7).dropped_chunks, 7);
    state.close(1);
    assert_eq!(state.open(2, true).dropped_chunks, 7);
    assert_eq!(
      state
        .reset(2, 1, History, 0, |_| Ok(0))
        .unwrap()
        .dropped_chunks,
      0
    );
  }

  #[cfg(windows)]
  #[test]
  fn possible_interruptions_do_not_inflate_loss_and_follow_the_measurement() {
    let mut state = Control::default();
    state.open(1, false);
    assert_eq!(state.report_interruptions(2).dropped_chunks, 0);
    state.close(1);
    assert_eq!(state.open(2, true).possible_interruptions, Some(2));
    assert_eq!(
      state
        .reset(2, 1, TruePeakMax, 0, |_| Ok(0))
        .unwrap()
        .possible_interruptions,
      Some(2)
    );
    assert_eq!(
      state
        .reset(2, 2, History, 0, |_| Ok(0))
        .unwrap()
        .possible_interruptions,
      None
    );
    state.report_interruptions(1);
    state.close(2);
    assert_eq!(state.open(3, false).possible_interruptions, None);
  }

  #[test]
  fn silent_clear_is_observable_and_cannot_be_reapplied() {
    let mut control = Control::default();
    let initial = control.open(7, false);
    let receipt = control.reset(7, 1, History, 0, |_| Ok(0)).unwrap();
    assert_ne!(initial.measurement_id, receipt.measurement_id);
    assert_eq!(control.inspect(), receipt);
    assert_eq!(control.reset(7, 1, History, 19, |_| panic!()), Ok(receipt));
    assert!(control.reset(7, 1, SamplePeakMax, 0, |_| panic!()).is_err());
    let peak = control.reset(7, 2, TruePeakMax, 5, |_| Ok(0)).unwrap();
    assert_eq!(peak.measurement_id, receipt.measurement_id);
    assert_eq!(peak.reset_version, receipt.reset_version + 1);
    assert_eq!(peak.after_messages, 5);
    assert!(control.reset(7, 1, History, 7, |_| panic!()).is_err());
  }

  #[test]
  fn coalesced_resets_preserve_both_peak_boundaries_until_clear() {
    let mut control = Control::default();
    control.open(7, false);
    let first = control.reset(7, 1, TruePeakMax, 0, |_| Ok(9)).unwrap();
    let second = control.reset(7, 2, SamplePeakMax, 0, |_| Ok(12)).unwrap();
    assert_eq!(
      (control.true_peak_after, control.sample_peak_after),
      (9, 12)
    );
    assert_eq!(second.true_peak_reset, Some(first.reset_version));
    assert_eq!(second.sample_peak_reset, Some(second.reset_version));
    let clear = control.reset(7, 3, History, 0, |_| Ok(0)).unwrap();
    assert_eq!((control.true_peak_after, control.sample_peak_after), (0, 0));
    assert_eq!(clear.true_peak_reset, None);
    assert_eq!(clear.sample_peak_reset, None);
  }

  #[test]
  fn failed_rules_and_old_stream_requests_do_not_mutate_the_measurement() {
    let mut control = Control::default();
    let start = control.open(1, false);
    let rules = || Rules {
      channel_selection: None,
      dialogue_gating: true,
      dialogue_vad_engine: Default::default(),
    };
    assert!(control
      .reset(1, 1, rules(), 0, |_| Err("bad rules".into()))
      .is_err());
    assert!(control.reset(1, 1, rules(), 0, |_| panic!()).is_err());
    assert_eq!(control.inspect(), start);
    control.close(1);
    let resumed = control.open(2, true);
    assert_eq!(resumed.measurement_id, start.measurement_id);
    control.close(1);
    assert!(control.reset(1, 2, History, 0, |_| panic!()).is_err());
    assert_eq!(control.inspect(), resumed);
    control.close(2);
    let fresh = control.open(3, false);
    assert_ne!(fresh.measurement_id, start.measurement_id);
    control.close(3);
    control.clear_stopped();
    assert!(control.inspect().stream_id.is_none());
    assert_ne!(control.inspect().measurement_id, fresh.measurement_id);
  }
}

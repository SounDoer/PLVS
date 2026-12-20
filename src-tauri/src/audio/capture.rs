//! `AudioCapture` abstraction over platform backends (see Audio pipeline in `docs/architecture.md`).
//!
//! Concrete backends: `cpal_backend` (WASAPI loopback + inputs), `platform_backend::AppAudioBackend` (dispatches to Core Audio tap on macOS).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use crossbeam_queue::ArrayQueue;
use tauri::AppHandle;

use super::device::DeviceInfo;
use crate::dsp::speech::VadEngineKind;
use crate::ipc::types::FrameSubscribers;

/// One explicitly selected endpoint and its zero-based channels to sum.
#[derive(serde::Deserialize)]
pub struct MixInput {
  pub id: String,
  pub channels: Vec<u16>,
}

impl MixInput {
  #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
  pub fn has_valid_channels(&self) -> bool {
    !self.channels.is_empty()
      && self.channels.last().is_some_and(|channel| *channel < 256)
      && self.channels.windows(2).all(|pair| pair[0] < pair[1])
  }
}

pub type MixLaneRoutes = Vec<Vec<(usize, f32)>>;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixRouting {
  pub roles: Vec<String>,
  pub routes: std::collections::HashMap<String, MixLaneRoutes>,
  pub output_roles: Option<Vec<String>>,
  #[cfg(any(target_os = "macos", target_os = "linux"))]
  #[serde(default)]
  pub application_roles: std::collections::HashMap<String, Vec<String>>,
  pub application_channels: Option<u16>,
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
impl MixRouting {
  pub fn validate(
    &self,
    applications: &[String],
    inputs: &[MixInput],
    output: Option<&str>,
  ) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if self
      .application_roles
      .iter()
      .any(|(id, roles)| !applications.contains(id) || !valid_mix_roles(roles))
    {
      return Err("Invalid Mix application roles.".into());
    }
    let application_channels = self.application_channels.unwrap_or(2);
    let valid_application_channels = match application_channels {
      2 => true,
      1 | 6 | 8 => cfg!(target_os = "windows") && !applications.is_empty(),
      _ => false,
    };
    let valid_size = valid_application_channels
      && valid_mix_roles(&self.roles)
      && self
        .output_roles
        .as_ref()
        .is_none_or(|roles| valid_mix_roles(roles))
      && output.is_some() == self.output_roles.is_some();
    let expected = applications
      .iter()
      .map(|id| {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let Some(roles) = self.application_roles.get(id) {
          return (id.as_str(), roles.len());
        }
        (id.as_str(), usize::from(application_channels))
      })
      .chain(
        inputs
          .iter()
          .map(|input| (input.id.as_str(), input.channels.len())),
      )
      .chain(output.zip(self.output_roles.as_ref().map(Vec::len)));
    if !valid_size
      || self.routes.len() != applications.len() + inputs.len() + usize::from(output.is_some())
      || expected.into_iter().any(|(id, lanes)| {
        self.routes.get(id).is_none_or(|routes| {
          routes.len() != lanes
            || routes.iter().any(|lane| {
              lane.len() > self.roles.len()
                || lane.iter().enumerate().any(|(index, (to, gain))| {
                  *to >= self.roles.len()
                    || !gain.is_finite()
                    || gain.abs() > 16.0
                    || lane[..index].iter().any(|(previous, _)| previous == to)
                })
            })
        })
      })
    {
      return Err("The Mix has invalid channel routes.".into());
    }
    Ok(())
  }
}

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
pub(crate) fn valid_mix_roles(roles: &[String]) -> bool {
  !roles.is_empty()
    && roles.len() <= 16
    && roles.iter().enumerate().all(|(index, role)| {
      role != "generic"
        && crate::dsp::channel_layouts::role_weight(role).is_some()
        && !roles[..index].contains(role)
    })
}

/// One PCM buffer from the device; channel count is never hard-coded to stereo.
#[derive(Clone, Debug, PartialEq)]
pub struct PcmFrame {
  pub samples: Vec<f32>,
  pub channels: u16,
  pub sample_rate: u32,
  pub timestamp_ns: u64,
  pub sequence: u64,
  pub dropped_before: u64,
}

struct MeasuredPcmSubscriber {
  queue: ArrayQueue<PcmFrame>,
  pool: ArrayQueue<Vec<f32>>,
  dropped: AtomicU64,
  active: AtomicBool,
}

const MAX_PCM_TIMESTAMP_JITTER_NS: u64 = 50_000_000;

#[derive(Default)]
struct PcmTimestampClock {
  next_ns: Option<u64>,
  sample_rate: u32,
}

impl PcmTimestampClock {
  fn place(&mut self, observed_end_ns: u64, frame_count: usize, sample_rate: u32) -> u64 {
    if sample_rate == 0 {
      self.next_ns = None;
      self.sample_rate = 0;
      return observed_end_ns;
    }
    let duration_ns = (frame_count as u64).saturating_mul(1_000_000_000) / u64::from(sample_rate);
    let observed_start_ns = observed_end_ns.saturating_sub(duration_ns);
    let timestamp_ns = match self.next_ns {
      Some(expected_ns)
        if self.sample_rate == sample_rate
          && expected_ns.abs_diff(observed_start_ns) <= MAX_PCM_TIMESTAMP_JITTER_NS =>
      {
        expected_ns
      }
      _ => observed_start_ns,
    };
    self.next_ns = Some(timestamp_ns.saturating_add(duration_ns));
    self.sample_rate = sample_rate;
    timestamp_ns
  }
}

/// Runtime registry for worker-side consumers of the same source PCM that PLVS meters.
///
/// Publishing happens only after the realtime callback has handed its pooled buffer to the normal
/// capture worker. Each subscriber owns a separate bounded queue and recycling pool, so recorder
/// backpressure cannot consume meter buffers or delay the metering pipeline.
pub struct MeasuredPcmSubscriptions {
  epoch: Instant,
  sequence: AtomicU64,
  timestamp_clock: Mutex<PcmTimestampClock>,
  subscribers: Mutex<Vec<Weak<MeasuredPcmSubscriber>>>,
}

impl Default for MeasuredPcmSubscriptions {
  fn default() -> Self {
    Self {
      epoch: Instant::now(),
      sequence: AtomicU64::new(0),
      timestamp_clock: Mutex::new(PcmTimestampClock::default()),
      subscribers: Mutex::new(Vec::new()),
    }
  }
}

impl MeasuredPcmSubscriptions {
  pub fn timestamp_ns(&self) -> u64 {
    self.epoch.elapsed().as_nanos().min(u128::from(u64::MAX)) as u64
  }

  pub fn subscribe(&self, capacity: usize) -> Result<MeasuredPcmReceiver, &'static str> {
    if capacity == 0 {
      return Err("subscriberCapacityZero");
    }
    let queue = ArrayQueue::new(capacity);
    let pool = ArrayQueue::new(capacity.saturating_add(1));
    for _ in 0..capacity.saturating_add(1) {
      pool
        .push(Vec::new())
        .expect("new measured PCM pool has one slot per buffer");
    }
    let inner = Arc::new(MeasuredPcmSubscriber {
      queue,
      pool,
      dropped: AtomicU64::new(0),
      active: AtomicBool::new(true),
    });
    self
      .subscribers
      .lock()
      .map_err(|_| "subscriberStateUnavailable")?
      .push(Arc::downgrade(&inner));
    Ok(MeasuredPcmReceiver { inner })
  }

  /// For a caller that publishes as soon as the buffer arrives (the Linux reader thread).
  #[cfg(any(test, target_os = "linux"))]
  pub(crate) fn publish(&self, samples: &[f32], sample_rate: u32, channels: u16) {
    self.publish_arrived_at(samples, sample_rate, channels, Instant::now());
  }

  /// As `publish`, for a buffer that arrived from the device at `arrived_at`: a worker that
  /// publishes late, behind earlier slow work, must not move the buffer later on the timeline.
  pub(crate) fn publish_arrived_at(
    &self,
    samples: &[f32],
    sample_rate: u32,
    channels: u16,
    arrived_at: Instant,
  ) {
    let Ok(mut subscribers) = self.subscribers.lock() else {
      return;
    };
    subscribers.retain(|subscriber| subscriber.strong_count() > 0);
    if subscribers.is_empty() {
      return;
    }
    let frame_count = samples.len() / usize::from(channels.max(1));
    // The device callback cadence jitters even when its PCM is continuous. Anchor the first buffer
    // to the time it arrived, then advance by sample count until a real gap or sample-rate
    // transition occurs. Otherwise alternating late/early callbacks become false silence plus
    // trimmed source PCM in a recording.
    let observed_end_ns = arrived_at
      .saturating_duration_since(self.epoch)
      .as_nanos()
      .min(u128::from(u64::MAX)) as u64;
    let timestamp_ns = self
      .timestamp_clock
      .lock()
      .map(|mut clock| clock.place(observed_end_ns, frame_count, sample_rate))
      .unwrap_or(observed_end_ns);
    let sequence = self.sequence.fetch_add(1, Ordering::Relaxed);
    subscribers.retain(|subscriber| {
      let Some(subscriber) = subscriber.upgrade() else {
        return false;
      };
      if !subscriber.active.load(Ordering::Acquire) {
        return false;
      }
      let Some(mut copy) = subscriber.pool.pop() else {
        subscriber.dropped.fetch_add(1, Ordering::Relaxed);
        return true;
      };
      copy.clear();
      if copy.capacity() < samples.len() {
        copy.reserve_exact(samples.len());
      }
      copy.extend_from_slice(samples);
      let frame = PcmFrame {
        samples: copy,
        channels,
        sample_rate,
        timestamp_ns,
        sequence,
        dropped_before: subscriber.dropped.swap(0, Ordering::Relaxed),
      };
      if let Err(frame) = subscriber.queue.push(frame) {
        subscriber.dropped.fetch_add(1, Ordering::Relaxed);
        let mut copy = frame.samples;
        copy.clear();
        let _ = subscriber.pool.push(copy);
      }
      true
    });
  }
}

/// The consumer-owned half of a measured PCM subscription.
pub struct MeasuredPcmReceiver {
  inner: Arc<MeasuredPcmSubscriber>,
}

impl MeasuredPcmReceiver {
  pub fn try_recv(&self) -> Option<PcmFrame> {
    self.inner.queue.pop()
  }

  pub fn recv_timeout(&self, timeout: Duration) -> Option<PcmFrame> {
    let deadline = Instant::now() + timeout;
    loop {
      if let Some(frame) = self.try_recv() {
        return Some(frame);
      }
      if Instant::now() >= deadline || !self.inner.active.load(Ordering::Acquire) {
        return None;
      }
      std::thread::sleep(Duration::from_millis(1));
    }
  }

  pub fn recycle(&self, mut frame: PcmFrame) {
    frame.samples.clear();
    let _ = self.inner.pool.push(frame.samples);
  }

  pub fn dropped_chunks(&self) -> u64 {
    self.inner.dropped.load(Ordering::Relaxed)
  }
}

impl Drop for MeasuredPcmReceiver {
  fn drop(&mut self) {
    self.inner.active.store(false, Ordering::Release);
    while let Some(mut frame) = self.inner.queue.pop() {
      frame.samples.clear();
      let _ = self.inner.pool.push(frame.samples);
    }
  }
}

#[derive(Debug, PartialEq)]
pub enum MeterResetKind {
  History,
  Rules {
    channel_selection: Option<crate::dsp::channel_layouts::ChannelSelection>,
    dialogue_gating: bool,
    dialogue_vad_engine: crate::dsp::speech::VadEngineKind,
  },
  TruePeakMax,
  SamplePeakMax,
}

pub struct MeterResetRequest {
  pub kind: MeterResetKind,
  pub request_id: u32,
  pub completion:
    tauri::async_runtime::Sender<Result<crate::engine::live_session::Boundary, String>>,
}

/// One active capture session; removing it from `AppState` and dropping it stops the stream.
pub trait AudioCaptureSession: Send {
  fn meter_resets(&self) -> &tauri::async_runtime::Sender<MeterResetRequest>;
}

/// List devices + start capture; returns a session as a trait object to avoid circular deps between `capture` and concrete backends.
pub trait AudioCapture: Send + Sync {
  fn list_devices(&self) -> Result<Vec<DeviceInfo>, String>;

  #[allow(clippy::too_many_arguments)]
  fn start_session(
    &self,
    device_id: &str,
    endpoint_key: Option<&str>,
    frame_subscribers: FrameSubscribers,
    app: AppHandle,
    channel_selection: std::sync::Arc<
      std::sync::Mutex<Option<crate::dsp::channel_layouts::ChannelSelection>>,
    >,
    dialogue_gating: std::sync::Arc<std::sync::Mutex<bool>>,
    dialogue_vad_engine: std::sync::Arc<std::sync::Mutex<VadEngineKind>>,
    measured_pcm: Arc<MeasuredPcmSubscriptions>,
  ) -> Result<Box<dyn AudioCaptureSession>, String>;
}

#[cfg(test)]
mod measured_pcm_tests {
  use super::{MeasuredPcmSubscriptions, PcmTimestampClock};

  #[test]
  fn subscriber_receives_source_pcm_with_metadata_and_recycles_buffers() {
    let hub = MeasuredPcmSubscriptions::default();
    let receiver = hub.subscribe(2).expect("subscriber");
    hub.publish(&[0.25, -0.5], 48_000, 2);

    let first = receiver.try_recv().expect("frame");
    assert_eq!(first.samples, vec![0.25, -0.5]);
    assert_eq!(first.sample_rate, 48_000);
    assert_eq!(first.channels, 2);
    assert_eq!(first.sequence, 0);
    assert_eq!(first.dropped_before, 0);
    receiver.recycle(first);

    hub.publish(&[0.75], 44_100, 1);
    let second = receiver.try_recv().expect("recycled frame");
    assert_eq!(second.samples, vec![0.75]);
    assert_eq!(second.sequence, 1);
  }

  #[test]
  fn sample_clock_smooths_callback_jitter_but_preserves_real_gaps_and_rate_changes() {
    let mut clock = PcmTimestampClock::default();
    assert_eq!(clock.place(1_000_000, 48, 48_000), 0);
    assert_eq!(clock.place(2_400_000, 48, 48_000), 1_000_000);
    assert_eq!(clock.place(3_600_000, 48, 48_000), 2_000_000);
    assert_eq!(clock.place(104_600_000, 48, 48_000), 103_600_000);
    assert_eq!(clock.place(105_600_000, 44, 44_100), 104_602_268);
  }

  #[test]
  fn a_late_publish_keeps_the_buffer_where_it_arrived() {
    let hub = MeasuredPcmSubscriptions::default();
    let receiver = hub.subscribe(2).expect("subscriber");
    let start = std::time::Instant::now();
    hub.publish_arrived_at(&[0.0; 480], 48_000, 1, start);
    // The second 10 ms buffer arrived on time but is published 120 ms late, as when the worker
    // was busy: it must still follow the first one directly.
    let second_arrival = start + std::time::Duration::from_millis(10);
    std::thread::sleep(std::time::Duration::from_millis(120));
    hub.publish_arrived_at(&[0.0; 480], 48_000, 1, second_arrival);

    let first = receiver.try_recv().expect("first");
    let second = receiver.try_recv().expect("second");
    assert_eq!(second.timestamp_ns - first.timestamp_ns, 10_000_000);
  }

  #[test]
  fn warmed_worker_publish_reuses_the_subscriber_buffer_without_allocating() {
    let hub = MeasuredPcmSubscriptions::default();
    let receiver = hub.subscribe(1).expect("subscriber");
    for _ in 0..2 {
      hub.publish(&[0.0, 0.0], 48_000, 2);
      receiver.recycle(receiver.try_recv().expect("warmup frame"));
    }

    let allocations =
      crate::dsp::shared_spectral_engine::allocation_counter::count_current_thread_allocations(
        || hub.publish(&[0.25, -0.5], 48_000, 2),
      );

    assert_eq!(allocations, 0, "warmed worker publish allocated");
  }

  #[test]
  fn slow_subscriber_drops_only_its_own_input() {
    let hub = MeasuredPcmSubscriptions::default();
    let slow = hub.subscribe(1).expect("slow subscriber");
    let healthy = hub.subscribe(2).expect("healthy subscriber");

    hub.publish(&[1.0], 48_000, 1);
    let healthy_first = healthy.try_recv().expect("healthy first");
    healthy.recycle(healthy_first);
    hub.publish(&[2.0], 48_000, 1);

    let slow_first = slow.try_recv().expect("slow first");
    assert_eq!(slow_first.samples, vec![1.0]);
    slow.recycle(slow_first);
    hub.publish(&[3.0], 48_000, 1);
    let slow_after_drop = slow.try_recv().expect("slow resumes");
    assert_eq!(slow_after_drop.samples, vec![3.0]);
    assert_eq!(slow_after_drop.dropped_before, 1);

    let healthy_second = healthy.try_recv().expect("healthy second");
    assert_eq!(healthy_second.samples, vec![2.0]);
    healthy.recycle(healthy_second);
    let healthy_third = healthy.try_recv().expect("healthy third");
    assert_eq!(healthy_third.samples, vec![3.0]);
    assert_eq!(healthy_third.dropped_before, 0);
  }

  #[test]
  fn dropping_receiver_detaches_without_affecting_other_subscribers() {
    let hub = MeasuredPcmSubscriptions::default();
    let detached = hub.subscribe(1).expect("detached subscriber");
    let retained = hub.subscribe(1).expect("retained subscriber");
    drop(detached);

    hub.publish(&[0.5], 48_000, 1);
    assert_eq!(
      retained.try_recv().expect("retained frame").samples,
      vec![0.5]
    );
  }
}

//! Full libpulse record streams for mix members and playback-stream discovery.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::DeviceTrait;
use libpulse_binding as pulse;
use pulse::callbacks::ListResult;
use pulse::channelmap;
use pulse::context::{self, Context};
use pulse::def::BufferAttr;
use pulse::error::{Code, PAErr};
use pulse::mainloop::standard::{IterateResult, Mainloop};
use pulse::operation;
use pulse::sample::{self, Spec};
use pulse::stream::{self, Latency, PeekResult, Stream};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use super::capture::{AudioCaptureSession, MeasuredPcmSubscriptions};
use super::device_enum::resolve_device;
use super::live_mix::{self, Member, MixSources, Source};
use super::source_layout::device_plan;
use super::stereo_mix_timeline::MIX_SAMPLE_RATE;
use crate::dsp::speech::VadEngineKind;
use crate::ipc::types::FrameSubscribers;
use crate::state::MixDropStage;

const START_TIMEOUT: Duration = Duration::from_secs(2);
const POLL: Duration = Duration::from_millis(2);
const TICKS_PER_SECOND: u64 = 10_000_000;

pub(super) struct Server {
  pub(super) context: Context,
  mainloop: Mainloop,
}

impl Server {
  pub(super) fn connect(name: &str) -> Result<Self, PAErr> {
    let mainloop = Mainloop::new().ok_or(PAErr::from(Code::Internal))?;
    let mut context = Context::new(&mainloop, name).ok_or(PAErr::from(Code::Internal))?;
    context.connect(None, context::FlagSet::NOAUTOSPAWN, None)?;
    Ok(Self { context, mainloop })
  }

  fn open(stopped: &impl Fn() -> bool) -> Result<Self, String> {
    let mut server = Self::connect("PLVS Mix").map_err(|error| format!("{error}"))?;
    let start = Instant::now();
    loop {
      match server.context.get_state() {
        context::State::Ready => return Ok(server),
        context::State::Failed | context::State::Terminated => {
          return Err("PulseAudio Mix connection failed.".into());
        }
        _ if stopped() || start.elapsed() >= START_TIMEOUT => {
          return Err("PulseAudio Mix connection did not start.".into());
        }
        _ => {
          server.pump()?;
          std::thread::sleep(POLL);
        }
      }
    }
  }

  pub(super) fn pump(&mut self) -> Result<(), String> {
    match self.mainloop.iterate(false) {
      IterateResult::Success(_) => Ok(()),
      _ => Err("PulseAudio Mix main loop stopped.".into()),
    }
  }

  fn wait_operation<F: ?Sized>(
    &mut self,
    operation: &mut operation::Operation<F>,
    stopped: &impl Fn() -> bool,
  ) -> Result<(), String> {
    let start = Instant::now();
    while operation.get_state() == operation::State::Running {
      if stopped() || start.elapsed() >= START_TIMEOUT {
        operation.cancel();
        return Err("PulseAudio Mix inventory did not complete.".into());
      }
      self.pump()?;
      std::thread::sleep(POLL);
    }
    Ok(())
  }

  fn playback(
    &mut self,
    stopped: &impl Fn() -> bool,
    application: Option<&str>,
  ) -> Result<Vec<Playback>, String> {
    let selected = application.map(str::to_owned);
    let rows = Rc::new(RefCell::new(Vec::new()));
    let collected = rows.clone();
    let mut op = self
      .context
      .introspect()
      .get_sink_input_info_list(move |entry| {
        let ListResult::Item(info) = entry else {
          return;
        };
        let props = &info.proplist;
        let Some(process) = props
          .get_str("application.process.id")
          .and_then(|value| value.parse::<u32>().ok())
        else {
          return;
        };
        let binary = props
          .get_str("application.process.binary")
          .unwrap_or_default();
        let app_id = props.get_str("application.id").unwrap_or_default();
        let label = props
          .get_str("application.name")
          .filter(|name| !name.trim().is_empty());
        let Some(label) = label.or_else(|| (!binary.is_empty()).then(|| binary.clone())) else {
          return;
        };
        let identity = if !app_id.is_empty() {
          &app_id
        } else if !binary.is_empty() {
          &binary
        } else {
          &label
        };
        let id = application_id(identity);
        // Resolve monitors only for this worker's App; unrelated sink churn cannot interrupt it.
        if selected.as_ref().is_some_and(|selected| selected != &id) {
          return;
        }
        collected.borrow_mut().push(Playback {
          index: info.index,
          sink: info.sink,
          corked: info.corked,
          id,
          label,
          process,
          map: info.channel_map,
          monitor_map: info.channel_map,
          mono_to_stereo: false,
        });
      });
    self.wait_operation(&mut op, stopped)?;
    let mut result = std::mem::take(&mut *rows.borrow_mut());
    retain_monitored_playback(&mut result, |sink| {
      let monitor = self.monitor_name(sink, stopped)?;
      self.channel_map(&monitor, stopped)
    });
    Ok(result)
  }

  fn monitor_name(&mut self, sink: u32, stopped: &impl Fn() -> bool) -> Result<String, String> {
    let name = Rc::new(RefCell::new(None));
    let result = name.clone();
    let mut op = self
      .context
      .introspect()
      .get_sink_info_by_index(sink, move |entry| {
        if let ListResult::Item(info) = entry {
          *result.borrow_mut() = info.monitor_source_name.as_ref().map(ToString::to_string);
        }
      });
    self.wait_operation(&mut op, stopped)?;
    let result = name.borrow_mut().take();
    result.ok_or_else(|| "The application's playback sink has no monitor source.".into())
  }

  pub(super) fn channel_map(
    &mut self,
    source: &str,
    stopped: &impl Fn() -> bool,
  ) -> Result<channelmap::Map, String> {
    let map = Rc::new(RefCell::new(None));
    let result = map.clone();
    let mut op = self
      .context
      .introspect()
      .get_source_info_by_name(source, move |entry| {
        if let ListResult::Item(info) = entry {
          *result.borrow_mut() = Some(info.channel_map);
        }
      });
    self.wait_operation(&mut op, stopped)?;
    let result = map.borrow_mut().take();
    result.ok_or_else(|| "PulseAudio capture source is unavailable.".into())
  }
}

#[derive(Clone)]
struct Playback {
  index: u32,
  sink: u32,
  corked: bool,
  id: String,
  label: String,
  process: u32,
  map: channelmap::Map,
  monitor_map: channelmap::Map,
  mono_to_stereo: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CaptureApplication {
  id: String,
  label: String,
  process_id: u32,
  process_ids: Vec<u32>,
  window_title: String,
  capture_roles: Vec<String>,
}

fn application_id(identity: &str) -> String {
  let mut id = String::from("app-");
  for byte in &Sha256::digest(format!("linux:{}", identity.trim().to_lowercase()))[..16] {
    use std::fmt::Write;
    let _ = write!(id, "{byte:02x}");
  }
  id
}

pub(crate) fn is_application_id(value: &str) -> bool {
  value.len() == 36
    && value.starts_with("app-")
    && value.as_bytes()[4..].iter().all(u8::is_ascii_hexdigit)
}

pub(crate) fn list_capture_applications() -> Result<Vec<CaptureApplication>, String> {
  let stopped = || false;
  let mut applications = BTreeMap::new();
  let playback = Server::open(&stopped)?.playback(&stopped, None)?;
  for item in &playback {
    let app = applications
      .entry(item.id.clone())
      .or_insert_with(|| CaptureApplication {
        id: item.id.clone(),
        label: item.label.clone(),
        process_id: item.process,
        process_ids: Vec::new(),
        window_title: String::new(),
        capture_roles: application_roles(&playback, &item.id),
      });
    app.process_ids.push(item.process);
  }
  let mut applications = applications.into_values().collect::<Vec<_>>();
  for app in &mut applications {
    app.process_ids.sort_unstable();
    app.process_ids.dedup();
    app.process_id = app.process_ids[0];
  }
  applications.sort_by_cached_key(|app| app.label.to_lowercase());
  Ok(applications)
}

fn application_positions(playback: &[Playback], id: &str) -> Vec<channelmap::Position> {
  let mut positions: Vec<_> = playback
    .iter()
    .filter(|row| row.id == id)
    .flat_map(|row| row.map.get().iter().copied())
    .collect();
  positions.sort_unstable_by_key(|position| *position as u32);
  positions.dedup();
  positions
}

fn application_roles(playback: &[Playback], id: &str) -> Vec<String> {
  let present = super::source_layout::pulse_roles(
    &application_positions(playback, id)
      .iter()
      .map(|p| *p as u32)
      .collect::<Vec<_>>(),
  );
  // A stable role order lets streams with different native orders share one application.
  let roles: Vec<_> = crate::dsp::channel_layouts::roles()
    .iter()
    .filter(|role| role.id != "generic" && present.contains(&role.id))
    .map(|role| role.id.clone())
    .collect();
  crate::dsp::channel_layouts::layouts()
    .iter()
    .find(|layout| {
      layout.roles.len() == roles.len() && layout.roles.iter().all(|r| roles.contains(r))
    })
    .map_or(roles.clone(), |layout| layout.roles.clone())
}

fn application_indices(
  roles: &[String],
  positions: &[channelmap::Position],
  playback: &Playback,
) -> Vec<Option<usize>> {
  // Resolve rear/side aliases once across every stream belonging to this App.
  let source =
    super::source_layout::pulse_roles(&positions.iter().map(|p| *p as u32).collect::<Vec<_>>());
  roles
    .iter()
    .map(|role| {
      source
        .iter()
        .position(|native| native == role)
        .and_then(|i| {
          let position = positions[i];
          if !playback.map.get().contains(&position) {
            return None;
          }
          playback
            .monitor_map
            .get()
            .iter()
            .position(|native| *native == position)
        })
    })
    .collect()
}

fn retain_monitored_playback(
  rows: &mut Vec<Playback>,
  mut resolve: impl FnMut(u32) -> Result<channelmap::Map, String>,
) {
  rows.retain_mut(|row| {
    let sink_map = match resolve(row.sink) {
      Ok(map) => map,
      Err(error) => {
        log::debug!("PulseAudio playback monitor disappeared: {error}");
        return false;
      }
    };
    // Preserve the former server-remixed Stereo capture for native Mono playback
    // when the monitor has no Mono track. Never invent surround source lanes.
    if row.map.get() == [channelmap::Position::Mono]
      && !sink_map.get().contains(&channelmap::Position::Mono)
      && sink_map.get().contains(&channelmap::Position::FrontLeft)
      && sink_map.get().contains(&channelmap::Position::FrontRight)
    {
      row.map.init_stereo();
      row.monitor_map.init_stereo();
      row.mono_to_stereo = true;
      return true;
    }
    row.monitor_map = sink_map;
    // Retain positions, not independently interpreted source/monitor role aliases.
    let positions: Vec<_> = row
      .map
      .get()
      .iter()
      .copied()
      .filter(|position| sink_map.get().contains(position))
      .collect();
    row.map.set_len(positions.len() as u8);
    row.map.get_mut().copy_from_slice(&positions);
    true
  });
}

struct Recording {
  stream: Stream,
  channels: usize,
  next_frame: Option<u64>,
  last_read: Instant,
}

impl Recording {
  fn open(
    server: &mut Server,
    source: &str,
    map: channelmap::Map,
    selected: Option<u32>,
  ) -> Result<Self, String> {
    let channels = map.len();
    let spec = Spec {
      format: sample::Format::FLOAT32NE,
      rate: MIX_SAMPLE_RATE,
      channels,
    };
    let mut stream = Stream::new(&mut server.context, "PLVS Mix", &spec, Some(&map))
      .ok_or("Could not create a PulseAudio record stream.")?;
    if let Some(index) = selected {
      stream
        .set_monitor_stream(index)
        .map_err(|error| format!("{error}"))?;
    }
    let mut flags = stream::FlagSet::AUTO_TIMING_UPDATE
      | stream::FlagSet::DONT_MOVE
      | stream::FlagSet::ADJUST_LATENCY;
    if selected.is_none() {
      flags |= stream::FlagSet::NO_REMIX_CHANNELS;
    }
    let attr = BufferAttr {
      maxlength: (MIX_SAMPLE_RATE / 5) * 4 * u32::from(channels),
      fragsize: (MIX_SAMPLE_RATE / 100) * 4 * u32::from(channels),
      ..BufferAttr::default()
    };
    stream
      .connect_record(Some(source), Some(&attr), flags)
      .map_err(|error| format!("{error}"))?;
    Ok(Self {
      stream,
      channels: usize::from(channels),
      next_frame: None,
      last_read: Instant::now(),
    })
  }

  fn read(&mut self, member: &Member<'_>) -> Result<Option<(u64, Vec<f32>)>, String> {
    let before = self.stream.get_state();
    if !matches!(before, stream::State::Creating | stream::State::Ready) {
      return Err("PulseAudio Mix capture stream disconnected.".into());
    }
    if before == stream::State::Creating {
      return Ok(None);
    }
    let timing = self.stream.get_latency().ok();
    let readable = self.stream.readable_size().unwrap_or(0) / (4 * self.channels);
    if readable == 0 {
      return Ok(None);
    }
    let now =
      monotonic_ticks().inspect_err(|_| member.record_drop(MixDropStage::InvalidTimestamp))?;
    let end = now
      + match timing {
        Some(Latency::Negative(value)) => value.0 * 10,
        _ => 0,
      };
    let latency = match timing {
      Some(Latency::Positive(value)) => value.0 * 10,
      Some(_) => 0,
      None => frames_to_ticks(readable as u64),
    };
    let estimated = ticks_to_frames(end.saturating_sub(latency));
    let start = self
      .next_frame
      .filter(|_| self.last_read.elapsed() < Duration::from_millis(200))
      .unwrap_or(estimated);
    let samples = match self.stream.peek().map_err(|error| format!("{error}"))? {
      PeekResult::Empty => return Ok(None),
      PeekResult::Hole(bytes) => vec![0.0; bytes / 4],
      PeekResult::Data(bytes) => bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&value| f32::from_ne_bytes(value))
        .collect(),
    };
    self.stream.discard().map_err(|error| format!("{error}"))?;
    self.last_read = Instant::now();
    self.next_frame = Some(start + (samples.len() / self.channels) as u64);
    Ok(Some((start, samples)))
  }
}

fn monotonic_ticks() -> Result<u64, String> {
  let mut now = libc::timespec {
    tv_sec: 0,
    tv_nsec: 0,
  };
  if unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut now) } != 0 {
    return Err("Linux monotonic capture clock is unavailable.".into());
  }
  Ok(now.tv_sec as u64 * TICKS_PER_SECOND + now.tv_nsec as u64 / 100)
}

fn frames_to_ticks(frames: u64) -> u64 {
  frames * TICKS_PER_SECOND / u64::from(MIX_SAMPLE_RATE)
}

fn ticks_to_frames(ticks: u64) -> u64 {
  (ticks * u64::from(MIX_SAMPLE_RATE) + TICKS_PER_SECOND / 2) / TICKS_PER_SECOND
}

fn capture(member: Member<'_>, retry: bool, startup_deadline: Option<Instant>) {
  let mut startup_deadline = startup_deadline;
  while !member.stopped() {
    let result = match &member.source {
      Source::Application(id) => match capture_application(&member, id, !retry, startup_deadline) {
        Ok(true) if !retry => {
          startup_deadline = None;
          continue;
        }
        Ok(_) => Ok(()),
        Err(error) => Err(error),
      },
      Source::Input(input) => capture_device(&member, &input.id, None, &input.channels),
      Source::Output(id, roles) => capture_device(&member, id, Some(roles), &[]),
    };
    member.set_ready(false);
    if let Err(error) = result {
      log::debug!("PulseAudio Mix member unavailable: {error}");
    }
    // Loss or an incompatible binding ends the standalone meter session. Compatible
    // stream-list edits above retain a continuously available source and measurement.
    if !retry {
      while !member.stopped() {
        std::thread::sleep(Duration::from_millis(100));
      }
      return;
    }
    for _ in 0..5 {
      if member.stopped() {
        return;
      }
      std::thread::sleep(Duration::from_millis(100));
    }
  }
}

fn capture_device(
  member: &Member<'_>,
  id: &str,
  roles: Option<&[String]>,
  selected: &[u16],
) -> Result<(), String> {
  let (device, config) = resolve_device(id)?;
  let plan = device_plan(&device, config.channels(), roles.is_some());
  if roles.is_some() && plan.roles.as_deref() != roles {
    return Err("Mix playback device channel mapping has changed.".into());
  }
  let indices = if roles.is_some() {
    plan.indices
  } else {
    selected.iter().map(|&index| usize::from(index)).collect()
  };
  let source = device.id().map_err(|error| error.to_string())?;
  let stopped = || member.stopped();
  let mut server = Server::open(&stopped)?;
  let map = server.channel_map(source.id(), &stopped)?;
  if indices.iter().any(|&index| index >= usize::from(map.len())) {
    return Err("Mix input channel disappeared.".into());
  }
  let mut recording = Recording::open(&mut server, source.id(), map, None)?;
  let mut activity = Instant::now();
  while !stopped() {
    server.pump()?;
    if let Some((start, pcm)) = recording.read(member)? {
      let frames = pcm
        .chunks_exact(recording.channels)
        .map(|frame| member.project(indices.iter().map(|&index| frame[index])))
        .collect();
      member.send(None, frames_to_ticks(start), None, frames);
      member.set_ready(true);
      activity = Instant::now();
    } else if activity.elapsed() >= Duration::from_secs(5) {
      return Err("Mix input stopped delivering PCM.".into());
    } else {
      std::thread::sleep(POLL);
    }
  }
  Ok(())
}

fn has_monitored_roles(row: &Playback) -> bool {
  super::source_layout::pulse_roles(&row.map.get().iter().map(|p| *p as u32).collect::<Vec<_>>())
    .iter()
    .any(|role| role != "generic")
}

fn compatible_stream_change(initial: &[Playback], current: &[Playback], id: &str) -> bool {
  let same_scope = |a: &Playback, b: &Playback| {
    a.sink == b.sink
      && a
        .map
        .get()
        .iter()
        .all(|position| b.map.get().contains(position))
      && b
        .map
        .get()
        .iter()
        .all(|position| a.map.get().contains(position))
      && a.monitor_map.get() == b.monitor_map.get()
      && a.mono_to_stereo == b.mono_to_stereo
  };
  !current.is_empty()
    && application_roles(initial, id) == application_roles(current, id)
    && initial.iter().map(|s| s.process).collect::<BTreeSet<_>>()
      == current.iter().map(|s| s.process).collect::<BTreeSet<_>>()
    && current
      .iter()
      .all(|s| initial.iter().any(|old| same_scope(old, s)))
    // A surviving stream must retain its own binding.
    && current.iter().all(|s| initial.iter().all(|old| old.index != s.index || same_scope(old, s)))
    && current.iter().any(|s| {
      initial
        .iter()
        .any(|old| old.index == s.index && same_scope(old, s))
    })
}

fn compatible_removed_stream(
  initial: &[Playback],
  current: &[Playback],
  id: &str,
  failed: u32,
  ready: &[u32],
) -> bool {
  !current.iter().any(|stream| stream.index == failed)
    && current.iter().any(|stream| ready.contains(&stream.index))
    && compatible_stream_change(initial, current, id)
}

fn capture_application(
  member: &Member<'_>,
  id: &str,
  complete_binding: bool,
  startup_deadline: Option<Instant>,
) -> Result<bool, String> {
  let deadline = startup_deadline.unwrap_or_else(|| Instant::now() + Duration::from_secs(5));
  let binding_pending = Cell::new(complete_binding);
  let stopped = || member.stopped() || (binding_pending.get() && Instant::now() >= deadline);
  let mut server = Server::open(&stopped)?;
  let targets = |server: &mut Server| {
    let mut streams = server
      .playback(&stopped, Some(id))?
      .into_iter()
      .filter(|row| row.id == id && has_monitored_roles(row))
      .collect::<Vec<_>>();
    streams.sort_unstable_by_key(|stream| stream.index);
    Ok::<_, String>(streams)
  };
  let initial = targets(&mut server)?;
  if initial.is_empty() {
    return Err("The Mix application has no playback streams.".into());
  }
  let roles = application_roles(&initial, id);
  let positions = application_positions(&initial, id);
  let layout_matches = member.application_roles.map_or_else(
    || roles == ["L", "R"] && member.routes.len() == 2,
    |expected| expected == roles.as_slice(),
  );
  if !super::capture::valid_mix_roles(&roles) || !layout_matches {
    return Err("The application capture layout has changed or is unavailable.".into());
  }
  let target_key = |stream: &Playback| {
    (
      stream.index,
      stream.sink,
      stream
        .map
        .get()
        .iter()
        .map(|p| *p as u32)
        .collect::<Vec<_>>(),
      stream
        .monitor_map
        .get()
        .iter()
        .map(|p| *p as u32)
        .collect::<Vec<_>>(),
      stream.mono_to_stereo,
    )
  };
  let mut recordings = Vec::new();
  for target in &initial {
    let monitor = server.monitor_name(target.sink, &stopped)?;
    recordings.push(Recording::open(
      &mut server,
      &monitor,
      target.monitor_map,
      Some(target.index),
    )?);
  }
  let mut interval = Instant::now();
  let mut activity = vec![Instant::now(); recordings.len()];
  let mut was_ready = false;
  while !stopped() {
    server.pump()?;
    let ready = recordings
      .iter()
      .all(|stream| stream.stream.get_state() == stream::State::Ready);
    if binding_pending.get() && !ready && Instant::now() >= deadline {
      return Err("The application recorders did not finish binding.".into());
    }
    let publish = !complete_binding || (was_ready && ready);
    let mut read_error = None;
    'recorders: for ((target, recorder), last_pcm) in
      initial.iter().zip(&mut recordings).zip(&mut activity)
    {
      let indices = application_indices(&roles, &positions, target);
      loop {
        let packet = match recorder.read(member) {
          Ok(packet) => packet,
          Err(error) => {
            read_error = Some((target.index, error));
            break 'recorders;
          }
        };
        let Some((start, frames)) = packet else { break };
        *last_pcm = Instant::now();
        // Drain pre-binding buffers without feeding native accumulators. The first
        // completely ready iteration also drains so earlier partial audio cannot leak.
        if !publish {
          continue;
        }
        let routed = frames
          .chunks_exact(recorder.channels)
          .map(|frame| member.project(indices.iter().map(|index| index.map_or(0.0, |i| frame[i]))))
          .collect();
        member.send(Some(target.index), frames_to_ticks(start), None, routed);
      }
    }
    if let Some((failed, error)) = read_error {
      // Pulse can disconnect a removed stream's recorder before the periodic inventory
      // check. Classify the removal through the same scope guard while an old recorder
      // is still Ready; other recorder failures remain terminal for standalone capture.
      let current = targets(&mut server)?;
      let ready = initial
        .iter()
        .zip(&recordings)
        .filter(|(_, recorder)| recorder.stream.get_state() == stream::State::Ready)
        .map(|(stream, _)| stream.index)
        .collect::<Vec<_>>();
      if compatible_removed_stream(&initial, &current, id, failed, &ready) {
        return Ok(true);
      }
      return Err(error);
    }
    was_ready = ready;
    // Pending is distinct from failure for standalone startup. No unavailable
    // event may precede healthy initial PCM merely because binding takes time.
    if ready {
      binding_pending.set(false);
      member.set_ready(true);
    }
    if interval.elapsed() >= Duration::from_millis(500) && !binding_pending.get() {
      interval = Instant::now();
      let current = targets(&mut server)?;
      if initial
        .iter()
        .map(target_key)
        .ne(current.iter().map(target_key))
      {
        return Ok(compatible_stream_change(&initial, &current, id));
      }
      for ((stream, last_pcm), recorder) in current.iter().zip(&mut activity).zip(&recordings) {
        if stream.corked {
          // A paused playback stream is present but is not expected to deliver PCM.
          *last_pcm = Instant::now();
        } else if last_pcm.elapsed() >= Duration::from_secs(5)
          && recorder.stream.readable_size().unwrap_or(0) == 0
        {
          // Inventory pumps Pulse too: queued PCM must be drained on the next
          // iteration before elapsed query time can be interpreted as a stall.
          return Err("A Mix application record stream delivered no PCM.".into());
        }
      }
    }
    std::thread::sleep(POLL);
  }
  Ok(false)
}

pub(crate) fn start_mix(
  sources: MixSources,
  frame_subscribers: FrameSubscribers,
  app: AppHandle,
  dialogue_gating: Arc<Mutex<bool>>,
  dialogue_vad_engine: Arc<Mutex<VadEngineKind>>,
  measured_pcm: Arc<MeasuredPcmSubscriptions>,
) -> Result<Box<dyn AudioCaptureSession>, String> {
  live_mix::start(
    sources,
    |member| capture(member, true, None),
    frame_subscribers,
    app,
    dialogue_gating,
    dialogue_vad_engine,
    measured_pcm,
  )
}

pub(crate) fn start_application(
  id: String,
  frame_subscribers: FrameSubscribers,
  app: AppHandle,
  dialogue_gating: Arc<Mutex<bool>>,
  dialogue_vad_engine: Arc<Mutex<VadEngineKind>>,
  measured_pcm: Arc<MeasuredPcmSubscriptions>,
) -> Result<Box<dyn AudioCaptureSession>, String> {
  if !is_application_id(&id) {
    return Err("Invalid capture application ID.".into());
  }
  let transient = |_| "The application capture service is temporarily unavailable.".to_owned();
  let deadline = Instant::now() + Duration::from_secs(5);
  let expired = || Instant::now() >= deadline;
  let playback = Server::open(&expired)
    .map_err(transient)?
    .playback(&expired, Some(&id))
    .map_err(transient)?;
  let roles = application_roles(&playback, &id);
  if !super::capture::valid_mix_roles(&roles) {
    return Err("The application has no supported capture roles.".into());
  }
  let routing = super::capture::MixRouting {
    routes: [(
      id.clone(),
      (0..roles.len()).map(|i| vec![(i, 1.0)]).collect(),
    )]
    .into(),
    application_roles: [(id.clone(), roles.clone())].into(),
    roles,
    output_roles: None,
    application_channels: None,
  };
  live_mix::start(
    MixSources {
      standalone_application: true,
      applications: vec![id],
      inputs: Vec::new(),
      output: None,
      routing,
    },
    move |member| capture(member, false, Some(deadline)),
    frame_subscribers,
    app,
    dialogue_gating,
    dialogue_vad_engine,
    measured_pcm,
  )
}

#[cfg(any(feature = "capture-harness", test))]
fn validate_fixture_identity(
  owner: u32,
  player: u32,
  actual_player: u32,
  app_id: &str,
  sink: &str,
) -> Result<(), String> {
  let sink_prefix = format!("plvs_multichannel_{owner}");
  if owner == 0
    || player == 0
    || actual_player != player
    || !app_id.starts_with(&format!("org.plvs.multichannel.{owner}."))
    || !(sink == sink_prefix || sink.starts_with(&format!("{sink_prefix}_")))
  {
    return Err("Refusing to move a stream or sink outside the invoking fixture namespace.".into());
  }
  Ok(())
}

/// Test-only routing: keep the moving Pulse client alive until an independent client confirms
/// the actual sink. PipeWire can acknowledge MOVE before its routing metadata has settled.
#[cfg(feature = "capture-harness")]
pub(crate) fn move_fixture_stream(args: &[String]) -> Result<serde_json::Value, String> {
  let [input, player, sink_name] = args else {
    return Err(
      "Usage: pulse-move-fixture <sink-input-index> <player-pid> <fixture-sink-name>".into(),
    );
  };
  let input = input
    .parse::<u32>()
    .map_err(|_| "Invalid fixture stream index.")?;
  let player = player
    .parse::<u32>()
    .map_err(|_| "Invalid fixture player PID.")?;
  if input == u32::MAX {
    return Err("Invalid fixture stream index.".into());
  }
  let lease_path =
    std::env::var("PLVS_CAPTURE_RIG_LEASE").map_err(|_| "A held capture rig lease is required.")?;
  let lease: serde_json::Value =
    serde_json::from_str(&std::fs::read_to_string(lease_path).map_err(|e| e.to_string())?)
      .map_err(|e| e.to_string())?;
  let owner = unsafe { libc::getppid() } as u32;
  if owner == 0 || lease["pid"].as_u64() != Some(u64::from(owner)) {
    return Err("The capture rig lease does not belong to the invoking script.".into());
  }
  let status =
    std::fs::read_to_string(format!("/proc/{player}/status")).map_err(|e| e.to_string())?;
  let parent = status.lines().find_map(|line| {
    line
      .strip_prefix("PPid:")
      .and_then(|v| v.trim().parse::<u32>().ok())
  });
  if parent != Some(owner) {
    return Err("The fixture player is not owned by the invoking script.".into());
  }
  fn inspect(server: &mut Server, input: u32) -> Result<(u32, u32, String), String> {
    let value = Rc::new(RefCell::new(None));
    let result = value.clone();
    let mut op = server
      .context
      .introspect()
      .get_sink_input_info(input, move |row| {
        if let ListResult::Item(info) = row {
          let pid = info
            .proplist
            .get_str("application.process.id")
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
          let id = info
            .proplist
            .get_str("application.id")
            .unwrap_or_default()
            .to_string();
          *result.borrow_mut() = Some((pid, info.sink, id));
        }
      });
    server.wait_operation(&mut op, &|| false)?;
    let result = value.borrow_mut().take();
    result.ok_or_else(|| "The fixture playback stream disappeared.".into())
  }
  let mut mover = Server::open(&|| false)?;
  let (actual_player, _, app_id) = inspect(&mut mover, input)?;
  validate_fixture_identity(owner, player, actual_player, &app_id, sink_name)?;
  let target = Rc::new(RefCell::new(None));
  let result = target.clone();
  let mut op = mover
    .context
    .introspect()
    .get_sink_info_by_name(sink_name, move |row| {
      if let ListResult::Item(info) = row {
        *result.borrow_mut() = Some(info.index);
      }
    });
  mover.wait_operation(&mut op, &|| false)?;
  drop(op);
  let target = target
    .borrow_mut()
    .take()
    .ok_or_else(|| "The fixture target sink disappeared.".to_string())?;
  let accepted = Rc::new(RefCell::new(false));
  let result = accepted.clone();
  let mut op = mover.context.introspect().move_sink_input_by_index(
    input,
    target,
    Some(Box::new(move |ok| *result.borrow_mut() = ok)),
  );
  mover.wait_operation(&mut op, &|| false)?;
  drop(op);
  if !*accepted.borrow() {
    return Err("The audio server rejected the fixture move.".into());
  }
  let mut observer = Server::open(&|| false)?;
  let start = Instant::now();
  loop {
    mover.pump()?;
    let (actual_player, actual_sink, app_id) = inspect(&mut observer, input)?;
    validate_fixture_identity(owner, player, actual_player, &app_id, sink_name)?;
    if actual_sink == target {
      mover.context.disconnect();
      observer.context.disconnect();
      return Ok(
        serde_json::json!({"inputIndex":input,"playerPid":player,"sinkIndex":target,"confirmedBySeparateClient":true}),
      );
    }
    if start.elapsed() >= Duration::from_secs(10) {
      return Err(format!(
        "Fixture move did not settle: expected sink {target}, observed {actual_sink}."
      ));
    }
    std::thread::sleep(Duration::from_millis(10));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn playback(id: &str, positions: &[channelmap::Position]) -> Playback {
    let mut map = channelmap::Map::default();
    map.set_len(positions.len() as u8);
    map.get_mut().copy_from_slice(positions);
    Playback {
      index: 1,
      sink: 1,
      corked: true,
      id: id.into(),
      label: "Fixture".into(),
      process: 1,
      map,
      monitor_map: map,
      mono_to_stereo: false,
    }
  }

  #[test]
  fn recorder_disconnect_preserves_only_a_confirmed_compatible_removal() {
    use channelmap::Position::*;
    let first = playback("app", &[FrontLeft, FrontRight]);
    let mut second = first.clone();
    second.index += 1;
    let original = [first.clone(), second.clone()];
    let remaining = std::slice::from_ref(&first);
    assert!(compatible_removed_stream(
      &original,
      remaining,
      "app",
      second.index,
      &[first.index]
    ));
    assert!(!compatible_removed_stream(
      &original,
      remaining,
      "app",
      first.index,
      &[first.index]
    ));
    assert!(!compatible_removed_stream(
      &original,
      remaining,
      "app",
      second.index,
      &[]
    ));
    assert!(!compatible_removed_stream(
      &original,
      &original,
      "app",
      second.index,
      &[first.index]
    ));
  }

  #[test]
  fn compatible_rebinding_rejects_a_surviving_stream_moving_to_another_known_sink() {
    use channelmap::Position::*;
    let first = playback("app", &[FrontLeft, FrontRight]);
    let mut second = first.clone();
    second.index += 1;
    second.sink += 1;
    let mut moved = first.clone();
    moved.sink = second.sink;
    assert!(!compatible_stream_change(
      &[first, second.clone()],
      &[moved, second],
      "app"
    ));
  }

  #[test]
  fn compatible_rebinding_accepts_equivalent_added_stream_position_order() {
    use channelmap::Position::*;
    let first = playback("app", &[FrontLeft, FrontRight]);
    let mut second = first.clone();
    second.index += 1;
    second.map.get_mut().reverse();
    assert!(compatible_stream_change(
      std::slice::from_ref(&first),
      &[first.clone(), second],
      "app"
    ));
  }

  #[test]
  fn same_process_stream_churn_preserves_only_a_continuously_available_scope() {
    use channelmap::Position::*;
    let first = playback("app", &[FrontLeft, FrontRight]);
    let mut second = first.clone();
    second.index += 1;
    assert!(compatible_stream_change(
      std::slice::from_ref(&first),
      &[first.clone(), second.clone()],
      "app"
    ));
    assert!(compatible_stream_change(
      &[first.clone(), second.clone()],
      std::slice::from_ref(&first),
      "app"
    ));
    assert!(!compatible_stream_change(
      std::slice::from_ref(&first),
      std::slice::from_ref(&second),
      "app"
    ));
    second.process += 1;
    assert!(!compatible_stream_change(
      std::slice::from_ref(&first),
      &[first.clone(), second.clone()],
      "app"
    ));
    second.process = first.process;
    second.sink += 1;
    assert!(!compatible_stream_change(
      std::slice::from_ref(&first),
      &[first.clone(), second],
      "app"
    ));
    assert!(!compatible_stream_change(
      std::slice::from_ref(&first),
      &[],
      "app"
    ));
  }

  #[test]
  fn native_application_roles_are_per_app_and_do_not_depend_on_activity() {
    use channelmap::Position::*;
    let stereo = playback("stereo", &[FrontLeft, FrontRight]);
    let wide = playback(
      "wide",
      &[
        FrontLeft,
        FrontRight,
        FrontCenter,
        Lfe,
        RearLeft,
        RearRight,
        SideLeft,
        SideRight,
      ],
    );
    let streams = [stereo, wide];
    assert_eq!(application_roles(&streams, "stereo"), ["L", "R"]);
    assert_eq!(
      application_roles(&streams, "wide"),
      ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"]
    );
    assert!(application_roles(&streams, "missing").is_empty());
  }

  #[test]
  fn grouped_stream_roles_have_a_stable_order_and_unknown_tracks_are_not_speakers() {
    use channelmap::Position::*;
    let streams = [
      playback("app", &[FrontRight]),
      playback("app", &[FrontLeft]),
      playback("other", &[Aux0]),
    ];
    assert_eq!(application_roles(&streams, "app"), ["L", "R"]);
    assert!(application_roles(&streams, "other").is_empty());
  }
  #[test]
  fn a_stereo_stream_in_a_wider_app_never_contributes_server_upmixed_tracks() {
    use channelmap::Position::*;
    let mut stereo = playback("app", &[FrontLeft, FrontRight]);
    let wide = playback(
      "app",
      &[
        FrontLeft,
        FrontRight,
        FrontCenter,
        Lfe,
        RearLeft,
        RearRight,
        SideLeft,
        SideRight,
      ],
    );
    stereo.monitor_map = wide.map;
    let roles = application_roles(&[wide], "app");
    assert_eq!(
      application_indices(&roles, stereo.monitor_map.get(), &stereo),
      [Some(0), Some(1), None, None, None, None, None, None]
    );
  }
  #[test]
  fn rear_only_surround_keeps_rear_positions_on_a_seven_one_monitor() {
    use channelmap::Position::*;
    let mut source = playback(
      "app",
      &[FrontLeft, FrontRight, FrontCenter, Lfe, RearLeft, RearRight],
    );
    source.monitor_map = playback(
      "app",
      &[
        FrontLeft,
        FrontRight,
        FrontCenter,
        Lfe,
        RearLeft,
        RearRight,
        SideLeft,
        SideRight,
      ],
    )
    .map;
    let roles = application_roles(&[playback("app", source.map.get())], "app");
    assert_eq!(roles, ["L", "R", "C", "LFE", "Ls", "Rs"]);
    assert_eq!(
      application_indices(&roles, source.map.get(), &source),
      [Some(0), Some(1), Some(2), Some(3), Some(4), Some(5)]
    );
  }

  #[test]
  fn a_vanished_monitor_does_not_discard_independently_verified_streams() {
    use channelmap::Position::*;
    let mut rows = vec![
      playback("healthy", &[FrontLeft, FrontRight]),
      playback("gone", &[FrontLeft, FrontRight]),
      playback("other", &[FrontLeft, FrontRight]),
    ];
    rows[1].sink = 2;
    retain_monitored_playback(&mut rows, |sink| {
      if sink == 2 {
        Err("sink disappeared".into())
      } else {
        Ok(playback("map", &[FrontLeft, FrontRight]).map)
      }
    });
    assert_eq!(
      rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(),
      ["healthy", "other"]
    );
  }
  #[test]
  fn mixed_five_one_and_seven_one_streams_share_rear_and_side_aliases() {
    use channelmap::Position::*;
    let mut five = playback(
      "app",
      &[FrontLeft, FrontRight, FrontCenter, Lfe, RearLeft, RearRight],
    );
    let seven = playback(
      "app",
      &[
        FrontLeft,
        FrontRight,
        FrontCenter,
        Lfe,
        RearLeft,
        RearRight,
        SideLeft,
        SideRight,
      ],
    );
    five.monitor_map = seven.map;
    let streams = [five, seven];
    let positions = application_positions(&streams, "app");
    let roles = application_roles(&streams, "app");
    assert_eq!(roles, ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"]);
    assert_eq!(
      application_indices(&roles, &positions, &streams[0]),
      [
        Some(0),
        Some(1),
        Some(2),
        Some(3),
        Some(4),
        Some(5),
        None,
        None
      ]
    );
    assert_eq!(
      application_indices(&roles, &positions, &streams[1]),
      [
        Some(0),
        Some(1),
        Some(2),
        Some(3),
        Some(4),
        Some(5),
        Some(6),
        Some(7)
      ]
    );
  }
  #[test]
  fn fixture_routing_refuses_foreign_players_and_targets() {
    assert!(validate_fixture_identity(
      123,
      456,
      456,
      "org.plvs.multichannel.123.0",
      "plvs_multichannel_123_stereo"
    )
    .is_ok());
    for (pid, app, sink) in [
      (457, "org.plvs.multichannel.123.0", "plvs_multichannel_123"),
      (456, "org.plvs.multichannel.1234.0", "plvs_multichannel_123"),
      (456, "org.plvs.multichannel.123.0", "alsa_output.speakers"),
      (456, "org.plvs.multichannel.123.0", "plvs_multichannel_1234"),
    ] {
      assert!(validate_fixture_identity(123, 456, pid, app, sink).is_err());
    }
  }

  #[test]
  fn generic_only_streams_do_not_enter_capture_activity() {
    use channelmap::Position::*;
    assert!(!has_monitored_roles(&playback("app", &[Aux0, Aux1])));
    assert!(!has_monitored_roles(&playback("app", &[])));
    assert!(has_monitored_roles(&playback(
      "app",
      &[FrontLeft, FrontRight]
    )));
    assert!(has_monitored_roles(&playback(
      "app",
      &[RearLeft, RearRight]
    )));
  }

  #[test]
  fn mono_playback_uses_server_stereo_remix_when_the_monitor_has_no_mono_track() {
    use channelmap::Position::*;
    let mut rows = vec![playback("app", &[Mono])];
    retain_monitored_playback(&mut rows, |_| {
      Ok(playback("monitor", &[FrontLeft, FrontRight]).map)
    });
    assert!(rows[0].mono_to_stereo);
    assert_eq!(application_roles(&rows, "app"), ["L", "R"]);
    assert_eq!(rows[0].monitor_map.get(), &[FrontLeft, FrontRight]);
    let mut native = vec![playback("app", &[Mono])];
    retain_monitored_playback(&mut native, |_| Ok(playback("monitor", &[Mono]).map));
    assert!(!native[0].mono_to_stereo);
    assert_eq!(application_roles(&native, "app"), ["M"]);
    let mut auxiliary = vec![playback("app", &[Mono])];
    retain_monitored_playback(&mut auxiliary, |_| {
      Ok(playback("monitor", &[Aux0, Aux1]).map)
    });
    assert!(!auxiliary[0].mono_to_stereo);
    assert!(application_roles(&auxiliary, "app").is_empty());
  }
}

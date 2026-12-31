//! The link session against a stand-in display: the same bytes both ways, without a port.

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

use ciborium::Value;

use super::super::message::{field, int, int_map, uint, Envelope};
use super::*;

#[test]
fn usb_discovery_requires_the_exact_product_and_rejects_programming_ports() {
  let small = Some("Guition ESP32-P4 7\"");
  let large = Some("Guition ESP32-P4 10.1\"");
  assert_eq!(
    usb_model(0x303a, 0x4001, small),
    Some("guition-jc1060p470c-i-w-y-lcd2")
  );
  assert_eq!(
    usb_model(0x303a, 0x4001, large),
    Some("guition-jc8012p4a1c-i-w-y-lcd2")
  );
  for ambiguous in [
    None,
    Some("Espressif Device"),
    Some("USB Serial Device"),
    Some("Guition ESP32-P4 7"),
    Some("Guition ESP32-P4 10\""),
  ] {
    assert_eq!(usb_model(0x303a, 0x4001, ambiguous), None);
  }
  assert_eq!(usb_model(0x303a, 0x1001, None), None);
  assert_eq!(usb_model(0x303a, 0x1001, small), None);
  assert_eq!(usb_model(0x1a86, 0x4001, large), None);
}

#[test]
fn cancelled_worker_cannot_open_a_port_after_enumeration() {
  let port_opening = PortOpening::default();
  let (enumerating, enumerated) = mpsc::channel();
  let (finish, finish_enumeration) = mpsc::channel();
  std::thread::scope(|scope| {
    let port_opening = &port_opening;
    let worker = scope.spawn(move || {
      enumerating.send(()).unwrap();
      finish_enumeration.recv().unwrap();
      port_opening.claim(|| panic!("Cancelled worker opened its old port"))
    });
    enumerated.recv().unwrap();
    port_opening.cancel();
    finish.send(()).unwrap();
    assert_eq!(worker.join().unwrap(), None::<()>);
  });
  assert_eq!(
    PortOpening::default().claim(|| "new port"),
    Some("new port")
  );
}

#[derive(Default)]
struct Cable {
  to_host: VecDeque<u8>,
  to_display: Vec<u8>,
  unplugged: bool,
  write_fails: bool,
}

struct FakeWire(Arc<Mutex<Cable>>);

impl Read for FakeWire {
  fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
    let mut cable = self.0.lock().unwrap();
    if cable.unplugged {
      return Err(ErrorKind::BrokenPipe.into());
    }
    if cable.to_host.is_empty() {
      return Err(ErrorKind::TimedOut.into());
    }
    let n = buffer.len().min(cable.to_host.len());
    for (to, from) in buffer.iter_mut().zip(cable.to_host.drain(..n)) {
      *to = from;
    }
    Ok(n)
  }
}

impl Write for FakeWire {
  fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
    let mut cable = self.0.lock().unwrap();
    if cable.unplugged || cable.write_fails {
      return Err(ErrorKind::BrokenPipe.into());
    }
    cable.to_display.extend_from_slice(bytes);
    Ok(bytes.len())
  }

  fn flush(&mut self) -> std::io::Result<()> {
    Ok(())
  }
}

#[derive(Clone, Default)]
struct Events(Arc<Mutex<Vec<LinkEvent>>>);

impl Sink for Events {
  fn emit(&self, event: LinkEvent) {
    self.0.lock().unwrap().push(event);
  }
}

/// Both ends: the session under test, and the display's side of the cable.
struct Rig {
  session: Session,
  cable: Arc<Mutex<Cable>>,
  commands: Sender<Command>,
  received: Receiver<Command>,
  events: Events,
  reader: FrameReader,
  conn: Option<u64>,
}

fn request_shot(rig: &Rig) -> Receiver<Result<super::super::DisplayFrame, String>> {
  let (result, rx) = mpsc::channel();
  rig
    .commands
    .send(Command::Screenshot {
      connection_id: rig.conn.unwrap(),
      deadline: Instant::now() + Duration::from_secs(5),
      result,
    })
    .unwrap();
  rx
}

fn shot_hello(
  model: &str,
  width: u64,
  height: u64,
  enabled: bool,
  rotation: u64,
) -> Vec<(u64, Value)> {
  vec![
    (2, Value::Text(model.into())),
    (4, Value::Array(vec![int(width), int(height)])),
    (28, Value::Bool(enabled)),
    (29, int(rotation)),
  ]
}

fn shot_chunk(seq: u64, offset: u64, byte: u8, len: usize) -> Value {
  int_map(vec![
    (0, int(seq)),
    (1, int(offset)),
    (2, Value::Bytes(vec![byte; len])),
  ])
}

#[test]
fn display_shot_requires_the_matching_model_resolution_and_rotation() {
  let mut missing_rotation = shot_hello(GUITION_7, 1024, 600, true, 0);
  missing_rotation.pop();
  for fields in [
    vec![],
    missing_rotation,
    shot_hello(GUITION_7, 1024, 600, true, 180),
    shot_hello(GUITION_7, 1024, 600, false, 0),
    shot_hello(GUITION_7, 600, 1024, true, 0),
    shot_hello(GUITION_10, 1024, 600, true, 270),
  ] {
    let mut unsupported = Rig::connected(fields);
    let refused = request_shot(&unsupported);
    assert!(unsupported.tick().is_empty());
    assert!(refused.try_recv().unwrap().is_err());
  }
}

#[test]
fn display_shot_rejects_gaps_timeouts_and_reconnections() {
  let mut rig = Rig::connected(shot_hello(GUITION_7, 1024, 600, true, 0));
  let rx = request_shot(&rig);
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::SCREENSHOT]);
  let request = sent[0].seq;
  rig.say(kind::SCREENSHOT_CHUNK, shot_chunk(request + 1, 0, 55, 3072));
  rig.tick();
  rig.say(kind::SCREENSHOT_CHUNK, shot_chunk(request, 3072, 1, 3072));
  rig.tick();
  assert!(rx.try_recv().unwrap().is_err());

  let timed_out = request_shot(&rig);
  assert_eq!(kinds(&rig.tick()), [kind::SCREENSHOT]);
  rig.session.screenshot.as_mut().unwrap().deadline = Instant::now();
  rig.tick();
  assert_eq!(timed_out.try_recv(), Err(mpsc::TryRecvError::Disconnected));

  let interrupted = request_shot(&rig);
  let request = rig.tick()[0].seq;
  rig.say(kind::SCREENSHOT_CHUNK, shot_chunk(request, 0, 77, 3072));
  rig.tick();
  rig.later(500);
  rig.hello(vec![]);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert_eq!(
    interrupted.try_recv(),
    Err(mpsc::TryRecvError::Disconnected)
  );
  let refused = request_shot(&rig);
  assert!(rig.tick().is_empty());
  assert!(refused.try_recv().unwrap().is_err());
}

#[test]
fn display_shot_assembles_each_native_frame_while_sending_keepalives() {
  for (model, width, height, rotation) in [(GUITION_7, 1024, 600, 0), (GUITION_10, 1280, 800, 270)]
  {
    let mut board = Rig::connected(shot_hello(model, width, height, true, rotation));
    let rx = request_shot(&board);
    let request = board.tick()[0].seq;
    let total = width * height * 2;
    for (i, offset) in (0..total).step_by(3072).enumerate() {
      board.say(
        kind::SCREENSHOT_CHUNK,
        shot_chunk(
          request,
          offset,
          i as u8,
          (total - offset).min(3072) as usize,
        ),
      );
      if i == 20 {
        board.idle(250);
      }
      let sent = board.tick();
      if i == 20 {
        assert_eq!(kinds(&sent), [kind::KEEP_ALIVE]);
      }
    }
    let frame = rx.try_recv().unwrap().unwrap();
    assert_eq!(frame.bytes.len(), total as usize);
    assert_eq!(u64::from(frame.format.clockwise), rotation);
    let native = if rotation == 270 {
      (height, width)
    } else {
      (width, height)
    };
    assert_eq!(
      (
        u64::from(frame.format.native_width),
        u64::from(frame.format.native_height)
      ),
      native
    );
    for (i, bytes) in frame.bytes.chunks(3072).enumerate() {
      assert!(bytes.iter().all(|&byte| byte == i as u8));
    }
  }
}

#[test]
fn guition_10_rejects_padding_on_the_short_final_chunk() {
  let mut rig = Rig::connected(shot_hello(GUITION_10, 1280, 800, true, 270));
  let rx = request_shot(&rig);
  let request = rig.tick()[0].seq;
  for offset in (0..2_048_000).step_by(3072) {
    rig.say(kind::SCREENSHOT_CHUNK, shot_chunk(request, offset, 0, 3072));
    rig.tick();
  }
  assert!(rx.try_recv().unwrap().is_err());
}

impl Rig {
  fn new() -> Self {
    let cable = Arc::new(Mutex::new(Cable::default()));
    let (commands, received) = mpsc::channel();
    Rig {
      session: Session::new(
        Box::new(FakeWire(cable.clone())),
        Port {
          name: "fake".into(),
          serial: "94:A9".into(),
          model: GUITION_7,
        },
        "PLVS test".into(),
        Recorder::default(),
      ),
      cable,
      commands,
      received,
      events: Events::default(),
      reader: FrameReader::default(),
      conn: None,
    }
  }

  fn connected(extra: Vec<(u64, Value)>) -> Self {
    let mut rig = Rig::new();
    if extra
      .iter()
      .any(|(key, value)| *key == 2 && value.as_text() == Some(GUITION_10))
    {
      rig.session.display.model = GUITION_10;
    }
    rig.hello(extra);
    let welcome = rig.tick();
    assert_eq!(kinds(&welcome), [kind::WELCOME]);
    rig.events.0.lock().unwrap().clear();
    rig
  }

  /// What the display sends, as its frames.
  fn say(&mut self, kind: u64, body: Value) {
    let bytes = frame(&message::encode(kind, 0, self.conn, body));
    self.cable.lock().unwrap().to_host.extend(bytes);
  }

  fn hello(&mut self, extra: Vec<(u64, Value)>) {
    self.conn = None;
    let mut body = vec![(0, int(message::PROTOCOL_VERSION))];
    if !extra.iter().any(|(key, _)| *key == 2) {
      body.push((2, self.session.display.model.into()));
    }
    if !extra.iter().any(|(key, _)| *key == 3) {
      body.push((3, "94:A9".into()));
    }
    if !extra.iter().any(|(key, _)| *key == 11) {
      body.push((11, int(65_536)));
    }
    body.extend(extra);
    self.say(kind::HELLO, int_map(body));
  }

  fn ask(&self, json: serde_json::Value) {
    let outgoing = serde_json::from_value(json).expect("an Outgoing message");
    self
      .commands
      .send(Command::Send(self.conn.unwrap_or_default(), outgoing))
      .unwrap();
  }

  /// One round of the session, and what reached the display.
  fn tick(&mut self) -> Vec<Envelope> {
    assert_eq!(self.session.tick(&self.received, &self.events), Ok(true));
    self.sent()
  }

  fn sent(&mut self) -> Vec<Envelope> {
    let bytes = std::mem::take(&mut self.cable.lock().unwrap().to_display);
    let messages: Vec<_> = self
      .reader
      .feed(&bytes)
      .iter()
      .map(|m| message::decode(m).expect("an envelope"))
      .collect();
    assert_eq!(self.reader.bad, 0, "the display got a damaged frame");
    for m in messages.iter().filter(|m| m.kind == kind::WELCOME) {
      self.conn = uint(field(&m.body, 1));
    }
    messages
  }

  /// Rounds until everything waiting has gone out.
  fn drain(&mut self) -> Vec<Envelope> {
    let mut all = Vec::new();
    for _ in 0..500 {
      all.extend(self.tick());
      if self.session.history.is_empty()
        && self.session.backfill.is_empty()
        && self.session.ready_polar_panel().is_none()
      {
        return all;
      }
      std::thread::sleep(Duration::from_millis(2));
    }
    panic!("rows still wait");
  }

  fn events(&self) -> Vec<LinkEvent> {
    std::mem::take(&mut self.events.0.lock().unwrap())
  }

  /// Time passing since the last Welcome.
  fn later(&mut self, ms: u64) {
    let welcomed = self.session.welcomed.as_mut().expect("a Welcome");
    *welcomed -= Duration::from_millis(ms);
  }

  fn idle(&mut self, ms: u64) {
    self.session.last_sent -= Duration::from_millis(ms);
    self.session.last_received -= Duration::from_millis(ms);
  }
}

fn kinds(messages: &[Envelope]) -> Vec<u64> {
  messages.iter().map(|m| m.kind).collect()
}

fn config(revision: u32, title: &str) -> serde_json::Value {
  serde_json::json!({
    "type": "config", "revision": revision, "theme": {},
    "layout": { "panel": 1 },
    "panels": [{ "id": 1, "module": "stats", "title": title, "controls": {} }],
    "channels": ["L", "R"], "notice": null,
  })
}

fn state(generation: u32) -> serde_json::Value {
  serde_json::json!({
    "type": "state", "generation": generation, "running": true, "elapsedMs": 0, "view": 0,
    "snapshotMs": null,
  })
}

#[test]
fn stale_sender_cannot_replace_the_new_connections_state() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(2));
  rig.tick();
  let stale = rig.conn.unwrap() + 1;
  rig
    .commands
    .send(Command::Send(
      stale,
      serde_json::from_value(state(1)).unwrap(),
    ))
    .unwrap();
  assert!(rig.tick().is_empty());
  assert_eq!(rig.session.shown, Some(2));
}

fn measure() -> serde_json::Value {
  serde_json::json!({
    "type": "measure", "generation": 1, "peak": [-1.0], "rms": [-2.0], "stats": {}, "status": {},
  })
}

fn rows(
  generation: u32,
  panel: u64,
  epoch: u64,
  seqs: &[u64],
  backfill: bool,
) -> serde_json::Value {
  serde_json::json!({
    "type": "panelRows", "generation": generation, "panel": panel, "epoch": epoch,
    "seqs": seqs, "times": seqs, "rowBytes": 256, "rows": vec![7; seqs.len() * 256],
    "palette": null, "backfill": backfill,
  })
}

fn status(revision: u64) -> Value {
  int_map(vec![
    (0, int(1)),
    (1, int(2)),
    (2, int(0)),
    (5, int(revision)),
  ])
}

/// The seqs of PanelRows messages, in the order sent.
fn seqs(messages: &[Envelope]) -> Vec<u64> {
  messages
    .iter()
    .filter(|m| m.kind == kind::PANEL_ROWS)
    .flat_map(|m| field(&m.body, 3).unwrap().as_array().unwrap().clone())
    .map(|v| uint(Some(&v)).unwrap())
    .collect()
}

#[test]
fn a_hello_gets_a_welcome_and_reports_the_display() {
  let mut rig = Rig::new();
  rig.hello(vec![
    (3, Value::Text("94:A9".into())),
    (16, Value::Array(vec![int(400_000), int(20_000)])),
  ]);
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::WELCOME]);
  assert_eq!(sent[0].conn, None);
  assert_eq!(
    field(&sent[0].body, 2),
    Some(&Value::Text("PLVS test".into()))
  );
  match &rig.events()[..] {
    [LinkEvent::Connected { hello, .. }] => assert_eq!(hello.device_id, "94:A9"),
    other => panic!("{other:?}"),
  }
  assert_eq!(rig.session.budget.bytes_per_sec, 400_000.0);
}

#[test]
fn a_trial_requires_exactly_one_candidate_with_a_serial() {
  let board = Candidate {
    port: "usb-port".into(),
    id: Some("94:A9".into()),
    model: GUITION_7,
  };
  let anonymous = Candidate {
    port: "unknown".into(),
    id: None,
    model: GUITION_7,
  };
  assert!(sole_candidate(vec![]).is_none());
  assert!(sole_candidate(vec![anonymous.clone()]).is_none());
  assert!(sole_candidate(vec![board.clone(), anonymous]).is_none());
  assert!(sole_candidate(vec![board.clone(), board.clone()]).is_none());
  let only = sole_candidate(vec![board]).unwrap();
  assert_eq!(only.name, "usb-port");
  assert_eq!(only.serial, "94:A9");
  assert_eq!(only.model, GUITION_7);
}

#[test]
fn an_unadopted_hello_never_authorizes_serial_reopen() {
  let mut rig = Rig::new();
  let trial = Arc::new(Trial::new("switch-1".into()));
  rig.session.trial = Some(trial.clone());
  rig.hello(vec![(1, "0.7.0-dev.7".into()), (2, GUITION_7.into())]);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert!(matches!(
    rig.events().as_slice(),
    [LinkEvent::Connected { trial_id: Some(id), .. }] if id == "switch-1"
  ));
  rig.cable.lock().unwrap().unplugged = true;
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::TrialFailed(_)
  ));
  assert!(!trial
    .adopt(|_| panic!("a failed trial must not save"))
    .unwrap());
}

#[test]
fn a_queued_adoption_cannot_commit_after_its_deadline_even_before_the_worker_resumes() {
  let trial = Trial::new("switch-1".into());
  trial
    .publish_hello(Instant::now() - DEVICE_TIMEOUT, |_| {})
    .unwrap();
  assert!(!trial
    .adopt(|_| panic!("expired trials must not save"))
    .unwrap());
  assert!(trial.expire(Instant::now()));
  assert!(!trial.allow_retry());
}

#[test]
fn only_a_successful_save_promotes_the_trial_to_normal_reconnects() {
  let mut rig = Rig::new();
  let trial = Arc::new(Trial::new("switch-1".into()));
  rig.session.trial = Some(trial.clone());
  let identity = vec![(1, "0.7.0-dev.7".into()), (2, GUITION_7.into())];
  rig.hello(identity.clone());
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert!(!trial.adopt(|_| Ok(false)).unwrap());
  assert!(trial.pending());
  assert!(trial.adopt(|_| Ok(true)).unwrap());
  assert!(trial.allow_retry());
  rig.later(500);
  rig.hello(identity);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert!(matches!(
    rig.events().last(),
    Some(LinkEvent::Connected { trial_id: None, .. })
  ));
}

#[test]
fn stats_scroll_requires_a_current_connection_and_bounded_progress() {
  let mut rig = Rig::connected(vec![]);
  let scroll = |p| int_map(vec![(0, int(8)), (1, int(2)), (2, int(p)), (3, int(9))]);
  let current = rig.conn;
  rig.conn = None;
  rig.say(kind::STATS_SCROLL, scroll(500));
  rig.conn = current;
  rig.say(kind::STATS_SCROLL, scroll(1001));
  rig.say(kind::STATS_SCROLL, scroll(1000));
  rig.tick();
  assert!(matches!(
    rig.events().as_slice(),
    [LinkEvent::StatsScroll { connection_id, revision: 8, panel: 2, progress: 1000, serial: 9 }]
      if Some(*connection_id) == current
  ));
}

#[test]
fn a_pending_trial_cannot_send_display_actions() {
  let mut rig = Rig::new();
  let trial = Arc::new(Trial::new("switch-1".into()));
  rig.session.trial = Some(trial.clone());
  rig.hello(vec![(1, "0.7.0-dev.7".into()), (2, GUITION_7.into())]);
  rig.tick();
  rig.events();
  let action = || int_map(vec![(0, int(9)), (1, int(1))]);
  rig.say(kind::ACTION, action());
  rig.say(
    kind::STATS_SCROLL,
    int_map(vec![(0, int(8)), (1, int(2)), (2, int(500)), (3, int(1))]),
  );
  rig.tick();
  assert!(rig.events().is_empty());

  assert!(trial.adopt(|_| Ok(true)).unwrap());
  rig.say(kind::ACTION, action());
  rig.tick();
  assert!(matches!(
    rig.events().as_slice(),
    [LinkEvent::Action { .. }]
  ));
}

#[test]
fn an_action_received_during_the_save_cannot_wait_for_adoption() {
  let mut rig = Rig::new();
  let trial = Arc::new(Trial::new("switch-1".into()));
  rig.session.trial = Some(trial.clone());
  rig.hello(vec![(1, "0.7.0-dev.7".into()), (2, GUITION_7.into())]);
  rig.tick();
  rig.events();
  let bytes = message::encode(
    kind::ACTION,
    0,
    rig.conn,
    int_map(vec![(0, int(9)), (1, int(1))]),
  );

  std::thread::scope(|scope| {
    let (saving, saved_started) = mpsc::channel();
    let (finish, saved_finish) = mpsc::channel();
    let adoption = scope.spawn(move || {
      trial
        .adopt(move |_| {
          saving.send(()).unwrap();
          saved_finish.recv().unwrap();
          Ok(true)
        })
        .unwrap()
    });
    saved_started.recv().unwrap();
    let (handled, handling_finished) = mpsc::channel();
    let session = &mut rig.session;
    let events = &rig.events;
    let handling = scope.spawn(move || {
      session.handle(&bytes, events).unwrap();
      handled.send(()).unwrap();
    });
    let processed_before_save = handling_finished.recv_timeout(Duration::from_secs(1));
    finish.send(()).unwrap();
    assert!(adoption.join().unwrap());
    handling.join().unwrap();
    assert!(
      processed_before_save.is_ok(),
      "the ACTION waited on adoption"
    );
  });
  assert!(rig.events().is_empty());
}

#[test]
fn a_trial_cannot_bind_an_unresponsive_or_incompatible_candidate() {
  for bad_hello in [
    vec![(0, int(1)), (3, "94:A9".into())],
    vec![
      (0, int(1)),
      (1, "0.7.0-dev.7".into()),
      (2, GUITION_7.into()),
      (3, "other".into()),
    ],
    vec![
      (0, int(2)),
      (1, "0.7.0-dev.7".into()),
      (2, GUITION_7.into()),
      (3, "94:A9".into()),
    ],
  ] {
    let mut rig = Rig::new();
    let trial = Arc::new(Trial::new("switch-1".into()));
    rig.session.trial = Some(trial.clone());
    rig.say(kind::HELLO, int_map(bad_hello));
    assert!(rig.session.tick(&rig.received, &rig.events).is_err());
    assert!(rig.sent().is_empty());
    assert!(rig.events().is_empty());
    assert!(!trial.allow_retry());
  }

  let mut silent = Rig::new();
  let trial = Arc::new(Trial::new("switch-1".into()));
  silent.session.trial = Some(trial.clone());
  silent.session.handshake_deadline = Some(Instant::now());
  assert!(silent
    .session
    .tick(&silent.received, &silent.events)
    .is_err());
  assert!(!trial.allow_retry());
}

#[test]
fn another_protocol_is_told_which_side_to_update() {
  let mut rig = Rig::new();
  rig.say(kind::HELLO, int_map(vec![(0, int(2))]));
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::INCOMPATIBLE]);
  assert_eq!(field(&sent[0].body, 1), Some(&Value::Text("host".into())));
  assert!(matches!(rig.events()[..], [LinkEvent::Incompatible { .. }]));
  rig.ask(measure());
  assert_eq!(kinds(&rig.tick()), [0u64; 0]);
}

#[test]
fn incompatible_display_only_negotiates_firmware_and_heartbeats_with_proven_identity() {
  for (model, revision, supported) in [
    (GUITION_7, 1, true),
    (GUITION_7, 2, false),
    (GUITION_10, 1, false),
  ] {
    let mut rig = Rig::new();
    rig.say(
      kind::HELLO,
      int_map(vec![
        (0, int(2)),
        (1, "0.6.0".into()),
        (2, model.into()),
        (3, "94:A9".into()),
        (20, int(1024)),
        (30, int(revision)),
        (
          31,
          Value::Array(vec![int(0x20000), "valid".into(), false.into()]),
        ),
        (32, Value::Array(vec![int(302), int(16 << 20)])),
      ]),
    );
    let sent = rig.tick();
    assert_eq!(kinds(&sent), [kind::INCOMPATIBLE]);
    assert_eq!(sent[0].conn.is_some(), supported);
    assert_eq!(uint(field(&sent[0].body, 2)), supported.then_some(1));
    rig.conn = sent[0].conn;
    rig.ask(measure());
    rig.idle(501);
    let sent = rig.tick();
    if supported {
      assert_eq!(kinds(&sent), [kind::KEEP_ALIVE]);
      let (result, _rx) = mpsc::channel();
      rig
        .commands
        .send(Command::Firmware {
          connection_id: rig.conn.unwrap(),
          operation: 1,
          body: int_map(vec![(0, int(1))]),
          result,
        })
        .unwrap();
      assert_eq!(kinds(&rig.tick()), [kind::FIRMWARE_UPDATE]);
    } else {
      assert!(sent.is_empty());
    }
    rig.commands.send(Command::Stop).unwrap();
    assert_eq!(rig.session.tick(&rig.received, &rig.events), Ok(false));
    assert!(rig.sent().is_empty());
  }
}

#[test]
fn content_needs_a_connection_and_carries_its_id() {
  let mut rig = Rig::new();
  rig.ask(config(1, "Stats"));
  assert!(rig.tick().is_empty());

  let mut rig = Rig::connected(vec![]);
  rig.ask(config(1, "Stats"));
  rig.ask(state(1));
  rig.ask(measure());
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::CONFIG, kind::STATE, kind::MEASURE]);
  assert!(sent.iter().all(|m| m.conn == rig.conn));
  assert_eq!(
    sent.iter().map(|m| m.seq).collect::<Vec<_>>(),
    [1, 2, 3],
    "one sequence number a message"
  );
}

#[test]
fn messages_of_an_earlier_connection_do_nothing() {
  let mut rig = Rig::connected(vec![]);
  let action = || int_map(vec![(0, int(9)), (1, int(1))]);
  rig.conn = rig.conn.map(|c| c ^ 1);
  rig.say(kind::ACTION, action());
  rig.tick();
  assert!(rig.events().is_empty());
  rig.conn = rig.session.conn;
  rig.say(kind::ACTION, action());
  rig.tick();
  let expected = rig.conn;
  match &rig.events()[..] {
    [LinkEvent::Action {
      connection_id,
      action,
    }] => {
      assert_eq!(Some(*connection_id), expected);
      assert_eq!((action.request, action.action), (9, Some("liveStart")))
    }
    other => panic!("{other:?}"),
  }
}

#[test]
fn a_restarted_display_gets_a_new_connection_with_nothing_left_over() {
  let mut rig = Rig::connected(vec![]);
  let before = rig.conn;
  rig.ask(rows(0, 1, 1, &[1, 2], false));
  rig.ask(rows(0, 1, 1, &[0], true));
  rig.session.budget.bytes_per_sec = 1.0; // Nothing paced goes out.
  rig.session.budget.left = 0.0;
  rig.tick();
  assert!(!rig.session.history.is_empty() && !rig.session.backfill.is_empty());
  rig.later(500);
  rig.hello(vec![]);
  rig.tick();
  assert!(rig.conn.is_some() && rig.conn != before);
  assert!(rig.session.history.is_empty() && rig.session.backfill.is_empty());
  assert!(matches!(rig.events()[..], [LinkEvent::Connected { .. }]));
}

fn update_hello(revision: u64, slot: u64, state: &str) -> Vec<(u64, Value)> {
  vec![
    (20, int(2048)),
    (30, int(revision)),
    (
      31,
      Value::Array(vec![int(slot), state.into(), false.into()]),
    ),
    (32, Value::Array(vec![int(302), int(16 << 20)])),
  ]
}

/// Exercise the production session and frame codec without enumerating any USB ports.
pub(in crate::hardware_display) struct FirmwareRig(Rig);

impl FirmwareRig {
  pub(in crate::hardware_display) fn connect(model: &'static str) -> (Self, LinkEvent) {
    let mut rig = Rig::new();
    rig.session.display.model = model;
    let mut display = Self(rig);
    let event = display.hello("0.6.0", 0x20000, "initial");
    (display, event)
  }

  fn hello(&mut self, version: &str, slot: u64, state: &str) -> LinkEvent {
    let mut body = update_hello(1, slot, state);
    // Require several writes, including a final short chunk, even for small signed fixtures.
    body[0] = (20, int(173));
    body.push((1, version.into()));
    self.0.hello(body);
    assert_eq!(kinds(&self.0.tick()), [kind::WELCOME]);
    let events = self.0.events();
    assert_eq!(events.len(), 1);
    events.into_iter().next().unwrap()
  }

  pub(in crate::hardware_display) fn operation(&mut self, command: Command) -> Envelope {
    self.0.commands.send(command).unwrap();
    let frames = self.0.tick();
    assert_eq!(kinds(&frames), [kind::FIRMWARE_UPDATE]);
    assert_eq!(frames[0].conn, self.0.conn);
    assert!(self.0.session.firmware_paused);
    self.0.ask(measure());
    assert!(self.0.tick().is_empty());
    frames.into_iter().next().unwrap()
  }

  pub(in crate::hardware_display) fn acknowledge(&mut self, sequence: u64, offset: usize) {
    self.0.say(
      kind::FIRMWARE_UPDATE_RESULT,
      int_map(vec![
        (0, int(sequence)),
        (1, "ok".into()),
        (2, int(offset as u64)),
      ]),
    );
    assert!(self.0.tick().is_empty());
  }

  pub(in crate::hardware_display) fn restart(&mut self, version: &str) -> LinkEvent {
    self.reconnect(version, 0x420000, "valid")
  }

  pub(in crate::hardware_display) fn recover_after_abort(
    &mut self,
    resume: Command,
    version: &str,
  ) -> LinkEvent {
    self.0.commands.send(resume).unwrap();
    self.0.ask(config(7, "While paused"));
    self.0.ask(state(7));
    // The old session must stop sending keep-alives so the display asks for a new layout.
    self.0.idle(250);
    assert!(self.0.tick().is_empty());
    self.reconnect(version, 0x20000, "initial")
  }

  fn reconnect(&mut self, version: &str, slot: u64, status: &str) -> LinkEvent {
    self.0.later(500);
    let event = self.hello(version, slot, status);
    assert!(!self.0.session.firmware_paused);
    self.0.ask(config(1, "Stats"));
    self.0.ask(state(1));
    self.0.ask(measure());
    let sent = self.0.tick();
    assert_eq!(kinds(&sent), [kind::CONFIG, kind::STATE, kind::MEASURE]);
    assert!(sent.iter().all(|frame| frame.conn == self.0.conn));
    event
  }
}

#[test]
fn normal_display_sessions_refuse_unknown_firmware_protocol_or_ota_slots_before_writing() {
  for capabilities in [
    vec![
      (20, int(2048)),
      (32, Value::Array(vec![int(302), int(16 << 20)])),
    ],
    update_hello(2, 0x20000, "valid"),
    update_hello(1, 0x20000, "unknown"),
    update_hello(1, 0x420000, "initial"),
    update_hello(1, 0x12345, "valid"),
  ] {
    let mut rig = Rig::connected(capabilities);
    let (result, replies) = mpsc::channel();
    rig
      .commands
      .send(Command::Firmware {
        connection_id: rig.conn.unwrap(),
        operation: 1,
        body: int_map(vec![]),
        result,
      })
      .unwrap();
    assert!(rig.tick().is_empty());
    assert!(replies.try_recv().unwrap().is_err());
    assert!(!rig.session.firmware_paused);
  }
}

#[test]
fn firmware_stays_blocked_until_the_same_trial_connection_is_adopted() {
  let mut rig = Rig::new();
  let trial = Arc::new(Trial::new("switch-1".into()));
  rig.session.trial = Some(trial.clone());
  let mut hello = update_hello(1, 0x20000, "initial");
  hello.extend([(1, "0.1.0".into()), (2, GUITION_7.into())]);
  rig.hello(hello);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  let connection_id = rig.conn.unwrap();
  let send = |rig: &Rig| {
    let (result, replies) = mpsc::channel();
    rig
      .commands
      .send(Command::Firmware {
        connection_id,
        operation: 1,
        body: int_map(vec![]),
        result,
      })
      .unwrap();
    replies
  };
  let blocked = send(&rig);
  assert!(rig.tick().is_empty());
  assert!(blocked.try_recv().unwrap().is_err());
  assert!(trial.adopt(|_| Ok(true)).unwrap());
  let _pending = send(&rig);
  assert_eq!(kinds(&rig.tick()), [kind::FIRMWARE_UPDATE]);
}

#[test]
fn firmware_replies_stay_on_the_request_and_content_pauses_until_reconnect() {
  let mut rig = Rig::connected(update_hello(1, 0x20000, "initial"));
  rig.ask(state(3));
  rig.tick();
  let connection_id = rig.conn.unwrap();
  let (result, replies) = mpsc::channel();
  rig
    .commands
    .send(Command::Firmware {
      connection_id,
      operation: 1,
      body: int_map(vec![(0, int(1))]),
      result,
    })
    .unwrap();
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::FIRMWARE_UPDATE]);
  let sequence = sent[0].seq;
  for _ in 0..2 {
    rig.say(kind::DEVICE_STATUS, int_map(vec![(10, int(2))]));
    rig.say(kind::ACTION, int_map(vec![(0, int(1)), (1, int(3))]));
    assert!(rig.tick().is_empty());
  }
  assert!(matches!(
    &rig.events()[..],
    [
      LinkEvent::DeviceStatus { .. },
      LinkEvent::DeviceStatus { .. }
    ]
  ));
  assert_eq!(rig.session.conn, Some(connection_id));
  rig.ask(rows(0, 1, 1, &[1], false));
  rig.say(
    kind::FIRMWARE_UPDATE_RESULT,
    int_map(vec![(0, int(sequence + 1)), (1, "ok".into()), (2, int(0))]),
  );
  assert!(rig.tick().is_empty());
  assert!(replies.try_recv().is_err());
  rig.say(
    kind::FIRMWARE_UPDATE_RESULT,
    int_map(vec![(0, int(sequence)), (1, "ok".into()), (2, int(0))]),
  );
  rig.tick();
  assert_eq!(replies.try_recv().unwrap().unwrap(), 0);
  rig.later(500);
  rig.hello(update_hello(1, 0x420000, "valid"));
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert!(!rig.session.firmware_paused);
  assert!(rig.session.history.is_empty());
}

#[test]
fn screen_power_controls_and_reports_only_the_current_connection() {
  let mut rig = Rig::connected(vec![]);
  let connection_id = rig.conn.unwrap();
  // A report without key 7 comes from firmware that cannot control the backlight.
  rig.say(kind::DEVICE_STATUS, int_map(vec![]));
  rig.tick();
  assert!(matches!(
    rig.events().as_slice(),
    [LinkEvent::DeviceStatus { status, .. }] if status.screen_on.is_none()
  ));
  rig
    .commands
    .send(Command::ScreenPower {
      connection_id,
      on: false,
    })
    .unwrap();
  let messages = rig.tick();
  assert_eq!(kinds(&messages), [kind::SCREEN_POWER]);
  assert_eq!(field(&messages[0].body, 0), Some(&Value::Bool(false)));
  rig.say(kind::DEVICE_STATUS, int_map(vec![(7, Value::Bool(false))]));
  rig.tick();
  assert!(matches!(
    rig.events().as_slice(),
    [LinkEvent::DeviceStatus { connection_id: reported, status }]
      if *reported == connection_id && status.screen_on == Some(false)
  ));

  rig.later(500);
  rig.hello(vec![]);
  rig
    .commands
    .send(Command::ScreenPower {
      connection_id,
      on: true,
    })
    .unwrap();
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
}

#[test]
fn hellos_queued_while_plvs_paused_start_one_connection() {
  let mut rig = Rig::connected(vec![]);
  rig.later(5_000);
  for _ in 0..4 {
    rig.hello(vec![]);
  }
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert!(matches!(rig.events()[..], [LinkEvent::Connected { .. }]));
  // A Welcome that was lost: the display's next Hello, 500 ms later, is answered.
  rig.later(500);
  rig.hello(vec![]);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
}

#[test]
fn only_the_current_performance_session_records_each_valid_status() {
  let dir = tempfile::tempdir().unwrap();
  let path = dir.path().join("record.jsonl");
  let mut rig = Rig::new();
  rig.session.recorder = Recorder::open(&path);
  let mut counters = vec![int(0); 36];
  counters[0] = int(1001);
  counters[1] = int(61);
  let status = |items| int_map(vec![(0, int(9000)), (11, Value::Array(items))]);
  rig.hello(vec![(34, "dev/performance".into())]);
  rig.tick();
  for _ in 0..2 {
    rig.say(kind::DEVICE_STATUS, status(counters.clone()));
    rig.tick();
  }
  for (index, value) in [
    (0, int(0)),
    (6, int(7)),
    (35, int(1 << 32)),
    (8, "unsafe".into()),
  ] {
    let mut malformed = counters.clone();
    malformed[index] = value;
    rig.say(kind::DEVICE_STATUS, status(malformed));
    rig.tick();
  }
  rig.say(kind::DEVICE_STATUS, status(counters[1..].to_vec()));
  rig.tick();
  for build in [
    Some("stable/normal"),
    Some("dev/normal"),
    Some("unsafe"),
    None,
  ] {
    rig.later(500);
    rig.hello(build.into_iter().map(|name| (34, name.into())).collect());
    rig.tick();
    rig.say(kind::DEVICE_STATUS, status(counters.clone()));
    rig.tick();
  }
  let log = std::fs::read_to_string(path).unwrap();
  assert!(!log.contains("unsafe"));
  let events: Vec<serde_json::Value> = log
    .lines()
    .map(|line| serde_json::from_str(line).unwrap())
    .collect();
  assert_eq!(events[0]["firmwareBuild"], "dev/performance");
  let samples: Vec<_> = events
    .iter()
    .filter(|e| e["type"] == "performance")
    .collect();
  assert_eq!(samples.len(), 2);
  assert_eq!(samples[1]["sample"][1], 61);
  assert_eq!(samples[0]["uptimeMs"], 9000);
  assert!(matches!(
    rig.events().last(),
    Some(LinkEvent::DeviceStatus { .. })
  ));
}

#[test]
fn damage_and_boot_text_cost_only_themselves() {
  let mut rig = Rig::new();
  {
    let mut cable = rig.cable.lock().unwrap();
    cable
      .to_host
      .extend(b"ESP-ROM:esp32p4 boot\r\n\0\x03ab\0".iter());
  }
  rig.hello(vec![]);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
}

#[test]
fn keeps_alive_a_quiet_connection_and_gives_up_on_a_silent_display() {
  let mut rig = Rig::connected(vec![]);
  rig.idle(100);
  assert!(rig.tick().is_empty());
  rig.idle(150);
  assert_eq!(kinds(&rig.tick()), [kind::KEEP_ALIVE]);
  rig.idle(3000);
  rig.tick();
  assert!(matches!(rig.events()[..], [LinkEvent::Disconnected { .. }]));
  rig.ask(measure());
  assert!(rig.tick().is_empty());

  // A fresh Hello and delayed traffic from both ends can arrive in one round.
  let old = rig.conn;
  rig.ask(state(9));
  rig.hello(vec![]);
  rig.conn = old;
  rig.say(kind::ACTION, int_map(vec![(0, int(9)), (1, int(1))]));
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  assert_ne!(rig.conn, old);
  assert!(matches!(rig.events()[..], [LinkEvent::Connected { .. }]));
  rig.ask(config(1, "Stats"));
  rig.ask(state(1));
  rig.ask(measure());
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::CONFIG, kind::STATE, kind::MEASURE]);
  assert!(sent.iter().all(|message| message.conn == rig.conn));
}

#[test]
fn a_silent_display_that_never_sends_hello_releases_the_port_for_rediscovery() {
  let mut rig = Rig::connected(vec![]);
  rig.idle(3100);
  rig.tick();
  assert!(matches!(rig.events()[..], [LinkEvent::Disconnected { .. }]));
  *rig.session.handshake_deadline.as_mut().unwrap() = Instant::now();
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::PortLost(reason) if reason.contains("handshake")
  ));
}

#[test]
fn an_unplugged_port_ends_the_session() {
  let mut rig = Rig::connected(vec![]);
  rig.cable.lock().unwrap().unplugged = true;
  assert!(rig.session.tick(&rig.received, &rig.events).is_err());
  assert!(rig.sent().is_empty());
}

#[test]
fn exit_finishes_one_goodbye_with_or_without_a_prior_settings_stop() {
  use super::super::{stop, HardwareDisplayState, Running};

  for (model, stop_first) in [(GUITION_7, false), (GUITION_10, true)] {
    let mut rig = Rig::connected(vec![(2, model.into())]);
    let conn = rig.conn;
    let state = HardwareDisplayState::default();
    let (commands, receiver) = mpsc::channel();
    let (result, sent) = mpsc::channel();
    let thread = std::thread::spawn(move || {
      assert!(matches!(rig.session.run(&receiver, &rig.events), End::Stop));
      result.send(rig.sent()).unwrap();
    });
    let opening = Arc::new(PortOpening::default());
    *state.running.lock().unwrap() = Some(Running {
      commands,
      thread,
      port_opening: opening.clone(),
      display_id: Some("94:A9".into()),
      trial: None,
    });
    if stop_first {
      stop(&state, &mut state.running.lock().unwrap());
    }
    state.shutdown();
    assert!(opening.is_cancelled());
    let sent = sent.try_recv().expect("exit must wait for the last write");
    assert_eq!(kinds(&sent), [21]);
    assert_eq!(sent[0].conn, conn);
    assert_eq!(sent[0].body, Value::Map(vec![]));
  }
}

#[test]
fn stopping_without_a_writable_connection_does_not_retry() {
  for mut rig in [Rig::new(), Rig::connected(vec![])] {
    rig.cable.lock().unwrap().write_fails = rig.conn.is_some();
    rig.commands.send(Command::Stop).unwrap();
    assert_eq!(rig.session.tick(&rig.received, &rig.events), Ok(false));
    assert!(rig.sent().is_empty());
  }
}

#[test]
fn a_long_config_travels_in_parts_before_what_follows_it() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(config(5, &"x".repeat(10_000)));
  rig.ask(state(1));
  let sent = rig.tick();
  let (last, parts) = sent.split_last().unwrap();
  assert_eq!(last.kind, kind::STATE);
  assert_eq!(kinds(parts), vec![kind::PART; parts.len()]);
  let joined: Vec<u8> = parts
    .iter()
    .flat_map(|p| field(&p.body, 3).unwrap().as_bytes().unwrap().clone())
    .collect();
  let whole = message::decode(&joined).unwrap();
  assert_eq!((whole.kind, whole.conn), (kind::CONFIG, rig.conn));
  assert_eq!(uint(field(&whole.body, 0)), Some(5));
}

#[test]
fn dashboard_masks_yield_to_an_existing_layout_when_parts_cannot_fit() {
  let mut rig = Rig::connected(vec![(11, int(5000)), (33, Value::Bool(true))]);
  let mut dashboard = config(6, "Stats");
  dashboard["dashboard"] = serde_json::json!({"rows":[2, 34, 56, 6]});
  dashboard["dashboard"]["labels"] = serde_json::json!(["Mic", "", "", "Track.wav", "", false, []]);
  let mask = serde_json::json!({"width": 460, "pixels":vec![255; 2760]});
  dashboard["dashboard"]["masks"] = serde_json::json!([mask, null, null, mask]);
  rig.ask(dashboard);
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::CONFIG]);
  let body = &sent[0].body;
  assert!(field(body, 6).is_none());
  assert!(field(body, 10).is_some() && field(body, 11).is_some());
  assert!(field(body, 12).is_none());
  assert_eq!(field(body, 3).unwrap().as_array().unwrap().len(), 1);
}

#[test]
fn a_config_beyond_the_display_explains_itself() {
  for limit in [vec![(11, int(5000))], vec![(11, Value::Null)]] {
    let mut rig = Rig::connected(limit);
    rig.ask(config(6, &"x".repeat(10_000)));
    let sent = rig.tick();
    assert_eq!(kinds(&sent), [kind::CONFIG]);
    assert_eq!(uint(field(&sent[0].body, 0)), Some(6));
    assert_eq!(
      field(&sent[0].body, 6),
      Some(&Value::Text(TOO_LARGE.into()))
    );
  }
}

#[test]
fn state_revision_round_trips_and_invalid_actions_never_become_legacy_requests() {
  let mut rig = Rig::connected(vec![]);
  let mut current = state(3);
  current["stateRevision"] = json!(41);
  rig.ask(current);
  let sent = rig.tick();
  assert_eq!(uint(field(&sent[0].body, 9)), Some(41));
  rig.say(
    kind::DEVICE_STATUS,
    int_map(vec![(9, int(41)), (10, int(3))]),
  );
  // A duplicate frame must not dispatch Clear twice. The malformed
  // requests have distinct ids so duplicate suppression cannot hide them.
  for (id, value) in [
    (12, int(41)),
    (12, int(41)),
    (13, int(u64::MAX)),
    (14, Value::Null),
  ] {
    rig.say(
      kind::ACTION,
      int_map(vec![(0, int(id)), (1, int(3)), (2, value)]),
    );
  }
  rig.tick();
  assert!(matches!(&rig.events()[..],
    [LinkEvent::DeviceStatus {status, ..}, LinkEvent::Action {action, ..}]
      if status.state_revision == Some(41) && status.generation == Some(3)
      && action.state_revision == Some(41) && action.action == Some("liveClear")));
}

#[test]
fn lost_generation_restarts_delivery_only_after_persistent_mismatch() {
  for legacy in [false, true] {
    let mut rig = Rig::connected(vec![]);
    let report = |generation, stale| {
      let mut fields = vec![(4, int(stale))];
      if !legacy {
        fields.push((10, int(generation)));
      }
      int_map(fields)
    };
    rig.ask(state(3));
    rig.tick();
    // A boot counter from before Welcome, then one late report, then recovery.
    for body in [
      report(3, 99),
      report(2, 101),
      report(3, 101),
      report(2, 102),
    ] {
      rig.say(kind::DEVICE_STATUS, body);
      rig.tick();
      assert_eq!(rig.session.conn, rig.conn);
    }
    rig.events();
    rig.say(kind::DEVICE_STATUS, report(2, 103));
    rig.ask(state(4));
    rig.say(kind::ACTION, int_map(vec![(0, int(1)), (1, int(3))]));
    assert!(rig.tick().is_empty());
    assert!(matches!(
      &rig.events()[..],
      [LinkEvent::Disconnected { .. }]
    ));
    rig.hello(vec![]);
    assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
    rig.ask(config(1, "Stats"));
    rig.ask(state(3));
    assert_eq!(kinds(&rig.tick()), [kind::CONFIG, kind::STATE]);
    rig.say(kind::DEVICE_STATUS, report(3, 1000));
    rig.tick();
    assert_eq!(rig.session.conn, rig.conn);
  }
}

#[test]
fn a_late_state_cannot_repair_discarded_history_and_recovery_counts_as_a_reconnect() {
  let dir = tempfile::tempdir().unwrap();
  let path = dir.path().join("record.jsonl");
  let mut rig = Rig::new();
  rig.session.recorder = Recorder::open(&path);
  rig.hello(vec![]);
  rig.tick();
  let report = |generation, stale| int_map(vec![(4, int(stale)), (10, int(generation))]);
  rig.ask(state(1));
  rig.tick();
  rig.say(kind::DEVICE_STATUS, report(1, 7));
  rig.tick();
  rig.ask(state(2));
  rig.tick();
  rig.say(kind::DEVICE_STATUS, report(1, 8));
  rig.tick();
  assert!(rig.session.conn.is_some());
  rig.ask(state(2));
  rig.tick();
  rig.say(kind::DEVICE_STATUS, report(2, 8));
  rig.tick();
  assert!(rig.session.conn.is_none());
  rig.hello(vec![]);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  let log = std::fs::read_to_string(path).unwrap();
  let events = log
    .lines()
    .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
    .filter(|event| event["type"] == "connected")
    .map(|event| event["again"].as_bool().unwrap())
    .collect::<Vec<_>>();
  assert_eq!(events, [false, true]);
}

#[test]
fn a_config_the_display_lost_is_sent_again_a_few_times() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(config(7, "Stats"));
  rig.tick();
  rig.say(kind::DEVICE_STATUS, status(6));
  assert!(rig.tick().is_empty(), "it may still be on its way");
  for attempt in 0..CONFIG_RETRIES + 1 {
    rig.session.config.as_mut().unwrap().at -= CONFIG_RETRY_AFTER;
    rig.say(kind::DEVICE_STATUS, status(6));
    let expected = if attempt < CONFIG_RETRIES {
      vec![kind::CONFIG]
    } else {
      vec![]
    };
    assert_eq!(kinds(&rig.tick()), expected);
  }
  assert!(matches!(
    rig.events().last(),
    Some(LinkEvent::Disconnected { .. })
  ));
  rig.hello(vec![]);
  assert_eq!(kinds(&rig.tick()), [kind::WELCOME]);
  rig.ask(config(8, "Stats"));
  rig.tick();
  rig.session.config.as_mut().unwrap().at -= CONFIG_RETRY_AFTER;
  rig.say(kind::DEVICE_STATUS, status(8));
  assert!(rig.tick().is_empty(), "taken");
}

#[test]
fn a_panel_frame_waits_for_budget_readings_do_not() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  rig.tick();
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 100.0;
  rig.ask(serde_json::json!({
    "type": "panelData", "generation": 1, "panel": 1, "data": {},
    "curves": { "line": vec![1; 900] },
  }));
  rig.ask(measure());
  assert_eq!(kinds(&rig.tick()), [kind::MEASURE]);
}

#[test]
fn extra_panel_frames_leave_budget_for_regular_frames() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  rig.tick();
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = PANEL_FRAME_HEADROOM_BYTES;
  let mut panel = json!({
    "type": "panelData", "generation": 1, "panel": 1, "data": {},
    "curves": { "line": vec![1; 900] }, "extraFrame": true,
  });

  rig.ask(panel.clone());
  assert!(rig.tick().is_empty());
  panel["extraFrame"] = json!(false);
  rig.ask(panel.clone());
  assert_eq!(kinds(&rig.tick()), [kind::PANEL_DATA]);

  rig.session.budget.left = rig.session.budget.burst;
  panel["extraFrame"] = json!(true);
  rig.ask(panel);
  assert_eq!(kinds(&rig.tick()), [kind::PANEL_DATA]);
}

#[test]
fn extra_panel_frames_leave_room_for_regular_frames_and_queued_rows() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  rig.tick();
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 7_000.0;
  let extra = json!({
    "type": "panelData", "generation": 1, "panel": 1, "data": {},
    "curves": { "line": vec![1; 900] }, "extraFrame": true,
  });
  let regular = json!({
    "type": "panelData", "generation": 1, "panel": 2, "data": {},
    "curves": { "line": vec![1; 2_500] },
  });

  rig.ask(extra.clone());
  rig.ask(rows(1, 3, 1, &[1], false));
  rig.ask(regular);
  let sent = rig.tick();
  assert_eq!(kinds(&sent), [kind::PANEL_DATA, kind::PANEL_ROWS]);
  assert_eq!(uint(field(&sent[0].body, 1)), Some(2));

  rig.session.budget.left = PACED_RESERVE_BYTES + PANEL_FRAME_HEADROOM_BYTES + 500.0;
  rig.ask(extra);
  rig.ask(rows(1, 3, 2, &[2], true));
  assert_eq!(kinds(&rig.tick()), [kind::PANEL_ROWS]);
}

fn polar_config(revision: u32, layout: u32) -> serde_json::Value {
  json!({
    "type": "config", "revision": revision, "theme": {},
    "layout": { "panel": 9 },
    "panels": [{ "id": 9, "module": "vectorscope", "title": "Polar", "controls": { "mode": "polarSample" } }],
    "polarLayouts": [[9, layout]],
    "channels": ["L", "R"], "notice": null,
  })
}

fn polar_sample(
  generation: u32,
  layout: u32,
  epoch: u32,
  reset: bool,
  dots: u8,
) -> serde_json::Value {
  json!({
    "type": "panelData",
    "generation": generation,
    "panel": 9,
    "polarLayout": layout,
    "polarEpoch": epoch,
    "data": { "reset": reset, "rowTimes": [u32::from(dots) * 40], "persistenceMs": 400 },
    "curves": { "dots": vec![dots; 200] },
  })
}

fn polar_frames(messages: &[Envelope]) -> Vec<(bool, u8)> {
  messages
    .iter()
    .filter(|message| message.kind == kind::PANEL_DATA)
    .map(|message| {
      let values = field(&message.body, 2).unwrap().as_map().unwrap();
      let get = |key| {
        values
          .iter()
          .find_map(|(name, value)| (name.as_text() == Some(key)).then_some(value))
          .unwrap()
      };
      (
        get("reset").as_bool().unwrap(),
        get("dots").as_bytes().unwrap()[0],
      )
    })
    .collect()
}

#[test]
fn polar_reset_keeps_its_rows_until_config_state_and_budget_allow_sending() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(config(1, "Previous layout"));
  assert_eq!(kinds(&rig.tick()), [kind::CONFIG]);
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 0.0;
  rig.ask(polar_sample(1, 2, 1, true, 10));
  rig.ask(polar_sample(1, 2, 1, false, 11));
  rig.ask(polar_sample(1, 2, 1, false, 12));
  assert!(rig.tick().is_empty());
  rig.ask(state(1));
  assert_eq!(kinds(&rig.tick()), [kind::STATE]);
  rig.session.budget = Budget::new(None);
  assert!(
    rig.tick().is_empty(),
    "a different Config is still installed"
  );
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 0.0;
  rig.ask(polar_config(2, 2));
  assert_eq!(kinds(&rig.tick()), [kind::CONFIG]);
  rig.session.budget = Budget::new(None);
  assert_eq!(
    polar_frames(&rig.drain()),
    [(true, 10), (true, 10), (false, 12)]
  );
}

#[test]
fn polar_trail_tail_survives_live_coalescing() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_sample(1, 1, 1, true, 10));
  let mut tail = polar_sample(1, 1, 1, false, 11);
  tail["data"]["trailTail"] = json!(true);
  rig.ask(tail);
  rig.ask(polar_sample(1, 1, 1, false, 12));
  rig.ask(polar_config(1, 1));
  rig.ask(state(1));
  assert_eq!(
    polar_frames(&rig.drain()),
    [(true, 10), (true, 10), (false, 11), (false, 12)]
  );
}

#[test]
fn a_new_polar_reset_replaces_the_previous_pending_rows() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_sample(1, 1, 1, true, 10));
  rig.ask(polar_sample(1, 1, 1, false, 11));
  rig.ask(polar_sample(1, 1, 2, true, 20));
  rig.ask(polar_sample(1, 1, 2, false, 21));
  rig.ask(polar_config(1, 1));
  rig.ask(state(1));
  assert_eq!(
    polar_frames(&rig.drain()),
    [(true, 20), (true, 20), (false, 21)]
  );
}

#[test]
fn obsolete_polar_layout_frames_cannot_reach_the_new_panel() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_sample(1, 2, 1, true, 10));
  rig.ask(polar_config(3, 3));
  rig.ask(state(1));
  rig.ask(polar_sample(1, 2, 2, true, 11));
  rig.ask(polar_config(2, 2)); // Late arrival of the old layout.
  rig.ask(polar_sample(1, 3, 3, true, 20));
  let sent = rig.drain();
  assert_eq!(
    kinds(&sent),
    [
      kind::CONFIG,
      kind::STATE,
      kind::PANEL_DATA,
      kind::PANEL_DATA
    ]
  );
  assert_eq!(polar_frames(&sent), [(true, 20), (true, 20)]);
}

#[test]
fn polar_rows_overtaking_a_reset_wait_for_it() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_config(1, 1));
  rig.ask(state(1));
  rig.ask(polar_sample(1, 1, 1, false, 20));
  rig.ask(polar_sample(1, 1, 1, false, 15));
  assert_eq!(kinds(&rig.tick()), [kind::CONFIG, kind::STATE]);
  rig.ask(polar_sample(1, 1, 1, true, 10));
  assert_eq!(
    polar_frames(&rig.drain()),
    [(true, 10), (true, 10), (false, 20)]
  );
}

#[test]
fn a_polar_sample_survives_either_reset_copy_being_lost() {
  for discard in 0..2 {
    let mut rig = Rig::connected(vec![]);
    rig.ask(polar_config(2, 2));
    rig.ask(state(1));
    rig.ask(polar_sample(1, 2, 1, true, 10));
    rig.session.budget = Budget::new(None);
    rig.session.last_polar -= Duration::from_secs(1);
    let sent = rig.tick();
    assert_eq!(polar_frames(&sent), [(true, 10)]);
    rig.say(kind::DEVICE_STATUS, status(2));

    rig.session.budget.bytes_per_sec = 1.0;
    rig.session.budget.left = 0.0;
    rig.ask(polar_sample(1, 2, 1, false, 20));
    rig.ask(polar_sample(1, 2, 1, false, 21));
    assert!(
      rig.tick().is_empty(),
      "following rows cannot overtake the second reset"
    );

    rig.session.budget = Budget::new(None);
    let remaining = rig.drain();
    let mut frames = polar_frames(&sent);
    frames.extend(polar_frames(&remaining));
    assert_eq!(frames.remove(discard), (true, 10));
    assert_eq!(frames, [(true, 10), (false, 21)]);
  }
}

#[test]
fn a_duplicate_polar_reset_does_not_clear_a_live_trail() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_config(1, 1));
  rig.ask(state(1));
  rig.ask(polar_sample(1, 1, 1, true, 10));
  assert_eq!(polar_frames(&rig.drain()), [(true, 10), (true, 10)]);
  rig.ask(polar_sample(1, 1, 1, false, 20));
  rig.ask(polar_sample(1, 1, 1, false, 30));
  assert_eq!(polar_frames(&rig.tick()), [(false, 20), (false, 30)]);
  rig.ask(polar_sample(1, 1, 1, true, 10));
  rig.ask(polar_sample(1, 1, 1, false, 30));
  assert!(polar_frames(&rig.drain()).is_empty());
}

#[test]
fn a_polar_sample_config_retry_replays_the_reset_and_latest_rows() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_config(2, 2));
  rig.ask(state(1));
  rig.ask(polar_sample(1, 2, 1, true, 10));
  assert_eq!(polar_frames(&rig.drain()), [(true, 10), (true, 10)]);
  rig.ask(polar_sample(1, 2, 1, false, 20));
  assert_eq!(polar_frames(&rig.tick()), [(false, 20)]);
  rig.ask(polar_sample(1, 2, 1, false, 15));
  assert!(polar_frames(&rig.tick()).is_empty());
  rig.session.config.as_mut().unwrap().at -= CONFIG_RETRY_AFTER;
  rig.say(kind::DEVICE_STATUS, status(1));
  let resent = rig.drain();
  assert_eq!(
    kinds(&resent),
    [
      kind::CONFIG,
      kind::PANEL_DATA,
      kind::PANEL_DATA,
      kind::PANEL_DATA
    ]
  );
  assert_eq!(polar_frames(&resent), [(true, 10), (true, 10), (false, 20)]);
}

#[test]
fn reversed_polar_layout_changes_keep_only_the_newest_stream_per_slot() {
  let mut rig = Rig::connected(vec![]);
  for layout in (1..=20u8).rev() {
    rig.ask(polar_sample(1, u32::from(layout), 1, true, layout));
  }
  assert!(rig.tick().is_empty());
  assert_eq!(rig.session.polar_streams.len(), 1);
  rig.ask(polar_config(20, 20));
  rig.ask(state(1));
  assert_eq!(polar_frames(&rig.drain()), [(true, 20), (true, 20)]);
}

#[test]
fn content_overtaking_its_state_waits_for_it_or_is_dropped() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(rows(1, 1, 1, &[5], false));
  rig.ask(rows(1, 1, 1, &[4], true));
  rig.ask(measure());
  for _ in 0..3 {
    assert!(rig.tick().is_empty(), "nothing before its State");
  }
  rig.ask(state(1));
  let sent = rig.drain();
  assert_eq!(kinds(&sent)[0], kind::STATE);
  assert_eq!(seqs(&sent), [5, 4]);
}

#[test]
fn new_rows_go_before_the_past_and_the_past_leaves_room() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  let past: Vec<u64> = (0..40).rev().collect();
  rig.ask(rows(1, 1, 1, &past, true));
  rig.ask(rows(1, 1, 1, &[40, 41], false));
  // Not enough left beyond the headroom: only the new rows.
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 5_000.0;
  let mut sent = rig.tick();
  for _ in 0..5 {
    sent.extend(rig.tick());
  }
  assert_eq!(seqs(&sent), [40, 41]);
  rig.session.budget = Budget::new(None);
  let rest = rig.drain();
  assert_eq!(seqs(&rest), past);
}

#[test]
fn a_new_generation_and_a_new_epoch_drop_the_rows_they_replace() {
  let mut rig = Rig::connected(vec![]);
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 0.0;
  rig.ask(state(1));
  rig.ask(rows(1, 1, 1, &[5], true));
  rig.ask(rows(1, 2, 1, &[6], true));
  rig.ask(rows(1, 1, 2, &[7], true)); // Panel 1 starts again.
  rig.tick();
  let waiting: Vec<_> = rig.session.backfill.iter().map(|b| (b.1, b.2)).collect();
  assert_eq!(waiting, [(2, 1), (1, 2)]);
  rig.ask(rows(1, 1, 2, &[8], false));
  rig.ask(state(2));
  rig.tick();
  assert!(rig.session.history.is_empty() && rig.session.backfill.is_empty());
}

#[test]
fn config_replaces_row_formats_before_the_next_live_update() {
  let mut rig = Rig::connected(vec![]);
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 0.0;
  let mut layout = config(1, "Rows");
  layout["panels"] = serde_json::json!([
    {"id": 1, "module": "spectrogram"},
    {"id": 2, "module": "spectrogram"}
  ]);
  rig.ask(layout.clone());
  rig.ask(state(1));
  rig.ask(rows(1, 1, 1, &[4], false));
  rig.ask(rows(1, 1, 1, &[3], true));
  rig.ask(rows(1, 2, 2, &[6], true));
  rig.tick();
  assert_eq!(rig.session.backfill.len(), 2);
  layout["revision"] = 2.into();
  layout["panels"][0]["module"] = "waveform".into();
  layout["rowBoundary"] = serde_json::json!({"firstNew": 3, "retained": [2]});
  rig.ask(layout);
  rig.tick();
  assert!(rig.session.history.is_empty());
  assert_eq!(rig.session.backfill.len(), 1);
  assert_eq!(rig.session.backfill[0].1, 2);
  let mut wave = rows(1, 1, 3, &[8], false);
  wave["rowBytes"] = 4.into();
  wave["rows"] = serde_json::json!([1, 2, 3, 4]);
  rig.ask(wave);
  rig.ask(rows(1, 1, 1, &[5], false));
  rig.tick();
  assert_eq!(rig.session.history.len(), 1);
  assert_eq!(rig.session.history[0].rows, Some((1, 3)));
}

#[test]
fn empty_epoch_replaces_both_queues_without_touching_other_panels() {
  let mut rig = Rig::connected(vec![]);
  rig.session.budget.bytes_per_sec = 1.0;
  rig.session.budget.left = 0.0;
  rig.ask(state(1));
  rig.ask(rows(1, 1, 1, &[4], false));
  rig.ask(rows(1, 1, 1, &[3], true));
  rig.ask(rows(1, 2, 1, &[6], true));
  rig.ask(rows(1, 1, 2, &[], false));
  rig.ask(rows(1, 1, 1, &[2], true)); // A delayed row must not undo the clear.
  rig.tick();
  let queued: Vec<_> = rig
    .session
    .history
    .iter()
    .filter_map(|item| item.rows)
    .collect();
  assert_eq!(queued, [(1, 2)]);
  let past: Vec<_> = rig.session.backfill.iter().map(|b| (b.1, b.2)).collect();
  assert_eq!(past, [(2, 1)]);
  rig.session.budget = Budget::new(None);
  assert_eq!(seqs(&rig.drain()), [6]);
}

#[test]
fn a_history_batch_preserves_wire_order_and_rejects_invalid_suffixes_before_the_prefix() {
  let mut rig = Rig::connected(vec![]);
  let conn = rig.conn.unwrap();
  let submit = |rest: Vec<serde_json::Value>| {
    super::super::queue_display_messages(
      &rig.commands,
      conn,
      serde_json::from_value(rows(1, 2, 3, &[1], false)).unwrap(),
      rest
        .into_iter()
        .map(|r| serde_json::from_value(r).unwrap())
        .collect(),
    )
  };
  assert!(submit(vec![state(1)]).is_err());
  assert!(submit(vec![rows(2, 2, 3, &[2], false)]).is_err());
  assert!(submit(vec![rows(1, 2, 3, &[2], false); 8]).is_err());
  assert!(rig.received.try_recv().is_err());
  rig.ask(state(1));
  submit(vec![
    serde_json::json!({"type":"history","generation":1,"start":1,"momentary":[-20.0],"shortTerm":[-21.0]}),
    rows(1, 2, 3, &[2], false),
  ]).unwrap();
  let sent = rig.drain();
  assert_eq!(
    kinds(&sent),
    [
      kind::STATE,
      kind::PANEL_ROWS,
      kind::HISTORY,
      kind::PANEL_ROWS
    ]
  );
  assert_eq!(seqs(&sent), [1, 2]);
}

#[test]
fn a_long_history_arrives_whole_and_in_order() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  rig.ask(serde_json::json!({
    "type": "history", "generation": 1, "start": 100,
    "momentary": vec![-20.0; 2000], "shortTerm": vec![-21.0; 2000],
  }));
  let sent = rig.drain();
  let spans: Vec<_> = sent
    .iter()
    .filter(|m| m.kind == kind::HISTORY)
    .map(|m| {
      let bytes = field(&m.body, 2).unwrap().as_bytes().unwrap().len();
      (uint(field(&m.body, 1)).unwrap(), bytes / 2)
    })
    .collect();
  assert_eq!(spans, [(100, 800), (900, 800), (1700, 400)]);
}

#[test]
fn the_budget_follows_what_the_display_reports() {
  let start = Instant::now();
  let after = |budget: &mut Budget, ms| {
    budget.at = start;
    budget.left = 0.0;
    budget.refill(start + Duration::from_millis(ms))
  };
  let mut default = Budget::new(None);
  assert_eq!(after(&mut default, 10), 2_000.0);
  assert_eq!(after(&mut default, 10_000), DEFAULT_BURST_BYTES);
  assert_eq!(default.pace(), Duration::from_millis(15));

  let mut fast = Budget::new(Some([800_000, 50_000]));
  assert_eq!(after(&mut fast, 10), 8_000.0);
  assert_eq!(after(&mut fast, 10_000), 50_000.0);

  // A useless report must not stop the link: a frame always fits the burst.
  let mut none = Budget::new(Some([0, 0]));
  assert!(after(&mut none, 10_000) >= PACED_RESERVE_BYTES + PANEL_FRAME_HEADROOM_BYTES);
}

/// The messages the frontend's builders make (`deviceMessages.contract.test.js`), sent through the
/// session: each parses, is one the display gets, and reads back with what the builder put in.
#[test]
fn every_message_the_frontend_builds_reaches_the_display() {
  let built: Vec<serde_json::Value> =
    serde_json::from_str(include_str!("fixtures/messages.json")).unwrap();
  let mut rig = Rig::connected(vec![]);
  for json in built {
    rig.session.budget = Budget::new(None);
    rig.ask(json.clone());
    let sent = rig.drain();
    let name = json["type"].as_str().unwrap();
    let expected = match name {
      "config" => kind::CONFIG,
      "state" => kind::STATE,
      "measure" => kind::MEASURE,
      "actionResult" => kind::ACTION_RESULT,
      "history" => kind::HISTORY,
      "panelData" => kind::PANEL_DATA,
      "panelRows" => kind::PANEL_ROWS,
      other => panic!("{other}"),
    };
    let sent: Vec<_> = sent
      .into_iter()
      .filter(|m| m.kind != kind::KEEP_ALIVE)
      .collect();
    if expected == kind::CONFIG && kinds(&sent).contains(&kind::PART) {
      let last = sent.last().unwrap();
      assert_eq!(
        uint(field(&last.body, 1)).map(|i| i + 1),
        uint(field(&last.body, 2))
      );
      continue;
    }
    assert!(!sent.is_empty(), "{name} reached nobody");
    assert!(sent.iter().all(|m| m.kind == expected), "{name}");
    match name {
      "config" => {
        let axes = field(&sent[0].body, 7).and_then(|v| v.as_bool());
        assert_eq!(axes, json["axes"].as_bool(), "Hide Axes & Labels");
      }
      "panelRows" => {
        let wanted: Vec<_> = json["seqs"].as_array().unwrap().iter().collect();
        assert_eq!(
          seqs(&sent).len(),
          wanted.len(),
          "every row, {} at {} bytes",
          wanted.len(),
          json["rowBytes"]
        );
      }
      "panelData" => {
        let data = field(&sent[0].body, 2).unwrap().as_map().unwrap();
        for key in json["data"].as_object().unwrap().keys() {
          assert!(data.iter().any(|(k, _)| k.as_text() == Some(key)), "{key}");
        }
        if let Some(viewport) = json["data"]["statsViewport"].as_array() {
          let transmitted = data
            .iter()
            .find(|(key, _)| key.as_text() == Some("statsViewport"))
            .unwrap()
            .1
            .as_array()
            .unwrap();
          assert_eq!(
            transmitted,
            &viewport
              .iter()
              .map(|value| int(value.as_u64().unwrap()))
              .collect::<Vec<_>>()
          );
        }
      }
      _ => {}
    }
  }
}

fn candidate(id: Option<&str>, port: &str) -> Candidate {
  Candidate {
    id: id.map(str::to_owned),
    port: port.to_owned(),
    model: GUITION_7,
  }
}

fn chosen(candidates: Vec<Candidate>, serial: Option<&str>) -> Result<String, SearchCode> {
  choose(candidates, serial)
    .map(|port| port.name)
    .map_err(|(code, _)| code)
}

#[test]
fn the_chosen_display_is_found_by_serial_number_and_only_then() {
  let two = || {
    vec![
      candidate(Some("94:A9"), "/dev/cu.usbmodem1"),
      candidate(Some("12:34"), "/dev/cu.usbmodem2"),
    ]
  };
  assert_eq!(chosen(two(), Some("12:34")), Ok("/dev/cu.usbmodem2".into()));
  assert_eq!(chosen(two(), Some("56:78")), Err(SearchCode::NotFound));
  let mut duplicate = two();
  duplicate[1].id = duplicate[0].id.clone();
  assert_eq!(
    chosen(duplicate, Some("94:A9")),
    Err(SearchCode::OpenFailed)
  );
  // Only explicit trial mode may open an unselected candidate.
  assert_eq!(chosen(two(), None), Err(SearchCode::ChooseDisplay));
  assert_eq!(
    chosen(vec![candidate(Some("94:A9"), "/dev/cu.usbmodem1")], None),
    Err(SearchCode::ChooseDisplay)
  );
  assert_eq!(chosen(vec![], None), Err(SearchCode::NoDisplay));
  assert_eq!(
    chosen(vec![candidate(None, "/dev/cu.usbmodem1")], None),
    Err(SearchCode::OpenFailed)
  );
}

#[test]
fn only_a_stable_sole_alternative_is_reported_without_opening_its_port() {
  let start = Instant::now();
  let selected = Some("A");
  let other = candidate(Some("B"), "usb2");
  let mut watch = ReplacementWatch::default();
  let mut scan =
    |ms, ports: &[Candidate]| watch.observe(selected, ports, start + Duration::from_millis(ms));
  let sole = std::slice::from_ref(&other);
  assert!(scan(0, sole).is_none());
  assert!(scan(1999, sole).is_none());
  let hint = scan(2000, sole).unwrap();
  assert_eq!(hint.missing, "A");
  assert_eq!(hint.candidate, "B");
  // Retries must still offer the display after an installation lock is released.
  assert!(scan(3000, sole).is_some());
  for (index, interruption) in [
    vec![],
    vec![candidate(Some("A"), "original")],
    vec![other.clone(), candidate(Some("A"), "original")],
    vec![other.clone(), other.clone()],
    vec![candidate(None, "anonymous")],
    vec![candidate(Some("C"), "usb3")],
  ]
  .iter()
  .enumerate()
  {
    let ms = 4000 + index as u64 * 4000;
    assert!(scan(ms, interruption).is_none());
    assert!(scan(ms + 1000, sole).is_none());
    assert!(scan(ms + 3000, sole).is_some());
  }
  assert!(watch
    .observe(None, sole, start + Duration::from_secs(40))
    .is_none());
}

#[test]
fn reconnect_stays_with_the_selected_display() {
  let mut rig = Rig::connected(vec![(3, "94:A9".into())]);
  let serial = Some(rig.session.display.serial.as_str());
  assert_eq!(
    chosen(vec![candidate(Some("12:34"), "replacement")], serial),
    Err(SearchCode::NotFound)
  );
  assert_eq!(
    chosen(vec![candidate(Some("94:A9"), "new-port")], serial),
    Ok("new-port".into())
  );

  rig.hello(vec![(3, "12:34".into())]);
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::PortLost(_)
  ));
  assert!(rig.events.0.lock().unwrap().is_empty());
  assert!(rig.cable.lock().unwrap().to_display.is_empty());
}

#[test]
fn a_missing_or_mismatched_model_cannot_receive_a_welcome() {
  for model in ["", "unknown", GUITION_10] {
    let mut rig = Rig::new();
    rig.hello(vec![(2, model.into())]);
    assert!(
      matches!(rig.session.run(&rig.received, &rig.events), End::PortLost(reason) if reason.contains("model"))
    );
    assert!(rig.sent().is_empty());
    assert!(rig.events().is_empty());
  }
}

#[test]
fn a_compatible_display_without_an_identity_is_never_connected() {
  let mut rig = Rig::new();
  rig.hello(vec![(3, "".into())]);
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::PortLost(_)
  ));
  assert!(rig.events.0.lock().unwrap().is_empty());
  assert!(rig.cable.lock().unwrap().to_display.is_empty());
}

#[test]
fn a_serial_port_without_a_handshake_is_released() {
  let mut rig = Rig::new();
  rig.session.handshake_deadline = Some(Instant::now());
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::PortLost(reason) if reason.contains("handshake")
  ));
}

#[test]
fn an_incompatible_board_remains_visible_only_while_it_answers() {
  let mut rig = Rig::new();
  rig.say(kind::HELLO, int_map(vec![(0, int(2))]));
  assert_eq!(kinds(&rig.tick()), [kind::INCOMPATIBLE]);
  assert!(rig.session.handshake_deadline.is_some());
  rig.session.handshake_deadline = Some(Instant::now());
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::PortLost(_)
  ));
}

#[test]
fn a_failed_welcome_does_not_confirm_the_display() {
  let mut rig = Rig::new();
  rig.hello(vec![]);
  rig.cable.lock().unwrap().write_fails = true;
  assert!(matches!(
    rig.session.run(&rig.received, &rig.events),
    End::PortLost(_)
  ));
  assert!(rig.session.welcomed.is_none());
  assert!(rig.events.0.lock().unwrap().is_empty());
}

#[test]
fn short_rows_go_out_by_bytes_rather_than_one_a_round() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  for seq in 0..20 {
    rig.ask(rows(1, 1, 1, &[seq], false));
  }
  rig.session.budget = Budget::new(None);
  rig.session.budget.left = rig.session.budget.burst;
  let sent = rig.tick();
  // 20 rows of 256 bytes fit one burst of the default budget: no 15 ms pace between them.
  assert!(seqs(&sent).len() >= 10, "sent {:?}", seqs(&sent));
}

#[test]
fn rows_go_out_while_a_polar_sample_waits_for_its_pace() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(polar_config(1, 1));
  rig.ask(state(1));
  rig.tick();
  rig.ask(polar_sample(1, 1, 1, true, 10));
  rig.ask(rows(1, 1, 1, &[1, 2], false));
  rig.session.budget = Budget::new(None);
  rig.session.last_polar = Instant::now();
  let sent = rig.tick();
  assert_eq!(seqs(&sent), [1, 2]);
  assert!(
    polar_frames(&sent).is_empty(),
    "the Polar Sample is not due yet"
  );
}

#[test]
fn rows_that_fall_behind_are_dropped_and_their_panels_start_again() {
  let mut rig = Rig::connected(vec![]);
  rig.ask(state(1));
  rig.session.budget.bytes_per_sec = 1.0; // The display cannot keep up.
  rig.session.budget.left = 0.0;
  rig.ask(rows(1, 1, 1, &[1, 2], false));
  rig.ask(rows(1, 2, 4, &[1], false));
  rig.ask(rows(1, 2, 4, &[0], true));
  rig.ask(serde_json::json!({
    "type": "history", "generation": 1, "start": 0,
    "momentary": [-20.0], "shortTerm": [-21.0],
  }));
  rig.tick();
  assert!(rig.events().is_empty(), "not yet behind");
  for paced in rig.session.history.iter_mut() {
    paced.queued -= MAX_ROW_LAG + Duration::from_millis(1);
  }
  rig.tick();
  let conn = rig.conn.unwrap();
  match &rig.events()[..] {
    [LinkEvent::RowsDropped {
      connection_id,
      panels,
    }] => {
      assert_eq!(*connection_id, conn);
      assert_eq!(panels, &[1, 2]);
    }
    other => panic!("unexpected events {other:?}"),
  }
  // Loudness history still goes; the rows and the dropped epoch's backfill do not.
  assert!(rig.session.history.iter().all(|paced| paced.rows.is_none()));
  assert!(rig.session.backfill.is_empty());
  // Rows of a dropped epoch still on their way are dropped; a newer epoch starts again.
  rig.ask(rows(1, 1, 1, &[3], false));
  rig.ask(rows(1, 2, 5, &[2], false));
  rig.tick();
  let waiting: Vec<_> = rig.session.history.iter().filter_map(|p| p.rows).collect();
  assert_eq!(waiting, [(2, 5)]);
  assert!(!rig.session.stale_rows.contains_key(&2));
  rig.session.budget = Budget::new(None);
  let rest = rig.drain();
  assert_eq!(seqs(&rest), [2]);
}

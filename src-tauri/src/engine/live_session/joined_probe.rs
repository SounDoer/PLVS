//! Offline stdin/stdout adapter for the macOS integration probe.
use super::*;
use crate::web_display::server::{Server, ServerConfig};
use std::{io::BufRead, sync::mpsc::Receiver, time::Instant};

fn emit(kind: &str, bytes: &[u8]) {
  println!("LINK {kind} {}", STANDARD.encode(bytes));
}

fn gate(rx: &Receiver<String>, name: &str) {
  assert_eq!(rx.recv_timeout(WAIT).expect("probe handshake"), name);
}

// One real analysis for both native registrations. Input cadence is set by the
// fixture, so no capture clock or device is involved.
#[test]
#[ignore = "run via node scripts/display-runtime/run.mjs --linked"]
fn joined_display() {
  let count: u64 = std::env::var("PLVS_LINK_FRAMES").unwrap().parse().unwrap();
  assert!(matches!(count, 300 | 5100));
  let (tx, rx) = sync_channel(256);
  // Pass the loopback invitation to the test driver over an anonymous pipe.
  let server = Server::start(
    ServerConfig {
      bind: (std::net::Ipv4Addr::LOCALHOST, 0).into(),
      max_clients: 2,
      require_invite: true,
      page_stats: false,
    },
    Arc::new(|_| None),
  )
  .unwrap();
  emit("I", server.invitation().as_bytes());
  let server = Arc::new(server);
  let publisher = server.clone();
  let audience = |wanted| {
    let start = Instant::now();
    while server.client_count() != wanted {
      assert!(start.elapsed() < WAIT, "Unexpected audience");
      std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(server.dropped_frames(), 0);
  };
  let (live, history, first) = setup();
  let live = Arc::new(live);
  let source = live.clone();
  std::thread::spawn(move || {
    for line in std::io::stdin().lock().lines() {
      let line = line.unwrap();
      if let Some(payload) = line.strip_prefix("P ") {
        let (reader, payload) = payload.split_once(' ').unwrap();
        let (clients, packet) = payload.split_once(' ').unwrap();
        let ids = serde_json::from_str::<Vec<u64>>(clients).unwrap();
        // A quiet input can still be valid. Test attachment ownership rather
        // than interpreting silence as failure. Never hold the reader lock
        // while a socket queue is being serviced.
        let authorized = source
          .readers
          .with("F", reader.parse().unwrap(), |_| Ok(()))
          .is_ok();
        let audience = authorized
          .then(|| publisher.publish(&ids, (!packet.is_empty()).then(|| packet.to_owned())));
        println!("LINK A {}", serde_json::to_string(&audience).unwrap());
      } else if line == "retire" {
        // All previous publications have a reply before closing the VM.
        println!("LINK R retire");
      } else if tx.send(line).is_err() {
        break;
      }
    }
  });
  let mut rows = Rows::default();
  let mut meter = MeterPipeline::new(48000, 2);
  let mut pcm = vec![0.; 1920];
  for (stream, frames) in [(1, count), (2, 300), (3, 90), (4, 90)] {
    if stream >= 3 {
      rows = Rows::default();
      meter = MeterPipeline::new(48000, 2);
    }
    let boundary = if stream == 1 {
      first
    } else {
      live
        .control
        .lock()
        .unwrap()
        .open_input(stream, stream == 2, 48000, 2, None, false)
    };
    let attach = |name: &'static str, desktop| {
      live
        .attach_reader(name, &history, None, desktop, move |message| {
          // Control replies below are sent explicitly after the final credits.
          if let InvokeResponseBody::Raw(bytes) = message {
            emit(name, &bytes);
          }
          Ok(())
        })
        .unwrap()
    };
    let desktop = attach("D", Some((stream, Arc::default())));
    let external = attach("F", None);
    let ticket = Ticket {
      id: external.reader_id,
      version: external.version,
    };
    let plan = live.requests.lock().unwrap().plan.clone();
    assert_eq!(plan.union.spectrum.len(), 1);
    let checkpoint = |name, b, rows: &Rows| {
      let cut = Cut::take(&plan, ticket, b, Arc::new(rows.clone())).unwrap();
      assert!(cut.encode(&live, &history, "D").is_err());
      emit(name, &cut.encode(&live, &history, "F").unwrap());
      let local = Ticket {
        id: desktop.reader_id,
        version: desktop.version,
      };
      let host = Cut::take(&plan, local, b, cut.rows.clone()).unwrap();
      emit(
        if name == "B" { "W" } else { "T" },
        &host.encode(&live, &history, "D").unwrap(),
      );
      cut
    };
    // Prime the FFT window before timing or counting delivered observations.
    if stream != 2 {
      meter
        .push_pcm_f32_with_requests(
          &vec![0.; 49152],
          &plan.union,
          None,
          false,
          Default::default(),
        )
        .unwrap();
    }
    checkpoint("B", boundary, &rows);
    gate(&rx, "ready");
    audience(2);
    let mut delivery = Delivery::new(live.requests.clone());
    let mut credits = [0u64; 2];
    let mut ack = |line: String| {
      let (owner, value) = line.split_once(' ').unwrap();
      let index = match owner {
        "D" => 0,
        "F" => 1,
        _ => panic!("unexpected reply {line}"),
      };
      let seq = value.parse::<u64>().unwrap();
      assert!(seq > credits[index]);
      let id = [desktop.reader_id, ticket.id][index];
      live.readers.ack(owner, id, stream, seq, None).unwrap();
      credits[index] = seq;
    };
    let start = Instant::now();
    for seq in 1..=frames {
      let target = start + Duration::from_millis(seq * 20);
      std::thread::sleep(target.saturating_duration_since(Instant::now()));
      for line in rx.try_iter() {
        ack(line);
      }
      let gain = if stream == 1 && (35..=52).contains(&seq) {
        0.45
      } else if stream == 2 && (198..=223).contains(&seq) {
        // A peak only the healthy reader sees before the stopped checkpoint.
        0.95
      } else if stream >= 3 {
        0.025
      } else {
        0.12
      };
      for (i, pair) in pcm.as_chunks_mut::<2>().0.iter_mut().enumerate() {
        let t = i as f32 * std::f32::consts::TAU / 48000.;
        pair[0] = gain * ((500. + (seq % 13) as f32 * 50.) * t).sin();
        pair[1] = gain * 0.5 * (1500. * t).sin();
      }
      meter.expire_frame_throttle();
      let frame = meter
        .push_pcm_f32_with_requests(&pcm, &plan.union, None, false, Default::default())
        .unwrap();
      fold(&mut rows, &frame);
      // The second stream deliberately receives no Desktop credit.
      assert_eq!(
        delivery.publish(frame, Default::default(), boundary, &plan),
        Some(stream != 2 || seq <= MAX_FRAMES_INFLIGHT)
      );
    }
    let expected = [if stream == 2 { 0 } else { frames }, frames];
    loop {
      let line = rx.recv_timeout(WAIT).expect("waiting for credit");
      if line == "viewed" {
        break;
      }
      ack(line);
    }
    assert_eq!(credits, expected);
    assert_eq!(
      delivery.desktop_messages(stream),
      if stream == 2 {
        MAX_FRAMES_INFLIGHT
      } else {
        frames
      }
    );
    if stream == 4 {
      // Lose the native registration without delivering Stop, closing the
      // publisher or touching either socket. Its cached view is still Live.
      live.readers.detach("F", ticket.id);
      assert_eq!(
        live.control.lock().unwrap().inspect().stream_id,
        Some(stream)
      );
      gate(&rx, "done");
      audience(0);
      live.control.lock().unwrap().close(stream);
      live.readers.detach_window("D");
      continue;
    }
    live.control.lock().unwrap().close(stream);
    let stop = live.control.lock().unwrap().inspect();
    let cut = checkpoint("S", stop, &rows);
    gate(&rx, "done");
    audience(0);
    live.readers.detach_window("D");
    live.readers.detach_window("F");
    assert!(cut.encode(&live, &history, "F").is_err());
  }
  println!("LINK complete");
}

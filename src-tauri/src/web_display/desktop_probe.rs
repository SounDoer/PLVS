//! Interactive synthetic input for the production Web Display host.
//! The driver replaces the IPC transport, never the application or a device.
use super::*;
use crate::engine::{
  live_history,
  live_session::{delivery::Delivery, LiveSession},
  MeterPipeline,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::io::BufRead;
use tauri::ipc::InvokeResponseBody;

#[test]
#[ignore = "run via node scripts/display-runtime/desktop.mjs"]
fn desktop_recovery() {
  let web = WebDisplay::default();
  let share = web
    .share("start", None, || {
      Server::start(
        ServerConfig {
          bind: (Ipv4Addr::LOCALHOST, 0).into(),
          max_clients: 2,
          require_invite: true,
          page_stats: false,
        },
        Arc::new(|_| None),
      )
      .map_err(|e| e.to_string())
    })
    .unwrap();
  let live = LiveSession::default();
  let worker = live.begin_capture(7).unwrap();
  let history = live_history::Session::new(std::env::temp_dir());
  let boundary = live
    .control
    .lock()
    .unwrap()
    .open_input(7, false, 48000, 2, None, false);
  let mut delivery = Delivery::new(live.requests.clone());
  let mut meter = MeterPipeline::new(48000, 2);
  println!("HOST {}", json!({"share": share, "boundary": boundary}));
  let mut active = None;
  for line in std::io::stdin().lock().lines() {
    let req: Value = serde_json::from_str(&line.unwrap()).unwrap();
    let a = &req["args"];
    let reader = || a["readerId"].as_u64().unwrap();
    let reply = match req["command"].as_str().unwrap() {
      "attach_live_reader" => {
        assert!(a["requests"].is_null() && a["desktopStreamId"].is_null());
        let callback = a["callback"].as_u64().unwrap();
        let state = live
          .attach_reader("main", &history, None, None, move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
              println!(
                "HOST {}",
                json!({"callback": callback,"bytes": STANDARD.encode(bytes)})
              );
            }
            Ok(())
          })
          .unwrap();
        assert!(active.replace(state.reader_id).is_none());
        json!(state)
      }
      "ack_live_reader" => {
        live
          .readers
          .ack("main", reader(), 7, a["seq"].as_u64().unwrap(), None)
          .unwrap();
        Value::Null
      }
      "detach_live_reader" => {
        assert_eq!(active.take(), Some(reader()));
        live.readers.detach("main", reader());
        assert!(live.readers.ack("main", reader(), 7, 0, None).is_err());
        Value::Null
      }
      "web_display_publish" => {
        let stamp = serde_json::from_value(a["live"].clone()).unwrap();
        let response = web.publish_view(
          &live,
          stamp,
          a["session"].as_str().unwrap(),
          &serde_json::from_value::<Vec<u64>>(a["clients"].clone()).unwrap(),
          a["packet"].as_str().map(String::from),
        );
        match response {
          Ok(value) => json!(value),
          Err(message) => json!({"error": message}),
        }
      }
      "tick" => {
        worker.answer_display_probe();
        if let Some(gain) = a["gain"].as_f64() {
          let plan = live.requests.lock().unwrap().plan.clone();
          meter.expire_frame_throttle();
          let frame = meter
            .push_pcm_f32_with_requests(
              &vec![gain as f32; 1920],
              &plan.union,
              None,
              false,
              Default::default(),
            )
            .unwrap();
          delivery.publish(frame, Default::default(), boundary, &plan);
        }
        Value::Null
      }
      _ => panic!("unexpected probe command"),
    };
    println!("HOST {}", json!({"id": req["id"], "reply":reply}));
  }
  assert!(active.is_none());
  assert_eq!(live.control.lock().unwrap().inspect().stream_id, Some(7));
  web.share("stop", None, || unreachable!()).unwrap();
}

use super::super::{Audience, Identity};
use super::*;
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::io::{duplex, DuplexStream};
use tokio_rustls::{client::TlsStream, TlsConnector};

type Client = TlsStream<DuplexStream>;

fn fixture() -> (tempfile::TempDir, Arc<Shared>) {
  let dir = tempfile::tempdir().unwrap();
  let identity = Identity::open(dir.path()).unwrap();
  (
    dir,
    Shared::new(identity, "127.0.0.1".into(), 9999).unwrap(),
  )
}
fn status(host: &Shared) -> super::super::Status {
  host.status("status", None).unwrap()
}

async fn connect(host: &Arc<Shared>, key: u8, invite: &str) -> Client {
  connect_via(host, key, invite, None).await
}

fn connector(host: &Shared) -> TlsConnector {
  let mut roots = rustls::RootCertStore::empty();
  roots
    .add(CertificateDer::from(
      host.state.lock().unwrap().identity.test_cert(),
    ))
    .unwrap();
  #[expect(deprecated, reason = "Same provider as the dev Workbench")]
  let cfg =
    rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
      .with_protocol_versions(&[&rustls::version::TLS13])
      .unwrap()
      .with_root_certificates(roots)
      .with_no_client_auth();
  TlsConnector::from(Arc::new(cfg))
}

async fn connect_via(host: &Arc<Shared>, key: u8, invite: &str, device: Option<Device>) -> Client {
  let (a, b) = duplex(64000);
  tokio::spawn(serve(host.clone(), b, device));
  let mut client = connector(host)
    .connect(ServerName::try_from("plvs.local").unwrap(), a)
    .await
    .unwrap();
  let hello = json!({"protocol":1,"secret":STANDARD.encode([key;32]),"invite":invite});
  client
    .write_all(format!("{hello}\n").as_bytes())
    .await
    .unwrap();
  client.flush().await.unwrap();
  client
}
async fn packet(client: &mut (impl AsyncRead + Unpin)) -> Value {
  timeout(Duration::from_secs(3), async {
    let len = client.read_u32().await.unwrap();
    assert!(len <= 16384);
    let mut data = vec![0; len as usize];
    client.read_exact(&mut data).await.unwrap();
    serde_json::from_slice(&data).unwrap()
  })
  .await
  .unwrap()
}
async fn pending_live(host: &Shared) -> Value {
  timeout(Duration::from_secs(2), async {
    loop {
      let next = json!(status(host).controls);
      if !next["pending"].is_null() {
        return next["pending"].clone();
      }
      tokio::task::yield_now().await;
    }
  })
  .await
  .unwrap()
}

fn invite(host: &Shared) -> String {
  host.status("invite", None).unwrap().invitation.unwrap()["invite"]
    .as_str()
    .unwrap()
    .to_owned()
}

#[test]
fn usb_approval_is_single_use_and_bound_to_the_current_request() {
  let (_dir, host) = fixture();
  let pending = |id: &str| {
    let (reply, receiver) = oneshot::channel();
    host.state.lock().unwrap().approval = Some(Approval {
      id: id.into(),
      device: cable::simulated(),
      reply,
    });
    receiver
  };
  let mut old = pending("old");
  let mut active = pending("current");
  assert!(host.status("allow", Some("old")).is_err());
  assert!(old.try_recv().is_err());
  assert!(host.status("deny", None).is_err());
  host.status("allow", Some("current")).unwrap();
  assert_eq!(active.try_recv(), Ok(true));
  assert!(host.status("allow", Some("current")).is_err());
  drop(pending("expired"));
  assert!(host.status("allow", Some("expired")).is_err());
}

#[test]
fn stopping_preserves_pairing_and_forgetting_only_revokes_the_current_session() {
  use super::super::{Host, Manager};
  let (dir, shared) = fixture();
  let manager = Manager::new(dir.path().to_owned());
  let install = |shared: Arc<Shared>| {
    *manager.host.lock().unwrap() = Some(Host {
      shared,
      job: tauri::async_runtime::spawn(std::future::pending()),
      _bonjour: None,
    });
  };
  shared
    .state
    .lock()
    .unwrap()
    .identity
    .store(Some([1; 32]))
    .unwrap();
  let first = shared.session.clone();
  install(shared);
  manager.control("stop", Some(&first)).unwrap();
  assert!(manager.control("allow", Some("old")).is_err());
  let second = Shared::new(
    Identity::open(dir.path()).unwrap(),
    "127.0.0.1".into(),
    9999,
  )
  .unwrap();
  let current = second.session.clone();
  install(second);
  assert!(manager.control("forget", Some(&first)).is_err());
  assert!(manager.control("stop", Some(&first)).is_err());
  assert!(manager.control("status", None).unwrap().unwrap().paired);
  manager.control("forget", Some(&current)).unwrap();
  assert!(Identity::open(dir.path()).unwrap().paired().is_none());
}

#[tokio::test]
async fn interrupted_approval_does_not_deny_the_next_cable_request() {
  let (_dir, host) = fixture();
  let device = cable::simulated();
  let hello = json!({"protocol":1,"secret":STANDARD.encode([7;32])});
  for deny in [false, true] {
    let mut stream = BufReader::new(duplex(1024).0);
    let (result, ()) = tokio::join!(
      authorize(&host, &mut stream, Some(&device), &hello),
      async {
        let token = status(&host).approval.unwrap();
        if deny {
          host.status("deny", Some(&token)).unwrap();
        } else {
          host.state.lock().unwrap().approval = None;
        }
      }
    );
    assert!(result.is_none());
    assert!(status(&host).approval.is_none());
    let mut state = host.state.lock().unwrap();
    assert_eq!(
      cable::candidate(std::slice::from_ref(&device), &mut state.declined).is_none(),
      deny
    );
  }
}

#[tokio::test]
async fn private_invitation_is_session_bound_and_revocable_without_returning_the_secret_again() {
  let (_dir, host) = fixture();
  assert!(host.status("issue", Some("stale")).is_err());
  assert!(host.status("showCode", Some("stale")).is_err());
  let result = host.status("issue", Some(&host.session)).unwrap();
  let payload = result.invitation.unwrap();
  let secret = payload["invite"].as_str().unwrap();
  let id = result.invitation_id.unwrap();
  assert_ne!(secret, id);
  assert!(matches!(result.expires_in_seconds, Some(1..=120)));
  assert!(!serde_json::to_string(&status(&host))
    .unwrap()
    .contains(secret));
  assert!(host.status("issue", Some(&host.session)).is_err());
  assert!(host.status("revoke", Some("stale")).is_err());
  host.status("revoke", Some(&id)).unwrap();
  assert!(host.status("revoke", Some(&id)).is_err());
  let mut client = connect(&host, 1, secret).await;
  assert_eq!(packet(&mut client).await["error"], "Pairing Declined");
  invite(&host);
  assert!(host.status("issue", Some(&host.session)).is_err());
}

#[tokio::test]
async fn expired_dismissed_and_interrupted_invitations_never_grant_access() {
  let (_dir, host) = fixture();
  let expired = invite(&host);
  host
    .state
    .lock()
    .unwrap()
    .invitation
    .as_mut()
    .unwrap()
    .expires = Instant::now();
  let mut first = connect(&host, 1, &expired).await;
  assert_eq!(packet(&mut first).await["error"], "Pairing Declined");
  let closed = invite(&host);
  host.status("dismiss", Some(&closed)).unwrap();
  let mut second = connect(&host, 1, &closed).await;
  assert_eq!(packet(&mut second).await["error"], "Pairing Declined");
  let token = invite(&host);
  let mut interrupted = connect(&host, 1, &token).await;
  assert_eq!(packet(&mut interrupted).await["confirm"], true);
  host.status("dismiss", Some(&token)).unwrap();
  interrupted
    .write_all(b"{\"confirm\":true}\n")
    .await
    .unwrap();
  interrupted.flush().await.unwrap();
  assert_eq!(packet(&mut interrupted).await["error"], "Pairing Declined");
  let token = invite(&host);
  let mut abandoned = connect(&host, 1, &token).await;
  assert_eq!(packet(&mut abandoned).await["confirm"], true);
  drop(abandoned);
  let mut retry = connect(&host, 1, &token).await;
  assert_eq!(packet(&mut retry).await["error"], "Pairing Declined");
  assert!(!status(&host).paired);
}

#[tokio::test]
async fn paired_tls_stream_accepts_only_the_current_display_revision_and_requires_receipts() {
  let (_dir, host) = fixture();
  let mut client = connect(&host, 7, &invite(&host)).await;
  assert_eq!(packet(&mut client).await["confirm"], true);
  client
    .write_all(b"{\"confirm\":true}\nPLVS-USB-DISPLAY/1\n")
    .await
    .unwrap();
  client.flush().await.unwrap();
  let welcome = packet(&mut client).await;
  assert_eq!(welcome["personal"], true);
  assert_eq!(status(&host).path, Some("Wi-Fi"));
  let mut stranger = connect(&host, 9, "").await;
  assert_eq!(packet(&mut stranger).await["error"], "Pairing Declined");
  let revision = status(&host).revision;
  let id = welcome["revision"].as_u64().unwrap();
  assert!(
    matches!(host.publish(&revision,&[id],Some("{}".into())),Some(Audience::Ready(ids)) if ids==[id])
  );
  assert_eq!(packet(&mut client).await, json!({}));
  let choice = json!({"select":{"preset":"meter","revision":revision}});
  client
    .write_all(format!("{{\"count\":1}}\n{choice}\n").as_bytes())
    .await
    .unwrap();
  client.flush().await.unwrap();
  let token = timeout(Duration::from_secs(2), async {
    loop {
      if let Some(req) = status(&host).request {
        return req.token;
      }
      tokio::task::yield_now().await;
    }
  })
  .await
  .unwrap();
  host.status("accept", Some("old")).unwrap();
  assert!(status(&host).selected.is_none());
  host.status("accept", Some(&token)).unwrap();
  assert_eq!(status(&host).selected.as_deref(), Some("meter"));
  assert!(host.publish(&revision, &[id], Some("{}".into())).is_none());
  client
    .write_all(format!("{choice}\n{{\"count\":2}}\n").as_bytes())
    .await
    .unwrap();
  client.flush().await.unwrap();
  timeout(Duration::from_secs(2), async {
    while status(&host).path.is_some() {
      tokio::task::yield_now().await;
    }
  })
  .await
  .unwrap();
  assert!(status(&host).request.is_none());
}

#[tokio::test]
async fn only_a_paired_current_attachment_can_claim_a_live_action_once() {
  let (_dir, host) = fixture();
  let (wifi, _rx) = Attachment::open(host.clone(), false).unwrap();
  let live = |client| {
    json!({
      "client": client, "session": host.session, "revision": status(&host).revision,
      "ticket": serde_json::json!(status(&host).controls)["ticket"], "scope": nonce(), "action":"clear"
    })
  };
  let submit = |value: Value| {
    host
      .state
      .lock()
      .unwrap()
      .request_live(serde_json::from_value(value).unwrap())
  };
  let pending = || {
    json!(status(&host).controls)["pending"]["token"]
      .as_str()
      .map(str::to_owned)
  };
  submit(live(wifi.id));
  assert!(pending().is_none());
  host
    .state
    .lock()
    .unwrap()
    .identity
    .store(Some([7; 32]))
    .unwrap();
  let first = live(wifi.id);
  submit(first.clone());
  let retired = pending().unwrap();
  let (usb, _rx) = Attachment::open(host.clone(), true).unwrap();
  assert!(host.status("claimLive", Some(&retired)).is_err());
  submit(first);
  submit(live(wifi.id));
  assert!(pending().is_none());
  let current = live(usb.id);
  submit(current.clone());
  let token = pending().unwrap();
  submit(current.clone());
  assert_eq!(pending().as_ref(), Some(&token));
  host.status("claimLive", Some(&token)).unwrap();
  assert!(host.status("claimLive", Some(&token)).is_err());
  let result = host.status("liveAccepted", Some(&token)).unwrap();
  assert_eq!(
    json!(result.controls)["result"],
    json!({"ticket":current["ticket"],"accepted":true})
  );
  submit(current);
  assert!(pending().is_none());
  submit(live(usb.id));
  let lost = pending().unwrap();
  drop(usb);
  assert!(host.status("claimLive", Some(&lost)).is_err());
  submit(live(wifi.id));
  let revoked = pending().unwrap();
  host.state.lock().unwrap().identity.store(None).unwrap();
  assert!(host.status("claimLive", Some(&revoked)).is_err());
}

#[tokio::test]
async fn live_commands_require_the_correct_session_client_revision_and_baseline_receipt() {
  let (_dir, host) = fixture();
  let mut client = connect(&host, 3, &invite(&host)).await;
  assert_eq!(packet(&mut client).await["confirm"], true);
  client
    .write_all(b"{\"confirm\":true}\nPLVS-USB-DISPLAY/1\n")
    .await
    .unwrap();
  client.flush().await.unwrap();
  let welcome = packet(&mut client).await;
  let id = welcome["revision"].as_u64().unwrap();
  let revision = status(&host).revision;
  let live = json!({"client":id,"session":host.session,"revision":revision,
    "ticket":json!(status(&host).controls)["ticket"],"scope":nonce(),"action":"startLive"});
  host.publish(&revision, &[id], Some("{}".into())).unwrap();
  assert_eq!(packet(&mut client).await, json!({}));
  let mut reports = format!("{}\n{{\"count\":1}}\n", json!({"live":live}));
  for (key, value) in [
    ("session", json!(nonce())),
    ("client", json!(id + 1)),
    ("revision", json!(nonce())),
    ("ticket", json!(nonce())),
  ] {
    let mut stale = live.clone();
    stale[key] = value;
    reports.push_str(&format!("{}\n", json!({"live":stale})));
  }
  let mut last = live.clone();
  last["action"] = json!("stopLive");
  reports.push_str(&format!("{}\n", json!({"live":last})));
  client.write_all(reports.as_bytes()).await.unwrap();
  client.flush().await.unwrap();
  let request = pending_live(&host).await;
  assert_eq!(request["action"], "stopLive");
  let token = request["token"].as_str();
  host.status("claimLive", token).unwrap();
  let done = host.status("liveRefused", token).unwrap();
  assert_eq!(json!(done.controls)["result"]["accepted"], false);
  let mut invalid = live;
  invalid["action"] = json!("chooseFile");
  assert!(serde_json::from_value::<super::super::live::Command>(invalid).is_err());
}

#[tokio::test]
async fn reconnecting_on_either_path_requires_a_new_baseline_and_drops_pending_live_actions() {
  let (_dir, host) = fixture();
  let mut enrollment = connect(&host, 4, &invite(&host)).await;
  assert_eq!(packet(&mut enrollment).await["confirm"], true);
  enrollment
    .write_all(b"{\"confirm\":true}\nPLVS-USB-DISPLAY/1\n")
    .await
    .unwrap();
  enrollment.flush().await.unwrap();
  assert_eq!(packet(&mut enrollment).await["personal"], true);
  drop(enrollment);

  let mut retired: Option<(Value, String)> = None;
  for (index, path) in ["USB", "Wi-Fi", "USB"].into_iter().enumerate() {
    timeout(Duration::from_secs(2), async {
      while status(&host).path.is_some() {
        tokio::task::yield_now().await;
      }
    })
    .await
    .unwrap();
    assert!(status(&host).paired);
    let device = (path == "USB").then(cable::simulated);
    let mut client = connect_via(&host, 4, "", device).await;
    let hello = packet(&mut client).await;
    assert_eq!(hello["session"], host.session);
    assert_eq!(status(&host).path, Some(path));
    let id = hello["revision"].as_u64().unwrap();
    let current = status(&host);
    let revision = current.revision;
    let controls = json!(current.controls);
    assert!(controls["pending"].is_null() && controls["result"].is_null());
    let ticket = &controls["ticket"];
    let command = |action| {
      json!({"live": {
        "client": id, "session": host.session, "revision": revision,
        "scope": nonce(), "ticket": ticket, "action": action
      }})
    };
    client.write_all(b"PLVS-USB-DISPLAY/1\n").await.unwrap();
    client.flush().await.unwrap();
    let baseline = json!({"config":{},"frame":{},"dashboard":{"ticket":ticket}});
    host
      .publish(&revision, &[id], Some(baseline.to_string()))
      .unwrap();
    assert_eq!(packet(&mut client).await, baseline);

    // The first Clear has the right credentials but precedes the receipt.
    let mut reports = format!("{}\n{{\"count\":1}}\n", command("clear"));
    if let Some((old, token)) = retired.take() {
      assert_ne!(&old["live"]["ticket"], ticket);
      assert!(host.status("claimLive", Some(&token)).is_err());
      reports.push_str(&format!("{old}\n"));
    }
    let start = command("startLive");
    reports.push_str(&format!("{start}\n{start}\n"));
    client.write_all(reports.as_bytes()).await.unwrap();
    client.flush().await.unwrap();
    let pending = pending_live(&host).await;
    assert_eq!(pending["action"], "startLive");
    assert_eq!(pending["scope"], start["live"]["scope"]);
    let token = pending["token"].as_str().unwrap().to_owned();
    if index == 2 {
      host.status("claimLive", Some(&token)).unwrap();
      let done = host.status("liveAccepted", Some(&token)).unwrap();
      assert_eq!(
        json!(done.controls)["result"],
        json!({"ticket":ticket,"accepted":true})
      );
    } else {
      retired = Some((start, token));
    }
  }
  assert!(retired.is_none());
}

#[tokio::test]
async fn handover_drops_retired_intent_and_keeps_independent_flow_control() {
  let (_dir, host) = fixture();
  let (wifi, _wifi_rx) = Attachment::open(host.clone(), false).unwrap();
  let revision = status(&host).revision;
  let command = json!({"preset":"one","revision":revision});
  wifi.select(&command).unwrap();
  let stale = status(&host).request.unwrap().token;
  let (usb, mut usb_rx) = Attachment::open(host.clone(), true).unwrap();
  host.status("accept", Some(&stale)).unwrap();
  assert!(status(&host).selected.is_none());
  wifi.select(&command).unwrap();
  assert!(status(&host).request.is_none());
  assert!(Attachment::open(host.clone(), false).is_none());
  for _ in 0..2 {
    host.publish(&revision, &[wifi.id], Some("{}".into()));
  }
  assert!(
    matches!(host.publish(&revision,&[wifi.id,usb.id],Some("current".into())),Some(Audience::Partial{deferred,..}) if deferred==[wifi.id])
  );
  assert_eq!(&*usb_rx.recv().await.unwrap(), "current");
  drop(wifi);
  assert_eq!(status(&host).path, Some("USB"));
  usb.select(&command).unwrap();
  drop(usb);
  assert!(status(&host).request.is_none());
  host.shutdown();
  assert!(Attachment::open(host, false).is_none());
}

#[test]
fn one_workbench_owns_pairing_and_forget_survives_restart() {
  let (dir, host) = fixture();
  assert!(Identity::open(dir.path()).is_err());
  let pin = host.pin;
  host
    .state
    .lock()
    .unwrap()
    .identity
    .store(Some([7; 32]))
    .unwrap();
  drop(host);
  let mut identity = Identity::open(dir.path()).unwrap();
  assert_eq!(identity.pin(), pin);
  assert_eq!(identity.paired(), Some([7; 32]));
  identity.store(None).unwrap();
  drop(identity);
  assert!(Identity::open(dir.path()).unwrap().paired().is_none());
}

#[cfg(windows)]
#[test]
fn windows_never_stores_a_plaintext_identity_or_replaces_an_unreadable_one() {
  let (dir, host) = fixture();
  let path = dir.path().join("remote-display/identity.dpapi");
  let cert = host.state.lock().unwrap().identity.test_cert();
  drop(host);
  let mut bytes = std::fs::read(&path).unwrap();
  assert!(!bytes.windows(cert.len()).any(|window| window == cert));
  assert!(serde_json::from_slice::<Value>(&bytes).is_err());
  bytes.truncate(bytes.len() / 2);
  std::fs::write(&path, &bytes).unwrap();
  assert!(Identity::open(dir.path()).is_err());
  assert_eq!(std::fs::read(path).unwrap(), bytes);
}

// This uses a disposable profile and a real private network listener.
#[cfg(windows)]
#[tokio::test]
#[ignore = "requires a private IPv4 interface on Windows"]
async fn windows_lan_pair_reopen_and_revoke() {
  use super::super::Manager;
  let dir = tempfile::tempdir().unwrap();
  let manager = Manager::new(dir.path().to_owned());
  let mut first_pin = None;
  for attempt in 0..3 {
    let status = manager.control("start", None).unwrap().unwrap();
    assert!(status.wireless);
    assert_eq!(status.paired, attempt == 1);
    let host = manager
      .host
      .lock()
      .unwrap()
      .as_ref()
      .unwrap()
      .shared
      .clone();
    let (address, port, invite) = if attempt == 0 {
      let code = manager
        .control("invite", None)
        .unwrap()
        .unwrap()
        .invitation
        .unwrap();
      assert_eq!(code["pin"], STANDARD.encode(host.pin));
      first_pin = Some(host.pin);
      (
        code["address"].as_str().unwrap().to_owned(),
        code["port"].as_u64().unwrap() as u16,
        code["invite"].as_str().unwrap().to_owned(),
      )
    } else {
      assert_eq!(first_pin, Some(host.pin));
      (host.address.clone(), host.port, String::new())
    };
    assert!(address.parse::<std::net::Ipv4Addr>().unwrap().is_private());
    let raw = tokio::net::TcpStream::connect((address.as_str(), port))
      .await
      .unwrap();
    let mut client = connector(&host)
      .connect(ServerName::try_from("plvs.local").unwrap(), raw)
      .await
      .unwrap();
    let hello = json!({"protocol":1,"secret":STANDARD.encode([9;32]),"invite":invite});
    client
      .write_all(format!("{hello}\n").as_bytes())
      .await
      .unwrap();
    client.flush().await.unwrap();
    if attempt == 0 {
      assert_eq!(packet(&mut client).await["confirm"], true);
      client.write_all(b"{\"confirm\":true}\n").await.unwrap();
      client.flush().await.unwrap();
    }
    let welcome = packet(&mut client).await;
    if attempt == 2 {
      assert_eq!(welcome["error"], "Pairing Declined");
    } else {
      assert_eq!(welcome["session"], status.session);
      assert_eq!(
        manager.control("status", None).unwrap().unwrap().path,
        Some("Wi-Fi")
      );
      client.write_all(b"PLVS-USB-DISPLAY/1\n").await.unwrap();
      client.flush().await.unwrap();
      let id = welcome["revision"].as_u64().unwrap();
      let frame = json!({"config":{},"frame":{"index":attempt}});
      let revision = host.status("status", None).unwrap().revision;
      host
        .publish(&revision, &[id], Some(frame.to_string()))
        .unwrap();
      assert_eq!(packet(&mut client).await, frame);
    }
    let action = if attempt == 1 { "forget" } else { "stop" };
    assert!(manager
      .control(action, Some(&status.session))
      .unwrap()
      .is_none());
    let weak = Arc::downgrade(&host);
    drop(host);
    drop(client);
    timeout(Duration::from_secs(3), async {
      while weak.upgrade().is_some() {
        sleep(Duration::from_millis(10)).await;
      }
    })
    .await
    .unwrap();
  }
}

// Optional cross-repository acceptance. The client reads an ephemeral
// invitation on stdin. No physical attachment or LAN listener is involved.
#[tokio::test]
#[ignore = "requires a macOS display client and nine-panel replay fixture"]
async fn paired_display_client() {
  use std::io::{Read, Write};
  use std::process::{Command, Stdio};
  let control = std::env::var("PLVS_TEST_REMOTE_CLIENT").expect("Set PLVS_TEST_REMOTE_CLIENT");
  let fixture = std::env::var("PLVS_TEST_REMOTE_REPLAY").expect("Set PLVS_TEST_REMOTE_REPLAY");
  let mut source = std::fs::File::open(fixture).unwrap();
  let mut len = [0; 4];
  source.read_exact(&mut len).unwrap();
  let mut frame = vec![0; u32::from_be_bytes(len) as usize];
  source.read_exact(&mut frame).unwrap();
  let mut baseline: Value = serde_json::from_slice(&frame).unwrap();
  let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
  let dir = tempfile::tempdir().unwrap();
  let shared = Shared::new(
    Identity::open(dir.path()).unwrap(),
    "127.0.0.1".into(),
    listener.local_addr().unwrap().port(),
  )
  .unwrap();
  let invite = shared.status("invite", None).unwrap().invitation.unwrap();
  let mut child = Command::new(control).stdin(Stdio::piped()).spawn().unwrap();
  child
    .stdin
    .take()
    .unwrap()
    .write_all(invite.to_string().as_bytes())
    .unwrap();
  let result = timeout(Duration::from_secs(25), async {
    let (raw, _) = listener.accept().await.unwrap();
    let mut channel = tokio::spawn(serve(shared.clone(), raw, None));
    let desktop = baseline["config"]["state"]["tree"].clone();
    let mut accepted = Vec::new();
    let mut sent = String::new();
    let mut step = 0;
    let mut since = Instant::now();
    while !channel.is_finished() {
      let current = status(&shared);
      if let Some(request) = current.request {
        accepted.push(request.preset.clone());
        shared.status("accept", Some(&request.token)).unwrap();
        since = Instant::now();
      } else if current.path.is_some() {
        let Audience::Ready(ids) = shared.publish(&current.revision, &[], None).unwrap() else {
          panic!("Polling should not enqueue data");
        };
        // A transport switch always starts with a fresh baseline even
        // when the selected Preset and the session did not change.
        let packet = if sent != current.revision {
          sent = current.revision;
          baseline["config"]["remote"] = json!({
            "revision": sent,
            "choices": [{"id": "solo", "name": "Solo Spectrum"}],
            "selected": current.selected
          });
          baseline["config"]["state"]["tree"] = if current.selected.is_some() {
            json!({"type": "leaf", "tabs": ["spectrum"], "activeTab": "spectrum"})
          } else {
            desktop.clone()
          };
          since = Instant::now();
          baseline.to_string()
        } else {
          let mut delta = baseline.clone();
          delta.as_object_mut().unwrap().remove("config");
          delta["pages"] = json!([]);
          delta["sections"] = json!({});
          delta.to_string()
        };
        shared.publish(&sent, &ids, Some(packet));
        if step < 3 && current.selected.is_some() && since.elapsed() > Duration::from_millis(1400) {
          if step == 1 {
            // Unplug. Only the Swift client's normal reconnect logic can
            // establish a fresh connection to the wireless listener.
            channel.abort();
            let _ = channel.await;
            let (raw, _) = listener.accept().await.unwrap();
            channel = tokio::spawn(serve(shared.clone(), raw, None));
          } else {
            // Model the socket returned by usbmux after device discovery.
            let mut raw = tokio::net::TcpStream::connect("127.0.0.1:49683")
              .await
              .unwrap();
            raw.write_all(&shared.pin).await.unwrap();
            let wired = tokio::spawn(serve(shared.clone(), raw, Some(cable::simulated())));
            while status(&shared).path != Some("USB") {
              sleep(Duration::from_millis(10)).await;
            }
            channel = wired;
          }
          step += 1;
          sent.clear();
        }
      }
      sleep(Duration::from_millis(35)).await;
    }
    (step, accepted)
  })
  .await;
  let success = child.try_wait().unwrap().or_else(|| {
    for _ in 0..20 {
      if let Some(exit) = child.try_wait().unwrap() {
        return Some(exit);
      }
      std::thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    child.wait().ok()
  });
  assert!(success.is_some_and(|s| s.success()));
  assert_eq!(result.unwrap(), (3, vec![Some("solo".to_string()), None]));
}

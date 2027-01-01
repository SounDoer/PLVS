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
    Shared::new(identity, Some("127.0.0.1:9999".parse().unwrap())).unwrap(),
  )
}
fn overview(host: &Shared) -> super::super::Status {
  host.status("status", None).unwrap()
}

fn status(host: &Shared) -> Display {
  overview(host).devices.remove(0).display.unwrap()
}

fn enroll(host: &Shared) -> String {
  let mut state = host.state.lock().unwrap();
  let guard = state.sync().unwrap();
  let item = Pairing::new([7; 32], &state.identity.workspace, "iPhone");
  let generation = item.generation.clone();
  state
    .identity
    .update(&guard, |pairs| pairs.push(item))
    .unwrap();
  generation
}

fn edit(host: &Shared, generation: &str) -> String {
  json!({"session":host.session,"generation":generation}).to_string()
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
  #[expect(deprecated, reason = "Same provider as the Workbench")]
  let cfg =
    rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
      .with_protocol_versions(&[&rustls::version::TLS13])
      .unwrap()
      .with_root_certificates(roots)
      .with_no_client_auth();
  TlsConnector::from(Arc::new(cfg))
}

async fn connect_via(host: &Arc<Shared>, key: u8, invite: &str, device: Option<Device>) -> Client {
  connect_version(host, key, invite, device, 1).await
}
async fn connect_version(
  host: &Arc<Shared>,
  key: u8,
  invite: &str,
  device: Option<Device>,
  protocol: u64,
) -> Client {
  let (a, b) = duplex(64000);
  tokio::spawn(serve(host.clone(), b, device));
  let mut client = connector(host)
    .connect(ServerName::try_from("plvs.local").unwrap(), a)
    .await
    .unwrap();
  let hello = json!({"protocol":protocol,"secret":STANDARD.encode([key;32]),"invite":invite});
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
fn usb_provider_loss_cancels_approval_without_resetting_denial_or_wireless() {
  let (_dir, host) = fixture();
  let generation = enroll(&host);
  let (_wifi, _rx) = Attachment::open(host.clone(), false, &generation).unwrap();
  let cable = cable::simulated();
  let observe = |devices: Option<&[Device]>| {
    host.state.lock().unwrap().observe_cables(devices);
    overview(&host)
  };
  let wired = std::slice::from_ref(&cable);
  assert!(observe(Some(wired)).usb_supported);
  let (reply, _pending) = oneshot::channel();
  host.state.lock().unwrap().approval = Some(Approval {
    id: "pending".into(),
    device: cable.clone(),
    reply,
  });
  let unavailable = observe(None);
  assert!(!unavailable.usb_supported && unavailable.wireless);
  assert!(unavailable.approval.is_none());
  assert!(host.status("allow", Some("pending")).is_err());
  assert_eq!(status(&host).path, Some("Wi-Fi"));
  host.state.lock().unwrap().declined = Some(cable.clone());
  observe(None);
  assert!(observe(Some(wired)).usb_supported);
  assert!(host.state.lock().unwrap().declined.is_some());
  observe(Some(&[]));
  assert!(host.state.lock().unwrap().declined.is_none());
  assert_eq!(status(&host).path, Some("Wi-Fi"));
}

#[test]
fn stopping_preserves_pairings_and_forgetting_requires_the_current_session_and_generation() {
  use super::super::{Host, Manager};
  let (dir, shared) = fixture();
  let manager = Manager::new(dir.path().to_owned(), "default".into());
  let install = |shared: Arc<Shared>| {
    manager.runtime.lock().unwrap().host = Some(Host {
      mode: tokio::sync::watch::channel(false).0,
      shared,
      job: tauri::async_runtime::spawn(std::future::pending()),
    });
  };
  let generation = enroll(&shared);
  let stale = edit(&shared, &generation);
  let first = shared.session.clone();
  install(shared);
  manager.control("stop", Some(&first)).unwrap();
  for action in ["allow", "assign", "unassign", "rename", "forget"] {
    assert!(manager.control(action, Some(&stale)).is_err());
  }
  let second = Shared::new(
    Identity::open(dir.path()).unwrap(),
    Some("127.0.0.1:9999".parse().unwrap()),
  )
  .unwrap();
  let current = edit(&second, &generation);
  let other = Pairing::new([8; 32], "default", "iPad");
  let remaining = other.generation.clone();
  {
    let mut state = second.state.lock().unwrap();
    let guard = state.sync().unwrap();
    state
      .identity
      .update(&guard, |pairs| pairs.push(other))
      .unwrap();
  }
  install(second.clone());
  for invalid in [&first, &stale, &second.session, &edit(&second, "stale")] {
    for action in ["forget", "assign", "unassign", "rename"] {
      assert!(manager.control(action, Some(invalid)).is_err());
    }
  }
  assert!(manager.control("stop", Some(&first)).is_err());
  assert_eq!(overview(&second).devices.len(), 2);
  let mut rename: Value = serde_json::from_str(&current).unwrap();
  rename["alias"] = json!("🎧".repeat(33));
  assert!(manager
    .control("rename", Some(&rename.to_string()))
    .is_err());
  assert_eq!(overview(&second).devices[0].name, "iPhone");
  let result = manager.control("forget", Some(&current)).unwrap().unwrap();
  assert_eq!(result.devices.len(), 1);
  assert_eq!(result.devices[0].generation, remaining);
  assert!(manager.control("forget", Some(&current)).is_err());
  assert!(Identity::open(dir.path())
    .unwrap()
    .assigned(&remaining)
    .is_some());
}

#[tokio::test]
async fn interrupted_approval_does_not_deny_the_next_cable_request() {
  let (_dir, host) = fixture();
  let device = cable::simulated();
  let hello = json!({"protocol":1,"secret":STANDARD.encode([7;32])});
  for deny in [false, true] {
    let (desktop, _peer) = duplex(1024);
    let mut stream = BufReader::new(desktop);
    let (result, ()) = tokio::join!(
      authorize(&host, &mut stream, Some(&device), &hello),
      async {
        let token = overview(&host).approval.unwrap();
        if deny {
          host.status("deny", Some(&token)).unwrap();
        } else {
          host.state.lock().unwrap().approval = None;
        }
      }
    );
    assert!(matches!(result, Err(PairingError::Declined)));
    assert!(overview(&host).approval.is_none());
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
  assert!(!serde_json::to_string(&overview(&host))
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
async fn catalogue_outage_retires_the_visible_code_before_recovery() {
  let (dir, host) = fixture();
  let code = invite(&host);
  let path = dir.path().join("remote-display/catalog");
  let stamp = std::fs::read(&path).unwrap();
  std::fs::write(&path, [1]).unwrap();
  assert!(overview(&host).unavailable);
  // Even if the popover cleanup never arrives, the code is already gone.
  std::fs::write(&path, stamp).unwrap();
  assert_eq!(overview(&host).completed_codes, 1);
  let mut client = connect(&host, 1, &code).await;
  assert_eq!(packet(&mut client).await["error"], "Pairing Declined");
  assert!(host
    .status("issue", Some(&host.session))
    .unwrap()
    .invitation
    .is_some());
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
  let before_sleep = invite(&host);
  let mut sleeping = connect(&host, 1, &before_sleep).await;
  assert_eq!(packet(&mut sleeping).await["confirm"], true);
  host.state.lock().unwrap().bound_power = Some(u64::MAX);
  sleeping.write_all(b"{\"confirm\":true}\n").await.unwrap();
  sleeping.flush().await.unwrap();
  assert_eq!(packet(&mut sleeping).await["error"], "Pairing Declined");
  assert!(host.status("invite", None).is_err());
  host.state.lock().unwrap().bound_power = None;
  let closed = invite(&host);
  host.status("dismiss", Some(&closed)).unwrap();
  let mut second = connect(&host, 1, &closed).await;
  assert_eq!(packet(&mut second).await["error"], "Pairing Declined");
  let token = invite(&host);
  let mut interrupted = connect(&host, 1, &token).await;
  assert_eq!(packet(&mut interrupted).await["confirm"], true);
  host.status("dismiss", Some(&token)).unwrap();
  let replacement = host.status("issue", Some(&host.session)).unwrap();
  let id = replacement.invitation_id.unwrap();
  let completed = replacement.completed_codes;
  // Another scan is already awaiting confirmation when the old reply arrives.
  let payload = replacement.invitation.unwrap();
  let token = payload["invite"].as_str().unwrap();
  let mut abandoned = connect(&host, 1, token).await;
  assert_eq!(packet(&mut abandoned).await["confirm"], true);
  interrupted
    .write_all(b"{\"confirm\":true}\n")
    .await
    .unwrap();
  interrupted.flush().await.unwrap();
  assert_eq!(packet(&mut interrupted).await["error"], "Pairing Declined");
  assert_eq!(overview(&host).invitation_id.as_ref(), Some(&id));
  assert_eq!(overview(&host).completed_codes, completed);
  assert!(host.status("showCode", Some(&host.session)).is_err());
  drop(abandoned);
  timeout(Duration::from_secs(2), async {
    while overview(&host).invitation_id.is_some() {
      tokio::task::yield_now().await;
    }
  })
  .await
  .expect("a disconnected scan must release its invitation");
  assert_eq!(overview(&host).completed_codes, completed + 1);
  let mut retry = connect(&host, 1, token).await;
  assert_eq!(packet(&mut retry).await["error"], "Pairing Declined");
  assert!(overview(&host).devices.is_empty());
  let fresh = host
    .status("showCode", Some(&host.session))
    .unwrap()
    .invitation
    .unwrap();
  let mut next = connect(&host, 1, fresh["invite"].as_str().unwrap()).await;
  assert_eq!(packet(&mut next).await["confirm"], true);
  next.write_all(b"{\"confirm\":true}\n").await.unwrap();
  next.flush().await.unwrap();
  assert_eq!(packet(&mut next).await["personal"], true);
  assert_eq!(overview(&host).devices.len(), 1);
}

#[tokio::test]
async fn cancelling_confirmation_releases_the_code_for_cli_issuance() {
  let (_dir, host) = fixture();
  let code = invite(&host);
  let hello = json!({"secret":STANDARD.encode([7;32]),"invite":code});
  let (desktop, mut peer) = duplex(1024);
  let mut stream = BufReader::new(desktop);
  tokio::select! {
    _ = authorize(&host, &mut stream, None, &hello) => panic!("expected a pending scan"),
    request = packet(&mut peer) => assert_eq!(request["confirm"], true),
  }
  let next = host.status("issue", Some(&host.session)).unwrap();
  assert_eq!(next.completed_codes, 1);
  assert!(next.invitation_id.is_some());
  assert!(next.devices.is_empty());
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
  assert!(Attachment::open(host.clone(), false, "unpaired").is_none());
  let generation = enroll(&host);
  let (wifi, _rx) = Attachment::open(host.clone(), false, &generation).unwrap();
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
  let first = live(wifi.id);
  submit(first.clone());
  let retired = pending().unwrap();
  let (usb, _rx) = Attachment::open(host.clone(), true, &generation).unwrap();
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
    json!(result.devices[0].display.as_ref().unwrap().controls)["result"],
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
  host
    .status("forget", Some(&edit(&host, &generation)))
    .unwrap();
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
  assert_eq!(
    json!(done.devices[0].display.as_ref().unwrap().controls)["result"]["accepted"],
    false
  );
  let mut invalid = live;
  invalid["action"] = json!("chooseFile");
  assert!(serde_json::from_value::<super::super::live::Command>(invalid).is_err());
}

#[tokio::test]
async fn wired_pairing_without_lan_requires_approval_once_and_survives_replug() {
  let dir = tempfile::tempdir().unwrap();
  let host = Shared::new(Identity::open(dir.path()).unwrap(), None).unwrap();
  assert!(!overview(&host).wireless);
  assert!(host.status("invite", None).is_err());
  let wait_for_request = || {
    timeout(Duration::from_secs(2), async {
      loop {
        if let Some(id) = overview(&host).approval {
          return id;
        }
        tokio::task::yield_now().await;
      }
    })
  };
  // Closing Remote does not unplug the cable. A new request must not inherit
  // the previous approval or a timeout-based refusal.
  let first_client = connect_via(&host, 9, "", Some(cable::simulated())).await;
  let stale = wait_for_request().await.unwrap();
  drop(first_client);
  timeout(Duration::from_secs(2), async {
    while overview(&host).approval.is_some() {
      tokio::task::yield_now().await;
    }
  })
  .await
  .expect("the closed app left an approval pending");
  assert!(host.state.lock().unwrap().declined.is_none());
  let mut client = connect_via(&host, 9, "", Some(cable::simulated())).await;
  let request = wait_for_request().await.unwrap();
  assert_ne!(stale, request);
  assert!(host.status("allow", Some(&stale)).is_err());
  assert!(overview(&host).devices.is_empty());
  host.status("allow", Some(&request)).unwrap();
  assert_eq!(packet(&mut client).await["confirm"], true);
  client
    .write_all(b"{\"confirm\":true}\nPLVS-USB-DISPLAY/1\n")
    .await
    .unwrap();
  client.flush().await.unwrap();
  let first = packet(&mut client).await;
  assert_eq!(first["port"], 0);
  assert_eq!(first["address"], "");
  assert_eq!(status(&host).path, Some("USB"));
  drop(client);
  timeout(Duration::from_secs(2), async {
    while status(&host).path.is_some() {
      tokio::task::yield_now().await;
    }
  })
  .await
  .unwrap();
  let mut replug = connect_via(&host, 9, "", Some(cable::simulated())).await;
  let next = packet(&mut replug).await;
  assert_eq!(next["assignment"], first["assignment"]);
  assert_ne!(next["revision"], first["revision"]);
  assert!(overview(&host).approval.is_none());
  assert_eq!(status(&host).path, Some("USB"));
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
    assert!(!overview(&host).devices.is_empty());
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
        json!(done.devices[0].display.as_ref().unwrap().controls)["result"],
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
  let generation = enroll(&host);
  let (wifi, _wifi_rx) = Attachment::open(host.clone(), false, &generation).unwrap();
  let revision = status(&host).revision;
  let command = json!({"preset":"one","revision":revision});
  wifi.select(&command).unwrap();
  let stale = status(&host).request.unwrap().token;
  let (usb, mut usb_rx) = Attachment::open(host.clone(), true, &generation).unwrap();
  host.status("accept", Some(&stale)).unwrap();
  assert!(status(&host).selected.is_none());
  wifi.select(&command).unwrap();
  assert!(status(&host).request.is_none());
  assert!(Attachment::open(host.clone(), false, &generation).is_none());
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
  assert!(Attachment::open(host, false, &generation).is_none());
}

#[test]
fn workbenches_share_one_identity_and_forget_survives_restart() {
  let (dir, host) = fixture();
  let pin = host.pin;
  let generation = enroll(&host);
  let mut identity = Identity::for_workspace(dir.path(), "other").unwrap();
  assert_eq!(identity.pin(), pin);
  assert!(identity.find(&[7; 32]).is_some());
  assert!(identity.assigned(&generation).is_none());
  host
    .status("forget", Some(&edit(&host, &generation)))
    .unwrap();
  let _guard = identity.refresh().unwrap();
  assert!(identity.devices().is_empty());
  drop(_guard);
  drop(identity);
  drop(host);
  let identity = Identity::open(dir.path()).unwrap();
  assert_eq!(identity.pin(), pin);
  assert!(identity.devices().is_empty());
}

// A different process must invalidate a resident host even if no status
// poll runs between moving away and moving back to the same Workbench.
#[test]
fn another_process_retires_a_round_trip_assignment_before_publish() {
  const ROOT: &str = "PLVS_REMOTE_ROUND_TRIP_FIXTURE";
  if let Some(root) = std::env::var_os(ROOT) {
    let root = std::path::PathBuf::from(root);
    assert!(root.join("disposable-remote-test").is_file());
    for workspace in ["other", "default"] {
      let host = Shared::new(Identity::for_workspace(&root, workspace).unwrap(), None).unwrap();
      let generation = overview(&host).devices.remove(0).generation;
      host
        .status("assign", Some(&edit(&host, &generation)))
        .unwrap();
    }
    return;
  }
  let (dir, host) = fixture();
  std::fs::write(dir.path().join("disposable-remote-test"), []).unwrap();
  let generation = enroll(&host);
  let (client, mut rx) = Attachment::open(host.clone(), false, &generation).unwrap();
  let revision = status(&host).revision;
  host
    .status("assign", Some(&edit(&host, &generation)))
    .unwrap();
  assert_eq!(status(&host).revision, revision);
  let child = std::process::Command::new(std::env::current_exe().unwrap())
    .arg("remote_display::transport::tests::another_process_retires_a_round_trip_assignment_before_publish")
    .arg("--exact")
    .env(ROOT, dir.path())
    .output().unwrap();
  assert!(child.status.success(), "{child:?}");
  assert!(host
    .publish(&revision, &[client.id], Some("stale".into()))
    .is_none());
  assert!(matches!(
    rx.try_recv(),
    Err(mpsc::error::TryRecvError::Disconnected)
  ));
  let current = overview(&host).devices.remove(0);
  assert!(current.assigned);
  assert_ne!(current.generation, generation);
  assert!(Attachment::open(host, false, &current.generation).is_some());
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

mod remote;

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
    Some(listener.local_addr().unwrap()),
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
      let Some(current) = overview(&shared)
        .devices
        .into_iter()
        .find_map(|item| item.display)
      else {
        sleep(Duration::from_millis(5)).await;
        continue;
      };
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

#[tokio::test]
async fn incompatible_clients_cannot_consume_an_invitation_or_enroll() {
  let (_dir, host) = fixture();
  let code = invite(&host);
  for version in [0, 2] {
    let mut peer = connect_version(&host, 2, &code, None, version).await;
    assert_eq!(
      packet(&mut peer).await,
      json!({"error":"Incompatible Protocol","protocol":1})
    );
    assert!(overview(&host).devices.is_empty());
  }
  let mut peer = connect(&host, 2, &code).await;
  assert_eq!(packet(&mut peer).await["confirm"], true);
  peer.write_all(b"{\"confirm\":true}\n").await.unwrap();
  let reply = packet(&mut peer).await;
  assert_eq!(reply["protocol"], 1);
  assert_eq!(reply["desktopVersion"], env!("CARGO_PKG_VERSION"));
  assert!(reply["name"].is_string());
}

#[test]
fn idle_workbench_can_rename_and_revoke_without_starting_a_host() {
  let (dir, shared) = fixture();
  let generation = enroll(&shared);
  let idle = super::super::Manager::new(dir.path().to_owned(), "second".into());
  let status = idle.control("status", None).unwrap().unwrap();
  assert!(!status.running && status.devices[0].elsewhere);
  let token =
    json!({"session":status.session,"generation":generation,"expectedAlias":"","alias":"Desk"})
      .to_string();
  assert!(idle.control("assign", Some(&token)).is_err());
  let stale_cli =
    json!({"session":status.session,"selector":status.devices[0].selector,"alias":"Old"})
      .to_string();
  idle.control("rename", Some(&token)).unwrap();
  assert!(idle.control("rename", Some(&stale_cli)).is_err());
  assert_eq!(overview(&shared).devices[0].name, "Desk");
  assert!(idle.control("rename", Some(&token)).is_err());
  assert!(idle
    .control("forget", Some(&token))
    .unwrap()
    .unwrap()
    .devices
    .is_empty());
  assert!(overview(&shared).devices.is_empty());
  assert!(idle.control("forget", Some(&token)).is_err());
  assert!(idle.runtime.lock().unwrap().host.is_none());
}

#[test]
fn switching_to_usb_only_drops_invitations_but_keeps_cable_progress() {
  use super::super::{Host, Manager};
  let (dir, shared) = fixture();
  let manager = Manager::new(dir.path().to_owned(), "default".into());
  let generation = enroll(&shared);
  let (usb, mut frames) = Attachment::open(shared.clone(), true, &generation).unwrap();
  let revision = status(&shared).revision;
  let _ = invite(&shared);
  let (mode, mut observed) = tokio::sync::watch::channel(false);
  manager.runtime.lock().unwrap().host = Some(Host {
    mode,
    shared: shared.clone(),
    job: tauri::async_runtime::spawn(std::future::pending()),
  });
  let cable = manager
    .control("usbOnly", Some(&shared.session))
    .unwrap()
    .unwrap();
  assert!(*observed.borrow_and_update());
  assert!(cable.usb_only && !cable.wireless && cable.expires_in_seconds.is_none());
  assert!(shared.status("invite", None).is_err());
  assert_eq!(status(&shared).path, Some("USB"));
  shared
    .publish(&revision, &[usb.id], Some("next".into()))
    .unwrap();
  assert_eq!(&*frames.try_recv().unwrap(), "next");
}

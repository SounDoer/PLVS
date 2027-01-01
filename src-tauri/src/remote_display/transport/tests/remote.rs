//! Test-only Remote peer. Use the same TLS, newline reports and length-prefixed
//! display packets as the app. No device, mDNS, real Workbench or audio input.
use super::*;
use crate::remote_display::network::{supervise, Network};
use std::net::{Ipv4Addr, SocketAddr};
use tokio::{net::TcpStream, sync::watch};

mod soak;

struct Remote {
  tls: TlsConnector,
  pin: String,
  secret: String,
}

struct Session {
  stream: TlsStream<TcpStream>,
  id: u64,
}

impl Remote {
  fn new(host: &Shared, code: &Value) -> Self {
    let mut key = [0; 32];
    getrandom::fill(&mut key).unwrap();
    Self {
      tls: connector(host),
      pin: code["pin"].as_str().unwrap().to_owned(),
      secret: STANDARD.encode(key),
    }
  }

  async fn connect(&self, addr: SocketAddr, invite: &str) -> (TlsStream<TcpStream>, Value) {
    self.handshake(addr, invite, false).await
  }

  async fn handshake(
    &self,
    addr: SocketAddr,
    invite: &str,
    probe: bool,
  ) -> (TlsStream<TcpStream>, Value) {
    self
      .hello(addr, invite, probe, "iPad", !invite.is_empty())
      .await
  }

  async fn hello(
    &self,
    addr: SocketAddr,
    invite: &str,
    probe: bool,
    name: &str,
    enroll: bool,
  ) -> (TlsStream<TcpStream>, Value) {
    timeout(IO, async {
      let raw = TcpStream::connect(addr).await.unwrap();
      raw.set_nodelay(true).unwrap();
      let mut stream = self
        .tls
        .connect(ServerName::try_from("plvs.local").unwrap(), raw)
        .await
        .unwrap();
      let cert = &stream.get_ref().1.peer_certificates().unwrap()[0];
      assert_eq!(STANDARD.encode(Sha256::digest(cert.as_ref())), self.pin);
      let hello = json!({"protocol":1, "secret":self.secret, "layouts":true, "device":name,
        "invite":invite, "probe":probe, "enroll":enroll});
      stream
        .write_all(format!("{hello}\n").as_bytes())
        .await
        .unwrap();
      stream.flush().await.unwrap();
      let mut reply = packet(&mut stream).await;
      if reply["confirm"] == true {
        assert!(!invite.is_empty());
        stream.write_all(b"{\"confirm\":true}\n").await.unwrap();
        stream.flush().await.unwrap();
        reply = packet(&mut stream).await;
      }
      (stream, reply)
    })
    .await
    .expect("Remote handshake timed out")
  }

  async fn attach(&self, host: &Shared, addr: SocketAddr, invite: &str) -> Session {
    let (mut stream, hello) = self.connect(addr, invite).await;
    assert_eq!(hello["session"], host.session);
    assert_eq!(hello["personal"], true);
    assert!(overview(host)
      .devices
      .iter()
      .any(|d| d.assigned && hello["assignment"] == d.generation));
    assert_eq!(hello["address"], addr.ip().to_string());
    assert_eq!(hello["port"], addr.port());
    stream.write_all(b"PLVS-USB-DISPLAY/1\n").await.unwrap();
    stream.flush().await.unwrap();
    Session {
      stream,
      id: hello["revision"].as_u64().unwrap(),
    }
  }
}

impl Session {
  fn display(&self, host: &Shared) -> Display {
    let mut state = host.state.lock().unwrap();
    let _guard = state.sync().unwrap();
    state
      .displays
      .iter()
      .find(|d| d.peers.iter().any(|p| p.id == self.id))
      .unwrap()
      .clone()
  }

  async fn report(&mut self, value: Value) {
    self
      .stream
      .write_all(format!("{value}\n").as_bytes())
      .await
      .unwrap();
    self.stream.flush().await.unwrap();
  }

  async fn frame(&mut self, host: &Shared, index: u64) {
    let current = self.display(host);
    let mut frame = json!({"frame":{"index":index}});
    if index == 0 {
      frame["config"] =
        json!({"remote":{"revision":current.revision, "selected":current.selected}});
    }
    let Some(Audience::Ready(ids)) =
      host.publish(&current.revision, &[self.id], Some(frame.to_string()))
    else {
      panic!("A single acknowledged stream must be writable");
    };
    assert_eq!(ids, [self.id]);
    assert_eq!(packet(&mut self.stream).await, frame);
    self.report(json!({"count":1})).await;
  }

  async fn live(&mut self, host: &Shared, action: &str) -> String {
    let current = self.display(host);
    self
      .report(
        json!({"live":{"action":action, "client":self.id, "session":host.session,
      "scope":nonce(),"revision":current.revision,"ticket":json!(current.controls)["ticket"]}}),
      )
      .await;
    self.pending_action(host, action).await
  }

  async fn pending_action(&self, host: &Shared, action: &str) -> String {
    let pending = timeout(IO, async {
      loop {
        let pending = json!(self.display(host).controls)["pending"].clone();
        if !pending.is_null() {
          break pending;
        }
        tokio::task::yield_now().await;
      }
    })
    .await
    .unwrap();
    assert_eq!(pending["action"], action);
    pending["token"].as_str().unwrap().to_owned()
  }
}

async fn observe(host: &Shared, ready: impl Fn(&crate::remote_display::Status) -> bool) {
  timeout(Duration::from_secs(3), async {
    while !ready(&overview(host)) {
      sleep(Duration::from_millis(5)).await;
    }
  })
  .await
  .expect("Remote state did not converge");
}

fn endpoint(host: &Shared) -> SocketAddr {
  host.state.lock().unwrap().endpoint.unwrap()
}

fn address(code: &Value) -> SocketAddr {
  SocketAddr::from((
    code["address"]
      .as_str()
      .unwrap()
      .parse::<Ipv4Addr>()
      .unwrap(),
    u16::try_from(code["port"].as_u64().unwrap()).unwrap(),
  ))
}

#[tokio::test]
async fn accept_error_preserves_readers_and_code_unless_listener_fails() {
  use crate::remote_display::network::supervise_with;
  use std::io::ErrorKind;
  let dir = tempfile::tempdir().unwrap();
  let host = Shared::new(Identity::open(dir.path()).unwrap(), None).unwrap();
  let (tx, rx) = watch::channel(None);
  let (inject, mut errors) = mpsc::channel(1);
  let (sent, mut received) = mpsc::channel(1);
  let server = tokio::spawn(supervise_with(host.clone(), rx, async move |listener| {
    tokio::select! {
      Some(kind) = errors.recv() => {
        sent.try_send(()).unwrap();
        Err(std::io::Error::from(kind))
      }
      result = listener.accept() => result,
    }
  }));
  let lan = Network {
    ip: Ipv4Addr::LOCALHOST,
    interface: 1,
    power: 0,
  };
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.wireless).await;
  let (one, mut x) = pair(&host).await;
  let (_, mut y) = pair(&host).await;
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let addr = address(&code);
  inject.send(ErrorKind::ConnectionAborted).await.unwrap();
  timeout(IO, received.recv()).await.unwrap().unwrap();
  assert!(overview(&host).wireless);
  x.frame(&host, 1).await;
  y.frame(&host, 1).await;
  let three = Remote::new(&host, &code);
  let mut z = three
    .attach(&host, addr, code["invite"].as_str().unwrap())
    .await;
  z.frame(&host, 0).await;
  assert_eq!(overview(&host).network_revision, 1);
  let old_code = invite(&host);
  inject.send(ErrorKind::InvalidInput).await.unwrap();
  timeout(IO, received.recv()).await.unwrap().unwrap();
  observe(&host, |s| !s.wireless && s.expires_in_seconds.is_none()).await;
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.network_revision == 2).await;
  let stranger = Remote::new(&host, &code);
  assert_eq!(
    stranger.connect(endpoint(&host), &old_code).await.1["error"],
    "Pairing Declined"
  );
  let mut resumed = one.attach(&host, endpoint(&host), "").await;
  resumed.frame(&host, 0).await;
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn occupied_saved_port_preserves_pairing_and_uses_the_new_listener() {
  let dir = tempfile::tempdir().unwrap();
  let host = Shared::new(Identity::open(dir.path()).unwrap(), None).unwrap();
  let (tx, rx) = watch::channel(None);
  let server = tokio::spawn(supervise(host.clone(), rx));
  let lan = Network {
    ip: Ipv4Addr::LOCALHOST,
    interface: 1,
    power: 0,
  };
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.wireless).await;
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let saved = address(&code);
  let remote = Remote::new(&host, &code);
  // Occupy the previously advertised address before the next bind. No
  // credentials or traffic should be sent to the unrelated listener.
  tx.send(None).unwrap();
  observe(&host, |s| !s.wireless).await;
  let occupied = tokio::net::TcpListener::bind(saved).await.unwrap();
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.wireless).await;
  let fresh = host.status("invite", None).unwrap().invitation.unwrap();
  assert_ne!(address(&fresh), saved);
  let mut client = remote
    .attach(&host, address(&fresh), fresh["invite"].as_str().unwrap())
    .await;
  client.frame(&host, 0).await;
  tx.send(None).unwrap();
  observe(&host, |s| !s.wireless).await;
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.wireless).await;
  let latest = endpoint(&host);
  assert_ne!(latest, saved);
  let mut resumed = remote.attach(&host, latest, "").await;
  resumed.frame(&host, 0).await;
  resumed.frame(&host, 1).await;
  drop(occupied);
  // The original port is free again. A phone with filtered multicast
  // still needs the fallback port learned in the last successful welcome.
  let revision = overview(&host).network_revision;
  tx.send(Some(Network { power: 1, ..lan })).unwrap();
  observe(&host, |s| s.network_revision > revision).await;
  assert_eq!(endpoint(&host), latest);
  let mut awake = remote.attach(&host, latest, "").await;
  awake.frame(&host, 0).await;
  awake.frame(&host, 1).await;
  drop(tx);
  server.await.unwrap();
}

async fn with_blocked_save<T>(
  dir: &tempfile::TempDir,
  attempt: impl std::future::Future<Output = T>,
) -> T {
  // Block atomic replacement of this fixture's identity without affecting the catalogue.
  let path = dir.path().join("remote-display").join(if cfg!(windows) {
    "identity.dpapi"
  } else {
    "identity.json"
  });
  let backup = path.with_extension("backup");
  std::fs::rename(&path, &backup).unwrap();
  std::fs::create_dir(&path).unwrap();
  let reply = attempt.await;
  std::fs::remove_dir(&path).unwrap();
  std::fs::rename(backup, path).unwrap();
  reply
}

#[tokio::test]
async fn failed_first_pairing_requires_a_fresh_code_instead_of_waiting_for_a_saved_peer() {
  let dir = tempfile::tempdir().unwrap();
  let (host, tx, server) = workbench(dir.path(), "studio").await;
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let remote = Remote::new(&host, &code);
  let addr = address(&code);
  let token = code["invite"].as_str().unwrap();

  let reply = with_blocked_save(&dir, remote.connect(addr, token)).await.1;

  assert_eq!(reply["error"], "Pairing Declined");
  assert!(overview(&host).devices.is_empty());
  assert_eq!(overview(&host).completed_codes, 1);
  assert!(overview(&host).expires_in_seconds.is_none());
  assert_eq!(
    remote.connect(addr, token).await.1["error"],
    "Pairing Declined"
  );
  let fresh = host
    .status("showCode", Some(&host.session))
    .unwrap()
    .invitation
    .unwrap();
  let mut client = remote
    .attach(&host, addr, fresh["invite"].as_str().unwrap())
    .await;
  client.frame(&host, 0).await;
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn failed_name_save_consumes_only_the_rescanned_code() {
  let dir = tempfile::tempdir().unwrap();
  let (host, tx, server) = workbench(dir.path(), "studio").await;
  let (remote, client) = pair(&host).await;
  drop(client);
  let addr = endpoint(&host);
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let token = code["invite"].as_str().unwrap();
  let completed = overview(&host).completed_codes;
  let reply = with_blocked_save(&dir, remote.hello(addr, token, false, "iPhone", false))
    .await
    .1;
  assert_eq!(reply["error"], "Display Busy");
  let current = overview(&host);
  assert_eq!(current.completed_codes, completed + 1);
  assert_eq!(current.devices[0].name, "iPad");
  let other = Remote::new(&host, &code);
  assert_eq!(
    other.connect(addr, token).await.1["error"],
    "Pairing Declined"
  );
  assert!(host
    .status("issue", Some(&host.session))
    .unwrap()
    .invitation
    .is_some());
  let mut resumed = remote.attach(&host, addr, "").await;
  resumed.frame(&host, 0).await;
  assert!(overview(&host).expires_in_seconds.is_some());
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn pairing_store_outage_allows_saved_devices_to_probe_and_reconnect_after_recovery() {
  let dir = tempfile::tempdir().unwrap();
  let (host, tx, server) = workbench(dir.path(), "studio").await;
  let (remote, client) = pair(&host).await;
  drop(client);
  let addr = endpoint(&host);
  let path = dir.path().join("remote-display/catalog");
  let stamp = std::fs::read(&path).unwrap();
  std::fs::write(&path, [1]).unwrap();
  for probe in [true, false] {
    assert_eq!(
      remote.handshake(addr, "", probe).await.1,
      json!({"error":"Display Busy"})
    );
  }
  std::fs::write(&path, stamp).unwrap();
  assert_eq!(
    remote.handshake(addr, "", true).await.1,
    json!({"available":true})
  );
  let mut resumed = remote.attach(&host, addr, "").await;
  resumed.frame(&host, 0).await;
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn waking_listener_distinguishes_a_saved_pairing_from_invalid_credentials() {
  let dir = tempfile::tempdir().unwrap();
  let (host, tx, server) = workbench(dir.path(), "studio").await;
  let (remote, client) = pair(&host).await;
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let other = Remote::new(&host, &code);
  let addr = address(&code);
  host.state.lock().unwrap().bound_power = Some(u64::MAX);
  assert_eq!(remote.connect(addr, "").await.1, json!({"available":false}));
  assert_eq!(
    remote.handshake(addr, "", true).await.1,
    json!({"available":false})
  );
  assert_eq!(other.connect(addr, "").await.1["error"], "Pairing Declined");
  assert_eq!(
    other
      .connect(addr, code["invite"].as_str().unwrap())
      .await
      .1["error"],
    "Pairing Declined"
  );
  assert_eq!(overview(&host).devices.len(), 1);
  tx.send(Some(Network {
    ip: Ipv4Addr::LOCALHOST,
    interface: 1,
    power: 1,
  }))
  .unwrap();
  observe(&host, |s| s.network_revision == 2 && s.wireless).await;
  let mut resumed = remote.attach(&host, endpoint(&host), "").await;
  assert_ne!(resumed.id, client.id);
  resumed.frame(&host, 0).await;
  resumed.frame(&host, 1).await;
  assert_eq!(
    other.connect(endpoint(&host), "").await.1["error"],
    "Pairing Declined"
  );
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn wireless_rebinding_keeps_the_active_cable_and_its_request() {
  let (_dir, host) = fixture();
  let generation = enroll(&host);
  let (usb, mut frames) = Attachment::open(host.clone(), true, &generation).unwrap();
  let revision = status(&host).revision;
  usb
    .select(&json!({"preset":"on-cable","revision":revision}))
    .unwrap();
  let token = status(&host).request.unwrap().token;
  let (tx, rx) = watch::channel(None);
  let server = tokio::spawn(supervise(host.clone(), rx));
  tx.send(Some(Network {
    ip: Ipv4Addr::LOCALHOST,
    interface: 1,
    power: 0,
  }))
  .unwrap();
  observe(&host, |s| s.network_revision == 1).await;
  tx.send(None).unwrap();
  observe(&host, |s| !s.wireless).await;
  assert_eq!(status(&host).path, Some("USB"));
  host.status("accept", Some(&token)).unwrap();
  let result = status(&host);
  assert_eq!(result.selected.as_deref(), Some("on-cable"));
  host
    .publish(&result.revision, &[usb.id], Some("next".into()))
    .unwrap();
  assert_eq!(&*frames.try_recv().unwrap(), "next");
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn remote_recovers_after_network_loss_wake_and_abrupt_disconnect() {
  let dir = tempfile::tempdir().unwrap();
  let host = Shared::new(Identity::open(dir.path()).unwrap(), None).unwrap();
  let (tx, rx) = watch::channel(None);
  let server = tokio::spawn(supervise(host.clone(), rx));
  assert!(host.status("invite", None).is_err());
  let mut lan = Network {
    ip: Ipv4Addr::LOCALHOST,
    interface: 1,
    power: 0,
  };
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.wireless).await;
  let old_code = host.status("invite", None).unwrap().invitation.unwrap();
  let remote = Remote::new(&host, &old_code);
  lan.interface += 1;
  #[cfg(windows)]
  {
    lan.ip = Ipv4Addr::new(127, 0, 0, 2);
  }
  tx.send(Some(lan)).unwrap();
  observe(&host, |s| s.network_revision == 2).await;
  assert_eq!(
    remote
      .connect(endpoint(&host), old_code["invite"].as_str().unwrap())
      .await
      .1["error"],
    "Pairing Declined"
  );
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let addr = address(&code);
  assert_eq!(addr.ip(), lan.ip);
  let mut client = remote
    .attach(&host, addr, code["invite"].as_str().unwrap())
    .await;
  let other = Remote::new(&host, &code);
  assert_eq!(other.connect(addr, "").await.1["error"], "Pairing Declined");
  assert_eq!(remote.connect(addr, "").await.1["error"], "Display Busy");
  client.frame(&host, 0).await;
  client
    .report(json!({"select":{"preset":"meter","revision":status(&host).revision}}))
    .await;
  observe(&host, |s| {
    s.devices[0].display.as_ref().unwrap().request.is_some()
  })
  .await;
  let request = status(&host).request.unwrap();
  host.status("accept", Some(&request.token)).unwrap();
  client.frame(&host, 0).await;
  let start = client.live(&host, "startLive").await;
  host.status("claimLive", Some(&start)).unwrap();
  host.status("liveAccepted", Some(&start)).unwrap();
  assert!(host.status("claimLive", Some(&start)).is_err());

  // A longer run uses the exact same receipt and interruption checks.
  let seconds = std::env::var("PLVS_REMOTE_SOAK_SECONDS")
    .ok()
    .map(|s| s.parse::<u32>().unwrap())
    .unwrap_or(0);
  let begin = Instant::now();
  let mut frames = 0;
  while frames < 24 || begin.elapsed() < Duration::from_secs(seconds.into()) {
    frames += 1;
    if seconds > 0 {
      sleep(Duration::from_millis(32)).await;
    }
    client.frame(&host, frames).await;
  }
  eprintln!(
    "Remote stream: {frames} acknowledged packets in {:?}",
    begin.elapsed()
  );
  let cycles = std::env::var("PLVS_REMOTE_RECOVERY_CYCLES")
    .ok()
    .map(|s| s.parse::<std::num::NonZeroU32>().unwrap().get())
    .unwrap_or(1);
  let mut completed = 0u64;
  let mut longest = Duration::ZERO;
  for event in (0..cycles).flat_map(|_| ["offline", "wake", "disconnect"]) {
    let clear = client.live(&host, "clear").await;
    let old_id = client.id;
    let old_connection = client.display(&host).connection;
    let revision = overview(&host).network_revision;
    let start = Instant::now();
    match event {
      "offline" => {
        tx.send(None).unwrap();
        observe(&host, |s| {
          !s.wireless
            && s
              .devices
              .iter()
              .all(|d| d.display.as_ref().is_none_or(|v| v.path.is_none()))
        })
        .await;
        assert!(host.status("invite", None).is_err());
        lan.ip = Ipv4Addr::LOCALHOST;
        tx.send(Some(lan)).unwrap();
      }
      "wake" => {
        // Model the interval after the OS announces wake but before the
        // next adapter poll. Even an immediate claim must be refused.
        host.state.lock().unwrap().bound_power = Some(u64::MAX);
        assert!(host.status("claimLive", Some(&clear)).is_err());
        lan.power += 1;
        tx.send(Some(lan)).unwrap();
      }
      _ => drop(client),
    }
    observe(&host, |s| {
      s.wireless
        && s
          .devices
          .iter()
          .all(|d| d.display.as_ref().is_none_or(|v| v.path.is_none()))
        && (event == "disconnect" || s.network_revision > revision)
    })
    .await;
    assert!(host.status("claimLive", Some(&clear)).is_err());
    assert_eq!(status(&host).selected.as_deref(), Some("meter"));
    client = remote.attach(&host, endpoint(&host), "").await;
    assert!(client.id > old_id);
    assert_ne!(old_connection, client.display(&host).connection);
    assert!(host.status("claimLive", Some(&clear)).is_err());
    client.frame(&host, 0).await;
    client.frame(&host, 1).await;
    let stop = client.live(&host, "stopLive").await;
    host.status("claimLive", Some(&stop)).unwrap();
    let refused = host.status("liveRefused", Some(&stop)).unwrap();
    assert_eq!(
      json!(refused.devices[0].display.as_ref().unwrap().controls)["result"]["accepted"],
      false
    );
    completed += 1;
    longest = longest.max(start.elapsed());
  }
  drop(tx);
  server.await.unwrap();
  assert!(!overview(&host).wireless);
  assert!(status(&host).path.is_none());
  assert_eq!(completed, u64::from(cycles) * 3);
  eprintln!("Remote recoveries: {completed} completed, longest test interval {longest:?}");
}

// This uses a disposable profile and a real private network listener.
#[cfg(windows)]
#[tokio::test]
#[ignore = "requires a private IPv4 interface on Windows"]
async fn windows_lan_pair_reopen_and_revoke() {
  use crate::remote_display::Manager;
  let dir = tempfile::tempdir().unwrap();
  let manager = Manager::new(dir.path().to_owned(), "default".into());
  let mut saved = None;
  for attempt in 0..3 {
    let status = manager.control("start", None).unwrap().unwrap();
    timeout(Duration::from_secs(5), async {
      while !manager.control("status", None).unwrap().unwrap().wireless {
        sleep(Duration::from_millis(10)).await;
      }
    })
    .await
    .expect("No private LAN listener");
    assert_eq!(!status.devices.is_empty(), attempt == 1);
    let host = manager
      .runtime
      .lock()
      .unwrap()
      .host
      .as_ref()
      .unwrap()
      .shared
      .clone();
    let (addr, invite) = if attempt == 0 {
      let code = manager
        .control("invite", None)
        .unwrap()
        .unwrap()
        .invitation
        .unwrap();
      assert_eq!(code["pin"], STANDARD.encode(host.pin));
      saved = Some(Remote::new(&host, &code));
      (address(&code), code["invite"].as_str().unwrap().to_owned())
    } else {
      (endpoint(&host), String::new())
    };
    assert!(matches!(addr.ip(), std::net::IpAddr::V4(ip) if ip.is_private()));
    let remote = saved.as_ref().unwrap();
    let client = if attempt == 2 {
      assert_eq!(
        remote.connect(addr, "").await.1["error"],
        "Pairing Declined"
      );
      None
    } else {
      let mut client = remote.attach(&host, addr, &invite).await;
      assert_eq!(
        manager.control("status", None).unwrap().unwrap().devices[0]
          .display
          .as_ref()
          .unwrap()
          .path,
        Some("Wi-Fi")
      );
      client.frame(&host, 0).await;
      client.frame(&host, 1).await;
      Some(client)
    };
    let action = if attempt == 1 { "forget" } else { "stop" };
    // A stale Settings window must never stop or revoke another Workbench.
    assert!(manager.control(action, Some(&nonce())).is_err());
    assert_eq!(
      manager.control("status", None).unwrap().unwrap().session,
      status.session
    );
    if attempt == 1 {
      use std::os::windows::fs::OpenOptionsExt;
      // A file in use can prevent the atomic replacement on Windows.
      // Report the failure and allow a retry without losing the old pairing.
      let path = dir.path().join("remote-display/identity.dpapi");
      let before = std::fs::read(&path).unwrap();
      let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ)
        .open(&path)
        .unwrap();
      let token = edit(&host, &status.devices[0].generation);
      assert!(manager.control("forget", Some(&token)).is_err());
      let unchanged = manager.control("status", None).unwrap().unwrap();
      assert!(!unchanged.devices.is_empty());
      assert_eq!(
        unchanged.devices[0].display.as_ref().unwrap().path,
        Some("Wi-Fi")
      );
      assert_eq!(std::fs::read(path).unwrap(), before);
      drop(held);
      let after = manager.control("forget", Some(&token)).unwrap().unwrap();
      assert!(after.devices.is_empty());
    }
    assert!(manager
      .control("stop", Some(&status.session))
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

async fn workbench(
  root: &std::path::Path,
  workspace: &str,
) -> (
  Arc<Shared>,
  watch::Sender<Option<Network>>,
  tokio::task::JoinHandle<()>,
) {
  let host = Shared::new(Identity::for_workspace(root, workspace).unwrap(), None).unwrap();
  let (tx, rx) = watch::channel(None);
  let server = tokio::spawn(supervise(host.clone(), rx));
  tx.send(Some(Network {
    ip: Ipv4Addr::LOCALHOST,
    interface: 1,
    power: 0,
  }))
  .unwrap();
  observe(&host, |s| s.wireless).await;
  (host, tx, server)
}

async fn pair(host: &Shared) -> (Remote, Session) {
  let code = host.status("invite", None).unwrap().invitation.unwrap();
  let remote = Remote::new(host, &code);
  let mut client = remote
    .attach(host, address(&code), code["invite"].as_str().unwrap())
    .await;
  client.frame(host, 0).await;
  (remote, client)
}

async fn choose(host: &Shared, client: &mut Session, name: &str) {
  let rev = client.display(host).revision;
  client
    .report(json!({"select":{"preset":name,"revision":rev}}))
    .await;
  observe(host, |s| {
    s.devices
      .iter()
      .any(|d| d.display.as_ref().is_some_and(|v| v.request.is_some()))
  })
  .await;
  let token = client.display(host).request.unwrap().token;
  host.status("accept", Some(&token)).unwrap();
  client.frame(host, 0).await;
  assert_eq!(client.display(host).selected.as_deref(), Some(name));
}

// Keep the source and scope unchanged. The second reader's next dispatch
// poll can happen after the first reader has finished its asynchronous action.
async fn overlapping_live(host: &Shared, first: &mut Session, second: &mut Session) {
  let token = first.live(host, "clear").await;
  host.status("claimLive", Some(&token)).unwrap();
  refuse_overlap_until_completion(host, second, &token).await;
}

async fn refuse_overlap_until_completion(host: &Shared, second: &mut Session, token: &str) {
  let current = second.display(host);
  let ticket = json!(current.controls)["ticket"].clone();
  let mut request = json!({"live":{"action":"stopLive","client":second.id,
    "session":host.session,"scope":nonce(),"revision":current.revision,"ticket":ticket}});
  second.report(request.clone()).await;
  // Wait for receipt without claiming anything from the second reader.
  timeout(IO, async {
    loop {
      let controls = json!(second.display(host).controls);
      if controls["ticket"] != ticket || !controls["pending"].is_null() {
        break;
      }
      tokio::task::yield_now().await;
    }
  })
  .await
  .unwrap();
  host.status("liveAccepted", Some(token)).unwrap();
  let after = json!(second.display(host).controls);
  assert!(
    after["pending"].is_null(),
    "overlapping Live action remained dispatchable"
  );
  assert_eq!(after["result"], json!({"ticket":ticket,"accepted":false}));
  assert_ne!(after["ticket"], ticket);
  // Replay the refused ticket, then send the same action with a fresh one.
  let mut replay = request.clone();
  replay["live"]["action"] = json!("clear");
  second.report(replay).await;
  request["live"]["ticket"] = after["ticket"].clone();
  second.report(request).await;
  let next = second.pending_action(host, "stopLive").await;
  host.status("claimLive", Some(&next)).unwrap();
  host.status("liveAccepted", Some(&next)).unwrap();
  assert_eq!(
    json!(second.display(host).controls)["result"],
    json!({"ticket":after["ticket"],"accepted":true})
  );
}

#[tokio::test]
async fn transferring_a_reader_does_not_finish_its_live_action() {
  let dir = tempfile::tempdir().unwrap();
  let (a, ta, ja) = workbench(dir.path(), "studio").await;
  let (b, tb, jb) = workbench(dir.path(), "office").await;
  let (_, mut first) = pair(&a).await;
  let (_, mut second) = pair(&a).await;
  let generation = first.display(&a).generation;
  let token = first.live(&a, "clear").await;
  a.status("claimLive", Some(&token)).unwrap();
  b.status("assign", Some(&edit(&b, &generation))).unwrap();
  assert!(a.status("liveRefused", Some(&nonce())).is_err());
  refuse_overlap_until_completion(&a, &mut second, &token).await;
  assert!(a.status("liveAccepted", Some(&token)).is_err());
  drop((ta, tb));
  ja.await.unwrap();
  jb.await.unwrap();
}

#[tokio::test]
async fn simultaneous_devices_transfer_revoke_and_restore_independent_views() {
  let dir = tempfile::tempdir().unwrap();
  let (a, ta, ja) = workbench(dir.path(), "studio").await;
  let (b, tb, jb) = workbench(dir.path(), "office").await;
  assert_eq!(a.pin, b.pin);
  let (one, mut x) = pair(&a).await;
  let (two, mut y) = pair(&a).await;
  let list = overview(&b).devices;
  let before = x.display(&a);
  let code = invite(&a);
  assert_eq!(
    one.handshake(endpoint(&a), &code, true).await.1,
    json!({"available":true})
  );
  assert_eq!(
    one.handshake(endpoint(&b), "", true).await.1,
    json!({"available":false})
  );
  assert_eq!(
    one.connect(endpoint(&a), &code).await.1["error"],
    "Display Busy"
  );
  let stranger = Remote::new(&a, &json!({"pin":STANDARD.encode(a.pin)}));
  assert_eq!(
    stranger.connect(endpoint(&a), &code).await.1["error"],
    "Pairing Declined"
  );
  assert_eq!(x.display(&a).connection, before.connection);
  assert_eq!(list[0].name, "iPad");
  assert_eq!(list[1].name, "iPad 2");
  assert!(list.iter().all(|p| p.elsewhere));
  assert_eq!(one.connect(endpoint(&b), "").await.1["available"], false);
  // A rename in another Workbench changes the second reader's visible suffix.
  let connection = y.display(&a).connection;
  let stale = json!({"session":a.session,"selector":list[1].selector});
  let rename = json!({"session":b.session,"generation":list[0].generation,"alias":"Console"});
  b.status("rename", Some(&rename.to_string())).unwrap();
  assert_eq!(overview(&a).devices[1].name, "iPad");
  assert!(a.status("forget", Some(&stale.to_string())).is_err());
  assert_eq!(y.display(&a).connection, connection);
  // Both workbenches finished their preflight before either saved a name.
  let pending = json!({"session":a.session,"generation":list[1].generation,
                       "expectedAlias":list[1].alias,"alias":"Stage"});
  let alias = json!({"session":b.session,"generation":list[1].generation,
                     "expectedAlias":list[1].alias,"alias":"Desk"});
  b.status("rename", Some(&alias.to_string())).unwrap();
  assert!(a.status("rename", Some(&pending.to_string())).is_err());
  assert_eq!(overview(&a).devices[1].name, "Desk");
  assert_eq!(overview(&b).devices[1].name, "Desk");
  choose(&a, &mut x, "levels").await;
  assert!(y.display(&a).selected.is_none());
  choose(&a, &mut y, "spectrum").await;
  let old = x.display(&a).revision;
  assert_eq!(x.display(&a).selected.as_deref(), Some("levels"));
  assert_ne!(old, y.display(&a).revision);
  // Even a publisher passing both IDs reaches only its own audience.
  assert!(
    matches!(a.publish(&old,&[x.id,y.id],Some("{}".into())),Some(Audience::Ready(ids)) if ids == [x.id])
  );
  assert_eq!(packet(&mut x.stream).await, json!({}));
  x.report(json!({"count":1})).await;
  y.frame(&a, 1).await;
  let (first, second) = tokio::join!(x.live(&a, "clear"), y.live(&a, "stopLive"));
  a.status("claimLive", Some(&first)).unwrap();
  a.status("claimLive", Some(&second)).unwrap();
  assert_eq!(json!(y.display(&a).controls)["result"]["accepted"], false);
  a.status("liveAccepted", Some(&first)).unwrap();
  overlapping_live(&a, &mut x, &mut y).await;
  let retired = x.live(&a, "clear").await;
  let stale = edit(&a, &list[0].generation);
  b.status("assign", Some(&edit(&b, &list[0].generation)))
    .unwrap();
  assert!(a.status("claimLive", Some(&retired)).is_err());
  assert!(a.status("forget", Some(&stale)).is_err());
  assert!(a.publish(&old, &[x.id], Some("{}".into())).is_none());
  assert_eq!(one.connect(endpoint(&a), "").await.1["available"], false);
  let mut moved = one.attach(&b, endpoint(&b), "").await;
  assert!(moved.display(&b).selected.is_none());
  moved.frame(&b, 0).await;
  choose(&b, &mut moved, "office-view").await;
  let unassign = edit(&b, &overview(&b).devices[0].generation);
  b.status("unassign", Some(&unassign)).unwrap();
  for host in [&a, &b] {
    assert_eq!(one.connect(endpoint(host), "").await.1["available"], false);
  }
  a.status(
    "assign",
    Some(&edit(&a, &overview(&a).devices[0].generation)),
  )
  .unwrap();
  let mut back = one.attach(&a, endpoint(&a), "").await;
  assert_eq!(back.display(&a).selected.as_deref(), Some("levels"));
  back.frame(&a, 0).await;
  let pending = y.live(&a, "clear").await;
  b.status("forget", Some(&edit(&b, &list[1].generation)))
    .unwrap();
  assert!(a.status("claimLive", Some(&pending)).is_err());
  assert_eq!(
    two.connect(endpoint(&a), "").await.1["error"],
    "Pairing Declined"
  );
  back.frame(&a, 2).await;
  drop((ta, tb));
  ja.await.unwrap();
  jb.await.unwrap();
  drop((a, b));
  let (a, tx, job) = workbench(dir.path(), "studio").await;
  assert_eq!(overview(&a).devices.len(), 1);
  assert_eq!(
    two.connect(endpoint(&a), "").await.1["error"],
    "Pairing Declined"
  );
  let mut resumed = one.attach(&a, endpoint(&a), "").await;
  assert_eq!(resumed.display(&a).selected.as_deref(), Some("levels"));
  resumed.frame(&a, 0).await;
  resumed.frame(&a, 1).await;
  let revision = resumed.display(&a).revision;
  a.status("fallback", Some(&revision)).unwrap();
  assert!(resumed.display(&a).selected.is_none());
  drop(tx);
  job.await.unwrap();
}

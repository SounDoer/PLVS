//! Test-only Remote peer. Use the same TLS, newline reports and length-prefixed
//! display packets as the app. No device, mDNS, real Workbench or audio input.
use super::*;
use crate::remote_display::network::{supervise, Network};
use std::net::{Ipv4Addr, SocketAddr};
use tokio::{net::TcpStream, sync::watch};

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
      let hello = json!({"protocol":1, "secret":self.secret, "layouts":true, "invite":invite});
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
  async fn report(&mut self, value: Value) {
    self
      .stream
      .write_all(format!("{value}\n").as_bytes())
      .await
      .unwrap();
    self.stream.flush().await.unwrap();
  }

  async fn frame(&mut self, host: &Shared, index: u64) {
    let current = status(host);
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
    let current = status(host);
    self
      .report(
        json!({"live":{"action":action, "client":self.id, "session":current.session,
      "scope":nonce(),"revision":current.revision,"ticket":json!(current.controls)["ticket"]}}),
      )
      .await;
    let pending = pending_live(host).await;
    assert_eq!(pending["action"], action);
    pending["token"].as_str().unwrap().to_owned()
  }
}

async fn observe(host: &Shared, ready: impl Fn(&crate::remote_display::Status) -> bool) {
  timeout(Duration::from_secs(3), async {
    while !ready(&status(host)) {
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

#[cfg(windows)]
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
  drop(tx);
  server.await.unwrap();
}

#[tokio::test]
async fn wireless_rebinding_keeps_the_active_cable_and_its_request() {
  let (_dir, host) = fixture();
  let (usb, mut frames) = Attachment::open(host.clone(), true).unwrap();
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
  let result = host.status("accept", Some(&token)).unwrap();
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
  observe(&host, |s| s.request.is_some()).await;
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
    let revision = status(&host).network_revision;
    let start = Instant::now();
    match event {
      "offline" => {
        tx.send(None).unwrap();
        observe(&host, |s| !s.wireless && s.path.is_none()).await;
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
      s.wireless && s.path.is_none() && (event == "disconnect" || s.network_revision > revision)
    })
    .await;
    assert!(host.status("claimLive", Some(&clear)).is_err());
    assert_eq!(status(&host).selected.as_deref(), Some("meter"));
    client = remote.attach(&host, endpoint(&host), "").await;
    assert!(client.id > old_id);
    assert!(host.status("claimLive", Some(&clear)).is_err());
    client.frame(&host, 0).await;
    client.frame(&host, 1).await;
    let stop = client.live(&host, "stopLive").await;
    host.status("claimLive", Some(&stop)).unwrap();
    let refused = host.status("liveRefused", Some(&stop)).unwrap();
    assert_eq!(json!(refused.controls)["result"]["accepted"], false);
    completed += 1;
    longest = longest.max(start.elapsed());
  }
  drop(tx);
  server.await.unwrap();
  assert!(!status(&host).wireless);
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
  let manager = Manager::new(dir.path().to_owned());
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
    assert_eq!(status.paired, attempt == 1);
    let host = manager
      .host
      .lock()
      .unwrap()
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
        manager.control("status", None).unwrap().unwrap().path,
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
      assert!(manager.control("forget", Some(&status.session)).is_err());
      let unchanged = manager.control("status", None).unwrap().unwrap();
      assert!(unchanged.paired);
      assert_eq!(unchanged.path, Some("Wi-Fi"));
      assert_eq!(std::fs::read(path).unwrap(), before);
      drop(held);
    }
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

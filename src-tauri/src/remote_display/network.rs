//! A changing LAN replaces only wireless connections. The Workbench, pairing,
//! selected view and any active cable connection outlive the listener.
use super::{bonjour, transport, Shared};
use std::{
  io::ErrorKind,
  net::{Ipv4Addr, SocketAddr},
  sync::Arc,
  time::{Duration, Instant},
};
use tokio::{net::TcpListener, sync::watch, task::JoinSet};

#[cfg(windows)]
mod windows;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Network {
  pub ip: Ipv4Addr,
  pub interface: u32,
  pub power: u64,
}

pub(super) fn current() -> Option<Network> {
  let routed = crate::web_display::lan_address()
    .ok()
    .and_then(|a| match a {
      SocketAddr::V4(v4) => Some(*v4.ip()),
      _ => None,
    });
  #[cfg(windows)]
  let (ip, interface) = windows::select(routed)?;
  #[cfg(target_os = "macos")]
  let (ip, interface) = (routed?, 0);
  Some(Network {
    ip,
    interface,
    power: crate::audio::system_power::transitions(),
  })
}

pub(super) async fn run(shared: Arc<Shared>, mut mode: watch::Receiver<bool>) {
  // Keep USB peers and in-flight Live claims alive across wireless changes.
  let wireless = async {
    loop {
      let cable_only = *mode.borrow_and_update();
      tokio::select! {
        biased;
        changed = mode.changed() => if changed.is_err() { return; },
        _ = listen(shared.clone()), if !cable_only => return,
      }
      retire(&shared);
    }
  };
  tokio::join!(wireless, transport::cable_loop(shared.clone()));
}

async fn listen(shared: Arc<Shared>) {
  let (tx, rx) = watch::channel(None);
  // Keep OS queries off the runtime workers and out of IPC. A single sampler
  // exists only while sharing. Unchanged samples also retry failed binds.
  let monitor = async move {
    loop {
      if let Ok(sample) = tokio::task::spawn_blocking(current).await {
        if tx.send(sample).is_err() {
          break;
        }
      }
      tokio::time::sleep(Duration::from_secs(3)).await;
    }
  };
  tokio::join!(monitor, supervise(shared, rx));
}

struct Binding {
  network: Network,
  bound_power: u64,
  server: TcpListener,
  endpoint: SocketAddr,
  registration: Option<bonjour::Registration>,
  retry: Instant,
}

impl Binding {
  async fn bind(network: Network, pin: &[u8; 32], previous: Option<SocketAddr>) -> Option<Self> {
    let bound_power = crate::audio::system_power::transitions();
    // The phone also tries its saved address when multicast is filtered.
    let port = if let Some(saved) = previous.filter(|addr| addr.ip() == network.ip) {
      saved.port()
    } else if cfg!(windows) {
      0xc000 | u16::from_be_bytes([pin[0], pin[1]])
    } else {
      0
    };
    let server = match TcpListener::bind((network.ip, port)).await {
      Ok(listener) => listener,
      Err(_) if port != 0 => TcpListener::bind((network.ip, 0)).await.ok()?,
      Err(_) => return None,
    };
    let endpoint = server.local_addr().ok()?;
    Some(Self {
      network,
      bound_power,
      server,
      endpoint,
      registration: None,
      retry: Instant::now(),
    })
  }

  fn advertise(&mut self, pin: &[u8; 32]) -> bool {
    // Loopback is injected only by tests and must never be advertised.
    if self.network.ip.is_loopback() {
      return true;
    }
    if let Some(registration) = &mut self.registration {
      if !registration.failed() {
        return true;
      }
      self.registration = None;
    }
    if Instant::now() >= self.retry {
      self.retry = Instant::now() + Duration::from_secs(15);
      let label = format!(
        "PLVS-{:016x}-{}",
        u64::from_be_bytes(pin[..8].try_into().unwrap()),
        self.endpoint.port()
      );
      self.registration =
        bonjour::Registration::start(&label, self.endpoint, self.network.interface);
    }
    self.registration.is_some()
  }
}

fn retire(shared: &Shared) {
  if let Ok(mut state) = shared.state.lock() {
    state.retire_wireless();
  }
}

impl super::State {
  pub(super) fn retire_wireless(&mut self) {
    self.endpoint = None;
    self.bound_power = None;
    self.invitation = None;
    self.discovery_failed = false;
    for display in &mut self.displays {
      display.retire(|p| p.usb);
    }
  }
}

pub(super) async fn supervise(shared: Arc<Shared>, rx: watch::Receiver<Option<Network>>) {
  supervise_with(shared, rx, TcpListener::accept).await;
}

pub(super) async fn supervise_with(
  shared: Arc<Shared>,
  mut rx: watch::Receiver<Option<Network>>,
  mut accept: impl AsyncFnMut(&TcpListener) -> std::io::Result<(tokio::net::TcpStream, SocketAddr)>,
) {
  let mut binding: Option<Binding> = None;
  // Retain the last successful endpoint across missing samples during wake.
  let mut previous = None;
  let mut jobs = JoinSet::new();
  loop {
    tokio::select! {
      biased;
      changed = rx.changed() => {
        if changed.is_err() { break; }
        let sample = *rx.borrow_and_update();
        if binding.as_ref().map(|b| b.network) != sample {
          retire(&shared);
          drop(binding.take());
          jobs.shutdown().await;
          if let Some(network) = sample {
            binding = Binding::bind(network, &shared.pin, previous).await;
          }
        }
        let Ok(mut state) = shared.state.lock() else { return };
        if state.closed { return; }
        if state.usb_only { drop(binding.take()); continue; }
        let failed = binding.as_mut().is_some_and(|lan| !lan.advertise(&shared.pin));
        state.network_pending = false;
        state.discovery_failed = failed;
        if let Some(lan) = binding.as_ref().filter(|_| state.endpoint.is_none()) {
          state.network_revision += 1;
          previous = Some(lan.endpoint);
          state.endpoint = Some(lan.endpoint);
          state.bound_power = Some(lan.bound_power);
        }
      }
      _ = jobs.join_next(), if !jobs.is_empty() => (),
      accepted = async { accept(&binding.as_mut().unwrap().server).await },
          if binding.is_some() && jobs.len() < 32 => {
        let (raw, peer) = match accepted {
          Ok(connection) => connection,
          // A failed incoming connection does not invalidate this listener.
          // Bound retries even if the OS repeatedly signals readiness.
          Err(error) if matches!(error.kind(),
            ErrorKind::ConnectionAborted | ErrorKind::ConnectionReset | ErrorKind::ConnectionRefused
            | ErrorKind::Interrupted | ErrorKind::WouldBlock | ErrorKind::TimedOut
            | ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable
          ) => {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
          }
          Err(_) => {
            retire(&shared);
            drop(binding.take());
            jobs.shutdown().await;
            continue;
          }
        };
        let allowed = matches!(peer.ip(), std::net::IpAddr::V4(ip) if ip.is_private());
        #[cfg(test)]
        let allowed = allowed || (peer.ip().is_loopback() && binding.as_ref().unwrap().network.ip.is_loopback());
        if allowed {
          let _ = raw.set_nodelay(true);
          let host = shared.clone();
          jobs.spawn(async move { transport::serve(host, raw, None).await; });
        }
      }
    }
  }
  retire(&shared);
  jobs.shutdown().await;
}

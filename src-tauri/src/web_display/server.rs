//! One accept thread, one reader and writer per browser. Only the Workbench
//! presentation adapter publishes. No engine channels or persisted state here.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[cfg(any(test, feature = "dev-identity"))]
mod diagnostics;

use super::websocket::{self, Opcode};

// Keep the ordered prefix short. The publisher can regenerate unsent
// updates from the last accepted cursor without disconnecting the page.
const QUEUE_FRAMES: usize = 2;
const PING_INTERVAL: Duration = Duration::from_secs(5);
// Private close codes consumed by webDisplayConnection.js.
const SHARING_ENDED: u16 = 4004;
const VIEWER_LIMIT: u16 = 4005;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const ACCEPT_POLL: Duration = Duration::from_millis(50);
const MAX_REQUEST_BYTES: usize = 8 * 1024;
pub const SOCKET_PATH: &str = "/ws";
/// The bundle's page, which Tauri embeds under `dist/web-display/`.
const PAGE: &str = "web-display.html";
const BUNDLE_DIR: &str = "web-display";

pub struct Asset {
  pub bytes: Vec<u8>,
  pub mime_type: String,
}

/// Reads a file of the bundle by its path inside `dist/`.
pub type AssetSource = Arc<dyn Fn(&str) -> Option<Asset> + Send + Sync>;
#[derive(Debug, Clone)]
pub struct ServerConfig {
  pub bind: SocketAddr,
  pub max_clients: usize,
  pub require_invite: bool,
  #[cfg(any(test, feature = "dev-identity"))]
  pub page_stats: bool,
}

enum Outgoing {
  Text(String),
  Frame(Arc<Vec<u8>>),
  Pong(Vec<u8>),
  Close,
}

struct Client {
  queue: SyncSender<Outgoing>,
  stream: TcpStream,
  counters: Arc<PageCounters>,
}

// The first removal owns the reason. Shutdown can wake both socket threads
// with secondary errors. Never log arbitrary close text, IDs or addresses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Disconnect {
  PacketTooLarge,
  WriterGone,
  SharingStopped,
  Setup(io::ErrorKind),
  Read(io::ErrorKind),
  Write(io::ErrorKind),
  PeerClose,
  PageTimeout,
  PageUpdateFailed,
  PageHidden,
}

impl Disconnect {
  fn peer(payload: &[u8]) -> Self {
    // Private close codes from webDisplayConnection.js are advisory.
    match payload.first_chunk::<2>().copied().map(u16::from_be_bytes) {
      Some(4001) => Self::PageTimeout,
      Some(4002) => Self::PageUpdateFailed,
      Some(4003) => Self::PageHidden,
      _ => Self::PeerClose,
    }
  }
}

#[derive(Default)]
struct Writes {
  completed: u64,
  max_duration: Duration,
}

#[derive(Default)]
struct PageCounters {
  disconnect: OnceLock<Disconnect>,
  deferred: AtomicU64,
  #[cfg(any(test, feature = "dev-identity"))]
  queued: AtomicU64,
}

struct Shared {
  stop: AtomicBool,
  session: String,
  invitation: Option<String>,
  host: String,
  #[cfg(any(test, feature = "dev-identity"))]
  reports: Option<AtomicU64>,
  connections: AtomicU64,
  clients: Mutex<HashMap<u64, Client>>,
  next_client: AtomicU64,
  dropped_frames: AtomicU64,
  max_clients: usize,
}

impl Shared {
  fn close_client(&self, id: u64, reason: Disconnect) {
    let client = self.clients.lock().ok().and_then(|mut clients| {
      let client = clients.remove(&id)?;
      let _ = client.counters.disconnect.set(reason);
      Some(client)
    });
    if let Some(client) = client {
      let _ = client.queue.try_send(Outgoing::Close);
      // Let the writer send a terminal close code on deliberate shutdown.
      // Never wait for a browser to acknowledge it on the Workbench thread.
      if !matches!(reason, Disconnect::SharingStopped) {
        let _ = client.stream.shutdown(Shutdown::Both);
      }
    }
  }
}

/// The usual reply is just the live audience. A full queue also reports
/// which addressed viewers did not accept this particular publication.
#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum Audience {
  Ready(Vec<u64>),
  Partial {
    clients: Vec<u64>,
    deferred: Vec<u64>,
  },
}

#[cfg(test)]
impl Audience {
  fn ready(self) -> Vec<u64> {
    match self {
      Self::Ready(ids) => ids,
      Self::Partial { .. } => panic!("unexpected backpressure"),
    }
  }
}

pub struct Server {
  address: SocketAddr,
  shared: Arc<Shared>,
  threads: Vec<JoinHandle<()>>,
}

impl Server {
  pub fn start(config: ServerConfig, assets: AssetSource) -> io::Result<Self> {
    let listener = TcpListener::bind(config.bind)?;
    listener.set_nonblocking(true)?;
    let address = listener.local_addr()?;
    let invitation = if config.require_invite {
      let mut bytes = [0u8; 16];
      getrandom::fill(&mut bytes).map_err(io::Error::other)?;
      Some(format!("{:032x}", u128::from_le_bytes(bytes)))
    } else if cfg!(any(test, feature = "dev-identity")) && address.ip().is_loopback() {
      None
    } else {
      return Err(io::ErrorKind::PermissionDenied.into());
    };
    let shared = Arc::new(Shared {
      stop: AtomicBool::new(false),
      session: format!("{:016x}", getrandom::u64().map_err(io::Error::other)?),
      host: address.to_string(),
      invitation,
      #[cfg(any(test, feature = "dev-identity"))]
      reports: config.page_stats.then(|| AtomicU64::new(1)),
      connections: AtomicU64::new(0),
      clients: Mutex::new(HashMap::new()),
      next_client: AtomicU64::new(getrandom::u64().map_err(io::Error::other)? >> 12),
      dropped_frames: AtomicU64::new(0),
      max_clients: config.max_clients,
    });

    let accept_shared = shared.clone();
    let accept = std::thread::Builder::new()
      .name("web-display-accept".into())
      .spawn(move || accept_loop(listener, accept_shared, assets))?;

    Ok(Self {
      address,
      shared,
      threads: vec![accept],
    })
  }

  pub fn session(&self) -> &str {
    &self.shared.session
  }

  pub fn invitation(&self) -> String {
    let mut url = format!("http://{}/", self.address());
    if let Some(token) = &self.shared.invitation {
      url.push('#');
      url.push_str(token);
    }
    url
  }

  pub fn address(&self) -> SocketAddr {
    self.address
  }

  /// A full queue declines the new delta. Never evict an accepted predecessor.
  pub fn publish(&self, audience: &[u64], packet: Option<String>) -> Audience {
    let Ok(mut clients) = self.shared.clients.lock() else {
      return Audience::Ready(vec![]);
    };
    let mut deferred = vec![];
    if let Some(packet) = packet {
      let bytes = Arc::new(packet.into_bytes());
      clients.retain(|id, client| {
        if !audience.contains(id) {
          return true;
        }
        let reason = if bytes.len() > 8 * 1024 * 1024 {
          Disconnect::PacketTooLarge
        } else {
          match client.queue.try_send(Outgoing::Frame(bytes.clone())) {
            Ok(()) => {
              #[cfg(any(test, feature = "dev-identity"))]
              if self.shared.reports.is_some() {
                client.counters.queued.fetch_add(1, Ordering::Relaxed);
              }
              return true;
            }
            Err(TrySendError::Full(_)) => {
              client.counters.deferred.fetch_add(1, Ordering::Relaxed);
              deferred.push(*id);
              return true;
            }
            Err(TrySendError::Disconnected(_)) => Disconnect::WriterGone,
          }
        };
        let _ = client.counters.disconnect.set(reason);
        self.shared.dropped_frames.fetch_add(1, Ordering::Relaxed);
        let _ = client.stream.shutdown(Shutdown::Both);
        false
      });
    }
    let clients = clients.keys().copied().collect();
    if deferred.is_empty() {
      Audience::Ready(clients)
    } else {
      Audience::Partial { clients, deferred }
    }
  }

  pub fn client_count(&self) -> usize {
    self.shared.clients.lock().map(|c| c.len()).unwrap_or(0)
  }

  #[allow(dead_code)] // Diagnostics: read by tests until page statistics reach Settings.
  pub fn dropped_frames(&self) -> u64 {
    self.shared.dropped_frames.load(Ordering::Relaxed)
  }

  pub fn stop(mut self) {
    self.shutdown();
  }

  fn shutdown(&mut self) {
    self.shared.stop.store(true, Ordering::Relaxed);
    let ids: Vec<u64> = self
      .shared
      .clients
      .lock()
      .map(|c| c.keys().copied().collect())
      .unwrap_or_default();
    for id in ids {
      self.shared.close_client(id, Disconnect::SharingStopped);
    }
    for thread in self.threads.drain(..) {
      let _ = thread.join();
    }
  }
}

impl Drop for Server {
  fn drop(&mut self) {
    self.shutdown();
  }
}

struct Connection(Arc<Shared>);
impl Drop for Connection {
  fn drop(&mut self) {
    self.0.connections.fetch_sub(1, Ordering::Relaxed);
  }
}

fn accept_loop(listener: TcpListener, shared: Arc<Shared>, assets: AssetSource) {
  while !shared.stop.load(Ordering::Relaxed) {
    match listener.accept() {
      Ok((stream, peer)) => {
        if !matches!(peer.ip(),std::net::IpAddr::V4(ip) if ip.is_private()||ip.is_loopback()) {
          continue;
        }
        if shared.connections.load(Ordering::Relaxed) >= 32 {
          continue;
        }
        shared.connections.fetch_add(1, Ordering::Relaxed);
        let permit = Connection(shared.clone());
        let shared = shared.clone();
        let assets = assets.clone();
        let _ = std::thread::Builder::new()
          .name("web-display-connection".into())
          .spawn(move || {
            let _permit = permit;
            if let Err(error) = serve_connection(stream, &shared, &assets) {
              log::debug!("Web Display connection ended: {error}");
            }
          });
      }
      Err(error) if error.kind() == io::ErrorKind::WouldBlock => std::thread::sleep(ACCEPT_POLL),
      Err(error) => {
        log::warn!("Web Display accept failed: {error}");
        std::thread::sleep(ACCEPT_POLL);
      }
    }
  }
}

struct Request {
  method: String,
  path: String,
  headers: HashMap<String, String>,
}

fn read_request(stream: &mut TcpStream) -> io::Result<Request> {
  let mut buffer = Vec::with_capacity(1024);
  let mut chunk = [0u8; 1024];
  loop {
    let read = stream.read(&mut chunk)?;
    if read == 0 {
      return Err(io::ErrorKind::UnexpectedEof.into());
    }
    buffer.extend_from_slice(&chunk[..read]);
    let mut headers = [httparse::EMPTY_HEADER; 32];
    let mut request = httparse::Request::new(&mut headers);
    match request.parse(&buffer) {
      Ok(httparse::Status::Complete(_)) => {
        return Ok(Request {
          method: request.method.unwrap_or_default().to_string(),
          path: request.path.unwrap_or_default().to_string(),
          headers: request
            .headers
            .iter()
            .map(|header| {
              (
                header.name.to_ascii_lowercase(),
                String::from_utf8_lossy(header.value).into_owned(),
              )
            })
            .collect(),
        });
      }
      Ok(httparse::Status::Partial) if buffer.len() < MAX_REQUEST_BYTES => {}
      _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "bad request")),
    }
  }
}

fn respond(
  stream: &mut TcpStream,
  status: &str,
  mime: &str,
  body: &[u8],
  head: bool,
) -> io::Result<()> {
  let header = format!(
    "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nReferrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
    body.len()
  );
  stream.write_all(header.as_bytes())?;
  if !head {
    stream.write_all(body)?;
  }
  stream.flush()
}

fn serve_connection(
  mut stream: TcpStream,
  shared: &Arc<Shared>,
  assets: &AssetSource,
) -> io::Result<()> {
  stream.set_nonblocking(false)?;
  stream.set_read_timeout(Some(IO_TIMEOUT))?;
  stream.set_write_timeout(Some(IO_TIMEOUT))?;
  let request = read_request(&mut stream)?;
  let path = request
    .path
    .split(['?', '#'])
    .next()
    .unwrap_or("/")
    .to_string();

  if shared.invitation.is_some() && request.headers.get("host") != Some(&shared.host) {
    return respond(&mut stream, "403 Forbidden", "text/plain", b"", false);
  }
  if path == SOCKET_PATH {
    return serve_socket(stream, shared, &request);
  }
  let head = request.method == "HEAD";
  if request.method != "GET" && !head {
    return respond(
      &mut stream,
      "405 Method Not Allowed",
      "text/plain",
      b"",
      false,
    );
  }
  match bundle_path(&path).and_then(|file| assets(&file)) {
    Some(asset) => respond(&mut stream, "200 OK", &asset.mime_type, &asset.bytes, head),
    None => respond(
      &mut stream,
      "404 Not Found",
      "text/plain",
      b"Not Found",
      head,
    ),
  }
}

/// The path inside `dist/` for a request path, or `None` for anything outside the bundle.
fn bundle_path(path: &str) -> Option<String> {
  let relative = path.strip_prefix('/')?;
  let relative = if relative.is_empty() { PAGE } else { relative };
  let safe = relative
    .split('/')
    .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
    && !relative.contains('\\')
    && !relative.contains('%');
  safe.then(|| format!("{BUNDLE_DIR}/{relative}"))
}

/// A browser always sends Origin on a WebSocket; it must be this server's own page, so a site
/// open in another tab of the same browser cannot read the stream.
fn same_origin(request: &Request) -> bool {
  let (Some(origin), Some(host)) = (request.headers.get("origin"), request.headers.get("host"))
  else {
    return false;
  };
  origin == &format!("http://{host}") || origin == &format!("https://{host}")
}

fn serve_socket(mut stream: TcpStream, shared: &Arc<Shared>, request: &Request) -> io::Result<()> {
  let upgrade = request
    .headers
    .get("upgrade")
    .is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
  let Some(key) = request.headers.get("sec-websocket-key").filter(|_| upgrade) else {
    return respond(&mut stream, "400 Bad Request", "text/plain", b"", false);
  };
  // The fragment never enters a page request. Check the invitation before
  // allocating a viewer ID or making this socket discoverable by Desktop.
  let authorized = shared.invitation.as_ref().is_none_or(|invite| {
    let Some(protocols) = request.headers.get("sec-websocket-protocol") else {
      return false;
    };
    let mut values = protocols.split(',').map(str::trim);
    values.next() == Some("plvs-view")
      && values.next() == Some(invite.as_str())
      && values.next().is_none()
  });
  if !authorized || !same_origin(request) || request.method != "GET" {
    return respond(&mut stream, "403 Forbidden", "text/plain", b"", false);
  }

  let (queue, outgoing) = mpsc::sync_channel::<Outgoing>(QUEUE_FRAMES);
  let id = shared.next_client.fetch_add(1, Ordering::Relaxed);
  let counters = Arc::new(PageCounters::default());
  #[cfg(any(test, feature = "dev-identity"))]
  let mut reports = shared
    .reports
    .as_ref()
    .map(|next| diagnostics::Reports::new(next.fetch_add(1, Ordering::Relaxed), counters.clone()));
  {
    let mut clients = shared
      .clients
      .lock()
      .map_err(|_| io::Error::other("client list poisoned"))?;
    if shared.stop.load(Ordering::Acquire) {
      drop(clients);
      return respond(
        &mut stream,
        "503 Service Unavailable",
        "text/plain",
        b"",
        false,
      );
    }
    if clients.len() >= shared.max_clients {
      drop(clients);
      // Browsers hide the HTTP rejection status. Signal capacity only after
      // authorization and never add this connection to the audience.
      stream
        .write_all(websocket::handshake_response(key, shared.invitation.is_some()).as_bytes())?;
      return write_frame(&mut stream, Opcode::Close, &VIEWER_LIMIT.to_be_bytes());
    }
    let hello = serde_json::json!({"type":"hello","session":shared.session});
    #[cfg(any(test, feature = "dev-identity"))]
    let hello = {
      let mut hello = hello;
      if reports.is_some() {
        hello["pageStats"] = true.into();
      }
      hello
    };
    let _ = queue.try_send(Outgoing::Text(hello.to_string()));
    clients.insert(
      id,
      Client {
        queue: queue.clone(),
        stream: stream.try_clone()?,
        counters: counters.clone(),
      },
    );
  }

  let started = Instant::now();
  let mut writes = Writes::default();
  let setup = (|| -> io::Result<()> {
    stream.write_all(websocket::handshake_response(key, shared.invitation.is_some()).as_bytes())?;
    let mut reader = stream.try_clone()?;
    reader.set_read_timeout(None)?;
    let reader_shared = shared.clone();
    std::thread::Builder::new()
      .name("web-display-reader".into())
      .spawn(move || {
        let reason = loop {
          match websocket::read_client_frame(&mut reader) {
            Ok(frame) if frame.opcode == Opcode::Ping => {
              let _ = queue.try_send(Outgoing::Pong(frame.payload));
            }
            Ok(frame) if frame.opcode == Opcode::Close => break Disconnect::peer(&frame.payload),
            #[cfg(any(test, feature = "dev-identity"))]
            Ok(frame) if frame.opcode == Opcode::Text => {
              if let Some(reports) = reports.as_mut() {
                if let Some(line) = reports.receive(&frame.payload, Instant::now()) {
                  log::info!("{line}");
                }
              }
            }
            Ok(_) => {}
            Err(error) => break Disconnect::Read(error.kind()),
          }
        };
        reader_shared.close_client(id, reason);
      })?;
    Ok(())
  })();

  let (result, reason) = match setup {
    Err(error) => {
      let kind = error.kind();
      (Err(error), Disconnect::Setup(kind))
    }
    Ok(()) => {
      let result = write_loop(&mut stream, &outgoing, &shared.stop, &mut writes);
      let reason = match &result {
        _ if shared.stop.load(Ordering::Relaxed) => Disconnect::SharingStopped,
        Err(error) => Disconnect::Write(error.kind()),
        Ok(()) => Disconnect::WriterGone,
      };
      (result, reason)
    }
  };
  shared.close_client(id, reason);
  let _ = stream.shutdown(Shutdown::Both);
  // One writer per admitted socket. Log here, outside the publisher and its locks.
  let reason = counters.disconnect.get().copied().unwrap_or(reason);
  log::info!(
    "Web Display disconnect reason={reason:?} lifetime_ms={} written_frames={} max_write_ms={} deferred_updates={}",
    started.elapsed().as_millis(),
    writes.completed,
    writes.max_duration.as_millis(),
    counters.deferred.load(Ordering::Relaxed)
  );
  result
}

fn write_loop(
  stream: &mut TcpStream,
  outgoing: &mpsc::Receiver<Outgoing>,
  stop: &AtomicBool,
  writes: &mut Writes,
) -> io::Result<()> {
  loop {
    let message = match outgoing.recv_timeout(PING_INTERVAL) {
      Ok(message) => Some(message),
      Err(RecvTimeoutError::Timeout) => None,
      Err(RecvTimeoutError::Disconnected) => return Ok(()),
    };
    if stop.load(Ordering::Relaxed) {
      return write_frame(stream, Opcode::Close, &SHARING_ENDED.to_be_bytes());
    }
    match message {
      // A quiet connection is pinged, so a page that vanished is noticed by a failed write.
      None => write_frame(stream, Opcode::Ping, &[])?,
      Some(Outgoing::Text(text)) => write_frame(stream, Opcode::Text, text.as_bytes())?,
      Some(Outgoing::Frame(frame)) => {
        let start = Instant::now();
        let result = write_frame(stream, Opcode::Binary, &frame);
        writes.max_duration = writes.max_duration.max(start.elapsed());
        result?;
        writes.completed += 1;
      }
      Some(Outgoing::Pong(bytes)) => write_frame(stream, Opcode::Pong, &bytes)?,
      Some(Outgoing::Close) => return write_frame(stream, Opcode::Close, &[]),
    }
  }
}

fn write_frame(stream: &mut TcpStream, opcode: Opcode, payload: &[u8]) -> io::Result<()> {
  stream.write_all(&websocket::frame_header(opcode, payload.len()))?;
  stream.write_all(payload)?;
  stream.flush()
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::{json, Value};
  use std::net::Ipv4Addr;

  fn start(max_clients: usize) -> Server {
    make_server(max_clients, false)
  }
  fn make_server(max_clients: usize, require_invite: bool) -> Server {
    configured_server(max_clients, require_invite, !require_invite)
  }
  fn configured_server(max_clients: usize, require_invite: bool, page_stats: bool) -> Server {
    let assets: AssetSource = Arc::new(|path: &str| match path {
      "web-display/web-display.html" => Some(Asset {
        bytes: b"<html>page</html>".to_vec(),
        mime_type: "text/html".into(),
      }),
      "web-display/assets/app.js" => Some(Asset {
        bytes: b"js".to_vec(),
        mime_type: "text/javascript".into(),
      }),
      _ => None,
    });
    Server::start(
      ServerConfig {
        bind: (Ipv4Addr::LOCALHOST, 0).into(),
        max_clients,
        require_invite,
        page_stats,
      },
      assets,
    )
    .unwrap()
  }

  fn get(server: &Server, path: &str) -> String {
    let mut stream = TcpStream::connect(server.address()).unwrap();
    write!(stream, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    response
  }

  fn open_socket(server: &Server, origin: &str) -> (TcpStream, String) {
    invited_socket(server, origin, "")
  }
  fn invited_socket(server: &Server, origin: &str, token: &str) -> (TcpStream, String) {
    let mut stream = TcpStream::connect(server.address()).unwrap();
    stream
      .set_read_timeout(Some(Duration::from_secs(5)))
      .unwrap();
    let host = server.address().to_string();
    write!(
      stream,
      "GET /ws HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: {}\r\nSec-WebSocket-Protocol: plvs-view, {token}\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      origin.replace("{host}", &host)
    )
    .unwrap();
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
      if stream.read(&mut byte).unwrap() == 0 {
        break;
      }
      head.push(byte[0]);
    }
    (stream, String::from_utf8(head).unwrap())
  }

  /// Reads one server frame: (opcode, payload).
  fn read_frame(stream: &mut TcpStream) -> (u8, Vec<u8>) {
    let mut head = [0u8; 2];
    stream.read_exact(&mut head).unwrap();
    assert_eq!(head[1] & 0x80, 0, "server frames are unmasked");
    let len = match head[1] & 0x7F {
      126 => {
        let mut bytes = [0u8; 2];
        stream.read_exact(&mut bytes).unwrap();
        u16::from_be_bytes(bytes) as usize
      }
      127 => {
        let mut bytes = [0u8; 8];
        stream.read_exact(&mut bytes).unwrap();
        u64::from_be_bytes(bytes) as usize
      }
      short => short as usize,
    };
    let mut payload = vec![0u8; len];
    stream.read_exact(&mut payload).unwrap();
    (head[0] & 0x0F, payload)
  }

  fn read_json(stream: &mut TcpStream) -> Value {
    let (opcode, payload) = read_frame(stream);
    assert_eq!(opcode, 0x1);
    serde_json::from_slice(&payload).unwrap()
  }

  fn counters(server: &Server, id: u64) -> Arc<PageCounters> {
    server.shared.clients.lock().unwrap()[&id].counters.clone()
  }

  fn wait_for(condition: impl Fn() -> bool) {
    for _ in 0..200 {
      if condition() {
        return;
      }
      std::thread::sleep(Duration::from_millis(10));
    }
    panic!("condition not reached");
  }

  #[test]
  fn only_opted_in_invited_pages_receive_the_diagnostic_flag() {
    for enabled in [false, true] {
      let server = configured_server(1, true, enabled);
      let url = server.invitation();
      let token = url.split_once('#').unwrap().1;
      let (mut socket, _) = invited_socket(&server, "http://{host}", token);
      let hello = read_json(&mut socket);
      assert_eq!(hello.get("pageStats"), enabled.then_some(&json!(true)));
      server.stop();
    }
  }

  #[test]
  fn serves_the_bundle_and_nothing_outside_it() {
    let server = start(4);
    let page = get(&server, "/");
    assert!(page.starts_with("HTTP/1.1 200 OK"));
    assert!(page.contains("Content-Type: text/html"));
    assert!(page.ends_with("<html>page</html>"));
    assert!(get(&server, "/assets/app.js?v=1").ends_with("js"));
    for path in [
      "/missing.js",
      "/../index.html",
      "/assets/../../x",
      "/%2e%2e/x",
      "/a//b",
    ] {
      assert!(get(&server, path).starts_with("HTTP/1.1 404"), "{path}");
    }
    server.stop();
  }

  #[test]
  fn loopback_requests_stats_and_receives_addressed_packets_in_order() {
    let server = start(4);
    let (mut first, head) = open_socket(&server, "http://{host}");
    assert!(head.starts_with("HTTP/1.1 101"));
    let hello = read_json(&mut first);
    assert_eq!(
      hello,
      json!({"type":"hello", "session": server.shared.session, "pageStats": true})
    );
    let ids = server.publish(&[], None).ready();
    let (mut second, _) = open_socket(&server, "http://{host}");
    assert_eq!(read_json(&mut second), hello);
    let both = server.publish(&ids, Some("one".into())).ready();
    server.publish(&both, Some("two".into()));
    assert_eq!(read_frame(&mut first), (2, b"one".to_vec()));
    assert_eq!(read_frame(&mut first), (2, b"two".to_vec()));
    assert_eq!(read_frame(&mut second), (2, b"two".to_vec()));
    server.stop();
  }

  #[test]
  fn only_current_invitation_grants_access_and_stop_disconnects_existing_viewers() {
    let server = make_server(4, true);
    let url = server.invitation();
    let token = url.split_once('#').unwrap().1;
    assert_eq!(token.len(), 32);
    let origin = "http://{host}";
    assert!(open_socket(&server, origin).1.contains("403"));
    assert!(invited_socket(&server, origin, "wrong").1.contains("403"));
    assert!(invited_socket(&server, "http://elsewhere", token)
      .1
      .contains("403"));
    assert_eq!(server.client_count(), 0);
    let (mut viewer, head) = invited_socket(&server, origin, token);
    assert!(head.contains("101 Switching"));
    assert!(head.contains("Sec-WebSocket-Protocol: plvs-view"));
    assert!(!head.contains(token));
    read_json(&mut viewer);
    let page = counters(&server, server.publish(&[], None).ready()[0]);
    server.stop();
    assert_eq!(page.disconnect.get(), Some(&Disconnect::SharingStopped));
    assert_eq!(
      read_frame(&mut viewer),
      (8, 4004_u16.to_be_bytes().to_vec())
    );
    let mut rest = Vec::new();
    if let Err(error) = viewer.read_to_end(&mut rest) {
      assert_eq!(error.kind(), io::ErrorKind::ConnectionReset);
    }
    assert!(rest.is_empty());
    let next = make_server(4, true);
    assert!(invited_socket(&next, origin, token).1.contains("403"));
    assert_ne!(next.invitation().split_once('#').unwrap().1, token);
  }

  #[test]
  fn late_publication_cannot_cross_a_rotation_with_connected_viewers() {
    let state = crate::web_display::WebDisplay::default();
    let open = || Ok(make_server(2, true));
    let join = || {
      let guard = state.running.lock().unwrap();
      let server = guard.as_ref().unwrap();
      let url = server.invitation();
      let (mut viewer, _) = invited_socket(server, "http://{host}", url.split_once('#').unwrap().1);
      assert_eq!(read_json(&mut viewer)["session"], server.session());
      viewer
    };
    let old = state.share("start", None, open).unwrap().session.unwrap();
    let mut first = join();
    let delayed = |ids: &[u64]| {
      state
        .publish(&old, ids, Some("old reading".into()))
        .unwrap()
    };
    let current = state
      .share("rotate", Some(&old), open)
      .unwrap()
      .session
      .unwrap();
    assert_eq!(read_frame(&mut first), (8, 4004_u16.to_be_bytes().to_vec()));
    let mut next = join();
    let ids = state.publish(&current, &[], None).unwrap().unwrap().ready();
    assert_eq!(ids.len(), 1);
    // Even with a valid new audience the old host has no authority.
    assert!(delayed(&ids).is_none());
    state
      .publish(&current, &ids, Some("new reading".into()))
      .unwrap()
      .unwrap();
    assert_eq!(read_frame(&mut next), (2, b"new reading".to_vec()));
  }

  #[test]
  fn refuses_another_origin_and_extra_pages() {
    let server = make_server(super::super::MAX_PAGES, true);
    let url = server.invitation();
    let token = url.split_once('#').unwrap().1;
    let join = || invited_socket(&server, "http://{host}", token);
    let mut pages = Vec::new();
    for _ in 0..4 {
      let (mut page, head) = join();
      assert!(head.starts_with("HTTP/1.1 101"));
      assert_eq!(read_json(&mut page)["type"], "hello");
      pages.push(page);
    }
    assert!(invited_socket(&server, "http://elsewhere", token)
      .1
      .contains("403"));
    assert!(open_socket(&server, "http://{host}").1.contains("403"));
    let (mut extra, _) = join();
    assert_eq!(read_frame(&mut extra), (8, 4005_u16.to_be_bytes().to_vec()));
    assert_eq!(server.client_count(), 4);
    drop(pages.pop());
    wait_for(|| server.client_count() == 3);
    let (mut replacement, _) = join();
    assert_eq!(read_json(&mut replacement)["type"], "hello");
    assert_eq!(server.client_count(), 4);
    server.stop();
  }

  #[test]
  fn forgets_a_page_that_closes() {
    let server = start(4);
    let (mut socket, _) = open_socket(&server, "http://{host}");
    read_json(&mut socket);
    assert_eq!(server.client_count(), 1);
    let page = counters(&server, server.publish(&[], None).ready()[0]);
    // A masked close frame with no payload.
    socket.write_all(&[0x88, 0x80, 1, 2, 3, 4]).unwrap();
    wait_for(|| server.client_count() == 0);
    assert_eq!(page.disconnect.get(), Some(&Disconnect::PeerClose));
    server.stop();
  }

  #[test]
  fn distinguishes_page_reports_from_eof_and_oversized_publications() {
    let server = make_server(1, true);
    let url = server.invitation();
    let token = url.split_once('#').unwrap().1;
    for (code, expected) in [
      (4001u16, Disconnect::PageTimeout),
      (4002, Disconnect::PageUpdateFailed),
      (4003, Disconnect::PageHidden),
      (4099, Disconnect::PeerClose),
    ] {
      let (mut page, _) = invited_socket(&server, "http://{host}", token);
      read_json(&mut page);
      let stats = counters(&server, server.publish(&[], None).ready()[0]);
      let [hi, lo] = code.to_be_bytes();
      page
        .write_all(&[0x88, 0x82, 1, 2, 3, 4, hi ^ 1, lo ^ 2])
        .unwrap();
      wait_for(|| server.client_count() == 0);
      assert_eq!(stats.disconnect.get(), Some(&expected));
    }
    let (mut page, _) = invited_socket(&server, "http://{host}", token);
    read_json(&mut page);
    let stats = counters(&server, server.publish(&[], None).ready()[0]);
    page.shutdown(Shutdown::Write).unwrap();
    wait_for(|| server.client_count() == 0);
    assert_eq!(
      stats.disconnect.get(),
      Some(&Disconnect::Read(io::ErrorKind::UnexpectedEof))
    );

    let (mut page, _) = invited_socket(&server, "http://{host}", token);
    read_json(&mut page);
    let audience = server.publish(&[], None).ready();
    let stats = counters(&server, audience[0]);
    assert!(server
      .publish(&audience, Some("x".repeat(8 * 1024 * 1024 + 1)))
      .ready()
      .is_empty());
    assert_eq!(stats.disconnect.get(), Some(&Disconnect::PacketTooLarge));
  }

  #[test]
  fn defers_only_a_stalled_page_and_requires_a_fresh_audience_on_real_rejoin() {
    let server = start(2);
    let (mut stalled, _) = open_socket(&server, "http://{host}");
    let hello = read_json(&mut stalled);
    let stalled_ids = server.publish(&[], None).ready();
    assert_eq!(stalled_ids.len(), 1);
    let stalled_page = counters(&server, stalled_ids[0]);
    let (mut healthy, _) = open_socket(&server, "http://{host}");
    assert_eq!(read_json(&mut healthy), hello);
    let both = server.publish(&[], None).ready();
    assert_eq!(both.len(), 2);
    // Both get the same frames. Drain only the healthy socket until the other queue fills.
    let padding = "x".repeat(256 * 1024);
    let mut accepted = 0;
    for sequence in 0..400 {
      let packet = format!("{sequence}:{padding}");
      let remaining = server.publish(&both, Some(packet.clone()));
      let (opcode, bytes) = read_frame(&mut healthy);
      assert_eq!(opcode, 2);
      assert!(bytes == packet.as_bytes(), "expected frame {sequence}");
      if let Audience::Partial { clients, deferred } = remaining {
        assert_eq!(clients.len(), 2);
        assert_eq!(deferred, stalled_ids);
        break;
      }
      accepted += 1;
    }
    assert_eq!(stalled_page.deferred.load(Ordering::Relaxed), 1);
    assert_eq!(server.dropped_frames(), 0);
    assert!(stalled_page.disconnect.get().is_none());
    for sequence in 0..accepted {
      let (opcode, bytes) = read_frame(&mut stalled);
      assert_eq!(opcode, 2);
      assert!(bytes == format!("{sequence}:{padding}").as_bytes());
    }
    server.publish(&both, Some("resumed".into())).ready();
    for page in [&mut stalled, &mut healthy] {
      assert_eq!(read_frame(page), (2, b"resumed".to_vec()));
    }
    stalled.write_all(&[0x88, 0x80, 1, 2, 3, 4]).unwrap();
    wait_for(|| server.client_count() == 1);
    assert_eq!(stalled_page.disconnect.get(), Some(&Disconnect::PeerClose));
    let survivor = server.publish(&[], None).ready();
    assert_ne!(survivor, stalled_ids);
    assert!(counters(&server, survivor[0]).disconnect.get().is_none());
    let (mut returning, _) = open_socket(&server, "http://{host}");
    assert_eq!(read_json(&mut returning), hello);
    let current = server.publish(&both, Some("delta".into())).ready();
    assert_eq!(current.len(), 2);
    assert!(!current.contains(&stalled_ids[0]));
    server.publish(&current, Some("baseline".into()));
    assert_eq!(read_frame(&mut healthy), (2, b"delta".to_vec()));
    assert_eq!(read_frame(&mut healthy), (2, b"baseline".to_vec()));
    assert_eq!(read_frame(&mut returning), (2, b"baseline".to_vec()));
    server.stop();
  }
}

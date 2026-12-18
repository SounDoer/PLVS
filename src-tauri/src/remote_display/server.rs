//! One port, two jobs: plain HTTP for the Remote Display bundle and a WebSocket at `/ws` for
//! state and frames. Independent of Tauri, so it can be exercised over real sockets in tests;
//! `super` supplies the bundle, the Workspace state and the frames.
//!
//! Threads: one accepts, one follows the Workspace, and each page has a writer and a reader.
//! Nothing here runs on the audio callback. Frames arrive on the capture bridge thread, which
//! only offers each page a shared buffer through a bounded queue: a slow page loses frames, and
//! never delays capture, the desktop window or another page.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde_json::{Map, Value};

use super::state::{changed_message, snapshot_message, StateMirror};
use super::websocket::{self, Opcode};

/// Frames a page may have waiting. At 50 frames a second this is 160 ms of backlog.
const QUEUE_FRAMES: usize = 8;
const PING_INTERVAL: Duration = Duration::from_secs(5);
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const ACCEPT_POLL: Duration = Duration::from_millis(50);
const MAX_REQUEST_BYTES: usize = 8 * 1024;
pub const SOCKET_PATH: &str = "/ws";
/// The bundle's page, which Tauri embeds under `dist/remote-display/`.
const PAGE: &str = "remote-display.html";
const BUNDLE_DIR: &str = "remote-display";

pub struct Asset {
  pub bytes: Vec<u8>,
  pub mime_type: String,
}

/// Reads a file of the bundle by its path inside `dist/`.
pub type AssetSource = Arc<dyn Fn(&str) -> Option<Asset> + Send + Sync>;
/// Reads the Workspace state the pages mirror (`state::mirrored_state`).
pub type StateSource = Arc<dyn Fn() -> Result<Map<String, Value>, String> + Send + Sync>;

#[derive(Debug, Clone)]
pub struct ServerConfig {
  pub bind: SocketAddr,
  pub state_interval: Duration,
  pub max_clients: usize,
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

/// Frames offered to one page since its last `stats` report.
#[derive(Default)]
struct PageCounters {
  queued: AtomicU64,
  dropped: AtomicU64,
}

struct Shared {
  stop: AtomicBool,
  // Held while a page joins and while changes go out, so a page gets either the old snapshot and
  // the change, or the new snapshot alone.
  mirror: Mutex<StateMirror>,
  clients: Mutex<HashMap<u64, Client>>,
  next_client: AtomicU64,
  dropped_frames: AtomicU64,
  max_clients: usize,
}

impl Shared {
  fn close_client(&self, id: u64) {
    if let Some(client) = self.clients.lock().ok().and_then(|mut c| c.remove(&id)) {
      let _ = client.queue.try_send(Outgoing::Close);
      let _ = client.stream.shutdown(Shutdown::Both);
    }
  }

  /// State must reach a page in order and complete. A page too far behind to take it is
  /// disconnected; reconnecting gives it a fresh snapshot.
  fn send_state(&self, message: &str) {
    let Ok(mut clients) = self.clients.lock() else {
      return;
    };
    clients.retain(
      |_, client| match client.queue.try_send(Outgoing::Text(message.to_string())) {
        Ok(()) => true,
        Err(_) => {
          let _ = client.stream.shutdown(Shutdown::Both);
          false
        }
      },
    );
  }
}

/// Hands the capture bridge's encoded frames to every page.
#[derive(Clone)]
pub struct FrameSink(Arc<Shared>);

impl FrameSink {
  pub fn publish(&self, message: Vec<u8>) {
    let Ok(mut clients) = self.0.clients.lock() else {
      return;
    };
    if clients.is_empty() {
      return;
    }
    let message = Arc::new(message);
    clients.retain(
      |_, client| match client.queue.try_send(Outgoing::Frame(message.clone())) {
        Ok(()) => {
          client.counters.queued.fetch_add(1, Ordering::Relaxed);
          true
        }
        Err(TrySendError::Full(_)) => {
          self.0.dropped_frames.fetch_add(1, Ordering::Relaxed);
          client.counters.dropped.fetch_add(1, Ordering::Relaxed);
          true
        }
        Err(TrySendError::Disconnected(_)) => false,
      },
    );
  }
}

pub struct Server {
  address: SocketAddr,
  shared: Arc<Shared>,
  threads: Vec<JoinHandle<()>>,
}

impl Server {
  pub fn start(config: ServerConfig, assets: AssetSource, state: StateSource) -> io::Result<Self> {
    let initial = state().map_err(io::Error::other)?;
    let listener = TcpListener::bind(config.bind)?;
    listener.set_nonblocking(true)?;
    let address = listener.local_addr()?;
    let shared = Arc::new(Shared {
      stop: AtomicBool::new(false),
      mirror: Mutex::new(StateMirror::new(initial)),
      clients: Mutex::new(HashMap::new()),
      next_client: AtomicU64::new(1),
      dropped_frames: AtomicU64::new(0),
      max_clients: config.max_clients,
    });

    let accept_shared = shared.clone();
    let accept = std::thread::Builder::new()
      .name("remote-display-accept".into())
      .spawn(move || accept_loop(listener, accept_shared, assets))?;

    let state_shared = shared.clone();
    let interval = config.state_interval;
    let follow = std::thread::Builder::new()
      .name("remote-display-state".into())
      .spawn(move || follow_state(state_shared, state, interval))?;

    Ok(Self {
      address,
      shared,
      threads: vec![accept, follow],
    })
  }

  pub fn address(&self) -> SocketAddr {
    self.address
  }

  pub fn frame_sink(&self) -> FrameSink {
    FrameSink(self.shared.clone())
  }

  #[allow(dead_code)] // Diagnostics: read by tests until page statistics reach Settings.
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
      self.shared.close_client(id);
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

fn accept_loop(listener: TcpListener, shared: Arc<Shared>, assets: AssetSource) {
  while !shared.stop.load(Ordering::Relaxed) {
    match listener.accept() {
      Ok((stream, _)) => {
        let shared = shared.clone();
        let assets = assets.clone();
        let _ = std::thread::Builder::new()
          .name("remote-display-connection".into())
          .spawn(move || {
            if let Err(error) = serve_connection(stream, &shared, &assets) {
              log::debug!("Remote Display connection ended: {error}");
            }
          });
      }
      Err(error) if error.kind() == io::ErrorKind::WouldBlock => std::thread::sleep(ACCEPT_POLL),
      Err(error) => {
        log::warn!("Remote Display accept failed: {error}");
        std::thread::sleep(ACCEPT_POLL);
      }
    }
  }
}

fn follow_state(shared: Arc<Shared>, state: StateSource, interval: Duration) {
  let step = ACCEPT_POLL.min(interval);
  let mut waited = Duration::ZERO;
  while !shared.stop.load(Ordering::Relaxed) {
    std::thread::sleep(step);
    waited += step;
    if waited < interval {
      continue;
    }
    waited = Duration::ZERO;
    let next = match state() {
      Ok(next) => next,
      Err(error) => {
        log::debug!("Remote Display could not read the Workspace: {error}");
        continue;
      }
    };
    let Ok(mut mirror) = shared.mirror.lock() else {
      return;
    };
    for (key, value) in mirror.update(next) {
      shared.send_state(&changed_message(&key, &value));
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
    "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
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
  if !same_origin(request) {
    return respond(&mut stream, "403 Forbidden", "text/plain", b"", false);
  }

  let (queue, outgoing) = mpsc::sync_channel::<Outgoing>(QUEUE_FRAMES);
  let id = shared.next_client.fetch_add(1, Ordering::Relaxed);
  let counters = Arc::new(PageCounters::default());
  let peer = stream
    .peer_addr()
    .map(|address| address.ip().to_string())
    .unwrap_or_default();
  {
    let mirror = shared
      .mirror
      .lock()
      .map_err(|_| io::Error::other("mirror lock poisoned"))?;
    let mut clients = shared
      .clients
      .lock()
      .map_err(|_| io::Error::other("client list poisoned"))?;
    if clients.len() >= shared.max_clients {
      drop(clients);
      return respond(
        &mut stream,
        "503 Service Unavailable",
        "text/plain",
        b"",
        false,
      );
    }
    stream.write_all(websocket::handshake_response(key).as_bytes())?;
    // The queue is new and empty, so the snapshot always fits.
    let _ = queue.try_send(Outgoing::Text(snapshot_message(mirror.state())));
    clients.insert(
      id,
      Client {
        queue: queue.clone(),
        stream: stream.try_clone()?,
        counters: counters.clone(),
      },
    );
  }

  // The page sends only control frames for now: answer pings, notice a close.
  let mut reader = stream.try_clone()?;
  reader.set_read_timeout(None)?;
  let reader_shared = shared.clone();
  std::thread::Builder::new()
    .name("remote-display-reader".into())
    .spawn(move || {
      loop {
        match websocket::read_client_frame(&mut reader) {
          Ok(frame) if frame.opcode == Opcode::Ping => {
            let _ = queue.try_send(Outgoing::Pong(frame.payload));
          }
          Ok(frame) if frame.opcode == Opcode::Close => break,
          Ok(frame) if frame.opcode == Opcode::Text => {
            let queued = counters.queued.swap(0, Ordering::Relaxed);
            let dropped = counters.dropped.swap(0, Ordering::Relaxed);
            if let Some(line) = page_report(id, &peer, queued, dropped, &frame.payload) {
              log::info!("{line}");
            }
          }
          Ok(_) => {}
          Err(_) => break,
        }
      }
      reader_shared.close_client(id);
    })?;

  let result = write_loop(&mut stream, &outgoing, &shared.stop);
  shared.close_client(id);
  let _ = stream.shutdown(Shutdown::Both);
  result
}

/// One log line from a page's `stats` message and what PLVS did for that page in the same
/// window: frames queued for it and frames it was too far behind to take. `None` for any other
/// message.
fn page_report(id: u64, peer: &str, queued: u64, dropped: u64, payload: &[u8]) -> Option<String> {
  let stats: Value = serde_json::from_slice(payload).ok()?;
  if stats.get("type")?.as_str()? != "stats" {
    return None;
  }
  let field = |name: &str| stats.get(name).and_then(Value::as_u64).unwrap_or(0);
  let seconds = (field("windowMs") as f64 / 1000.0).max(0.001);
  Some(format!(
    "Remote Display page {id} ({peer}) over {:.1} s: PLVS queued {queued}, dropped {dropped} | page received {} ({:.0} kB/s), late arrivals {}, longest gap {} ms | painted {} ({:.0}/s), long paints {}, longest paint gap {} ms",
    seconds,
    field("frames"),
    field("bytes") as f64 / 1000.0 / seconds,
    field("lateArrivals"),
    field("maxArrivalGapMs"),
    field("paints"),
    field("paints") as f64 / seconds,
    field("longPaints"),
    field("maxPaintGapMs"),
  ))
}

fn write_loop(
  stream: &mut TcpStream,
  outgoing: &mpsc::Receiver<Outgoing>,
  stop: &AtomicBool,
) -> io::Result<()> {
  loop {
    let message = match outgoing.recv_timeout(PING_INTERVAL) {
      Ok(message) => Some(message),
      Err(RecvTimeoutError::Timeout) => None,
      Err(RecvTimeoutError::Disconnected) => return Ok(()),
    };
    if stop.load(Ordering::Relaxed) {
      return write_frame(stream, Opcode::Close, &[]);
    }
    match message {
      // A quiet connection is pinged, so a page that vanished is noticed by a failed write.
      None => write_frame(stream, Opcode::Ping, &[])?,
      Some(Outgoing::Text(text)) => write_frame(stream, Opcode::Text, text.as_bytes())?,
      Some(Outgoing::Frame(frame)) => write_frame(stream, Opcode::Binary, &frame)?,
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
  use serde_json::json;
  use std::net::Ipv4Addr;

  fn start(state: Arc<Mutex<Map<String, Value>>>, max_clients: usize) -> Server {
    let assets: AssetSource = Arc::new(|path: &str| match path {
      "remote-display/remote-display.html" => Some(Asset {
        bytes: b"<html>page</html>".to_vec(),
        mime_type: "text/html".into(),
      }),
      "remote-display/assets/app.js" => Some(Asset {
        bytes: b"js".to_vec(),
        mime_type: "text/javascript".into(),
      }),
      _ => None,
    });
    let source: StateSource = Arc::new(move || Ok(state.lock().unwrap().clone()));
    Server::start(
      ServerConfig {
        bind: (Ipv4Addr::LOCALHOST, 0).into(),
        state_interval: Duration::from_millis(50),
        max_clients,
      },
      assets,
      source,
    )
    .unwrap()
  }

  fn state(theme: &str) -> Map<String, Value> {
    Map::from_iter([("plvs:themes".to_string(), json!({ "order": [theme] }))])
  }

  fn get(server: &Server, path: &str) -> String {
    let mut stream = TcpStream::connect(server.address()).unwrap();
    write!(stream, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    response
  }

  fn open_socket(server: &Server, origin: &str) -> (TcpStream, String) {
    let mut stream = TcpStream::connect(server.address()).unwrap();
    stream
      .set_read_timeout(Some(Duration::from_secs(5)))
      .unwrap();
    let host = server.address().to_string();
    write!(
      stream,
      "GET /ws HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: {}\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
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
  fn reports_a_page_window_in_one_line() {
    let stats = br#"{"type":"stats","windowMs":5000,"frames":240,"bytes":5000000,"lateArrivals":2,"maxArrivalGapMs":180,"paints":300,"longPaints":1,"maxPaintGapMs":67}"#;
    assert_eq!(
      page_report(3, "192.168.1.9", 250, 10, stats).unwrap(),
      "Remote Display page 3 (192.168.1.9) over 5.0 s: PLVS queued 250, dropped 10 | page received 240 (1000 kB/s), late arrivals 2, longest gap 180 ms | painted 300 (60/s), long paints 1, longest paint gap 67 ms"
    );
    assert!(page_report(3, "x", 0, 0, br#"{"type":"hello"}"#).is_none());
    assert!(page_report(3, "x", 0, 0, b"not json").is_none());
  }

  #[test]
  fn serves_the_bundle_and_nothing_outside_it() {
    let server = start(Arc::new(Mutex::new(state("a"))), 4);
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
  fn sends_the_snapshot_then_changes_then_frames() {
    let source = Arc::new(Mutex::new(state("a")));
    let server = start(source.clone(), 4);
    let (mut socket, head) = open_socket(&server, "http://{host}");
    assert!(head.starts_with("HTTP/1.1 101"));
    assert!(head.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));

    let snapshot = read_json(&mut socket);
    assert_eq!(snapshot["type"], "snapshot");
    assert_eq!(snapshot["state"]["plvs:themes"]["order"], json!(["a"]));

    *source.lock().unwrap() = state("b");
    let changed = read_json(&mut socket);
    assert_eq!(
      changed,
      json!({ "type": "changed", "key": "plvs:themes", "value": { "order": ["b"] } })
    );

    server.frame_sink().publish(vec![1, 2, 3]);
    assert_eq!(read_frame(&mut socket), (0x2, vec![1, 2, 3]));
    server.stop();
  }

  #[test]
  fn refuses_another_origin_and_extra_pages() {
    let server = start(Arc::new(Mutex::new(state("a"))), 1);
    let (_, head) = open_socket(&server, "http://evil.example");
    assert!(head.starts_with("HTTP/1.1 403"));
    let (_first, head) = open_socket(&server, "http://{host}");
    assert!(head.starts_with("HTTP/1.1 101"));
    let (_, head) = open_socket(&server, "http://{host}");
    assert!(head.starts_with("HTTP/1.1 503"));
    server.stop();
  }

  #[test]
  fn forgets_a_page_that_closes() {
    let server = start(Arc::new(Mutex::new(state("a"))), 4);
    let (mut socket, _) = open_socket(&server, "http://{host}");
    read_json(&mut socket);
    assert_eq!(server.client_count(), 1);
    // A masked close frame with no payload.
    socket.write_all(&[0x88, 0x80, 1, 2, 3, 4]).unwrap();
    wait_for(|| server.client_count() == 0);
    server.stop();
  }

  #[test]
  fn drops_frames_for_a_page_that_falls_behind() {
    let server = start(Arc::new(Mutex::new(state("a"))), 4);
    let (_socket, _) = open_socket(&server, "http://{host}");
    wait_for(|| server.client_count() == 1);
    // Large frames fill the socket buffers, then the queue, while the page reads nothing.
    let sink = server.frame_sink();
    for _ in 0..400 {
      sink.publish(vec![0u8; 256 * 1024]);
    }
    assert!(server.dropped_frames() > 0);
    assert_eq!(server.client_count(), 1);
    server.stop();
  }
}

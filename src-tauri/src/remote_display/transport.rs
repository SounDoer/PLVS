use super::{
  cable::{self, Device},
  nonce, Approval, Display, Pairing, Peer, Request, Shared,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
  sync::Arc,
  time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{
  io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
  },
  sync::{mpsc, oneshot},
  time::{sleep, timeout},
};

const IO: Duration = Duration::from_secs(8);
const LINE: u64 = 4096;
const PROTOCOL: u64 = 1;

pub(super) async fn cable_loop(shared: Arc<Shared>) {
  #[cfg(windows)]
  tokio::join!(
    super::usb_driver::watch(&shared),
    connect_cables(shared.clone())
  );
  #[cfg(not(windows))]
  connect_cables(shared).await;
}

async fn connect_cables(shared: Arc<Shared>) {
  let mut tasks = tokio::task::JoinSet::new();
  let mut active: Vec<(Device, tokio::task::AbortHandle)> = vec![];
  loop {
    sleep(Duration::from_millis(400)).await;
    while tasks.try_join_next().is_some() {}
    let inventory = timeout(IO, cable::inventory()).await.ok().flatten();
    let (devices, declined) = {
      let Ok(mut state) = shared.state.lock() else {
        return;
      };
      if state.closed {
        return;
      }
      state.observe_cables(inventory.as_deref());
      let Some(devices) = inventory else {
        continue;
      };
      (devices, state.declined.clone())
    };
    active.retain(|(device, task)| {
      if !devices.contains(device) {
        task.abort();
      }
      !task.is_finished()
    });
    for device in devices {
      if declined.as_ref() == Some(&device) || active.iter().any(|(d, _)| *d == device) {
        continue;
      }
      let host = shared.clone();
      let cable = device.clone();
      let task = tasks.spawn(async move {
        if let Ok(Some(mut raw)) = timeout(IO, cable::open(&cable)).await {
          if matches!(timeout(IO, raw.write_all(&host.pin)).await, Ok(Ok(()))) {
            serve(host, raw, Some(cable)).await;
          }
        }
      });
      active.push((device, task));
    }
  }
}

async fn line(stream: &mut (impl AsyncBufRead + Unpin), buf: &mut Vec<u8>) -> Option<()> {
  stream
    .take(LINE.checked_sub(buf.len() as u64)?)
    .read_until(b'\n', buf)
    .await
    .ok()?;
  (buf.last() == Some(&b'\n')).then_some(())
}

async fn message(stream: &mut (impl AsyncBufRead + Unpin)) -> Option<Value> {
  let mut buf = vec![];
  timeout(IO, line(stream, &mut buf)).await.ok()??;
  serde_json::from_slice(&buf).ok()
}

async fn write(stream: &mut (impl AsyncWrite + Unpin), data: &[u8]) -> Option<()> {
  if data.is_empty() || data.len() > 16 << 20 {
    return None;
  }
  timeout(IO, async {
    stream.write_u32(data.len() as u32).await.ok()?;
    stream.write_all(data).await.ok()?;
    stream.flush().await.ok()
  })
  .await
  .ok()?
}

// A saved client pauses retries on explicit refusal. Storage errors must
// block access without telling the client its pairing has been rejected.
enum PairingError {
  Busy,
  Declined,
}

// Only the handshake that claimed a code can retire it on disconnect,
// timeout or task cancellation. A replacement may already be on screen.
struct PendingScan<'a> {
  host: &'a Shared,
  token: &'a str,
}

impl PendingScan<'_> {
  fn matches(&self, code: &super::Invitation) -> bool {
    code.claimed && bool::from(self.token.as_bytes().ct_eq(code.token.as_bytes()))
  }
}

impl Drop for PendingScan<'_> {
  fn drop(&mut self) {
    if let Ok(mut state) = self.host.state.lock() {
      if state
        .invitation
        .as_ref()
        .is_some_and(|code| self.matches(code))
      {
        state.invitation = None;
        state.completed_codes += 1;
      }
    }
  }
}

async fn authorize<S: AsyncRead + AsyncWrite + Unpin>(
  host: &Shared,
  stream: &mut BufReader<S>,
  device: Option<&Device>,
  hello: &Value,
) -> Result<String, PairingError> {
  use PairingError::{Busy, Declined};
  let secret: [u8; 32] = STANDARD
    .decode(hello["secret"].as_str().ok_or(Declined)?)
    .map_err(|_| Declined)?
    .try_into()
    .map_err(|_| Declined)?;
  let digest: [u8; 32] = Sha256::digest(secret).into();
  let name = hello["device"]
    .as_str()
    .map(str::trim)
    .filter(|s| !s.is_empty() && s.len() <= 256 && !s.contains(char::is_control));
  // Wired enrollment still needs one identifiable physical attachment.
  // An existing pairing is authenticated independently of inventory order.
  let unique = if let Some(cable) = device {
    timeout(IO, cable::is_only_attachment(cable))
      .await
      .unwrap_or(false)
  } else {
    false
  };
  let mut prompt = None;
  // Declare before the state guards so they unlock before cleanup runs.
  let mut scan = None;
  {
    let mut state = host.state.lock().map_err(|_| Busy)?;
    if state.closed {
      return Err(Declined);
    }
    let guard = state.sync().map_err(|_| Busy)?;
    if device.is_none() && !state.wireless_ready() {
      // The old listener may still accept connections just after wake.
      // Authenticate saved peers without enrolling, editing or consuming a QR.
      return state
        .identity
        .find(&digest)
        .map(|pair| pair.generation.clone())
        .ok_or(Declined);
    }
    if let Some(known) = state.identity.find(&digest) {
      let generation = known.generation.clone();
      let rename = name.filter(|name| *name != known.name && hello["probe"] != true);
      // A saved device can retry without the code even if its name cannot
      // be saved. Retire only the matching scan before the fallible write.
      if device.is_none()
        && hello["probe"] != true
        && state.invitation.as_ref().is_some_and(|code| {
          hello["invite"]
            .as_str()
            .is_some_and(|token| bool::from(token.as_bytes().ct_eq(code.token.as_bytes())))
        })
      {
        state.invitation = None;
        state.completed_codes += 1;
      }
      if let Some(name) = rename {
        state
          .identity
          .update(&guard, |pairs| {
            let pair = pairs
              .iter_mut()
              .find(|p| p.generation == generation)
              .unwrap();
            pair.name = name.to_owned();
          })
          .map_err(|_| Busy)?;
      }
      return Ok(generation);
    }
    if hello["probe"] == true
      || hello["enroll"] == false
      || (device.is_some() && (!unique || state.approval.is_some()))
    {
      return Err(Declined);
    }
    if let Some(device) = device {
      let (send, recv) = oneshot::channel();
      let id = nonce();
      state.approval = Some(Approval {
        id: id.clone(),
        device: device.clone(),
        reply: send,
      });
      prompt = Some((id, recv));
    } else {
      let token = hello["invite"].as_str().ok_or(Declined)?;
      let code = state.invitation.as_mut().ok_or(Declined)?;
      if code.claimed
        || Instant::now() >= code.expires
        || !bool::from(token.as_bytes().ct_eq(code.token.as_bytes()))
      {
        return Err(Declined);
      }
      // Consume the code immediately, but keep dismissal and expiry
      // effective until the peer completes the confirmation exchange.
      code.claimed = true;
      scan = Some(PendingScan { host, token });
    }
  }
  if let (Some(device), Some((id, response))) = (device, prompt) {
    let accepted = timeout(Duration::from_secs(45), async {
      tokio::select! {
        result = response => result.unwrap_or(false),
        // The peer must wait for our confirmation. EOF, a read error or
        // premature data invalidates this request even with the cable present.
        _ = stream.fill_buf() => false,
        _ = async {
          loop {
            sleep(Duration::from_millis(350)).await;
            if !cable::is_only_attachment(device).await { break; }
          }
        } => false,
      }
    })
    .await;
    {
      let mut state = host.state.lock().map_err(|_| Busy)?;
      if state.approval.as_ref().is_some_and(|a| a.id == id) {
        state.approval = None;
        // Leave an unanswered prompt quiet after its deadline. A temporary
        // loss of a unique attachment only cancels the current request.
        if accepted.is_err() {
          state.declined = Some(device.clone());
        }
      }
      if !matches!(accepted, Ok(true)) {
        return Err(Declined);
      }
    }
  }
  write(stream.get_mut(), br#"{"confirm":true}"#)
    .await
    .ok_or(Declined)?;
  if message(stream).await.ok_or(Declined)?["confirm"] != true {
    return Err(Declined);
  }
  if let Some(device) = device {
    if !timeout(IO, cable::is_only_attachment(device))
      .await
      .map_err(|_| Declined)?
    {
      return Err(Declined);
    }
  }
  let mut state = host.state.lock().map_err(|_| Busy)?;
  let guard = state.sync().map_err(|_| Busy)?;
  if state.closed || state.identity.find(&digest).is_some() {
    return Err(Declined);
  }
  if device.is_none() {
    if !state.wireless_ready() {
      return Err(Declined);
    }
    let code = state.invitation.as_ref().ok_or(Declined)?;
    let pending = scan.as_ref().ok_or(Declined)?;
    if !pending.matches(code) || Instant::now() >= code.expires {
      return Err(Declined);
    }
    // The confirmed code is spent even if the catalogue cannot be saved.
    state.invitation = None;
    state.completed_codes += 1;
  }
  let item = Pairing::new(digest, &state.identity.workspace, name.unwrap_or("Remote"));
  let generation = item.generation.clone();
  state
    .identity
    .update(&guard, |pairs| pairs.push(item))
    .map_err(|_| Busy)?;
  Ok(generation)
}

struct Attachment {
  host: Arc<Shared>,
  id: u64,
}
impl Drop for Attachment {
  fn drop(&mut self) {
    if let Ok(mut state) = self.host.state.lock() {
      for display in &mut state.displays {
        display.retire(|p| p.id != self.id);
      }
    }
  }
}

impl Attachment {
  fn open(
    host: Arc<Shared>,
    usb: bool,
    generation: &str,
  ) -> Option<(Self, mpsc::Receiver<Arc<str>>)> {
    let (send, receive) = mpsc::channel(2);
    let id = {
      let mut state = host.state.lock().ok()?;
      let _guard = state.sync().ok()?;
      if state.closed || (!usb && !state.wireless_ready()) {
        return None;
      }
      // A complete disconnect can fit between React polls. Rotate both
      // reader and publisher even if the saved selection stayed the same.
      state
        .displays
        .retain(|d| d.generation != generation || !d.peers.is_empty());
      if !state.displays.iter().any(|d| d.generation == generation) {
        let pair = state.identity.assigned(generation)?;
        let display = Display::new(pair, &state.identity.workspace);
        state.displays.push(display);
      }
      state.next = state.next.checked_add(1)?;
      let id = state.next;
      let display = state
        .displays
        .iter_mut()
        .find(|d| d.generation == generation)?;
      if display.peers.iter().any(|p| p.usb || !usb) {
        return None;
      }
      display.request = None;
      display.controls = super::Controls::new();
      display.path = Some(if usb { "USB" } else { "Wi-Fi" });
      display.peers.push(Peer { id, usb, send });
      id
    };
    Some((Self { host, id }, receive))
  }

  fn select(&self, request: &Value) -> Option<()> {
    let preset = match request.get("preset")? {
      Value::Null => None,
      Value::String(id) if !id.is_empty() && id.len() <= 256 => Some(id.clone()),
      _ => return None,
    };
    let mut state = self.host.state.lock().ok()?;
    let _guard = state.sync().ok()?;
    let wireless = state.wireless_ready();
    if state.closed {
      return None;
    }
    let Some(display) = state
      .displays
      .iter_mut()
      .find(|d| d.peers.last().is_some_and(|p| p.id == self.id))
    else {
      return Some(());
    };
    if display.ready(wireless)
      && display.revision == request.get("revision")?.as_str()?
      && display.request.is_none()
      && !display.controls.live_pending()
    {
      display.request = Some(Request {
        client: self.id,
        token: nonce(),
        preset,
      });
    }
    Some(())
  }
}

pub(super) async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
  host: Arc<Shared>,
  raw: S,
  device: Option<Device>,
) -> Option<()> {
  let tls = timeout(IO, host.tls.accept(raw)).await.ok()?.ok()?;
  let mut stream = BufReader::new(tls);
  let hello = message(&mut stream).await?;
  // Reject incompatible clients before creating a pairing or consuming an invitation.
  if hello.get("protocol")?.as_u64()? != PROTOCOL {
    let reply = json!({"error":"Incompatible Protocol", "protocol":PROTOCOL});
    write(stream.get_mut(), reply.to_string().as_bytes()).await?;
    return None;
  }
  let generation = match authorize(&host, &mut stream, device.as_ref(), &hello).await {
    Ok(generation) => generation,
    Err(reason) => {
      // Only a saved client can retry without a new pairing action.
      // A first scan has no saved peer and its claimed code cannot be reused.
      let can_retry = hello["probe"] == true || hello["enroll"] == false;
      let reply: &[u8] = match reason {
        PairingError::Busy if can_retry => br#"{"error":"Display Busy"}"#,
        PairingError::Busy | PairingError::Declined => br#"{"error":"Pairing Declined"}"#,
      };
      write(stream.get_mut(), reply).await?;
      return None;
    }
  };
  let assigned = {
    let mut state = host.state.lock().ok()?;
    let _guard = state.sync().ok()?;
    (device.is_some() || state.wireless_ready()) && state.identity.assigned(&generation).is_some()
  };
  if hello["probe"] == true || !assigned {
    let reply = json!({"available":assigned});
    write(stream.get_mut(), reply.to_string().as_bytes()).await?;
    if device.is_some() && !assigned {
      // Let the assigned Workbench open its own cable connection.
      sleep(Duration::from_secs(2)).await;
    }
    return None;
  }
  let Some((attachment, mut receiver)) =
    Attachment::open(host.clone(), device.is_some(), &generation)
  else {
    write(stream.get_mut(), br#"{"error":"Display Busy"}"#).await?;
    return None;
  };
  let endpoint = host.state.lock().ok()?.endpoint;
  let address = endpoint
    .map(|addr| addr.ip().to_string())
    .unwrap_or_default();
  let port = endpoint.map_or(0, |addr| addr.port());
  let welcome = json!({
    "session":host.session, "assignment":generation, "revision":attachment.id,
    "name":super::computer::name(), "protocol":PROTOCOL, "desktopVersion":env!("CARGO_PKG_VERSION"),
    "address":address, "port":port, "personal":true
  });
  write(stream.get_mut(), welcome.to_string().as_bytes()).await?;
  let mut line_buf = Vec::new();
  timeout(IO, line(&mut stream, &mut line_buf)).await.ok()??;
  if line_buf != b"PLVS-USB-DISPLAY/1\n" {
    return None;
  }
  line_buf.clear();
  let mut pending = 0usize;
  let mut baseline_received = false;
  loop {
    tokio::select! {
      _ = sleep(Duration::from_secs(12)) => return None,
      data = receiver.recv(), if pending < 10 => {
        let data = data?;
        {
          let mut state = host.state.lock().ok()?;
          let _guard = state.sync().ok()?;
          if !state.displays.iter().any(|d|d.peers.iter().any(|p|p.id == attachment.id)) {
            return None;
          }
        }
        write(stream.get_mut(), data.as_bytes()).await?;
        pending += 1;
      }
      result = line(&mut stream, &mut line_buf) => {
        result?;
        let report: Value = serde_json::from_slice(&line_buf).ok()?;
        line_buf.clear();
        if let Some(live) = report.get("live") {
          let command: super::live::Command = serde_json::from_value(live.clone()).ok()?;
          if baseline_received && command.client == attachment.id && command.session == host.session {
            host.state.lock().ok()?.request_live(command);
          }
        } else if let Some(request) = report.get("select") {
          if baseline_received { attachment.select(request)?; }
        } else {
          let count = usize::try_from(report.get("count")?.as_u64()?).ok()?;
          if count == 0 || count > pending {
            return None;
          }
          pending -= count;
          baseline_received = true;
        }
      }
    }
  }
}

#[cfg(test)]
mod tests;

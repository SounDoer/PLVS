use super::{
  cable::{self, Device},
  nonce, Approval, Peer, Request, Shared,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
  net::TcpListener,
  sync::Arc,
  time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{
  io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
  },
  sync::{mpsc, oneshot},
  task::JoinSet,
  time::{sleep, timeout},
};

const IO: Duration = Duration::from_secs(8);
const LINE: u64 = 4096;

pub(super) async fn run(shared: Arc<Shared>, listener: Option<TcpListener>) {
  let mut jobs = JoinSet::new();
  #[cfg(target_os = "macos")]
  jobs.spawn(cable_loop(shared.clone()));
  if let Some(listener) = listener {
    if listener.set_nonblocking(true).is_ok() {
      if let Ok(server) = tokio::net::TcpListener::from_std(listener) {
        loop {
          tokio::select! {
            accepted = server.accept(), if jobs.len() < 5 => match accepted {
              Ok((raw, peer)) => {
                if !matches!(peer.ip(), std::net::IpAddr::V4(ip) if ip.is_private()) {
                  continue;
                }
                let _ = raw.set_nodelay(true);
                let host = shared.clone();
                jobs.spawn(async move { serve(host, raw, None).await; });
              },
              Err(_) => sleep(Duration::from_millis(250)).await,
            },
            _ = jobs.join_next(), if !jobs.is_empty() => (),
          }
        }
      }
    }
  }
  while jobs.join_next().await.is_some() {}
}

#[cfg(target_os = "macos")]
async fn cable_loop(shared: Arc<Shared>) {
  loop {
    sleep(Duration::from_millis(400)).await;
    let Ok(Some(devices)) = timeout(IO, cable::inventory()).await else {
      continue;
    };
    let device = {
      let Ok(mut state) = shared.state.lock() else {
        return;
      };
      if state.closed {
        return;
      }
      cable::candidate(&devices, &mut state.declined)
    };
    let Some(device) = device else {
      continue;
    };
    if let Ok(Some(mut raw)) = timeout(IO, cable::open(&device)).await {
      if matches!(timeout(IO, raw.write_all(&shared.pin)).await, Ok(Ok(()))) {
        serve(shared.clone(), raw, Some(device)).await;
      }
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

async fn authorize<S: AsyncRead + AsyncWrite + Unpin>(
  host: &Shared,
  stream: &mut BufReader<S>,
  device: Option<&Device>,
  hello: &Value,
) -> Option<()> {
  if hello.get("protocol")?.as_u64() != Some(1) {
    return None;
  }
  let secret: [u8; 32] = STANDARD
    .decode(hello.get("secret")?.as_str()?)
    .ok()?
    .try_into()
    .ok()?;
  let digest: [u8; 32] = Sha256::digest(secret).into();
  let mut prompt = None;
  {
    let mut state = host.state.lock().ok()?;
    if state.closed {
      return None;
    }
    if let Some(known) = state.identity.paired() {
      return bool::from(known.ct_eq(&digest)).then_some(());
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
      let token = hello.get("invite")?.as_str()?;
      let code = state.invitation.as_mut()?;
      if code.claimed
        || Instant::now() >= code.expires
        || !bool::from(token.as_bytes().ct_eq(code.token.as_bytes()))
      {
        return None;
      }
      // Consume the code immediately, but keep dismissal and expiry
      // effective until the peer completes the confirmation exchange.
      code.claimed = true;
    }
  }
  if let (Some(device), Some((id, mut response))) = (device, prompt) {
    let accepted = timeout(Duration::from_secs(45), async {
      loop {
        tokio::select! {
          result = &mut response => return result.unwrap_or(false),
          _ = sleep(Duration::from_millis(350)) => {
            if cable::attached().await.as_ref() != Some(device) { return false; }
          }
        }
      }
    })
    .await;
    {
      let mut state = host.state.lock().ok()?;
      if state.approval.as_ref().is_some_and(|a| a.id == id) {
        state.approval = None;
        // Leave an unanswered prompt quiet after its deadline. A temporary
        // loss of a unique attachment only cancels the current request.
        if accepted.is_err() {
          state.declined = Some(device.clone());
        }
      }
      if !matches!(accepted, Ok(true)) {
        return None;
      }
    }
  }
  write(stream.get_mut(), br#"{"confirm":true}"#).await?;
  if message(stream).await?.get("confirm")?.as_bool() != Some(true) {
    return None;
  }
  if device.is_some() && timeout(IO, cable::attached()).await.ok()?.as_ref() != device {
    return None;
  }
  let mut state = host.state.lock().ok()?;
  if state.closed || state.identity.paired().is_some() {
    return None;
  }
  if device.is_none() {
    let code = state.invitation.as_ref()?;
    let token = hello.get("invite")?.as_str()?;
    if !code.claimed
      || Instant::now() >= code.expires
      || !bool::from(token.as_bytes().ct_eq(code.token.as_bytes()))
    {
      return None;
    }
  }
  state.identity.store(Some(digest)).ok()?;
  state.invitation = None;
  state.approval = None;
  Some(())
}

struct Attachment {
  host: Arc<Shared>,
  id: u64,
}
impl Drop for Attachment {
  fn drop(&mut self) {
    if let Ok(mut state) = self.host.state.lock() {
      if state.peers.last().is_some_and(|p| p.id == self.id) {
        state.controls = super::Controls::new();
      }
      state.peers.retain(|p| p.id != self.id);
      if state.request.as_ref().is_some_and(|r| r.client == self.id) {
        state.request = None;
      }
    }
  }
}

impl Attachment {
  fn open(host: Arc<Shared>, usb: bool) -> Option<(Self, mpsc::Receiver<Arc<str>>)> {
    let (send, receive) = mpsc::channel(2);
    let id = {
      let mut state = host.state.lock().ok()?;
      if state.closed || state.peers.iter().any(|p| p.usb || !usb) {
        return None;
      }
      state.next = state.next.checked_add(1)?;
      let id = state.next;
      state.request = None;
      state.controls = super::Controls::new();
      state.peers.push(Peer { id, usb, send });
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
    if !state.closed
      && state.peers.last()?.id == self.id
      && state.revision == request.get("revision")?.as_str()?
      && state.request.is_none()
      && !state.live_pending()
    {
      state.request = Some(Request {
        client: self.id,
        token: nonce(),
        preset,
      });
    }
    Some(())
  }
}

async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
  host: Arc<Shared>,
  raw: S,
  device: Option<Device>,
) -> Option<()> {
  let tls = timeout(IO, host.tls.accept(raw)).await.ok()?.ok()?;
  let mut stream = BufReader::new(tls);
  let hello = message(&mut stream).await?;
  if authorize(&host, &mut stream, device.as_ref(), &hello)
    .await
    .is_none()
  {
    write(stream.get_mut(), br#"{"error":"Pairing Declined"}"#).await?;
    return None;
  }
  let Some((attachment, mut receiver)) = Attachment::open(host.clone(), device.is_some()) else {
    write(stream.get_mut(), br#"{"error":"Display Busy"}"#).await?;
    return None;
  };
  let welcome = json!({"session":host.session,"revision":attachment.id,"name":"PLVS","address":host.address,"port":host.port,"personal":true});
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
        write(stream.get_mut(), data?.as_bytes()).await?;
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
          attachment.select(request)?;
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

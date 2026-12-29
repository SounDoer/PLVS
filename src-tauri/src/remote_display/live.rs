//! One outstanding action for the newest paired attachment. A ticket is
//! consumed even on refusal. Never queue commands across a handover.
use super::{nonce, Result, State};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Action {
  StartLive,
  StopLive,
  ReturnToLive,
  Clear,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Command {
  pub session: String,
  pub client: u64,
  revision: String,
  ticket: String,
  scope: String,
  action: Action,
}

#[derive(Clone, Serialize)]
struct Pending {
  action: Action,
  scope: String,
  token: String,
  #[serde(skip)]
  received: Instant,
  claimed: bool,
}

#[derive(Clone, Serialize)]
pub(super) struct Controls {
  ticket: String,
  pending: Option<Pending>,
  result: Option<Outcome>,
}

#[derive(Clone, Serialize)]
struct Outcome {
  ticket: String,
  accepted: bool,
}

impl Controls {
  pub fn new() -> Self {
    Self {
      ticket: nonce(),
      pending: None,
      result: None,
    }
  }

  fn finish(&mut self, accepted: bool) {
    self.pending = None;
    self.result = Some(Outcome {
      ticket: std::mem::replace(&mut self.ticket, nonce()),
      accepted,
    });
  }
}

impl State {
  pub fn request_live(&mut self, command: Command) {
    if uuid::Uuid::parse_str(&command.scope).is_err()
      || self.closed
      || self.identity.paired().is_none()
      || !self.active_peer_ready()
      || self.peers.last().map(|p| p.id) != Some(command.client)
      || self.revision != command.revision
      || self.request.is_some()
      || self.controls.pending.is_some()
      || self.controls.ticket != command.ticket
    {
      return;
    }
    self.controls.pending = Some(Pending {
      token: nonce(),
      received: Instant::now(),
      claimed: false,
      scope: command.scope,
      action: command.action,
    });
  }

  pub fn resolve_live(&mut self, action: &str, token: Option<&str>) -> Result<()> {
    // Switching attachments replaces Controls under this same lock.
    if self.closed || self.identity.paired().is_none() || !self.active_peer_ready() {
      return Err("Remote Display disconnected".into());
    }
    let request = self
      .controls
      .pending
      .as_mut()
      .filter(|req| Some(req.token.as_str()) == token)
      .ok_or("Remote Display request expired")?;
    match action {
      "claimLive" if !request.claimed => {
        if request.received.elapsed() > Duration::from_secs(2) {
          self.controls.finish(false);
          return Err("Remote Display request expired".into());
        }
        request.claimed = true;
      }
      "liveAccepted" | "liveRefused" if request.claimed => {
        self.controls.finish(action == "liveAccepted")
      }
      _ => return Err("Remote Display request unavailable".into()),
    }
    Ok(())
  }

  pub fn live_pending(&self) -> bool {
    self.controls.pending.is_some()
  }
}

//! One outstanding action per paired device. A ticket is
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
    let wireless = self.wireless_ready();
    let Ok(_guard) = self.sync() else {
      return;
    };
    if self.closed {
      return;
    }
    let busy = self.live_claim.is_some();
    let Some(display) = self
      .displays
      .iter_mut()
      .find(|d| d.peers.last().map(|p| p.id) == Some(command.client))
    else {
      return;
    };
    if uuid::Uuid::parse_str(&command.scope).is_err()
      || !display.ready(wireless)
      || display.revision != command.revision
      || display.request.is_some()
      || display.controls.pending.is_some()
      || display.controls.ticket != command.ticket
    {
      return;
    }
    // A different reader might not poll until the in-flight action has
    // finished. Consume only a validated command from the current attachment.
    if busy {
      display.controls.finish(false);
      return;
    }
    display.controls.pending = Some(Pending {
      token: nonce(),
      received: Instant::now(),
      claimed: false,
      scope: command.scope,
      action: command.action,
    });
  }

  pub fn claim_live(&mut self, token: Option<&str>) -> Result<()> {
    let wireless = self.wireless_ready();
    let display = self
      .displays
      .iter_mut()
      .find(|d| {
        d.controls
          .pending
          .as_ref()
          .is_some_and(|p| Some(p.token.as_str()) == token)
      })
      .ok_or("Remote Display request expired")?;
    if self.closed || !display.ready(wireless) {
      return Err("Remote Display disconnected".into());
    }
    let request = display.controls.pending.as_mut().unwrap();
    if request.claimed {
      return Err("Remote Display request unavailable".into());
    }
    if self.live_claim.is_some() || request.received.elapsed() > Duration::from_secs(2) {
      display.controls.finish(false);
    } else {
      // React's asynchronous action outlives a transfer or a lost connection.
      self.live_claim = Some(request.token.clone());
      request.claimed = true;
    }
    Ok(())
  }

  pub fn finish_live(&mut self, token: Option<&str>, accepted: bool) -> Result<()> {
    if token.is_none() || self.live_claim.as_deref() != token {
      return Err("Remote Display request expired".into());
    }
    self.live_claim = None;
    if let Some(display) = self.displays.iter_mut().find(|d| {
      d.controls
        .pending
        .as_ref()
        .is_some_and(|p| Some(p.token.as_str()) == token)
    }) {
      display.controls.finish(accepted);
    }
    Ok(())
  }
}

impl Controls {
  pub fn live_pending(&self) -> bool {
    self.pending.is_some()
  }
}

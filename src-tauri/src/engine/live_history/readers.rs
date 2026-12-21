//! Scope follower wakeups and bounded page requests to one display. An
//! in-progress file read may finish after detach, but cannot return a page.
use super::{selection::SnapshotState, FollowerKey, Session, Subscribers};
use std::sync::{
  atomic::{AtomicUsize, Ordering},
  Arc, Weak,
};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReaderPosition {
  pub snapshot: SnapshotState,
  sequence: u64,
  processed_sequence: u64,
  bounds: Option<(u64, u64, u64)>,
}

pub(crate) struct ReaderHistory {
  key: FollowerKey,
  subscribers: Subscribers,
  reads: Arc<AtomicUsize>,
}

impl Session {
  pub(crate) fn reader(&self, owner: &str, id: u64) -> ReaderHistory {
    ReaderHistory {
      key: (owner.into(), Some(id)),
      subscribers: self.subscribers.clone(),
      reads: Arc::default(),
    }
  }

  pub(crate) fn reader_position(&self) -> Result<ReaderPosition, String> {
    let slot = self.views.lock().map_err(|_| "history unavailable")?;
    let views = slot.lock().map_err(|_| "history unavailable")?;
    // Never pair a newly cleared measurement with a pre-Clear cursor or
    // prefix, even on attach in silence while the writer is still behind.
    let generation = views
      .availability
      .requested_generation
      .load(Ordering::Acquire);
    if generation > views.generation {
      return Ok(ReaderPosition {
        snapshot: super::Views {
          generation,
          ..Default::default()
        }
        .snapshot(),
        sequence: 0,
        processed_sequence: 0,
        bounds: None,
      });
    }
    let cut = views.live.as_ref();
    Ok(ReaderPosition {
      snapshot: views.snapshot(),
      sequence: cut.map_or(0, |c| c.sequence),
      processed_sequence: cut.map_or(0, |c| c.timeline.processed_sequence),
      bounds: cut.and_then(|c| c.timeline.visible_bounds()),
    })
  }
}

impl Drop for ReaderHistory {
  fn drop(&mut self) {
    if let Ok(mut clients) = self.subscribers.lock() {
      clients.remove(&self.key);
    }
  }
}

pub(super) struct Permit(Weak<AtomicUsize>);

impl ReaderHistory {
  fn acquire(&self) -> Result<Permit, String> {
    // Allow parallel range, waveform, spectrum and gap reads per display.
    if self.reads.fetch_add(1, Ordering::Relaxed) >= 4 {
      self.reads.fetch_sub(1, Ordering::Relaxed);
      return Err("Display history reads busy".into());
    }
    Ok(Permit(Arc::downgrade(&self.reads)))
  }
}

impl Drop for Permit {
  fn drop(&mut self) {
    if let Some(reads) = self.0.upgrade() {
      reads.fetch_sub(1, Ordering::Relaxed);
    }
  }
}

pub(super) fn permit(
  window: &tauri::WebviewWindow,
  id: Option<u64>,
) -> Result<Option<Permit>, String> {
  use tauri::Manager;
  id.map(|id| {
    window
      .state::<crate::state::AppState>()
      .live
      .readers
      .history(window.label(), id, ReaderHistory::acquire)
  })
  .transpose()
}

pub(super) async fn read<T: Send + 'static>(
  permit: Option<Permit>,
  work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let check = || {
      if permit.as_ref().is_some_and(|p| p.0.strong_count() == 0) {
        Err("Display detached".to_string())
      } else {
        Ok(())
      }
    };
    check()?;
    let result = work()?;
    check()?;
    Ok(result)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::engine::live_history::{acknowledge_wakeup, notify_readers, Follower};

  #[test]
  fn two_followers_in_one_window_have_independent_credit_and_cancellation() {
    let session = Session::new(std::env::temp_dir());
    let a = session.reader("main", 1);
    let b = session.reader("main", 2);
    let follow = |reader: &ReaderHistory| {
      let (tx, rx) = std::sync::mpsc::channel();
      let updates = tauri::ipc::Channel::new(move |_| {
        tx.send(()).unwrap();
        Ok(())
      });
      let id = updates.id();
      session.subscribers.lock().unwrap().insert(
        reader.key.clone(),
        Follower {
          updates,
          outstanding: false,
        },
      );
      (id, rx)
    };
    let (id, first) = follow(&a);
    let (other, second) = follow(&b);
    notify_readers(&session.subscribers, 1);
    acknowledge_wakeup(&session.subscribers, &a.key, id);
    notify_readers(&session.subscribers, 2);
    assert_eq!(first.try_iter().count(), 2);
    assert_eq!(second.try_iter().count(), 1);
    let reads: Vec<_> = (0..4).map(|_| a.acquire().unwrap()).collect();
    assert!(a.acquire().is_err());
    let live = b.acquire().unwrap();
    drop(reads);
    let pending = a.acquire().unwrap();
    let result = tauri::async_runtime::block_on(read(Some(pending), move || {
      drop(a);
      Ok(())
    }));
    assert_eq!(result.unwrap_err(), "Display detached");
    acknowledge_wakeup(&session.subscribers, &b.key, other);
    notify_readers(&session.subscribers, 3);
    assert_eq!(second.try_iter().count(), 1);
    assert_eq!(session.subscribers.lock().unwrap().len(), 1);
    tauri::async_runtime::block_on(read(Some(live), || Ok(()))).unwrap();
    session.detach("main");
    assert!(session.subscribers.lock().unwrap().is_empty());
  }
}

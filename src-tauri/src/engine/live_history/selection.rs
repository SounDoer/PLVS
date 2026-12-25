//! One cursor and one immutable publication per Workbench. Readers hold a
//! short-lived reference for each read. Dropping a reader never returns to Live.
use super::{Cut, Session, Views, NEXT_SESSION};
use serde::{Deserialize, Serialize};
use std::sync::{atomic::Ordering, Arc};

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Stamp {
  generation: u64,
  revision: u64,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Position {
  pub token: u64,
  pub target_ms: f64,
  // Keep the display limit for this cut across seeks, retention changes and late readers.
  history_window_sec: f64,
  start_ms: f64,
  end_ms: f64,
  first_sequence: u64,
  has_gaps: bool,
  sequence: u64,
  sample_rate: u32,
}

pub(super) struct Selection {
  position: Position,
  cut: Arc<Cut>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub(crate) struct SnapshotState {
  pub stamp: Stamp,
  pub position: Option<Position>,
}

impl SnapshotState {
  pub(super) fn broadcast(self, app: &tauri::AppHandle) {
    use tauri::Emitter;
    let _ = app.emit("live-snapshot-changed", self);
  }
}

impl Views {
  pub(super) fn snapshot(&self) -> SnapshotState {
    SnapshotState {
      stamp: Stamp {
        generation: self.generation,
        revision: self.revision,
      },
      position: self.selection.as_ref().map(|s| s.position),
    }
  }

  pub(super) fn selected(&self, token: u64) -> Result<Arc<Cut>, String> {
    self
      .selection
      .as_ref()
      .filter(|s| s.position.token == token)
      .map(|s| s.cut.clone())
      .ok_or_else(|| "retired Snapshot".into())
  }

  pub(super) fn select(
    &mut self,
    expected: Stamp,
    target: Option<f64>,
    window_ms: u64,
  ) -> Result<SnapshotState, String> {
    if self.snapshot().stamp != expected {
      return Err("Snapshot changed".into());
    }
    if let Some(target) = target {
      if !target.is_finite() {
        return Err("invalid Snapshot time".into());
      }
      if let Some(selected) = &mut self.selection {
        let p = &mut selected.position;
        p.target_ms = target.clamp(p.start_ms, p.end_ms);
      } else {
        let cut = self.live.as_ref().ok_or("no history")?;
        let (start_ms, end_ms) = cut.timeline.selection_bounds().ok_or("no history")?;
        let first_sequence = cut.timeline.visible_bounds().ok_or("no history")?.0;
        self.selection = Some(Selection {
          position: Position {
            token: NEXT_SESSION.fetch_add(1, Ordering::Relaxed),
            history_window_sec: window_ms as f64 / 1000.,
            start_ms,
            end_ms,
            first_sequence,
            has_gaps: first_sequence < cut.timeline.contiguous_from,
            sequence: cut.sequence,
            sample_rate: cut.sample_rate,
            target_ms: target.clamp(start_ms, end_ms),
          },
          cut: cut.clone(),
        });
      }
    } else {
      self.selection = None;
    }
    self.revision += 1;
    Ok(self.snapshot())
  }
}

impl Session {
  fn update_snapshot(
    &self,
    expected: Option<Stamp>,
    target: Option<f64>,
    offset: Option<f64>,
  ) -> Result<SnapshotState, String> {
    // Resolve relative gestures against the exact publication selected below.
    // A renderer can be behind or have a coarser clock than the waveform.
    // Hold the slot until the decision commits. A replacement cannot silently
    // accept an action against the retired archive, even across a WebView reload.
    let slot = self.views.lock().map_err(|_| "history unavailable")?;
    let mut views = slot.lock().map_err(|_| "history unavailable")?;
    match expected {
      None => Ok(views.snapshot()),
      Some(stamp) => {
        let target = if let Some(distance) = offset {
          if !distance.is_finite() || distance < 0. {
            return Err("invalid Snapshot offset".into());
          }
          let edge = if let Some(selection) = &views.selection {
            selection.position.end_ms
          } else {
            views
              .live
              .as_ref()
              .and_then(|cut| cut.timeline.selection_bounds())
              .ok_or("no history")?
              .1
          };
          Some(edge - distance)
        } else {
          target
        };
        let window_ms = self
          .retention
          .lock()
          .map_err(|_| "history unavailable")?
          .window_ms;
        views.select(stamp, target, window_ms)
      }
    }
  }
}

#[tauri::command]
pub(crate) fn live_snapshot(
  app: tauri::AppHandle,
  session: tauri::State<'_, Session>,
  expected: Option<Stamp>,
  target_ms: Option<f64>,
  offset_ms: Option<f64>,
) -> Result<SnapshotState, String> {
  let state = session.update_snapshot(expected, target_ms, offset_ms)?;
  if expected.is_some() {
    state.broadcast(&app);
  }
  Ok(state)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::engine::history_timeline::Timeline;

  fn publication() -> Arc<Cut> {
    let mut timeline = Timeline::default();
    for seq in 1..=5 {
      timeline.commit(seq * 40, seq, &[0], None, &[]);
    }
    Arc::new(Cut {
      timeline,
      sequence: 5,
      sample_rate: 48000,
      grid: Arc::default(),
      file: Arc::new(tempfile::tempfile().unwrap()),
      _archive_pin: Arc::default(),
      keys: Default::default(),
    })
  }

  #[test]
  fn reader_attaching_between_clear_and_publication_cannot_restore_the_old_cut() {
    let session = Session::new(std::env::temp_dir());
    let archive = session.views.lock().unwrap().clone();
    archive.lock().unwrap().live = Some(publication());
    let stamp = session.reader_position().unwrap().snapshot.stamp;
    session
      .update_snapshot(Some(stamp), Some(80.), None)
      .unwrap();
    let views = archive.lock().unwrap();
    views
      .availability
      .requested_generation
      .store(7, Ordering::Release);
    drop(views);
    let position = session.reader_position().unwrap();
    assert_eq!(position.snapshot.stamp.generation, 7);
    assert!(position.snapshot.position.is_none());
    assert_eq!(
      serde_json::to_value(position).unwrap()["processedSequence"],
      0
    );
  }

  #[test]
  fn relative_selection_uses_the_frozen_edge_instead_of_the_local_clock() {
    let session = Session::new(std::env::temp_dir());
    let archive = session.views.lock().unwrap().clone();
    archive.lock().unwrap().live = Some(publication());
    let initial = session.update_snapshot(None, None, None).unwrap();
    let selected = session
      .update_snapshot(Some(initial.stamp), Some(42.), Some(30.))
      .unwrap();
    assert_eq!(selected.position.unwrap().target_ms, 170.);
    archive.lock().unwrap().live = None;
    let moved = session
      .update_snapshot(Some(selected.stamp), None, Some(40.))
      .unwrap();
    assert_eq!(moved.position.unwrap().target_ms, 160.);
  }

  #[test]
  fn late_reader_after_detach_and_rollover_observes_the_same_snapshot() {
    let session = Session::new(std::env::temp_dir());
    let archive = session.views.lock().unwrap().clone();
    archive.lock().unwrap().live = Some(publication());
    let initial = session.update_snapshot(None, None, None).unwrap();
    session.retention.lock().unwrap().window_ms = 600_000;
    let enter = session
      .update_snapshot(Some(initial.stamp), Some(119.5), None)
      .unwrap();
    let token = enter.position.unwrap().token;
    assert_eq!(
      serde_json::to_value(enter).unwrap()["position"]["historyWindowSec"],
      600.
    );
    session.retention.lock().unwrap().window_ms = 1_800_000;
    session.detach("desktop");
    {
      let mut views = archive.lock().unwrap();
      let live = Arc::make_mut(views.live.as_mut().unwrap());
      live.timeline.commit(10000, 6, &[1], None, &[]);
      live.sequence = 6;
      views.shorten(40);
      assert_eq!(views.selected(token).unwrap().sequence, 5);
    }
    assert_eq!(session.update_snapshot(None, None, None).unwrap(), enter);
    let seek = session
      .update_snapshot(Some(enter.stamp), Some(9999.), None)
      .unwrap();
    assert_eq!(seek.position.unwrap().target_ms, 200.);
    assert_eq!(seek.position.unwrap().token, token);
    assert_eq!(seek.position.unwrap().history_window_sec, 600.);
    assert!(session
      .update_snapshot(Some(enter.stamp), None, None)
      .is_err());
    let back = session
      .update_snapshot(Some(seek.stamp), Some(60.), None)
      .unwrap();
    assert_eq!(back.position.unwrap().target_ms, 60.);
    let delayed = archive.lock().unwrap().selected(token).unwrap();
    let released = Arc::downgrade(&delayed);
    session
      .update_snapshot(Some(back.stamp), None, None)
      .unwrap();
    assert!(archive.lock().unwrap().selected(token).is_err());
    assert_eq!(delayed.sequence, 5);
    drop(delayed);
    assert!(released.upgrade().is_none());
  }

  #[test]
  fn only_gaps_inside_the_selected_interval_prevent_local_reuse() {
    let mut views = super::super::new_views();
    let mut cut = publication();
    let live = Arc::make_mut(&mut cut);
    live.timeline.processed_sequence = 6;
    live.timeline.commit(280, 7, &[1], None, &[]);
    live.sequence = 7;
    views.live = Some(cut);
    let enter = views
      .select(views.snapshot().stamp, Some(280.), 600_000)
      .unwrap();
    assert!(enter.position.unwrap().has_gaps);
    let exit = views.select(enter.stamp, None, 600_000).unwrap();
    views.shorten(40);
    let next = views.select(exit.stamp, Some(280.), 40).unwrap();
    assert!(!next.position.unwrap().has_gaps);
  }

  #[test]
  fn off_clear_and_reentry_reject_old_commands_and_pages() {
    let mut views = super::super::new_views();
    views.live = Some(publication());
    let first = views
      .select(views.snapshot().stamp, Some(75.), 60_000)
      .unwrap();
    let old = first.position.unwrap().token;
    let live = views.select(first.stamp, None, 60_000).unwrap();
    let second = views.select(live.stamp, Some(75.), 60_000).unwrap();
    assert_ne!(second.position.unwrap().token, old);
    assert!(views.selected(old).is_err());
    views.shorten(0);
    assert!(views.snapshot().position.is_none());
    assert!(views.select(second.stamp, Some(80.), 60_000).is_err());
    assert!(views.selected(second.position.unwrap().token).is_err());
    let mut replacement = super::super::new_views();
    replacement.live = Some(publication());
    assert!(replacement.select(live.stamp, Some(75.), 60_000).is_err());
  }
}

use super::*;
use crate::engine::history_handoff::{start, Cursor, Sink};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::time::Duration;

pub(super) struct Recorder {
  pub(super) file: Blocks,
  pub(super) session: Session,
  generation: u64,
  pub(super) gaps: Vec<(u64, u64)>,
  pause: Option<(SyncSender<()>, Receiver<()>)>,
}

impl Tick {
  // Logical row payload. Container overhead is additionally bounded by the slot count
  // and the fixed request topology in this harness.
  pub(super) fn payload_bytes(&self) -> usize {
    self.grid.len() * 8
      + self.retained.iter().map(String::len).sum::<usize>()
      + self
        .rows
        .iter()
        .map(|(key, row)| key.len() + 4 * (row.smooth_db.len() + row.smooth_db_b.len()))
        .sum::<usize>()
  }
}

pub(super) fn record(
  slots: usize,
  bytes: usize,
) -> (
  crate::engine::history_handoff::Producer<Tick>,
  std::thread::JoinHandle<Recorder>,
) {
  start(slots, bytes, Recorder::new())
}

impl Recorder {
  fn new() -> Self {
    Self {
      file: Blocks::new(),
      session: Session::default(),
      generation: 0,
      gaps: vec![],
      pause: None,
    }
  }
}

impl Sink<Tick> for Recorder {
  fn reset(&mut self, generation: u64) {
    self.session = Session::default();
    self.generation = generation;
    self.gaps.clear();
  }
  fn append(&mut self, at: Cursor, tick: &Tick) -> bool {
    assert_eq!(at.generation, self.generation);
    if let Some((started, release)) = self.pause.take() {
      started.send(()).unwrap();
      release.recv_timeout(Duration::from_secs(10)).unwrap();
    }
    self.session.ingest(&mut self.file, tick).is_ok()
  }
  fn gap(&mut self, first: u64, last: u64) {
    self.gaps.push((first, last));
  }
}

#[test]
fn stalled_writer_accounts_for_middle_and_trailing_loss_and_reset() {
  for reset in [false, true] {
    let (started, blocked) = mpsc::sync_channel(0);
    let (release, wait) = mpsc::sync_channel(0);
    let mut recorder = Recorder::new();
    recorder.pause = Some((started, wait));
    let (mut tx, worker) = start(2, 96, recorder);
    assert!(tx.offer(32, || small(0)));
    blocked.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(tx.offer(32, || small(40)));
    assert!(!tx.offer(33, || panic!("byte limit must precede allocation")));
    assert!(tx.offer(32, || small(120)));
    assert!(!tx.offer(0, || panic!("full queue must reject before allocation")));
    if reset {
      assert_eq!(tx.clear(), 1);
      assert!(!tx.offer(1, || small(0)));
    }
    drop(tx);
    release.send(()).unwrap();
    let result = worker.join().unwrap();
    if reset {
      assert_eq!(result.generation, 1);
      assert!(result.session.keys.is_empty());
      assert_eq!(result.gaps, [(1, 1)]);
    } else {
      assert_eq!(result.session.keys["a"].times, [0, 40, 120]);
      assert_eq!(result.gaps, [(3, 3), (5, 5)]);
    }
  }
}

#[test]
fn asynchronous_file_matches_synchronous_reference_through_rollover() {
  let mut direct = Recorder::new();
  let count = CAP * 3;
  let (mut tx, worker) = start(count, count * 32, Recorder::new());
  for i in 0..count {
    let time = i as u64 * 40;
    let tick = small(time);
    direct.session.ingest(&mut direct.file, &tick).unwrap();
    assert!(tx.offer(32, || tick));
  }
  drop(tx);
  let result = worker.join().unwrap();
  assert!(result.gaps.is_empty());
  let targets = [0, 80000, 95000, 123000];
  assert_eq!(
    result.session.snapshot(&result.file, &targets),
    direct.session.snapshot(&direct.file, &targets)
  );
}

//! Single meter worker to single history writer. Only the writer can wait.
//! The capture callback never touches this queue.
use crossbeam_queue::ArrayQueue;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle, Thread};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Cursor {
  pub generation: u64,
  pub sequence: u64,
}

struct Pending<T> {
  cursor: Cursor,
  bytes: usize,
  row: T,
}

struct Flush {
  cursor: Cursor,
  published: std::sync::mpsc::Sender<()>,
}

struct Shared<T> {
  queue: ArrayQueue<Pending<T>>,
  reserved: AtomicUsize,
  generation: AtomicU64,
  final_sequence: AtomicU64,
  closed: AtomicBool,
  paused: AtomicBool,
  flush: std::sync::Mutex<Option<Flush>>,
}

pub(super) struct Producer<T> {
  shared: Arc<Shared<T>>,
  writer: Thread,
  limit: usize,
  cursor: Cursor,
}

impl<T> Producer<T> {
  pub fn sequence(&self) -> u64 {
    self.cursor.sequence
  }
  // The payload budget includes the write in progress. The fixed queue allocation
  // separately bounds the number of headers, including zero-length measurements.
  pub fn offer(&mut self, bytes: usize, create: impl FnOnce() -> T) -> bool {
    self.cursor.sequence += 1;
    let shared = &self.shared;
    if shared.paused.load(Ordering::Acquire)
      || shared.queue.is_full()
      || bytes > self.limit - shared.reserved.load(Ordering::Relaxed)
    {
      return false;
    }
    // Sole producer. The only concurrent change can release more space.
    shared.reserved.fetch_add(bytes, Ordering::Relaxed);
    let pending = Pending {
      cursor: self.cursor,
      bytes,
      row: create(),
    };
    if shared.queue.push(pending).is_err() {
      shared.reserved.fetch_sub(bytes, Ordering::Relaxed);
      return false;
    }
    self.writer.unpark();
    true
  }

  // Stop transfers the producer to the continuation. Drain outstanding
  // work asynchronously, including a trailing loss with no later row.
  pub fn flush(&self) -> std::sync::mpsc::Receiver<()> {
    let (published, completion) = std::sync::mpsc::channel();
    *self.shared.flush.lock().unwrap_or_else(|e| e.into_inner()) = Some(Flush {
      cursor: self.cursor,
      published,
    });
    self.writer.unpark();
    completion
  }

  // Control must never compete for a slot with data. Consecutive empty resets
  // may coalesce. Readers reject any completion from an earlier generation.
  #[cfg(test)]
  pub fn clear(&mut self) -> u64 {
    self.clear_to(self.cursor.generation + 1)
  }

  pub fn clear_to(&mut self, generation: u64) -> u64 {
    self.cursor = Cursor {
      generation,
      sequence: 0,
    };
    self
      .shared
      .generation
      .store(self.cursor.generation, Ordering::Release);
    self.writer.unpark();
    self.cursor.generation
  }
}

impl<T> Drop for Producer<T> {
  fn drop(&mut self) {
    self
      .shared
      .final_sequence
      .store(self.cursor.sequence, Ordering::Relaxed);
    self.shared.closed.store(true, Ordering::Release);
    self.writer.unpark();
  }
}

pub(super) trait Sink<T> {
  fn reset(&mut self, generation: u64);
  fn append(&mut self, at: Cursor, row: &T) -> bool;
  fn gap(&mut self, first: u64, last: u64);
  fn flushed(&mut self) {}
  fn waiting_for_readers(&self) -> bool {
    false
  }
  fn maintenance_pending(&mut self) -> bool {
    false
  }
}

pub(super) fn start<T: Send + 'static, S: Sink<T> + Send + 'static>(
  slots: usize,
  limit: usize,
  mut sink: S,
) -> (Producer<T>, JoinHandle<S>) {
  let shared = Arc::new(Shared {
    queue: ArrayQueue::<Pending<T>>::new(slots),
    reserved: AtomicUsize::new(0),
    generation: AtomicU64::new(0),
    final_sequence: AtomicU64::new(0),
    closed: AtomicBool::new(false),
    paused: AtomicBool::new(false),
    flush: Default::default(),
  });
  let input = shared.clone();
  let worker = thread::spawn(move || {
    let mut cursor = Cursor::default();
    loop {
      // Check close before taking the next item so a final enqueue cannot
      // slip between an empty pop and shutdown.
      let closed = input.closed.load(Ordering::Acquire);
      let item = input.queue.pop();
      let generation = input.generation.load(Ordering::Acquire);
      if generation != cursor.generation {
        sink.reset(generation);
        cursor = Cursor {
          generation,
          sequence: 0,
        };
      }
      if let Some(item) = item {
        if generation == item.cursor.generation {
          if item.cursor.sequence > cursor.sequence + 1 {
            sink.gap(cursor.sequence + 1, item.cursor.sequence - 1);
          }
          cursor = item.cursor;
          // An admitted observation stays charged to the same bounded queue
          // until committed. Only the writer waits. Clear and shutdown wake it.
          while !sink.append(cursor, &item.row) {
            // Keep accepting into the bounded queue during short replay reads.
            // Disk pressure still uses the normal backoff and producer pause.
            let waiting = sink.waiting_for_readers();
            input.paused.store(!waiting, Ordering::Release);
            if input.generation.load(Ordering::Acquire) != generation {
              break;
            }
            if input.closed.load(Ordering::Acquire) {
              sink.gap(cursor.sequence, cursor.sequence);
              break;
            }
            thread::park_timeout(if waiting {
              std::time::Duration::from_millis(10)
            } else {
              std::time::Duration::from_secs(1)
            });
            if input.generation.load(Ordering::Acquire) != generation {
              break;
            }
          }
          input.paused.store(false, Ordering::Release);
        }
        input.reserved.fetch_sub(item.bytes, Ordering::Relaxed);
      } else if closed {
        let last = input.final_sequence.load(Ordering::Relaxed);
        if last > cursor.sequence {
          sink.gap(cursor.sequence + 1, last);
        }
        sink.flushed();
        // Stop can drop a non-continuable producer before the writer drains.
        // Its final publication still satisfies readers waiting on that Stop.
        if let Some(flush) = input.flush.lock().unwrap_or_else(|e| e.into_inner()).take() {
          if flush.cursor.generation == generation && flush.cursor.sequence <= last {
            let _ = flush.published.send(());
          }
        }
        return sink;
      } else {
        // Only Stop touches this slot on the producer side. Recheck
        // the queue after acquiring the Stop cursor, in case a final
        // offer raced the empty pop. A Clear invalidates older cursors.
        let mut request = input.flush.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(flush) = request.take() {
          let stop = flush.cursor;
          if !input.queue.is_empty() || stop.generation > generation {
            *request = Some(flush);
            continue;
          }
          drop(request);
          if stop.generation == generation {
            if stop.sequence > cursor.sequence {
              sink.gap(cursor.sequence + 1, stop.sequence);
              cursor.sequence = stop.sequence;
            }
            sink.flushed();
            let _ = flush.published.send(());
          }
          continue;
        }
        drop(request);
        if sink.maintenance_pending() {
          thread::park_timeout(std::time::Duration::from_millis(100));
        } else {
          thread::park();
        }
      }
    }
  });
  (
    Producer {
      shared,
      writer: worker.thread().clone(),
      limit,
      cursor: Cursor::default(),
    },
    worker,
  )
}

#[cfg(test)]
#[test]
fn stop_reports_trailing_loss_once_then_resumes_the_same_sequence() {
  use std::sync::mpsc;
  struct TestSink(mpsc::Sender<()>, Vec<u64>, Vec<(u64, u64)>);
  impl Sink<()> for TestSink {
    fn reset(&mut self, _: u64) {
      self.1.clear();
      self.2.clear();
    }
    fn gap(&mut self, first: u64, last: u64) {
      self.2.push((first, last));
    }
    fn append(&mut self, at: Cursor, _: &()) -> bool {
      self.1.push(at.sequence);
      true
    }
    fn flushed(&mut self) {
      self.0.send(()).unwrap();
    }
  }
  let (tx, rx) = mpsc::channel();
  let (mut input, worker) = start(4, 4, TestSink(tx, vec![], vec![]));
  assert!(input.offer(1, || ()));
  assert!(!input.offer(5, || ()));
  let completed = input.flush();
  completed
    .recv_timeout(std::time::Duration::from_secs(3))
    .unwrap();
  rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap();
  assert!(input.offer(1, || ()));
  drop(input);
  let result = worker.join().unwrap();
  assert_eq!(result.1, [1, 3]);
  assert_eq!(result.2, [(2, 2)]);
}

#[cfg(test)]
#[test]
fn rejected_write_retries_the_same_observation_before_accepting_more() {
  use std::sync::mpsc;
  struct Retry(mpsc::Sender<u64>, bool);
  impl Sink<u64> for Retry {
    fn reset(&mut self, _: u64) {}
    fn gap(&mut self, _: u64, _: u64) {}
    fn append(&mut self, _: Cursor, row: &u64) -> bool {
      self.0.send(*row).unwrap();
      std::mem::replace(&mut self.1, true)
    }
  }
  let (tx, rx) = mpsc::channel();
  let (mut input, worker) = start(4, 4, Retry(tx, false));
  assert!(input.offer(1, || 17));
  for _ in 0..2 {
    assert_eq!(
      rx.recv_timeout(std::time::Duration::from_secs(4)).unwrap(),
      17
    );
  }
  drop(input);
  worker.join().unwrap();
}

#[test]
fn reader_retirement_keeps_queue_credit_and_accounts_for_shutdown_loss() {
  use std::sync::mpsc;
  struct Waiting(mpsc::Sender<()>, Vec<u64>);
  impl Sink<()> for Waiting {
    fn reset(&mut self, _: u64) {}
    fn append(&mut self, _: Cursor, _: &()) -> bool {
      self.0.send(()).unwrap();
      false
    }
    fn waiting_for_readers(&self) -> bool {
      true
    }
    fn gap(&mut self, first: u64, last: u64) {
      self.1.extend(first..=last);
    }
  }
  let (tx, rx) = mpsc::channel();
  let (mut producer, worker) = start(4, 4, Waiting(tx, Vec::new()));
  assert!(producer.offer(1, || ()));
  // A retry must happen without a new offer or a Stop waking the worker.
  for _ in 0..3 {
    rx.recv_timeout(std::time::Duration::from_millis(800))
      .unwrap();
  }
  assert!(producer.offer(1, || ()));
  let published = producer.flush();
  drop(producer);
  published
    .recv_timeout(std::time::Duration::from_secs(3))
    .unwrap();
  assert_eq!(worker.join().unwrap().1, [1, 2]);
}

#[test]
fn stop_completion_follows_the_final_append_and_gap() {
  check_stop_completion(false);
  check_stop_completion(true);
}

#[cfg(test)]
fn check_stop_completion(drop_before_publication: bool) {
  use std::sync::mpsc;
  struct Slow(mpsc::Receiver<()>, mpsc::Sender<u64>);
  impl Sink<()> for Slow {
    fn reset(&mut self, _: u64) {}
    fn append(&mut self, at: Cursor, _: &()) -> bool {
      self.0.recv().unwrap();
      self.1.send(at.sequence).unwrap();
      true
    }
    fn gap(&mut self, _: u64, last: u64) {
      self.1.send(last).unwrap();
    }
  }
  let (release, gate) = mpsc::channel();
  let (tx, rx) = mpsc::channel();
  let (mut producer, worker) = start(2, 2, Slow(gate, tx));
  assert!(producer.offer(1, || ()));
  assert!(!producer.offer(3, || ()));
  let published = producer.flush();
  assert!(matches!(
    published.try_recv(),
    Err(mpsc::TryRecvError::Empty)
  ));
  let retained = (!drop_before_publication).then_some(producer);
  release.send(()).unwrap();
  published
    .recv_timeout(std::time::Duration::from_secs(3))
    .unwrap();
  assert_eq!(rx.try_iter().collect::<Vec<_>>(), [1, 2]);
  drop(retained);
  worker.join().unwrap();
}

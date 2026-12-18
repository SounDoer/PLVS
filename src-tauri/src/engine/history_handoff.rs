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

struct Shared<T> {
  queue: ArrayQueue<Pending<T>>,
  reserved: AtomicUsize,
  generation: AtomicU64,
  final_sequence: AtomicU64,
  closed: AtomicBool,
  flush: std::sync::Mutex<Option<Cursor>>,
}

pub(super) struct Producer<T> {
  shared: Arc<Shared<T>>,
  writer: Thread,
  limit: usize,
  cursor: Cursor,
}

impl<T> Producer<T> {
  // The payload budget includes the write in progress. The fixed queue allocation
  // separately bounds the number of headers, including zero-length measurements.
  pub fn offer(&mut self, bytes: usize, create: impl FnOnce() -> T) -> bool {
    self.cursor.sequence += 1;
    let shared = &self.shared;
    if shared.queue.is_full() || bytes > self.limit - shared.reserved.load(Ordering::Relaxed) {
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
  #[cfg(feature = "dev-identity")]
  pub fn flush(&self) {
    *self.shared.flush.lock().unwrap_or_else(|e| e.into_inner()) = Some(self.cursor);
    self.writer.unpark();
  }

  // Control must never compete for a slot with data. Consecutive empty resets
  // may coalesce. Readers reject any completion from an earlier generation.
  pub fn clear(&mut self) -> u64 {
    self.cursor = Cursor {
      generation: self.cursor.generation + 1,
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
  fn append(&mut self, at: Cursor, row: T) -> bool;
  fn gap(&mut self, first: u64, last: u64);
  fn flushed(&mut self) {}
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
          if !sink.append(cursor, item.row) {
            sink.gap(cursor.sequence, cursor.sequence);
          }
        }
        input.reserved.fetch_sub(item.bytes, Ordering::Relaxed);
      } else if closed {
        let last = input.final_sequence.load(Ordering::Relaxed);
        if last > cursor.sequence {
          sink.gap(cursor.sequence + 1, last);
        }
        sink.flushed();
        return sink;
      } else {
        // Only Stop touches this slot on the producer side. Recheck
        // the queue after acquiring the Stop cursor, in case a final
        // offer raced the empty pop. A Clear invalidates older cursors.
        let mut request = input.flush.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(stop) = request.take() {
          if !input.queue.is_empty() || stop.generation > generation {
            *request = Some(stop);
            continue;
          }
          drop(request);
          if stop.generation == generation {
            if stop.sequence > cursor.sequence {
              sink.gap(cursor.sequence + 1, stop.sequence);
              cursor.sequence = stop.sequence;
            }
            sink.flushed();
          }
          continue;
        }
        drop(request);
        thread::park();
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

#[cfg(all(test, feature = "dev-identity"))]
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
    fn append(&mut self, at: Cursor, _: ()) -> bool {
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
  input.flush();
  rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap();
  assert!(input.offer(1, || ()));
  drop(input);
  let result = worker.join().unwrap();
  assert_eq!(result.1, [1, 3]);
  assert_eq!(result.2, [(2, 2)]);
}

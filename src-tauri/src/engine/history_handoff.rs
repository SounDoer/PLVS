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
        return sink;
      } else {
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

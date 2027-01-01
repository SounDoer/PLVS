//! Windows dev diagnostics, sampled only by the existing performance inspector.
use crate::engine::live_history::Session;
use serde::Serialize;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use windows_sys::Win32::System::Memory::{GetProcessHeap, HeapSummary, HEAP_SUMMARY};

#[derive(Default)]
struct TrackedSystem(AtomicUsize);

// Unit tests already have a thread-local allocator for real-time safety checks.
#[cfg_attr(not(test), global_allocator)]
static ALLOCATOR: TrackedSystem = TrackedSystem(AtomicUsize::new(0));

// SAFETY: System owns every block. Forward all four operations with the
// original layout and change the counter only for successful allocations.
unsafe impl GlobalAlloc for TrackedSystem {
  unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
    let ptr = unsafe { System.alloc(layout) };
    if !ptr.is_null() {
      self.0.fetch_add(layout.size(), Relaxed);
    }
    ptr
  }

  unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
    let ptr = unsafe { System.alloc_zeroed(layout) };
    if !ptr.is_null() {
      self.0.fetch_add(layout.size(), Relaxed);
    }
    ptr
  }

  unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
    let ptr = unsafe { System.realloc(ptr, layout, size) };
    if !ptr.is_null() {
      self.0.fetch_add(size.wrapping_sub(layout.size()), Relaxed);
    }
    ptr
  }

  unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
    unsafe { System.dealloc(ptr, layout) };
    self.0.fetch_sub(layout.size(), Relaxed);
  }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Memory {
  rust_live_bytes: usize,
  heap_allocated_bytes: Option<usize>,
  heap_committed_bytes: Option<usize>,
  timeline_buffer_bytes: Option<usize>,
  spectrum_buffer_bytes: Option<usize>,
}

pub(crate) fn snapshot(session: Option<&Session>) -> Memory {
  let buffers = session.and_then(Session::buffer_bytes);
  let mut summary = HEAP_SUMMARY {
    cb: size_of::<HEAP_SUMMARY>() as u32,
    ..Default::default()
  };
  // SAFETY: the default process heap remains valid for this process's lifetime.
  // No history lock is held while Windows gathers its summary.
  let ok = unsafe { HeapSummary(GetProcessHeap(), 0, &mut summary) != 0 };
  Memory {
    rust_live_bytes: ALLOCATOR.0.load(Relaxed),
    heap_allocated_bytes: ok.then_some(summary.cbAllocated),
    heap_committed_bytes: ok.then_some(summary.cbCommitted),
    timeline_buffer_bytes: buffers.map(|b| b.0),
    spectrum_buffer_bytes: buffers.map(|b| b.1),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  #[ignore = "run alone on Windows with a real output device and the capture rig lease"]
  fn repeated_endpoint_reads_preserve_identity_without_growing_the_heap() {
    use crate::audio::device_enum::endpoint_id;
    use cpal::traits::{DeviceTrait, HostTrait};

    let device = cpal::default_host()
      .output_devices()
      .unwrap()
      .next()
      .expect("a WASAPI output is required");
    // Use CPAL once as the compatibility reference, before measuring.
    let expected = device.id().unwrap();
    assert_eq!(endpoint_id(&device).unwrap(), expected);
    let allocated = || snapshot(None).heap_allocated_bytes.unwrap();
    let before = allocated();
    for _ in 0..5000 {
      assert_eq!(endpoint_id(&device).unwrap(), expected);
    }
    // Allow incidental COM activity. Retaining one endpoint string per call
    // grew the isolated process heap by 560,000 bytes on the Windows rig.
    let growth = allocated().saturating_sub(before);
    assert!(growth < 64 * 1024, "endpoint reads retained {growth} bytes");
  }

  #[test]
  fn counts_only_live_requested_bytes_through_growth_and_shrink() {
    let a = TrackedSystem::default();
    let small = Layout::from_size_align(64, 8).unwrap();
    let big = Layout::from_size_align(160, 8).unwrap();
    // SAFETY: each successful operation supplies the next pointer and layout.
    unsafe {
      let first = a.alloc(small);
      assert!(!first.is_null());
      let second = a.alloc_zeroed(small);
      assert!(!second.is_null());
      assert_eq!(a.0.load(Relaxed), 128);
      let grown = a.realloc(first, small, big.size());
      assert!(!grown.is_null());
      assert_eq!(a.0.load(Relaxed), 224);
      let shrunk = a.realloc(grown, big, small.size());
      assert!(!shrunk.is_null());
      assert_eq!(a.0.load(Relaxed), 128);
      a.dealloc(shrunk, small);
      a.dealloc(second, small);
    }
    assert_eq!(a.0.load(Relaxed), 0);
  }

  #[test]
  fn distinguishes_missing_history_from_an_empty_session() {
    let sample = snapshot(None);
    assert!(sample.heap_allocated_bytes.unwrap() > 0);
    assert!(sample.heap_committed_bytes.unwrap() > 0);
    assert_eq!(sample.timeline_buffer_bytes, None);
    let sample = snapshot(Some(&Session::new(Default::default())));
    assert_eq!(sample.timeline_buffer_bytes, Some(0));
    assert_eq!(sample.spectrum_buffer_bytes, Some(0));
  }
}

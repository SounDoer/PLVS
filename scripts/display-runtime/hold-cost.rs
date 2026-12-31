//! Offline model of the completed Live Spectrum rows before reader admission.
//! Two panels share one pair of smooth curves but can clear independently.
//! stdin and stdout are test vectors only. No encoder or queue is timed.
use std::hint::black_box;
use std::io::{self, Read, Write};
use std::time::Instant;

const SAMPLES: usize = 958 * 2;
type State = [[f32; SAMPLES]; 2];
const EMPTY: State = [[f32::NEG_INFINITY; SAMPLES]; 2];

fn observe(state: &mut State, frame: &[f32]) -> bool {
  let clear = frame[0] as u8;
  let mut changed = clear != 0;
  for (panel, held) in state.iter_mut().enumerate() {
    if clear & (1 << panel) != 0 {
      held.fill(f32::NEG_INFINITY);
    }
    for (peak, &value) in held.iter_mut().zip(&frame[1..]) {
      if value.is_finite() && value > *peak {
        *peak = value;
        changed = true;
      }
    }
  }
  changed
}

fn main() -> io::Result<()> {
  let mut bytes = Vec::new();
  io::stdin().read_to_end(&mut bytes)?;
  assert!(!bytes.is_empty() && bytes.len().is_multiple_of(4 * (SAMPLES + 1)));
  let data: Vec<_> = bytes
    .as_chunks::<4>()
    .0
    .iter()
    .copied()
    .map(f32::from_le_bytes)
    .collect();
  let frames = data.chunks_exact(SAMPLES + 1);
  let mut held = EMPTY;
  let mut out = io::BufWriter::new(io::stdout().lock());
  for row in frames.clone() {
    let changed = observe(&mut held, row);
    out.write_all(&u32::from(changed).to_le_bytes())?;
    for sample in held.as_flattened() {
      out.write_all(&sample.to_le_bytes())?;
    }
  }
  out.flush()?;

  // Same input each pass. Model zero, one or two full copies into
  // preallocated buffers per frame to bracket the cost of recovery.
  const LOOPS: usize = 16;
  let mut copies = [EMPTY; 2];
  for round in 0..10 {
    for i in 0..3 {
      let count = (round + i) % 3;
      let start = Instant::now();
      for _ in 0..LOOPS {
        held = EMPTY;
        for row in frames.clone() {
          black_box(observe(&mut held, black_box(row)));
          for dst in &mut copies[..count] {
            dst.copy_from_slice(&held);
            black_box(&*dst);
          }
          black_box(&held);
        }
      }
      let ns = start.elapsed().as_nanos() / (LOOPS * frames.len()) as u128;
      if round > 0 {
        eprintln!("{count} {ns}");
      }
    }
  }
  Ok(())
}

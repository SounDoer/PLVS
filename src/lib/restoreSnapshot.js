import { FrameIntake } from "./FrameIntake.js";
import { freezeSnapshot } from "./freezeSnapshot.js";

function readPage(state, keys, read, after) {
  const { token, startMs, endMs, sequence } = state.position;
  return read({
    generation: state.stamp.generation,
    after,
    before: sequence + 1,
    keys,
    frozen: [token, Math.floor(startMs), Math.ceil(endMs)],
  });
}

export async function loadSnapshot(live, state, keys, read, signal, audio = {}) {
  const generation = live.historyGeneration;
  const source = await live.freezePublication(
    state,
    signal,
    () => freezeSnapshot(live, audio),
    (after) => readPage(state, keys, read, after)
  );
  if (signal.aborted || (generation != null && live.historyGeneration !== generation)) return null;
  if (source) return { token: state.position.token, source, intake: null };
  return restoreSnapshot(state, keys, read, signal, live.createReviewIndex(state.stamp.generation));
}

// Build the whole retained index in bounded pages. A short window around
// the target loses earlier Playback Max and Hold observations. The caller
// reuses this work if a seek arrives while the same cut is loading.
export async function restoreSnapshot(
  state,
  keys,
  read,
  signal,
  intake = new FrameIntake({ live: true })
) {
  const { token, startMs, endMs, sequence, sampleRate } = state.position;
  const start = Math.floor(startMs);
  const end = Math.ceil(endMs);
  const scalarCapacity = Math.ceil((end - start) / 100) + 2;
  const visualCapacity = Math.ceil((end - start) / 40) + 2;
  let after = 0;
  while (!signal.aborted && after < sequence) {
    const page = await readPage(state, keys, read, after);
    if (signal.aborted) return null;
    if (page.through <= after) throw new Error("Missing Snapshot continuation");
    if (page.through === sequence && page.rows.at(-1)?.sequence !== sequence)
      throw new Error("Missing final Snapshot observation");
    for (const row of page.rows) {
      intake.appendFrozenRow(row.frame, scalarCapacity, visualCapacity, sampleRate, row.sequence);
    }
    after = page.through;
  }
  return signal.aborted ? null : { intake, start, end, token };
}

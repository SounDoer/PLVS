import { FrameIntake } from "./FrameIntake.js";

// A late attachment has no local time index. Read a bounded interval on the
// pinned cut and keep it separate from the append-only Live intake.
export async function restoreSnapshot(state, keys, read, signal) {
  const { token, targetMs, startMs, endMs, sequence, sampleRate } = state.position;
  const start = Math.floor(Math.max(startMs, targetMs - 60000));
  const end = Math.ceil(Math.min(endMs, targetMs + 60000));
  const intake = new FrameIntake({ live: true });
  let after = 0;
  while (!signal.aborted && after < sequence) {
    const page = await read({
      generation: state.stamp.generation,
      after,
      before: sequence + 1,
      keys,
      frozen: [token, start, end],
    });
    if (signal.aborted) return null;
    if (page.through <= after) throw new Error("Missing Snapshot continuation");
    for (const { frame } of page.rows) {
      intake.pushFrame(frame, 1202, sampleRate, false, 3002);
    }
    after = page.through;
  }
  return signal.aborted ? null : { intake, start, end, token };
}

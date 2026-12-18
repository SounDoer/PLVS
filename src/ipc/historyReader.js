// Opt-in replay adapter. The view owns selection and rendering. Only the server
// retains the rolling history. A transport supplies ordered commands per reader.
export async function attachHistoryReader(request, { onPage, onReset, onSelection, visibleRows }) {
  if (!Number.isSafeInteger(visibleRows) || visibleRows < 1)
    throw new RangeError("Invalid viewport");
  const { id, bounds } = await request({ op: "attach" });
  let generation = bounds.generation;
  const first = (mark) => Math.max(mark.start, mark.end - visibleRows);
  let next = first(bounds);
  let end = bounds.end;
  let closed = false;
  let token = null;
  let frozen = null;
  let revision = 0;
  let pending = null;
  let following = null;
  let selecting = null;

  function command(op, fields = {}) {
    return request({ op, id, generation, ...fields });
  }

  function invalidate() {
    revision++;
    pending = null;
    token = null;
    frozen = null;
  }

  function advance(mark) {
    if (closed || mark.generation < generation) return;
    if (generation !== mark.generation || next < first(mark)) {
      if (generation !== mark.generation) invalidate();
      generation = mark.generation;
      next = first(mark);
      end = mark.end;
      onReset({ ...mark, start: next });
    } else {
      end = Math.max(end, mark.end);
    }
  }

  async function drain() {
    try {
      while (!closed && next < end) {
        const expected = generation;
        const start = next;
        const limit = end;
        const result = await command("read", { start, end: limit });
        if (closed || expected !== generation || start !== next) continue;
        if (result.resync) {
          advance(result.resync);
          continue;
        }
        if (
          result.start !== next ||
          result.next > limit ||
          result.next <= next ||
          result.rows.length !== result.next - next ||
          result.timestamps.length !== result.rows.length
        )
          throw new Error("Invalid history page");
        next = result.next;
        onPage(result);
        // A publication may have raced the last notification.
        advance(result.bounds);
      }
    } finally {
      following = null;
    }
  }

  async function scrub() {
    try {
      while (!closed && pending) {
        const target = pending;
        pending = null;
        const rows = [];
        const timestamps = [];
        let cursor = target.start;
        let peak;
        while (cursor < target.end) {
          let result;
          try {
            result = await command("read", {
              token,
              start: cursor,
              end: target.end,
              selected: cursor === target.start ? target.selected : undefined,
            });
          } catch (error) {
            if (closed || revision !== target.revision) break;
            throw error;
          }
          if (closed || revision !== target.revision) break;
          if (result.resync) {
            invalidate();
            advance(result.resync);
            break;
          }
          if (
            result.start !== cursor ||
            result.next <= cursor ||
            result.next > target.end ||
            result.rows.length !== result.next - cursor ||
            result.timestamps.length !== result.rows.length
          )
            throw new Error("Invalid frozen page");
          if (cursor === target.start) peak = result.peak;
          rows.push(...result.rows);
          timestamps.push(...result.timestamps);
          cursor = result.next;
        }
        if (!closed && revision === target.revision)
          onSelection({
            start: target.start,
            next: cursor,
            rows,
            timestamps,
            selected: target.selected,
            peak,
          });
      }
    } finally {
      selecting = null;
    }
  }

  return {
    follow(mark = bounds) {
      advance(mark);
      if (!closed && next < end) following ??= drain();
      return following;
    },
    async freeze() {
      if (closed) return;
      invalidate();
      const expected = revision;
      const result = await command("freeze");
      if (closed) return;
      if (revision !== expected) {
        if (result.token != null) await command("release", { token: result.token });
        return;
      }
      if (result.resync) {
        advance(result.resync);
        return;
      }
      token = result.token;
      frozen = result.bounds;
      return result.bounds;
    },
    select(selected, start = selected, end = selected + 1) {
      if (closed || token === null) return;
      if (
        ![selected, start, end].every(Number.isSafeInteger) ||
        start < frozen.start ||
        end > frozen.end ||
        start > selected ||
        selected >= end ||
        end - start > visibleRows
      )
        throw new RangeError("Invalid selection");
      pending = { selected, start, end, revision: ++revision };
      return (selecting ??= scrub());
    },
    release() {
      const previous = token;
      invalidate();
      if (!closed && previous !== null) return command("release", { token: previous });
    },
    detach() {
      if (closed) return;
      closed = true;
      invalidate();
      return command("detach");
    },
  };
}

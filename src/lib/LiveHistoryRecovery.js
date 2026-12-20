// Only the append-only review indexes wait for a missing interval. Live signal,
// transport, peak followers and acknowledgements continue on the normal path.
// Abandon an unavailable prefix instead of growing an unbounded secondary queue.
const MAX_PENDING = 12;

export class LiveHistoryRecovery {
  constructor(read, append) {
    this.read = read;
    this.append = append;
    this.reading = false;
    this.last = 0;
    this.generation = null;
    this.pending = null;
  }

  reset() {
    this.pending = null;
    this.last = 0;
    this.generation = null;
  }

  flush() {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    for (const item of pending) this.commit(item);
  }

  commit(item) {
    this.last = item.frame.historySequence;
    if (!item.frame.historySkipped) this.append(item);
  }

  offer(item) {
    const { historySequence: sequence, historyGeneration: generation } = item.frame;
    if (generation !== this.generation) {
      this.reset();
      this.generation = generation;
    }
    if (this.pending?.length >= MAX_PENDING) this.flush();
    if (this.pending) {
      this.pending.push(item);
    } else if (sequence <= this.last) {
      return;
    } else if (this.reading || sequence === this.last + 1) {
      this.commit(item);
    } else {
      this.pending = [item];
      void this.repair(this.pending);
    }
  }

  async repair(pending) {
    this.reading = true;
    try {
      while (this.pending === pending && pending.length) {
        const next = pending[0];
        const before = next.frame.historySequence;
        if (this.last + 1 < before) {
          const { through, rows } = await this.read({
            generation: this.generation,
            after: this.last,
            before,
          });
          if (this.pending !== pending) return;
          if (through <= this.last) break;
          for (const { frame } of rows) this.append({ ...next, frame, recovered: true });
          this.last = through;
          continue;
        }
        this.commit(pending.shift());
      }
    } catch {
      // Clear, low disk or an unavailable archive leaves a real gap.
    } finally {
      this.reading = false;
      if (this.pending === pending) this.flush();
    }
  }
}

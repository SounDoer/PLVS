// Only the append-only review indexes wait for a missing interval. Live signal,
// transport, peak followers and acknowledgements continue on the normal path.
// Abandon an unavailable prefix instead of growing an unbounded secondary queue.
const MAX_PENDING = 12;
// The archive writer can lag the delivery channel. Only the review index
// waits, with a total delay below the Stop tail budget even without new frames.
const PUBLICATION_DELAYS_MS = [8, 16, 32, 64, 128];

export class LiveHistoryRecovery {
  constructor(read, append, onRecovered = null) {
    this.onRecovered = onRecovered;
    this.joining = false;
    this.read = read;
    this.lastMeterSequence = 0;
    this.append = (item, sequence = item.frame.historySequence) => {
      append(item);
      if (item.frame.loudnessHistTick) this.lastMeterSequence = sequence;
      this.onAppend?.(sequence);
    };
    this.reading = null;
    this.last = 0;
    this.context = null;
    this.generation = null;
    this.pending = null;
  }

  reset() {
    this.onAppend?.(null);
    this.lastMeterSequence = 0;
    this.joining = false;
    this.pending = null;
    this.reading = null;
    this.repairing = null;
    this.last = 0;
    this.context = null;
    this.generation = null;
  }

  // The Snapshot reply can overtake the same observation on the Live channel.
  // Freeze inside append, even in the middle of a batch of repaired rows.
  // A stopped or stalled channel must still fall back to the pinned archive.
  atSequence(target, signal, freeze) {
    this.onAppend?.(null);
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const cancel = () => finish(null);
      const timer = setTimeout(cancel, 100);
      const finish = (sequence) => {
        if (sequence != null && sequence < target) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        this.onAppend = null;
        try {
          resolve(sequence === target ? freeze() : null);
        } catch (error) {
          reject(error);
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.onAppend = finish;
    });
  }

  // Attach can land in a quiet interval. Read the published prefix once,
  // merging any overlapping channel deliveries by observation sequence.
  prime(generation, through, context) {
    if (this.generation != null || !through) return;
    this.generation = generation;
    this.context = context;
    this.joining = true;
    this.pending = [];
    this.repairing = this.repair(this.pending, through);
  }

  // A reloaded stopped reader has no incoming frame to reveal its gap.
  // Rebuild the retained prefix, independently of the selected frozen cut.
  async restoreStopped(generation, context) {
    if (this.generation != null || !Number.isSafeInteger(generation)) return false;
    this.generation = generation;
    this.context = context;
    await this.readTail(context);
    return this.context === context && this.last > 0;
  }

  // The first tail read waits for native writer publication. A stalled
  // renderer may receive no subsequent frame to expose the final gap.
  async finish() {
    // A blocked archive must not hold the next Start behind Stop indefinitely.
    // Retire a late response, preserving the gap for normal recovery on resume.
    const context = this.context;
    if (!context) return;
    let timeout;
    try {
      await Promise.race([
        this.readTail(context),
        new Promise((resolve) => {
          timeout = setTimeout(() => {
            if (context === this.context) {
              this.context = null;
              this.reading = null;
              this.repairing = null;
              this.flush();
            }
            resolve(undefined);
          }, 1000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async readTail(context) {
    const current = () => context === this.context;
    try {
      await this.repairing;
      while (current()) {
        const after = this.last;
        const { through, rows } = await this.read({
          generation: this.generation,
          after,
          before: Number.MAX_SAFE_INTEGER,
          stopped: true,
        });
        if (!current() || this.last !== after || through <= after) break;
        for (const { frame, sequence } of rows)
          this.append({ ...context, frame, recovered: true }, sequence);
        this.last = through;
        if (!rows.length) break;
      }
    } catch {
      // Storage failure leaves a gap. Stop is still effective.
    }
  }

  resize(histMaxSamples, visualMaxSamples) {
    // The active read owns these objects. Updating them in place preserves
    // the tail identity and the request for the missing interval.
    const limits = { histMaxSamples, visualMaxSamples };
    if (this.context) Object.assign(this.context, limits);
    for (const item of this.pending ?? []) Object.assign(item, limits);
  }

  flush() {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.joining = false;
    for (const item of pending) this.commit(item);
  }

  commit(item) {
    if (item.frame.historySequence <= this.last) return;
    this.last = item.frame.historySequence;
    if (!item.frame.historySkipped) this.append(item);
  }

  offer(item) {
    const { historySequence: sequence, historyGeneration: generation } = item.frame;
    if (generation !== this.generation) {
      this.reset();
      this.generation = generation;
    }
    const { histMaxSamples, visualMaxSamples, defaultSampleRate, metadata } = item;
    this.context = { histMaxSamples, visualMaxSamples, defaultSampleRate, metadata };
    if (this.pending?.length >= MAX_PENDING) {
      // A joining reader may have hours of prefix to load. Keep only the
      // newest provisional rows and page through the rest from the archive.
      if (this.joining) this.pending.shift();
      else this.flush();
    }
    if (this.pending) {
      this.pending.push(item);
    } else if (sequence <= this.last) {
      return;
    } else if (this.reading || sequence === this.last + 1) {
      this.commit(item);
    } else {
      this.pending = [item];
      this.repairing = this.repair(this.pending);
    }
  }

  async repair(pending, prefix = 0) {
    let waits = 0;
    try {
      while (this.pending === pending && (this.last < prefix || pending.length)) {
        const joining = this.last < prefix;
        const next = joining ? this.context : pending[0];
        const before = joining ? prefix + 1 : next.frame.historySequence;
        if (this.last + 1 < before) {
          // Only an outstanding read owns the slot. A sleeping retry is
          // guarded by pending identity and must not block a later gap.
          this.reading = pending;
          const { through, rows } = await this.read({
            generation: this.generation,
            after: this.last,
            before,
          });
          if (this.pending !== pending) return;
          this.reading = null;
          if (through <= this.last) {
            if (waits >= PUBLICATION_DELAYS_MS.length) break;
            const delay = PUBLICATION_DELAYS_MS[waits++];
            await new Promise((resolve) => setTimeout(resolve, delay));
            // The loop checks the pending identity again after Clear or overflow.
            continue;
          }
          for (const { frame, sequence } of rows)
            this.append({ ...next, frame, recovered: true }, sequence);
          this.last = through;
          this.onRecovered?.();
          continue;
        }
        this.commit(pending.shift());
      }
    } catch {
      // Clear, low disk or an unavailable archive leaves a real gap.
    } finally {
      if (this.reading === pending) this.reading = null;
      if (this.pending === pending) {
        this.joining = false;
        this.flush();
        this.onRecovered?.();
      }
    }
  }
}

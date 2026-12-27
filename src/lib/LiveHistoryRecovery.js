// Only the append-only review indexes wait for a missing interval. Live signal,
// transport, peak followers and acknowledgements continue on the normal path.
// Abandon an unavailable prefix instead of growing an unbounded secondary queue.
const MAX_PENDING = 12;
// The archive writer can lag the delivery channel. Only the review index
// waits, with a total delay below the Stop tail budget even without new frames.
const PUBLICATION_DELAYS_MS = [8, 16, 32, 64, 128];

export function snapshotSelectionAt(selection, sequence) {
  return selection && sequence > selection.after && sequence <= selection.target ? selection : null;
}

// A queued frequency change can follow a gap. The display's vectorscope
// pair still applies to the missing observations in that gap.
export function usesSnapshotPair(selection, sequence) {
  return !!selection && sequence > selection.pairAfter && sequence <= selection.target;
}

export class LiveHistoryRecovery {
  constructor(read, append, onRecovered = null, takeMarker = null) {
    this.takeMarker = takeMarker;
    this.onRecovered = onRecovered;
    this.localTicks = new Map();
    this.joining = false;
    this.read = read;
    this.lastMeterSequence = 0;
    this.lastProjected = 0;
    this.attachedThrough = 0;
    this.append = (item, sequence = item.frame.historySequence) => {
      // Rows already stored at attachment predate this display's selection,
      // even when a Snapshot starts partway through replaying those pages.
      const local = this.localTicks.get(sequence);
      if (local) item.localTick = local;
      this.localTicks.delete(sequence);
      const selection = snapshotSelectionAt(this.snapshotTick, sequence);
      if (selection && item.frame.loudnessHistTick) {
        // Ticks queued before selection retain their own labels and markers.
        // A missing tick can claim only the selected change, even when
        // ordinary delivery beats the pinned read.
        if (!local) {
          item.localTick = { frequencyLabel: selection.frequencyLabel, marker: selection.marker };
          if (selection.queued) selection.queued.marker = null;
        }
        if (item.localTick.marker === selection.marker) {
          selection.marker = null;
          selection.queued = null;
        }
      }
      if (item.frame.historyProjected) this.lastProjected = sequence;
      append(item, usesSnapshotPair(this.snapshotTick, sequence), sequence);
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
    this.localTicks.clear();
    this.onAppend?.(null);
    this.lastMeterSequence = 0;
    this.lastProjected = 0;
    this.attachedThrough = 0;
    this.joining = false;
    this.pending = null;
    this.reading = null;
    this.repairing = null;
    this.last = 0;
    this.context = null;
    this.generation = null;
  }

  snapshotChannels(target, frequencyLabel, marker) {
    // A gap before an already queued tick predates the pending change.
    // Copy only the bindings, never queued audio or the mutable Live cursor.
    const ticks = new Map();
    const pairAfter = Math.max(this.last, this.attachedThrough);
    let after = pairAfter;
    for (const [sequence, tick] of this.localTicks) {
      after = Math.max(after, sequence);
      if (sequence <= target) ticks.set(sequence, { ...tick });
    }
    return { ticks, pairAfter, after, target, marker, frequencyLabel };
  }

  // The Snapshot reply can overtake the same observation on the Live channel.
  // Freeze inside append, even in the middle of a batch of repaired rows.
  atSequence(channels, signal, freeze, readPage) {
    const { pairAfter, after, target, marker, frequencyLabel } = channels;
    this.onAppend?.(null);
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const cancel = () => finish(null);
      const timer = setTimeout(() => {
        this.fillSnapshotTail(target, readPage, finish).catch((error) => finish(null, error));
      }, 100);
      const finish = (sequence, error = null) => {
        if (this.onAppend !== finish) return;
        if (sequence != null && sequence < target) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        this.onAppend = null;
        this.snapshotTick = null;
        if (error) return reject(error);
        try {
          resolve(sequence === target ? freeze() : null);
        } catch (error) {
          reject(error);
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.onAppend = finish;
      this.snapshotTick = { pairAfter, after, target, marker, frequencyLabel };
    });
  }

  // The pinned sequence exposes a gap even if no subsequent frame arrives.
  // Keep normal delivery free to win the race. Only extend the review index
  // while this selection still owns the wait and no Live gap repair owns it.
  async fillSnapshotTail(target, readPage, finish) {
    while (this.onAppend === finish && this.context && !this.pending && this.last < target) {
      const after = this.last;
      const { through, rows } = await readPage(after);
      if (this.onAppend !== finish) return;
      if (!this.context || this.pending) break;
      if (through <= after || through > target) throw new Error("Invalid Snapshot continuation");
      if (through === target && rows.at(-1)?.sequence !== target)
        throw new Error("Missing final Snapshot observation");
      // A real gap needs the independent archive index. Never close it by
      // renumbering observations or by treating equal timestamps as duplicates.
      if (rows.length !== through - after || rows.some((row, i) => row.sequence !== after + i + 1))
        break;
      for (const { frame, sequence } of rows) {
        if (sequence <= this.last) continue;
        this.append({ ...this.context, frame, recovered: true }, sequence);
        this.last = sequence;
      }
      this.onRecovered?.();
    }
    finish(null);
  }

  // Attach can land in a quiet interval. Read the published prefix once,
  // merging any overlapping channel deliveries by observation sequence.
  prime(generation, through, context, replacing = false) {
    if (!through || through <= this.last) return;
    if (this.generation != null) {
      if (!replacing || generation !== this.generation) return;
      // Preserve the existing review prefix and Snapshot boundary. Retire
      // any old page by identity, even if its promise never settles.
      this.reading = null;
    } else {
      this.generation = generation;
      this.attachedThrough = through;
    }
    this.context = context;
    this.joining = true;
    this.pending = this.pending?.slice() ?? [];
    this.repairing = this.repair(this.pending, through);
  }

  // A reloaded stopped reader has no incoming frame to reveal its gap.
  // Rebuild the retained prefix, independently of the selected frozen cut.
  async restoreStopped(generation, context, through) {
    if (this.generation != null || !Number.isSafeInteger(generation)) return false;
    this.generation = generation;
    this.attachedThrough = through;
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
        if (!current() || through <= after) break;
        // Snapshot may have repaired part of this page during the Stop barrier.
        if (through <= this.last) continue;
        for (const { frame, sequence } of rows) {
          if (sequence <= this.last) continue;
          this.append({ ...context, frame, recovered: true }, sequence);
        }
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
    this.localTicks.clear();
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
    if (sequence <= this.last) return;
    if (!this.pending && (this.reading || sequence === this.last + 1)) {
      this.commit(item);
      return;
    }
    // A replacement prefix can cover queued and evicted ticks alike.
    // Bind each display selection to its first local tick before replay.
    if (
      item.frame.loudnessHistTick &&
      !item.frame.historySkipped &&
      histMaxSamples > 0 &&
      !this.localTicks.has(sequence)
    ) {
      // Delivery through the cut can arrive after another channel change.
      // Leave that newer marker pending for the next Live observation.
      const selection = snapshotSelectionAt(this.snapshotTick, sequence);
      const marker = this.takeMarker?.(selection?.marker) ?? null;
      const tick = selection
        ? {
            metadata,
            frequencyLabel: selection.frequencyLabel,
            marker: selection.queued ? null : selection.marker,
          }
        : { metadata, marker };
      if (tick.marker && tick.marker === this.snapshotTick?.marker) this.snapshotTick.queued = tick;
      this.localTicks.set(sequence, tick);
      while (this.localTicks.size > histMaxSamples)
        this.localTicks.delete(this.localTicks.keys().next().value);
    }
    if (this.pending) this.pending.push(item);
    else {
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

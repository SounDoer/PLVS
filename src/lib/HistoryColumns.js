// Each paint already decides which measurements can affect its pixels.
// Coalesce those lookups across panels in the same turn, preserving exact
// timestamps even for sparse request keys. The cache belongs to one view.
export class HistoryColumns {
  version = 0;
  listeners = new Set();
  rows = new Map();
  pending = new Map();
  active = false;
  released = false;

  constructor(read, frozen = false, batchSize = 2048, capacity = 8192) {
    this.capacity = capacity;
    this.batchSize = batchSize;
    this.read = read;
    this.token = frozen ? undefined : null;
  }

  attach(id) {
    this.token = id;
    this.schedule();
  }

  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  revision = () => this.version;

  get(time, request = time) {
    if (this.released) return;
    if (!this.rows.has(time)) {
      this.pending.set(time, request);
      this.schedule();
      return;
    }
    const row = this.rows.get(time);
    this.rows.delete(time);
    this.rows.set(time, row);
    return row;
  }

  schedule() {
    if (this.active || !this.pending.size || this.token === undefined || this.released) return;
    this.active = true;
    queueMicrotask(() => void this.load());
  }

  async load() {
    if (this.released) return;
    const times = [...this.pending.keys()].sort((a, b) => a - b);
    const token = this.token;
    try {
      for (let i = 0; i < times.length; i += this.batchSize) {
        const batch = times.slice(i, i + this.batchSize);
        const requests = batch.map((t) => this.pending.get(t));
        let values;
        try {
          values = await this.read(token, requests);
        } catch {
          if (this.released || token !== this.token) return;
          // Retry only this batch. A permanent miss must not spin on every
          // repaint or suppress notification of earlier successful batches.
          values = await this.read(token, requests).catch(() => []);
        }
        if (this.released || token !== this.token) return;
        for (let j = 0; j < batch.length; j++) {
          // Copy the individual column so one surviving hit never pins an IPC buffer.
          this.rows.set(batch[j], values[j]?.slice() ?? null);
          this.pending.delete(batch[j]);
        }
      }
      // Keep at least one complete paint, including high DPI and 3D surfaces.
      const limit = Math.max(this.capacity, times.length * 2);
      while (this.rows.size > limit) this.rows.delete(this.rows.keys().next().value);
    } catch {
      if (token !== this.token || this.released) return;
      for (const t of times) this.pending.delete(t);
      return;
    } finally {
      this.active = false;
      this.schedule();
    }
    this.version++;
    for (const notify of this.listeners) notify();
  }

  release() {
    this.released = true;
    this.rows.clear();
    this.pending.clear();
    this.listeners.clear();
  }
}

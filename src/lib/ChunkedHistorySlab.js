import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";

/**
 * Chunked storage for a visual history: rows arrive one at a time, the oldest ones expire, and a
 * snapshot can be taken without copying what will never change again.
 *
 * A metric supplies a chunk schema -- how to allocate a chunk of rows, how to copy one, and how
 * many bytes it holds -- and writes its own fields into a row. Everything about *where* a row
 * lives belongs here: the running sequence number, which chunk holds it, sealing a full chunk,
 * dropping chunks that have fallen out of the retention window, and freezing.
 *
 * Rows are addressed by a monotonic sequence number rather than an array index, so expiry never
 * moves a stored row: dropping the oldest chunk changes where the window starts, not where any
 * surviving row sits. Index 0 is whatever the window currently starts at.
 */
export class ChunkedHistorySlab {
  /**
   * @param {number} capacity retained row count; older rows expire
   * @param {{
   *   name: string,
   *   createChunk: (sequenceStart: number) => {rowCount:number, timestamps: Float64Array},
   *   cloneChunk: (chunk: object) => object,
   *   restoreTail?: (target: any, compact: any) => void,
   *   payloadBytes: (chunk: object) => number,
   * }} schema
   */
  constructor(capacity, schema) {
    if (capacity <= 0) throw new RangeError(`${schema.name} capacity must be > 0`);
    this._schema = schema;
    this._cap = capacity;
    this._chunks = [];
    this._firstChunkId = 0;
    this._startSequence = 0;
    this._nextSequence = 0;
    this._version = 0;
  }

  get capacity() {
    return this._cap;
  }

  get length() {
    return this._nextSequence - this._startSequence;
  }

  /** Lifetime sequence number of row 0; it keeps advancing after the ring is full. */
  get retainedStartSequence() {
    return this._startSequence;
  }

  /** Bumped on every appended row, so a consumer can tell "unchanged" from "same length". */
  get version() {
    return this._version;
  }

  /** The stored timestamp, which is -Infinity for a row that arrived without a usable one. */
  /**
   * The stored timestamp, which is -Infinity for a row that arrived without a usable one.
   * @param {number} index
   */
  timestampAt(index) {
    const found = this.chunkAt(index);
    if (!found) return NaN;
    return found.chunk.timestamps[found.row];
  }

  // An inactive request keeps exactly its recorded rows. Treat the packed tail as
  // immutable so frozen readers can share it even after this request resumes.
  compactTail() {
    const tail = this._chunks.at(-1);
    if (!tail || tail.sealed || !this._schema.restoreTail) return;
    this._chunks[this._chunks.length - 1] = this._schema.cloneChunk(tail);
  }

  /**
   * Appends one row. `writeRow(chunk, row)` fills in the metric's own fields; the timestamp and
   * all the bookkeeping around it are written here.
   */
  appendRow(timestampMs, writeRow) {
    const sequence = this._nextSequence;
    let active = this._chunks[this._chunks.length - 1];
    if (active?.sealed && active.rowCount < VISUAL_HISTORY_CHUNK_ROWS) {
      const restored = this._schema.createChunk(active.sequenceStart);
      restored.rowCount = active.rowCount;
      restored.timestamps.set(active.timestamps);
      this._schema.restoreTail(restored, active);
      this._chunks[this._chunks.length - 1] = active = restored;
    } else if (!active || active.sealed) {
      active = this._schema.createChunk(sequence);
      if (this._chunks.length === 0) this._firstChunkId = chunkIdForSequence(sequence);
      this._chunks.push(active);
    }

    const row = chunkOffsetForSequence(sequence);
    active.timestamps[row] = Number.isFinite(timestampMs) ? timestampMs : -Infinity;
    writeRow(active, row);
    active.rowCount += 1;
    active.sealed = active.rowCount === VISUAL_HISTORY_CHUNK_ROWS;
    this._nextSequence += 1;
    this._startSequence = Math.max(this._startSequence, this._nextSequence - this._cap);
    this._dropExpiredChunks();
    this._version += 1;
  }

  resize(capacity) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new RangeError("Invalid history capacity");
    this._cap = capacity;
    if (this.length > capacity) {
      this.discardLeadingRows(this.length - capacity);
      this._version++;
    }
  }

  /** @param {number} count number of leading retained rows to expire */
  discardLeadingRows(count) {
    this._startSequence += Math.min(count, this.length);
    this._dropExpiredChunks();
  }

  /** Locates a retained row: the chunk holding it and its offset inside that chunk. */
  /**
   * Locates a retained row: the chunk holding it and its offset inside that chunk.
   * @param {number} index
   */
  chunkAt(index) {
    const sequence = this._sequenceAt(index);
    if (sequence == null) return null;
    return { chunk: this._chunkForSequence(sequence), row: chunkOffsetForSequence(sequence) };
  }

  /**
   * The chunks a snapshot needs, with the accounting a caller reports through storageStats.
   * Sealed chunks are shared rather than copied -- they can no longer change -- so only the one
   * chunk still being written into is duplicated.
   */
  freezeChunks() {
    const startSequence = this._startSequence;
    const endSequence = this._nextSequence;
    const chunks = [];
    let sharedSealedChunks = 0;
    let copiedTailRows = 0;
    let copiedTailBytes = 0;

    for (const chunk of this._chunks) {
      const chunkEnd = chunk.sequenceStart + chunk.rowCount;
      if (chunkEnd <= startSequence || chunk.sequenceStart >= endSequence) continue;
      if (chunk.sealed) {
        chunks.push(chunk);
        sharedSealedChunks += 1;
      } else {
        const copied = this._schema.cloneChunk(chunk);
        chunks.push(copied);
        copiedTailRows =
          Math.min(chunkEnd, endSequence) - Math.max(chunk.sequenceStart, startSequence);
        copiedTailBytes = this._schema.payloadBytes(copied);
      }
    }

    return {
      chunks,
      startSequence,
      endSequence,
      sharedSealedChunks,
      copiedTailRows,
      copiedTailBytes,
    };
  }

  /**
   * Drops every row. The sequence counter jumps to the next chunk boundary rather than resetting,
   * so a snapshot taken before the clear keeps addressing its own rows unambiguously.
   */
  clear() {
    this._chunks = [];
    const offset = chunkOffsetForSequence(this._nextSequence);
    if (offset !== 0) this._nextSequence += VISUAL_HISTORY_CHUNK_ROWS - offset;
    this._startSequence = this._nextSequence;
    this._firstChunkId = chunkIdForSequence(this._nextSequence);
  }

  /** A live slab shares nothing and copies nothing; the counts exist for parity with a snapshot. */
  storageStats() {
    return {
      chunkCount: this._chunks.length,
      retainedRows: this.length,
      sharedSealedChunks: 0,
      copiedTailRows: 0,
      copiedTailBytes: 0,
    };
  }

  /**
   * @param {number} index
   */
  _sequenceAt(index) {
    if (index < 0 || index >= this.length) return null;
    return this._startSequence + index;
  }

  _chunkForSequence(sequence) {
    return this._chunks[chunkIdForSequence(sequence) - this._firstChunkId];
  }

  _dropExpiredChunks() {
    while (
      this._chunks.length > 0 &&
      // An emptied partial chunk still owns the next sequence and its column offsets.
      this._chunks[0].rowCount === VISUAL_HISTORY_CHUNK_ROWS &&
      this._chunks[0].sequenceStart + this._chunks[0].rowCount <= this._startSequence
    ) {
      this._chunks.shift();
      this._firstChunkId += 1;
    }
  }
}

/**
 * The read-only half of the same storage: the chunks a freeze selected, addressed the same way.
 * A metric adds its own row reader on top.
 */
export class FrozenChunkedHistory {
  constructor({
    chunks,
    startSequence,
    endSequence,
    sharedSealedChunks,
    copiedTailRows,
    copiedTailBytes,
  }) {
    this._chunks = chunks;
    this._startSequence = startSequence;
    this._endSequence = endSequence;
    this._firstChunkId = chunks.length > 0 ? chunkIdForSequence(chunks[0].sequenceStart) : 0;
    this._sharedSealedChunks = sharedSealedChunks;
    this._copiedTailRows = copiedTailRows;
    this._copiedTailBytes = copiedTailBytes;
  }

  get length() {
    return this._endSequence - this._startSequence;
  }

  /** Lifetime sequence number of row 0; it keeps advancing after the ring is full. */
  get retainedStartSequence() {
    return this._startSequence;
  }

  /** A snapshot never changes, so its version is a constant. */
  get version() {
    return 0;
  }

  /**
   * @param {number} index
   */
  timestampAt(index) {
    const found = this.chunkAt(index);
    if (!found) return NaN;
    return found.chunk.timestamps[found.row];
  }

  /**
   * @param {number} index
   */
  chunkAt(index) {
    if (index < 0 || index >= this.length) return null;
    const sequence = this._startSequence + index;
    return {
      chunk: this._chunks[chunkIdForSequence(sequence) - this._firstChunkId],
      row: chunkOffsetForSequence(sequence),
    };
  }

  /** Retire this view without affecting any slab or other snapshot sharing its chunks. */
  release() {
    this._chunks = [];
    this._startSequence = this._endSequence;
    this._sharedSealedChunks = 0;
    this._copiedTailRows = 0;
    this._copiedTailBytes = 0;
  }

  storageStats() {
    return {
      chunkCount: this._chunks.length,
      retainedRows: this.length,
      sharedSealedChunks: this._sharedSealedChunks,
      copiedTailRows: this._copiedTailRows,
      copiedTailBytes: this._copiedTailBytes,
    };
  }
}

/**
 * @param {number} sequence
 */
export function chunkIdForSequence(sequence) {
  return Math.floor(sequence / VISUAL_HISTORY_CHUNK_ROWS);
}

/**
 * @param {number} sequence
 */
export function chunkOffsetForSequence(sequence) {
  return sequence % VISUAL_HISTORY_CHUNK_ROWS;
}

/**
 * The per-chunk fields the core owns; a schema spreads this into its own chunk shape.
 */
export function baseChunk(sequenceStart) {
  return {
    sequenceStart,
    rowCount: 0,
    sealed: false,
    timestamps: new Float64Array(VISUAL_HISTORY_CHUNK_ROWS),
  };
}

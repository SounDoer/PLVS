import { HistoryColumns } from "./HistoryColumns.js";
import { baseChunk, ChunkedHistorySlab, FrozenChunkedHistory } from "./ChunkedHistorySlab.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";
import { PowerOfTwoMinMaxIndex } from "./PowerOfTwoMinMaxIndex.js";
import { RaggedFloatColumn } from "./RaggedFloatColumn.js";

const TIMESTAMP_EPSILON_MS = 1e-6;

function schema(stride, columnsPerBatch) {
  return {
    name: "WaveformBlockHistory",
    createChunk: (sequence) => ({
      ...baseChunk(sequence),
      starts: new Float64Array(VISUAL_HISTORY_CHUNK_ROWS),
      blockMs: new Float64Array(VISUAL_HISTORY_CHUNK_ROWS),
      pairs: new RaggedFloatColumn(VISUAL_HISTORY_CHUNK_ROWS, columnsPerBatch * stride),
    }),
    cloneChunk: (chunk) => ({
      sequenceStart: chunk.sequenceStart,
      rowCount: chunk.rowCount,
      sealed: true,
      timestamps: chunk.timestamps.slice(0, chunk.rowCount),
      starts: chunk.starts.slice(0, chunk.rowCount),
      blockMs: chunk.blockMs.slice(0, chunk.rowCount),
      pairs: chunk.pairs.clone(),
    }),
    payloadBytes: (chunk) =>
      chunk.timestamps.byteLength +
      chunk.starts.byteLength +
      chunk.blockMs.byteLength +
      (chunk.pairs?.byteLength ?? 0),
  };
}

function lowerBound(length, isAtOrAfter) {
  let low = 0;
  let high = length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (isAtOrAfter(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

function accumulate(pairs, first, last, stride, { mins, maxes }) {
  for (let block = first; block < last; block += 1) {
    const base = block * stride;
    for (let channel = 0; channel < mins.length; channel += 1) {
      const i = base + channel * 2;
      mins[channel] = Math.min(mins[channel], pairs[i]);
      maxes[channel] = Math.max(maxes[channel], pairs[i + 1]);
    }
  }
}

function emptyExtrema(channels) {
  return {
    mins: new Array(channels).fill(Infinity),
    maxes: new Array(channels).fill(-Infinity),
  };
}

/** One packed copy of the PCM extrema. Only completed rows enter the index. */
export class WaveformBlockHistory {
  constructor(capacity, channels, blockMs, frozen = null, readWaveform = null) {
    this.readWaveform = readWaveform;
    this.columns = readWaveform
      ? new HistoryColumns(
          (token, times) => readWaveform(token, channels, times),
          !!frozen,
          Math.min(2048, Math.floor(16384 / channels))
        )
      : null;
    this.channels = channels;
    this.stride = channels * 2;
    this.capacity = capacity;
    // Gaps can close a row early. Only the capture clock can tell us which rows to expire.
    const blocks = Math.min(64, Math.ceil(40 / blockMs));
    this.rows =
      frozen?.rows ?? new ChunkedHistorySlab(Number.MAX_SAFE_INTEGER, schema(this.stride, blocks));
    this.index = frozen?.index ?? new PowerOfTwoMinMaxIndex(Number.MAX_SAFE_INTEGER);
    this.tail = frozen?.tail ?? new Float32Array(blocks * this.stride);
    this.used = frozen?.used ?? 0;
    this.tailStart = frozen?.tailStart ?? NaN;
    this.period = frozen?.period ?? blockMs;
    this.cutoff = frozen?.cutoff ?? -Infinity;
  }

  get length() {
    return this.rows.length + Number(this.used > 0);
  }
  get firstMs() {
    if (!this.length) return NaN;
    return Math.max(this.cutoff, this.rows.length ? this._startAt(0) : this.tailStart);
  }

  get latestMs() {
    return this.timestampAt(this.length - 1);
  }

  timestampAt(index) {
    if (index === this.rows.length && this.used)
      return this.tailStart + (this.used / this.stride) * this.period;
    return this.rows.timestampAt(index);
  }

  _sealTail() {
    const pairs = this.tail.subarray(0, this.used);
    const extrema = emptyExtrema(this.channels);
    accumulate(pairs, 0, this.used / this.stride, this.stride, extrema);
    this.index.append(this.index.retainedEndSequence, extrema.mins, extrema.maxes);
    this.rows.appendRow(this.latestMs, (chunk, row) => {
      chunk.starts[row] = this.tailStart;
      chunk.blockMs[row] = this.period;
      chunk.pairs.append(pairs);
      if (this.columns && !row && this.rows._chunks.length > 2) {
        const i = this.rows._chunks.length - 3;
        this.rows._chunks[i] = { ...this.rows._chunks[i], pairs: null };
      }
    });
    this.used = 0;
  }

  _startAt(index) {
    const { chunk, row } = this.rows.chunkAt(index);
    return chunk.starts[row];
  }

  /**
   * @param {import("../ipc/types.js").WaveformBlockBatch} batch
   * @param {number} offsetMs
   * @param {number} retentionMs
   */
  append(batch, offsetMs, retentionMs) {
    if (!(this.rows instanceof ChunkedHistorySlab) || !this.tail.length)
      throw new Error("Cannot append to retired or frozen history");
    const { blockMs } = batch;
    const previousEnd = this.latestMs;
    let startMs = batch.startMs + offsetMs;
    let pairs = batch.pairs;
    if (startMs < previousEnd - TIMESTAMP_EPSILON_MS) {
      // Discard any replayed/overlapping complete blocks at a capture session boundary.
      const overlap = Math.ceil((previousEnd - startMs - TIMESTAMP_EPSILON_MS) / blockMs);
      startMs += overlap * blockMs;
      pairs = Array.isArray(pairs)
        ? pairs.slice(overlap * this.stride)
        : pairs.subarray(overlap * this.stride);
    }
    if (!pairs.length) return;
    // Use tolerance only to detect continuity. Chaining rounded packet ends at 44.1 kHz
    // eventually looks like overlap and would discard a whole block.
    const gap = Math.abs(startMs - previousEnd) > TIMESTAMP_EPSILON_MS;
    if (this.used && (gap || blockMs !== this.period)) this._sealTail();
    for (let offset = 0; offset < pairs.length;) {
      if (!this.used) {
        this.tailStart = startMs + (offset / this.stride) * blockMs;
        this.period = blockMs;
      }
      const count = Math.min(pairs.length - offset, this.tail.length - this.used);
      for (let i = 0; i < count; i++) this.tail[this.used + i] = pairs[offset + i];
      offset += count;
      this.used += count;
      if (this.used === this.tail.length) this._sealTail();
    }
    this.trim(retentionMs);
  }

  trim(retentionMs) {
    if (!Number.isFinite(this.latestMs)) return;
    this.cutoff = Math.max(this.cutoff, this.latestMs - retentionMs);
    if (this.rows.timestampAt(0) <= this.cutoff) {
      this.rows.discardLeadingRows(
        lowerBound(this.rows.length, (index) => this.rows.timestampAt(index) > this.cutoff)
      );
      this.index.discardBefore(this.rows.retainedStartSequence);
    }
  }

  _accumulateRow(index, startMs, endMs, extrema) {
    const { chunk, row } = this.rows.chunkAt(index);
    const start = chunk.starts[row];
    const pairs = chunk.pairs?.at(row) ?? this.columns?.get(start, [start, chunk.timestamps[row]]);
    if (!pairs) return;
    this._accumulateBlocks(start, chunk.blockMs[row], pairs, startMs, endMs, extrema);
  }

  _accumulateBlocks(start, blockMs, pairs, startMs, endMs, extrema) {
    const first = Math.max(0, Math.floor((startMs - start + TIMESTAMP_EPSILON_MS) / blockMs));
    const last = Math.min(
      pairs.length / this.stride,
      Math.ceil((endMs - start - TIMESTAMP_EPSILON_MS) / blockMs)
    );
    if (first >= last) return;
    accumulate(pairs, first, last, this.stride, extrema);
  }

  // Inspect the retained overlap first. A known gap or sample-rate change
  // rules out continuity even if the final PCM block is still in flight.
  continuousBetween(startMs, endMs) {
    if (!this.length) return null;
    const knownStart = Math.max(this.firstMs, startMs);
    const knownEnd = Math.min(this.latestMs, endMs);
    if (!(knownEnd > knownStart)) return null;
    const first = lowerBound(
      this.length,
      (i) => this.timestampAt(i) > knownStart + TIMESTAMP_EPSILON_MS
    );
    let edge = knownStart;
    let period;
    for (let i = first; i < this.length && edge < knownEnd - TIMESTAMP_EPSILON_MS; i++) {
      const found = this.rows.chunkAt(i);
      const start = found ? found.chunk.starts[found.row] : this.tailStart;
      const step = found ? found.chunk.blockMs[found.row] : this.period;
      if (start > edge + TIMESTAMP_EPSILON_MS || (period !== undefined && period !== step))
        return false;
      period = step;
      edge = this.timestampAt(i);
    }
    return knownStart <= startMs + TIMESTAMP_EPSILON_MS && knownEnd >= endMs - TIMESTAMP_EPSILON_MS
      ? true
      : null;
  }

  /** Extrema of all PCM blocks intersecting the half-open time interval [startMs, endMs). */
  queryRange(startMs, endMs, channels = this.channels) {
    startMs = Math.max(startMs, this.cutoff);
    if (!(endMs > startMs) || !this.length) return null;
    const result = this._queryRows(startMs, endMs, channels);
    if (
      !this.used ||
      endMs <= this.tailStart + TIMESTAMP_EPSILON_MS ||
      startMs >= this.latestMs - TIMESTAMP_EPSILON_MS
    )
      return result;
    const extrema = result ?? emptyExtrema(Math.min(channels, this.channels));
    this._accumulateBlocks(
      this.tailStart,
      this.period,
      this.tail.subarray(0, this.used),
      startMs,
      endMs,
      extrema
    );
    return extrema;
  }

  _queryRows(startMs, endMs, channels) {
    const total = this.rows.length;
    const first = lowerBound(
      total,
      (i) => this.rows.timestampAt(i) > startMs + TIMESTAMP_EPSILON_MS
    );
    const end = lowerBound(total, (i) => this._startAt(i) >= endMs - TIMESTAMP_EPSILON_MS);
    if (end <= first) return null;

    const firstWhole = first + Number(this._startAt(first) < startMs - TIMESTAMP_EPSILON_MS);
    const endWhole = end - Number(this.rows.timestampAt(end - 1) > endMs + TIMESTAMP_EPSILON_MS);
    if (firstWhole >= endWhole) {
      const extrema = emptyExtrema(Math.min(channels, this.channels));
      for (let i = first; i < end; i += 1) this._accumulateRow(i, startMs, endMs, extrema);
      return extrema;
    }

    const base = this.rows.retainedStartSequence;
    const extrema = this.index.queryRange(base + firstWhole, base + endWhole - 1, (sequence) => {
      const raw = emptyExtrema(this.channels);
      this._accumulateRow(sequence - base, -Infinity, Infinity, raw);
      return raw;
    });
    if (first < firstWhole) this._accumulateRow(first, startMs, endMs, extrema);
    if (endWhole < end) this._accumulateRow(endWhole, startMs, endMs, extrema);
    return extrema;
  }

  freeze() {
    return new WaveformBlockHistory(
      this.capacity,
      this.channels,
      1,
      {
        rows: new FrozenChunkedHistory(this.rows.freezeChunks()),
        index: this.index.freeze(),
        tail: this.tail.slice(0, this.used),
        used: this.used,
        tailStart: this.tailStart,
        period: this.period,
        cutoff: this.cutoff,
      },
      this.readWaveform
    );
  }

  release() {
    this.used = 0;
    this.tail = new Float32Array(0);
    this.columns?.release();
    this.rows.release?.();
    this.index.release?.();
  }
}

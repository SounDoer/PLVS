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
      chunk.pairs.byteLength,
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

/** One packed copy of the PCM extrema. The index only summarizes complete batches. */
export class WaveformBlockHistory {
  constructor(capacity, channels, blockMs, frozen = null) {
    this.channels = channels;
    this.stride = channels * 2;
    this.rows =
      frozen?.rows ??
      new ChunkedHistorySlab(capacity, schema(this.stride, Math.min(64, Math.ceil(48 / blockMs))));
    this.index = frozen?.index ?? new PowerOfTwoMinMaxIndex(capacity);
  }

  get capacity() {
    return this.rows.capacity;
  }
  get length() {
    return this.rows.length;
  }
  get firstMs() {
    return this.length ? this._startAt(0) : NaN;
  }

  get latestMs() {
    return this.rows.timestampAt(this.rows.length - 1);
  }

  timestampAt(index) {
    return this.rows.timestampAt(index);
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
    if (Math.abs(startMs - previousEnd) <= TIMESTAMP_EPSILON_MS) startMs = previousEnd;
    const endMs = startMs + (pairs.length / this.stride) * blockMs;
    const extrema = emptyExtrema(this.channels);
    accumulate(pairs, 0, pairs.length / this.stride, this.stride, extrema);
    this.index.append(this.index.retainedEndSequence, extrema.mins, extrema.maxes);
    this.rows.appendRow(endMs, (chunk, row) => {
      chunk.starts[row] = startMs;
      chunk.blockMs[row] = blockMs;
      chunk.pairs.append(pairs);
    });
    const cutoff = endMs - retentionMs;
    if (this.rows.timestampAt(0) <= cutoff) {
      this.rows.discardLeadingRows(
        lowerBound(this.rows.length, (index) => this.rows.timestampAt(index) > cutoff)
      );
    }
  }

  _accumulateRow(index, startMs, endMs, extrema) {
    const { chunk, row } = this.rows.chunkAt(index);
    const start = chunk.starts[row];
    const blockMs = chunk.blockMs[row];
    const pairs = chunk.pairs.at(row);
    const first = Math.max(0, Math.floor((startMs - start + TIMESTAMP_EPSILON_MS) / blockMs));
    const last = Math.min(
      pairs.length / this.stride,
      Math.ceil((endMs - start - TIMESTAMP_EPSILON_MS) / blockMs)
    );
    if (first >= last) return;
    accumulate(pairs, first, last, this.stride, extrema);
  }

  /** Extrema of all PCM blocks intersecting the half-open time interval [startMs, endMs). */
  queryRange(startMs, endMs, channels = this.channels) {
    if (!(endMs > startMs) || !this.length) return null;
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
    return new WaveformBlockHistory(this.capacity, this.channels, 1, {
      rows: new FrozenChunkedHistory(this.rows.freezeChunks()),
      index: this.index.freeze(),
    });
  }

  release() {
    this.rows.release?.();
    this.index.release?.();
  }
}

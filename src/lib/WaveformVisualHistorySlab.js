import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";
import { ChunkedHistorySlab, FrozenChunkedHistory, baseChunk } from "./ChunkedHistorySlab.js";

export const SPATIAL_BAND_COUNT = 30;
const FIELDS = [
  "waveformMin",
  "waveformMax",
  "dominantFrequencyHz",
  "spectralCentroidHz",
  "tonality",
];

/**
 * @param {number} channelCount
 */
function schema(channelCount) {
  return {
    name: "WaveformVisualHistorySlab",
    createChunk: baseChunk,
    cloneChunk: (chunk) => {
      const copy = {
        sequenceStart: chunk.sequenceStart,
        rowCount: chunk.rowCount,
        sealed: true,
        timestamps: chunk.timestamps.slice(0, chunk.rowCount),
      };
      for (const field of FIELDS) {
        if (chunk[field]) copy[field] = chunk[field].slice(0, chunk.rowCount * channelCount);
      }
      if (chunk.spatialBands)
        copy.spatialBands = chunk.spatialBands.slice(
          0,
          chunk.rowCount * channelCount * SPATIAL_BAND_COUNT
        );
      return copy;
    },
    payloadBytes: (
      /** @type {{ [x: string]: { byteLength: number; }; timestamps: { byteLength: any; }; }} */ chunk
    ) =>
      (chunk.spatialBands?.byteLength ?? 0) +
      chunk.timestamps.byteLength +
      FIELDS.reduce((total, field) => total + (chunk[field]?.byteLength ?? 0), 0),
  };
}

/**
 * @param {number} row
 * @param {number} channelCount
 */
function rowFrom(chunk, row, channelCount) {
  const first = row * channelCount;
  const last = first + channelCount;
  const result = { timestampMs: chunk.timestamps[row] };
  for (const field of FIELDS)
    result[field] = chunk[field]?.subarray(first, last) ?? new Float32Array(channelCount);
  const spatialOffset = first * SPATIAL_BAND_COUNT;
  if (chunk.spatialBands?.[spatialOffset]) {
    result.spatialBands = chunk.spatialBands.subarray(spatialOffset, last * SPATIAL_BAND_COUNT);
  }
  return result;
}

function detailedStats(base, channelCount) {
  return { ...base, channelCount, valueArrayType: "Float32Array" };
}

export class WaveformVisualHistorySlab extends ChunkedHistorySlab {
  /**
   * @param {number} capacity
   */
  constructor(capacity, channelCount) {
    if (!Number.isInteger(channelCount) || channelCount < 0) {
      throw new RangeError("WaveformVisualHistorySlab channelCount must be non-negative");
    }
    super(capacity, schema(channelCount));
    this._channelCount = channelCount;
  }

  get channelCount() {
    return this._channelCount;
  }

  push(value) {
    this.appendRow(value?.timestampMs, (chunk, row) => {
      const first = row * this._channelCount;
      const bands = value?.spatialBands;
      const stride = this._channelCount * SPATIAL_BAND_COUNT;
      if (stride && bands?.length === stride) {
        chunk.spatialBands ??= new Uint8Array(VISUAL_HISTORY_CHUNK_ROWS * stride);
        chunk.spatialBands.set(bands, row * stride);
      }
      for (const field of FIELDS) {
        const source = value?.[field];
        // Live extrema travel in waveform blocks. Missing columns read as
        // zeros until a row actually supplies data for this chunk.
        if (!source?.length) continue;
        chunk[field] ??= new Float32Array(VISUAL_HISTORY_CHUNK_ROWS * this._channelCount);
        for (let channel = 0; channel < this._channelCount; channel += 1) {
          chunk[field][first + channel] = Number.isFinite(source[channel]) ? source[channel] : 0;
        }
      }
    });
  }

  /**
   * @param {number} index
   */
  at(index) {
    const found = this.chunkAt(index);
    return found ? rowFrom(found.chunk, found.row, this._channelCount) : undefined;
  }

  /**
   * @param {number} index
   */
  rowAt(index) {
    return this.at(index);
  }

  toArray() {
    return Array.from({ length: this.length }, (_, index) => this.at(index));
  }

  freeze() {
    return new FrozenWaveformVisualHistory({
      channelCount: this._channelCount,
      ...this.freezeChunks(),
    });
  }

  storageStats() {
    return detailedStats(super.storageStats(), this._channelCount);
  }
}

export class FrozenWaveformVisualHistory extends FrozenChunkedHistory {
  /** @param {{ channelCount: any } & ConstructorParameters<typeof FrozenChunkedHistory>[0]} options */
  constructor({ channelCount, ...storage }) {
    super(storage);
    this._channelCount = channelCount;
  }

  /**
   * @param {number} index
   */
  rowAt(index) {
    const found = this.chunkAt(index);
    return found ? rowFrom(found.chunk, found.row, this._channelCount) : undefined;
  }

  at(index) {
    return this.rowAt(index);
  }

  storageStats() {
    return detailedStats(super.storageStats(), this._channelCount);
  }
}

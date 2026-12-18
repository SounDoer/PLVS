import { DecayFollowers } from "../math/peakDecay.js";
import { polarDecay } from "../math/maxHold.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";
import {
  ChunkedHistorySlab,
  FrozenChunkedHistory,
  baseChunk,
  chunkOffsetForSequence,
} from "./ChunkedHistorySlab.js";
import { decodeNormalized, encodeNormalized } from "./packedHistoryCodecs.js";
import {
  POLAR_LEVEL_BIN_COUNT,
  accumulatePairSourceIntoBins,
  smoothPolarBins,
} from "../math/vectorscopePolarMath.js";

function copyDecay(state) {
  return { time: state.time, values: state.values.slice(), until: state.until.slice() };
}

function decayCheckpoint(slab, index) {
  const found = slab.chunkAt(index);
  if (!found) return null;
  const { chunk, row } = found;
  const first = index - row;
  let state = chunk.polarDecayStart ? copyDecay(chunk.polarDecayStart) : null;
  // The first retained row may be mid-chunk. Carry its original timer state
  // forward just as the next chunk does, without exposing expired samples.
  if (first < 0) {
    const bins = new Float64Array(POLAR_LEVEL_BIN_COUNT);
    for (let i = 0; i < -first; i++) {
      const time = chunk.timestamps[i];
      if (!Number.isFinite(time)) continue;
      accumulatePackedPairs(chunk, i, slab._pairValueCount, bins.fill(0));
      state = polarDecay(state, smoothPolarBins(bins), time);
    }
  }
  return { first: Math.max(0, first), state };
}

function mergeMax(target, source) {
  for (let index = 0; index < target.length; index += 1) {
    if (source[index] > target[index]) target[index] = source[index];
  }
}

/**
 * @param {number} row
 * @param {number} pairValueCount
 */
function accumulatePackedPairs(chunk, row, pairValueCount, peak) {
  const offset = row * pairValueCount;
  accumulatePairSourceIntoBins(
    pairValueCount,
    (index) => Math.fround(decodeNormalized(chunk.pairs[offset + index]) ?? 0),
    peak,
    POLAR_LEVEL_BIN_COUNT
  );
}

/**
 * @param {number} pairValueCount
 */
function chunkSchema(pairValueCount) {
  return {
    name: "VectorscopeHistorySlab",
    createChunk: (sequenceStart) => ({
      ...baseChunk(sequenceStart),
      pairs: new Int16Array(VISUAL_HISTORY_CHUNK_ROWS * pairValueCount),
      polarMax: new Float64Array(POLAR_LEVEL_BIN_COUNT),
      correlation: new Float64Array(VISUAL_HISTORY_CHUNK_ROWS),
    }),
    cloneChunk: (chunk) => ({
      sequenceStart: chunk.sequenceStart,
      rowCount: chunk.rowCount,
      sealed: true,
      timestamps: chunk.timestamps.slice(0, chunk.rowCount),
      pairs: chunk.pairs.slice(0, chunk.rowCount * pairValueCount),
      polarMax: chunk.polarMax.slice(),
      polarDecayStart: chunk.polarDecayStart,
      correlation: chunk.correlation.slice(0, chunk.rowCount),
    }),
    payloadBytes: (
      /** @type {{ timestamps: { byteLength: any; }; pairs: { byteLength: any; }; polarMax: { byteLength: any; }; correlation: { byteLength: any; }; }} */ chunk
    ) =>
      chunk.timestamps.byteLength +
      chunk.pairs.byteLength +
      chunk.polarMax.byteLength +
      chunk.correlation.byteLength,
  };
}

/**
 * @param {number} retainedStartSequence
 * @param {number} retainedEndSequence
 * @param {number} index
 */
function polarMaxHoldInChunks(
  chunks,
  retainedStartSequence,
  retainedEndSequence,
  index,
  pairValueCount
) {
  const length = retainedEndSequence - retainedStartSequence;
  if (index < 0 || index >= length) return null;
  const queryEndSequence = retainedStartSequence + index + 1;
  const peak = new Float64Array(POLAR_LEVEL_BIN_COUNT);

  for (const chunk of chunks) {
    const chunkEndSequence = chunk.sequenceStart + chunk.rowCount;
    const firstSequence = Math.max(retainedStartSequence, chunk.sequenceStart);
    const endSequence = Math.min(queryEndSequence, chunkEndSequence);
    if (firstSequence >= endSequence) continue;
    if (firstSequence === chunk.sequenceStart && endSequence === chunkEndSequence) {
      mergeMax(peak, chunk.polarMax);
      continue;
    }
    for (let sequence = firstSequence; sequence < endSequence; sequence += 1) {
      accumulatePackedPairs(chunk, chunkOffsetForSequence(sequence), pairValueCount, peak);
    }
  }
  return smoothPolarBins(peak);
}

/**
 * @param {number} row
 * @param {number} pairValueCount
 */
function rowFrom(chunk, row, pairValueCount) {
  const offset = row * pairValueCount;
  const packedPairs = chunk.pairs.subarray(offset, offset + pairValueCount);
  let pairs;
  return {
    packedPairs,
    get pairs() {
      pairs ??= Float32Array.from(packedPairs, (value) => decodeNormalized(value) ?? 0);
      return pairs;
    },
    /**
     * @param {number} index
     */
    pairAt(index) {
      return index >= 0 && index < pairValueCount
        ? decodeNormalized(packedPairs[index])
        : undefined;
    },
    correlation: chunk.correlation[row],
    timestampMs: chunk.timestamps[row],
  };
}

function packedStorageStats(base) {
  return {
    ...base,
    valueArrayType: "Int16Array",
    bytesPerValue: Int16Array.BYTES_PER_ELEMENT,
  };
}

export class VectorscopeHistorySlab extends ChunkedHistorySlab {
  /**
   * @param {number} capacity
   * @param {number} pairValueCount
   */
  constructor(capacity, pairValueCount, archive = false) {
    if (pairValueCount <= 0) {
      throw new RangeError("VectorscopeHistorySlab pairValueCount must be > 0");
    }
    super(capacity, chunkSchema(pairValueCount));
    this._archive = archive;
    this._pairValueCount = pairValueCount;
    this._polarRow = new Float64Array(POLAR_LEVEL_BIN_COUNT);
    this._decay = null;
    this.decayFollowers = new DecayFollowers();
  }

  get pairValueCount() {
    return this._pairValueCount;
  }

  polarDecayCheckpoint(index) {
    return decayCheckpoint(this, index);
  }

  get polarBinCount() {
    return POLAR_LEVEL_BIN_COUNT;
  }

  clear() {
    super.clear();
    this._decay = null;
    this.decayFollowers = new DecayFollowers();
  }

  matchesPairValueCount(pairValueCount) {
    return this._pairValueCount === pairValueCount;
  }

  push({ pairs, correlation, timestampMs }) {
    if (!pairs?.length) return;
    if (!this.matchesPairValueCount(pairs.length)) {
      throw new RangeError("VectorscopeHistorySlab cannot store rows with a different pair count");
    }

    this.decayFollowers.beforeAppend(this);
    this.appendRow(timestampMs, (chunk, row) => {
      if (this._archive && row === 0 && this._chunks.length > 2) {
        const i = this._chunks.length - 3;
        this._chunks[i] = { ...this._chunks[i], archived: true, pairs: null };
      }
      const offset = row * this._pairValueCount;
      for (let index = 0; index < this._pairValueCount; index += 1) {
        chunk.pairs[offset + index] = encodeNormalized(pairs[index]);
      }
      const bins = this._polarRow.fill(0);
      accumulatePackedPairs(chunk, row, this._pairValueCount, bins);
      mergeMax(chunk.polarMax, bins);
      // Immutable across retention changes and shared with frozen tails.
      if (row === 0 && this._decay) chunk.polarDecayStart = copyDecay(this._decay);
      if (Number.isFinite(timestampMs))
        this._decay = polarDecay(this._decay, smoothPolarBins(bins), timestampMs);
      chunk.correlation[row] = Number.isFinite(correlation) ? correlation : -Infinity;
    });
  }

  /**
   * @param {number} index
   */
  at(index) {
    const found = this.chunkAt(index);
    if (!found) return undefined;
    return found.chunk.archived ? undefined : rowFrom(found.chunk, found.row, this._pairValueCount);
  }

  /**
   * @param {number} index
   */
  rowAt(index) {
    return this.at(index);
  }

  polarMaxHoldAt(index) {
    return polarMaxHoldInChunks(
      this._chunks,
      this._startSequence,
      this._nextSequence,
      index,
      this._pairValueCount
    );
  }

  toArray() {
    const out = new Array(this.length);
    for (let i = 0; i < this.length; i += 1) {
      out[i] = this.at(i);
    }
    return out;
  }

  freeze() {
    return new FrozenVectorscopeHistory({
      pairValueCount: this._pairValueCount,
      ...this.freezeChunks(),
    });
  }

  storageStats() {
    return packedStorageStats(super.storageStats());
  }
}

export class FrozenVectorscopeHistory extends FrozenChunkedHistory {
  restoreChunk(stored) {
    const count = this._pairValueCount;
    const chunk = { ...stored, archived: false, pairs: new Int16Array(stored.rowCount * count) };
    return {
      chunk,
      write(row, entry) {
        if (entry?.pairs?.length !== count) return false;
        for (let i = 0; i < count; i++)
          chunk.pairs[row * count + i] = encodeNormalized(entry.pairs[i]);
        return true;
      },
    };
  }

  /** @param {{ pairValueCount: any } & ConstructorParameters<typeof FrozenChunkedHistory>[0]} options */
  constructor({ pairValueCount, ...storage }) {
    super(storage);
    this._pairValueCount = pairValueCount;
  }

  polarDecayCheckpoint(index) {
    return decayCheckpoint(this, index);
  }

  get polarBinCount() {
    return POLAR_LEVEL_BIN_COUNT;
  }

  /**
   * @param {number} index
   */
  rowAt(index) {
    const found = this.chunkAt(index);
    if (!found) return undefined;
    return found.chunk.archived ? undefined : rowFrom(found.chunk, found.row, this._pairValueCount);
  }

  /**
   * @param {number} index
   */
  polarMaxHoldAt(index) {
    return polarMaxHoldInChunks(
      this._chunks,
      this._startSequence,
      this._endSequence,
      index,
      this._pairValueCount
    );
  }

  storageStats() {
    return packedStorageStats(super.storageStats());
  }
}

import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";
import { ChunkedHistorySlab, FrozenChunkedHistory, baseChunk } from "./ChunkedHistorySlab.js";
import { CHANNEL_ROLES } from "../math/channelLayoutTable.js";
import { RaggedFloatColumn } from "./RaggedFloatColumn.js";

/** Plain numeric fields of one audio snap, one Float32 column each. */
const SCALAR_FIELDS = /** @type {const} */ ([
  "momentary",
  "shortTerm",
  "mMax",
  "stMax",
  "integrated",
  "lra",
  "dialogueIntegrated",
  "dialogueLra",
  "truePeakL",
  "truePeakR",
  "tpMax",
  "samplePeak",
  "tpL",
  "tpR",
  "sampleL",
  "sampleR",
  "samplePeakMaxL",
  "samplePeakMaxR",
  "correlation",
  "sideToMidDb",
  "vectorscopePairX",
  "vectorscopePairY",
]);
/** Per-channel fields, whose length follows the device and so is stored ragged. */
const CHANNEL_FIELDS = /** @type {const} */ ([
  "peakDb",
  "rmsDb",
  "truePeakMaxByChannel",
  "samplePeakMaxByChannel",
]);
const ROLE_INDEX = new Map(CHANNEL_ROLES.map((role, index) => [role.id, index]));

function createChunk(sequenceStart) {
  const chunk = baseChunk(sequenceStart);
  for (const field of SCALAR_FIELDS) chunk[field] = new Float32Array(VISUAL_HISTORY_CHUNK_ROWS);
  // Absent reads back as null rather than 0, so it needs a NaN-carrying column of its own.
  chunk.dialoguePercent = new Float32Array(VISUAL_HISTORY_CHUNK_ROWS);
  chunk.precisionLimited = new Uint8Array(VISUAL_HISTORY_CHUNK_ROWS);
  chunk.dialogueActiveNow = new Uint8Array(VISUAL_HISTORY_CHUNK_ROWS);
  chunk.loudnessLayoutKnown = new Uint8Array(VISUAL_HISTORY_CHUNK_ROWS);
  chunk.autoChannelRoles = new RaggedFloatColumn(VISUAL_HISTORY_CHUNK_ROWS, 2, 0);
  for (const field of CHANNEL_FIELDS) {
    // Values are in dB: silence arrives as -Infinity and must read back as -Infinity, not 0 dBFS.
    chunk[field] = new RaggedFloatColumn(VISUAL_HISTORY_CHUNK_ROWS, 2, -Infinity);
  }
  return chunk;
}

function cloneChunk(chunk) {
  const copy = {
    sequenceStart: chunk.sequenceStart,
    rowCount: chunk.rowCount,
    sealed: true,
    timestamps: chunk.timestamps.slice(0, chunk.rowCount),
    dialoguePercent: chunk.dialoguePercent.slice(0, chunk.rowCount),
    precisionLimited: chunk.precisionLimited.slice(0, chunk.rowCount),
    dialogueActiveNow: chunk.dialogueActiveNow.slice(0, chunk.rowCount),
    loudnessLayoutKnown: chunk.loudnessLayoutKnown.slice(0, chunk.rowCount),
    autoChannelRoles: chunk.autoChannelRoles.clone(),
  };
  for (const field of SCALAR_FIELDS) copy[field] = chunk[field].slice(0, chunk.rowCount);
  for (const field of CHANNEL_FIELDS) copy[field] = chunk[field].clone();
  return copy;
}

function payloadBytes(chunk) {
  if (chunk.archived) return chunk.timestamps.byteLength;
  let bytes =
    chunk.timestamps.byteLength +
    chunk.dialoguePercent.byteLength +
    chunk.precisionLimited.byteLength +
    chunk.dialogueActiveNow.byteLength +
    chunk.loudnessLayoutKnown.byteLength +
    chunk.autoChannelRoles.byteLength;
  for (const field of SCALAR_FIELDS) bytes += chunk[field].byteLength;
  for (const field of CHANNEL_FIELDS) bytes += chunk[field].byteLength;
  return bytes;
}

const SCHEMA = { name: "AudioSnapHistorySlab", createChunk, cloneChunk, payloadBytes };

/**
 * @param {number} row
 */
function rowFrom(chunk, row) {
  if (chunk.archived) return undefined;
  const result = { timestampMs: chunk.timestamps[row] };
  for (const field of SCALAR_FIELDS) result[field] = chunk[field][row];
  const percent = chunk.dialoguePercent[row];
  result.dialoguePercent = Number.isNaN(percent) ? null : percent;
  if (chunk.precisionLimited[row]) result.precisionLimited = chunk.precisionLimited[row];
  result.dialogueActiveNow = chunk.dialogueActiveNow[row] === 1;
  result.loudnessLayoutKnown = chunk.loudnessLayoutKnown[row] === 1;
  const roles = chunk.autoChannelRoles.at(row);
  result.autoChannelRoles =
    roles.length > 0 ? Array.from(roles, (index) => CHANNEL_ROLES[index]?.id ?? "generic") : null;
  // Materialise as a plain Array, not the Float32Array subarray RaggedFloatColumn.at() returns:
  // buildAudioSnap's peakDb/rmsDb are plain Arrays, and several downstream readers (App.jsx,
  // peakChannelMath.js, VectorscopePanel.jsx, statsCatalog.js) gate on Array.isArray. This
  // allocation happens per read (one small array per frame at a single index), not per retained
  // row, so it costs nothing against this module's goal of keeping retained rows off the GC heap.
  for (const field of CHANNEL_FIELDS) result[field] = Array.from(chunk[field].at(row));
  return result;
}

/** Packed storage for the audio-snap column of the scalar history. */
export class AudioSnapHistorySlab extends ChunkedHistorySlab {
  /**
   * @param {number} capacity
   */
  constructor(capacity, archive = false) {
    super(capacity, SCHEMA);
    this.archive = archive;
  }

  /**
   * `snap` is expected to be `buildAudioSnap`'s output (`src/lib/FrameIntake.js`), where every
   * scalar field is already a number -- per-field defaults (e.g. `dialogueLra` falling back to
   * `-Infinity`,
   * `vectorscopePairY` to 1) are `buildAudioSnap`'s job, not this one. The `-Infinity` written here
   * for a non-number field is a storage sentinel for a malformed row, not a per-field default.
   */
  /**
   * `snap` is expected to be `buildAudioSnap`'s output (`src/lib/FrameIntake.js`), where every
   * scalar field is already a number -- per-field defaults (e.g. `dialogueLra` falling back to
   * `-Infinity`,
   * `vectorscopePairY` to 1) are `buildAudioSnap`'s job, not this one. The `-Infinity` written here
   * for a non-number field is a storage sentinel for a malformed row, not a per-field default.
   * @param {number} timestampMs
   */
  push(snap, timestampMs) {
    this.appendRow(
      timestampMs,
      (
        /** @type {Record<(typeof SCALAR_FIELDS)[number], Float32Array> & Record<(typeof CHANNEL_FIELDS)[number] | "autoChannelRoles", RaggedFloatColumn> & {dialoguePercent: Float32Array, dialogueActiveNow: Uint8Array, precisionLimited: Uint8Array, loudnessLayoutKnown: Uint8Array}} */ chunk,
        row
      ) => {
        for (const field of SCALAR_FIELDS) {
          const value = snap?.[field];
          chunk[field][row] = typeof value === "number" ? value : -Infinity;
        }
        chunk.dialoguePercent[row] = Number.isFinite(snap?.dialoguePercent)
          ? snap.dialoguePercent
          : Number.NaN;
        chunk.precisionLimited[row] = snap?.precisionLimited ?? 0;
        chunk.dialogueActiveNow[row] = snap?.dialogueActiveNow ? 1 : 0;
        chunk.loudnessLayoutKnown[row] = snap?.loudnessLayoutKnown === false ? 0 : 1;
        chunk.autoChannelRoles.append(
          snap?.autoChannelRoles?.map((role) => ROLE_INDEX.get(role) ?? 0) ?? []
        );
        for (const field of CHANNEL_FIELDS) chunk[field].append(snap?.[field]);
      }
    );
    if (this.archive && this._chunks.length > 2) {
      const index = this._chunks.length - 3;
      const old = this._chunks[index];
      if (!old.archived)
        this._chunks[index] = {
          archived: true,
          sequenceStart: old.sequenceStart,
          rowCount: old.rowCount,
          sealed: true,
          timestamps: old.timestamps,
        };
    }
  }

  /**
   * @param {number} index
   */
  at(index) {
    const found = this.chunkAt(index);
    return found ? rowFrom(found.chunk, found.row) : undefined;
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
    return new FrozenAudioSnapHistory(this.freezeChunks());
  }

  storageStats() {
    return { ...super.storageStats(), copiedReferences: 0 };
  }
}

export class FrozenAudioSnapHistory extends FrozenChunkedHistory {
  details = null;
  /**
   * @param {number} index
   */
  rowAt(index) {
    const found = this.chunkAt(index);
    if (found?.chunk.archived) return this.details?.sample(this, index, "audio");
    return found ? rowFrom(found.chunk, found.row) : undefined;
  }

  /**
   * @param {number} index
   */
  at(index) {
    return this.rowAt(index);
  }

  toArray() {
    return Array.from({ length: this.length }, (_, index) => this.at(index));
  }

  storageStats() {
    return { ...super.storageStats(), copiedReferences: 0 };
  }
}

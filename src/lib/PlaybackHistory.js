import { summarizePlayback } from "./levelMeterPlaybackMax.js";
import { ChunkedHistorySlab, FrozenChunkedHistory, baseChunk } from "./ChunkedHistorySlab.js";
import { VISUAL_HISTORY_CHUNK_ROWS as ROWS } from "./historyChunkConfig.js";
import { RaggedFloatColumn } from "./RaggedFloatColumn.js";

// Keep meter-rate observations separate from 100 ms loudness rows. A transient
// between two ticks must enter the prefix at its own time, never at the earlier tick.
const schema = {
  name: "PlaybackHistory",
  createChunk(sequenceStart) {
    return {
      ...baseChunk(sequenceStart),
      momentary: new Float32Array(ROWS),
      shortTerm: new Float32Array(ROWS),
      peakDb: new RaggedFloatColumn(ROWS, 2, -Infinity),
      rmsDb: new RaggedFloatColumn(ROWS, 2, -Infinity),
    };
  },
  cloneChunk(c) {
    return {
      ...c,
      sealed: true,
      timestamps: c.timestamps.slice(0, c.rowCount),
      momentary: c.momentary.slice(0, c.rowCount),
      shortTerm: c.shortTerm.slice(0, c.rowCount),
      peakDb: c.peakDb.clone(),
      rmsDb: c.rmsDb.clone(),
    };
  },
  payloadBytes(c) {
    if (c.summary) return c.timestamps.byteLength;
    return (
      c.timestamps.byteLength +
      c.momentary.byteLength +
      c.shortTerm.byteLength +
      c.peakDb.byteLength +
      c.rmsDb.byteLength
    );
  },
};

function playbackRow(chunk, row) {
  return {
    peakDb: Array.from(chunk.peakDb.at(row)),
    rmsDb: Array.from(chunk.rmsDb.at(row)),
    momentary: chunk.momentary[row],
    shortTerm: chunk.shortTerm[row],
  };
}
class FrozenPlayback extends FrozenChunkedHistory {
  details = null;
  summaryAt(index, through) {
    const part = this.chunkAt(index);
    return part?.row === 0 && index + part.chunk.rowCount <= through + 1
      ? part.chunk.summary
      : null;
  }
  /** @param {number} index */
  rowAt(index) {
    const found = this.chunkAt(index);
    if (!found) return undefined;
    const { chunk, row } = found;
    return chunk.summary ? this.details?.sample(this, index, "playback") : playbackRow(chunk, row);
  }
}

export class PlaybackHistory extends ChunkedHistorySlab {
  constructor(histMaxSamples, archive = false) {
    // Native meter frames are at least 16 ms apart. Bound equal-time bursts too.
    super(histMaxSamples * 7 + 1, schema);
    this.archive = archive;
    this.histMaxSamples = histMaxSamples;
  }

  resizeWindow(histMaxSamples, oldestMs) {
    this.histMaxSamples = histMaxSamples;
    this.resize(histMaxSamples * 7 + 1);
    this.trim(oldestMs);
  }

  push(frame, time, oldestMs) {
    this.appendRow(time, (c, i) => {
      if (this.archive && !i && this._chunks.length > 2) {
        const index = this._chunks.length - 3;
        const old = this._chunks[index];
        const { rowCount, sequenceStart, timestamps } = old;
        const summary = summarizePlayback(timestamps, (j) => playbackRow(old, j));
        this._chunks[index] = { rowCount, sequenceStart, timestamps, summary, sealed: true };
      }
      c.peakDb.append(frame.peakDb);
      c.rmsDb.append(frame.rmsDb);
      c.momentary[i] = frame.lufsMomentary ?? -Infinity;
      c.shortTerm[i] = frame.lufsShortTerm ?? -Infinity;
    });
    this.trim(oldestMs);
  }

  trim(oldestMs) {
    let count = 0;
    while (count < this.length && this.timestampAt(count) < oldestMs) count++;
    if (count) this.discardLeadingRows(count);
  }

  freeze() {
    return new FrozenPlayback(this.freezeChunks());
  }
}

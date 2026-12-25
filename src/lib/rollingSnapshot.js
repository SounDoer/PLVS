import { LoudnessHistorySlab } from "./LoudnessHistorySlab.js";
import { LoudnessHistoryIndex } from "../math/loudnessHistoryIndex.js";
import { ChannelMetadataHistory } from "./ChannelMetadataHistory.js";
import { SparseHistoryMarkers } from "./SparseHistoryMarkers.js";
import { chunkIdForSequence } from "./ChunkedHistorySlab.js";
import { ChunkedSequence } from "./ChunkedSequence.js";

function before(view, time) {
  let lo = 0,
    hi = view.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (view.timestampAt(mid) < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// These private arrays belong to the new frozen view. The sealed chunks
// themselves remain shared. Do not ask archivedVisuals to restore a chunk
// completely outside the selected interval.
function retain(view, skip) {
  if (!skip) return;
  view._startSequence += skip;
  while (
    view._chunks.length &&
    view._chunks[0].sequenceStart + view._chunks[0].rowCount <= view._startSequence
  )
    view._chunks.shift();
  if (view._chunks.length && "_firstChunkId" in view)
    view._firstChunkId = chunkIdForSequence(view._chunks[0].sequenceStart);
}

// A 600 s inclusive cut can contain 6,001 meter ticks. The Live ring shows
// 6,000. Keep the single displaced checkpoint without changing Live capacity.
// Reindex scalar rows only if their two boundaries differ. Archived per-channel
// details continue to use the original reader and the selected token.
function alignMeters(source, start, extra) {
  const skip = before(source.loudness, start);
  const leading = extra?.row.timestampMs >= start ? 1 : 0;
  if (!skip && !leading) return;
  const length = source.loudness.length - skip + leading;
  const capacity = Math.max(1, length);
  const loudness = new LoudnessHistorySlab(capacity);
  const index = new LoudnessHistoryIndex(capacity);
  const corr = new ChunkedSequence(capacity);
  const labels = new ChannelMetadataHistory(capacity);
  const markers = new SparseHistoryMarkers(capacity);
  const changes = new Map(
    source.frequencyMarkerIndex
      .query(skip, source.loudness.length - 1)
      .map((m) => [m.logicalIndex, m.marker])
  );
  for (let i = skip - leading; i < source.loudness.length; i++) {
    const row = i < skip ? extra.row : source.loudness.rowAt(i);
    loudness.push(row);
    index.append(row);
    corr.push(i < skip ? extra.corr : source.corr.at(i));
    labels.push(i < skip ? extra.labels : source.channelMetadata.at(i));
    markers.push(i < skip ? extra.marker : changes.get(i));
  }
  const original = source.audio;
  source.loudness = loudness.freeze();
  source.loudnessDisplayIndex = index.freeze();
  source.corr = corr.freeze();
  source.channelMetadata = labels.freeze();
  source.frequencyMarkerIndex = markers.freeze();
  const times = source.loudness;
  source.audio = {
    length,
    version: 0,
    retainedStartSequence: 0,
    details: null,
    toArray() {
      return Array.from({ length }, (_, i) => this.rowAt(i));
    },
    timestampAt: (i) => times.timestampAt(i),
    rowAt(i) {
      if (i < 0 || i >= length) return;
      if (i < leading) return this.details?.sample(this, i, "audio");
      original.details = this.details;
      return original.rowAt(i + skip - leading);
    },
    at(i) {
      return this.rowAt(i);
    },
    release() {
      original.release();
    },
  };
}

// The writer selects whole observations. Only a contiguous run of matching
// clocks may replace a full archive read. Equal timestamps are safe because
// the playback count independently proves both ends of the run.
export class RollingSnapshot {
  constructor() {
    this.reset();
  }

  reset() {
    this.first = 0;
    this.last = 0;
    this.extra = null;
    this.previousMs = -Infinity;
    this.evictedVisualMs = -Infinity;
  }

  observe({ frame }, sequence) {
    const time = frame.timestampMs;
    if (sequence !== this.last + 1 || !this.first) this.first = sequence;
    this.last = sequence;
    if (
      !frame.peakDb?.length ||
      !Number.isSafeInteger(time) ||
      (frame.loudnessHistTick && frame.loudnessHistTick.timestampMs !== time) ||
      (frame.visualHistTick && frame.visualHistTick.timestampMs !== time) ||
      frame.loudnessHistBatch?.length ||
      frame.visualHistBatch?.length
    )
      this.first = sequence + 1;
  }

  evictScalar(history, corr, metadata, markers) {
    this.previousMs = this.extra?.row.timestampMs ?? -Infinity;
    this.extra = {
      row: history.rowAt(0),
      corr: corr.at(0),
      labels: metadata.at(0),
      marker: markers.query(0, 0)[0]?.marker,
    };
  }

  freeze({ firstSequence, sequence, startMs, endMs }, playback, freeze) {
    if (
      !playback ||
      !(firstSequence > 1) ||
      !this.first ||
      firstSequence < this.first ||
      this.last !== sequence ||
      !(startMs > this.previousMs && startMs > this.evictedVisualMs) ||
      playback.timestampAt(playback.length - 1) > endMs
    )
      return null;
    const skip = before(playback, startMs);
    if (playback.length - skip !== sequence - firstSequence + 1) return null;

    const source = freeze();
    retain(source.playback, skip);
    alignMeters(source, startMs, this.extra);
    // Each display index can advance at a different cadence. Only the new
    // immutable views move. No Live storage or previously pinned cut changes.
    for (const view of [
      source.visualWaveform,
      ...Object.values(source.spectrumByKey),
      ...Object.values(source.vectorscopeByKey),
      ...Object.values(source.stereoMapByKey),
    ]) {
      retain(view, before(view, startMs));
    }
    const blocks = source.waveformBlocks;
    if (blocks) blocks.cutoff = Math.max(blocks.cutoff, startMs);
    return source;
  }
}

import { readLiveHistoryRange } from "../ipc/commands.js";
import { rowAt } from "../lib/historyRow.js";
import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";
import { encodeNormalized } from "../lib/packedHistoryCodecs.js";
import { StereoMapModeHistorySlab } from "../lib/StereoMapModeHistorySlab.js";

function exact(view, time) {
  if (!view?.length) return null;
  const row = rowAt(view, atOrBeforeTimestampIndex(view, time));
  return row?.timestampMs === time ? row : null;
}

// Exercise the same frozen token as the frequency reader, including a
// sealed interval and the unsealed tail. Compare only shared timestamps:
// the renderer can miss an observation under Live backpressure.
export async function compareHistoryRange(token, source, signal) {
  const view = source.visualWaveform;
  if (!view?.length) return null;
  const start = view.timestampAt(0);
  const end = view.timestampAt(view.length - 1);
  const stats = {
    frames: 0,
    gaps: 0,
    meter: 0,
    visual: 0,
    vectors: 0,
    stereo: 0,
    blocks: 0,
    meterDifferences: 0,
    visualDifferences: 0,
    vectorDifferences: 0,
    stereoDifferences: 0,
    blockDifferences: 0,
    playback: 0,
    playbackDifferences: 0,
    precisionChanges: 0,
  };
  const slabs = new Map();
  let cut;
  for (const from of new Set([start, Math.floor((start + end) / 2), Math.max(start, end - 1000)])) {
    for await (const page of readLiveHistoryRange(
      token,
      from,
      Math.min(end, from + 1000),
      signal
    )) {
      cut ??= page.cut;
      if (cut !== page.cut) throw new Error("History cut changed");
      for (const { frame, skipped } of page.rows) {
        stats.frames++;
        stats.gaps += skipped;
        const playback = source.playback;
        if (playback?.length) {
          const index = atOrBeforeTimestampIndex(playback, frame.timestampMs);
          if (index >= 0 && playback.timestampAt(index) === frame.timestampMs) {
            const ref = playback.rowAt(index);
            stats.playback++;
            if (
              ["peakDb", "rmsDb"].some((field) =>
                frame[field].some((x, i) => Math.fround(x ?? -Infinity) !== ref[field][i])
              )
            )
              stats.playbackDifferences++;
          }
        }
        for (const { pairs, startMs, blockMs, channels } of frame.waveformBlocks) {
          const store = source.waveformBlocks;
          for (let i = 0; i < pairs.length; i += channels * 2) {
            const start = startMs + (blockMs * i) / (channels * 2);
            if (!store || start < store.firstMs || start + blockMs > store.latestMs) continue;
            const ref = store.queryRange(start, start + blockMs);
            stats.blocks++;
            if (
              !ref ||
              ref.mins.some(
                (x, j) => x !== pairs[i + 2 * j] || ref.maxes[j] !== pairs[i + 2 * j + 1]
              )
            )
              stats.blockDifferences++;
          }
        }
        const m = frame.loudnessHistTick;
        const loud = m && exact(source.loudness, m.timestampMs);
        if (loud) {
          stats.meter++;
          const momentary = m.lufsMomentary ?? -Infinity;
          const short = m.lufsShortTerm ?? -Infinity;
          if (loud.m !== Math.fround(momentary) || loud.st !== Math.fround(short))
            stats.meterDifferences++;
          else if (loud.m !== momentary || loud.st !== short) stats.precisionChanges++;
        }
        const v = frame.visualHistTick;
        if (!v) continue;
        const time = v.timestampMs;
        const wave = exact(view, time);
        if (!wave) continue;
        stats.visual++;
        for (const name of [
          "waveformMin",
          "waveformMax",
          "dominantFrequencyHz",
          "spectralCentroidHz",
          "tonality",
        ]) {
          if (v[name].some((x, i) => !Object.is(Math.fround(x ?? NaN), wave[name][i])))
            stats.visualDifferences++;
        }
        for (const [key, entry] of Object.entries(v.vectorscopeByKey)) {
          const ref = exact(source.vectorscopeByKey[key], time);
          if (!ref) continue;
          stats.vectors++;
          if (
            entry.pairs.length !== ref.packedPairs.length ||
            entry.pairs.some((x, i) => encodeNormalized(x) !== ref.packedPairs[i])
          )
            stats.vectorDifferences++;
        }
        for (const [key, entry] of Object.entries(v.stereoMapByKey)) {
          const history = source.stereoMapByKey[key];
          const ref = exact(history, time);
          if (!ref) continue;
          let slab = slabs.get(key);
          if (!slab) {
            slab = new StereoMapModeHistorySlab(1, [...history.retainedModes]);
            slabs.set(key, slab);
          }
          slab.append({
            ...entry,
            timestampMs: time,
            bandCentersHz: ref.bandCentersHz,
            sampleRateHz: ref.sampleRateHz,
          });
          const rebuilt = slab.rowAt(0);
          for (const mode of history.retainedModes) {
            const range = { lowerBound: -1, upperBound: 1 };
            const expected = ref.derivedForMode(mode, range);
            if (!expected) continue;
            stats.stereo++;
            const actual = rebuilt?.derivedForMode(mode, range);
            if (
              rebuilt?.timestampMs !== time ||
              !actual ||
              expected.values.some((x, i) => !Object.is(x, actual.values[i]))
            )
              stats.stereoDifferences++;
          }
        }
      }
    }
  }
  return stats;
}

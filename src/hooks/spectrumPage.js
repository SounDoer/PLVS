import { copySpectrumDecay, stepSpectrumDecay } from "../math/spectrumDecay.js";

// Keep checkpoints local to the visible page. Hold-only views pay no replay cost.
function decayReader(decay, times, bands, rows) {
  if (!decay) return null;
  const plane = (start) =>
    decay.levels.length > start
      ? {
          values: decay.levels.subarray(start, start + bands),
          until: decay.until.subarray(start, start + bands),
        }
      : null;
  const checkpoints = [{ time: decay.time, a: plane(0), b: plane(bands) }];
  const stride = 64;
  return (end) => {
    const bucket = Math.min(Math.floor(end / stride), checkpoints.length - 1);
    const state = copySpectrumDecay(checkpoints[bucket]);
    for (let i = bucket * stride; i < end; i++) {
      const row = rows[i];
      stepSpectrumDecay(state, row.subarray(0, bands), row.subarray(bands), times[i], true);
      if (i + 1 === checkpoints.length * stride) checkpoints.push(copySpectrumDecay(state));
    }
    return state.a ? { dbList: state.a.values, dbListB: state.b?.values } : null;
  };
}

// One frozen Spectrum page per view. The incoming peak covers only rows
// before this page. A cursor may lie just before the nearest visual tick.
export function prepareHistoryPage(pages, frozen = {}) {
  return pages.map(({ rows, before, ...metadata }) => {
    // The published cut may lag the frozen view by the writer queue.
    // Complete only the final page, keeping its native Hold and Decay prefix.
    const view = frozen[metadata.key];
    const last = metadata.times.at(-1);
    if (
      view?.columns &&
      metadata.next == null &&
      last != null &&
      view.timestampAt(view.length - 1) >= last
    ) {
      let start = view.length;
      while (start > 0 && view.timestampAt(start - 1) >= last) start--;
      // Count committed equal timestamps in order. A timestamp alone
      // cannot distinguish the final committed row from the next one.
      for (let j = metadata.times.length - 1; j >= 0 && metadata.times[j] === last; j--) {
        if (start >= view.length || view.timestampAt(start) !== last) break;
        start++;
      }
      if (start < view.length) {
        rows = rows.slice();
        metadata.times = Array.from(metadata.times);
      }
      for (let i = start; i < view.length; i++) {
        if (!view.chunkAt(i)?.chunk.dbA) break;
        const row = view.rowAt(i);
        const packed = new Int16Array(row.packedDbList.length + row.packedDbListB.length);
        packed.set(row.packedDbList);
        packed.set(row.packedDbListB, row.packedDbList.length);
        rows.push(packed);
        metadata.times.push(view.timestampAt(i));
      }
    }
    let peak = Int16Array.from(before);
    const peaks = [peak];
    const values = rows.map((row) => {
      const packed = row instanceof Int16Array ? row : Int16Array.from(row);
      const next = new Int16Array(Math.max(packed.length, peak.length));
      for (let i = 0; i < next.length; i++)
        next[i] = Math.max(peak[i] ?? -32768, packed[i] ?? -32768);
      peak = next;
      peaks.push(peak);
      return packed;
    });
    return {
      ...metadata,
      values,
      peaks,
      decayAt: decayReader(metadata.decay, metadata.times, metadata.bands, values),
    };
  });
}

export function selectHistoryPage(pages, time, through) {
  const samples = [];
  for (const { key, times, values, peaks, bands, previous, next, sealed, decayAt } of pages) {
    if (
      (previous != null && (time <= previous || through < previous)) ||
      (next != null && (time >= next || through >= next))
    )
      return null;
    const i = times.lastIndexOf(time);
    if (i === -1) continue;
    const prefix = times.findLastIndex((t) => t <= through) + 1;
    samples.push({
      key,
      time,
      values: values[i],
      peak: peaks[prefix],
      decay: decayAt ? () => decayAt(prefix) : null,
      bands,
      from_file: i < sealed,
    });
  }
  return samples;
}

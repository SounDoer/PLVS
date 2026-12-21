import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";
import { decodeCentiDb } from "../lib/packedHistoryCodecs.js";

function decode(values, bands) {
  return {
    dbList: Float32Array.from(values.slice(0, bands), decodeCentiDb),
    dbListB: Float32Array.from(values.slice(bands), (x) => (x === -32768 ? NaN : decodeCentiDb(x))),
  };
}

// One frozen Spectrum page per view. The incoming peak covers only rows
// before this page. A cursor may lie just before the nearest visual tick.
export function prepareHistoryPage(pages, frozen = {}) {
  return pages.map(({ rows, before, ...metadata }) => {
    // The published cut may lag the frozen view by the writer queue.
    // Complete only the final page, keeping its native Hold prefix.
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
    };
  });
}

export function selectHistoryPage(pages, time, through) {
  const samples = [];
  for (const { key, times, values, peaks, bands, previous, next, sealed } of pages) {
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
      bands,
      from_file: i < sealed,
    });
  }
  return samples;
}

export function resolveSpectrumPage(
  { source, time, samples, failed, page, resolve },
  key,
  options
) {
  if (!samples && Number.isSafeInteger(time) && time >= 0)
    return {
      readState: failed ? "failed" : "pending",
      missing: false,
      data: null,
      maxHold: null,
    };
  const sample = samples?.find((s) => s.key === key);
  const view = source.spectrumByKey[key];
  const bands = view?.bands ?? page?.bands;
  // The queue can still be committing the last delivered observations.
  // Only an exact row already owned by this frozen view is authoritative.
  if (!sample && view?.columns) {
    const index = atOrBeforeTimestampIndex(view, time);
    if (index >= 0 && view.timestampAt(index) === time && view.chunkAt(index)?.chunk.dbA) {
      return resolve(key, options ?? {});
    }
  }
  if (!sample || !bands || sample.bands !== bands.length)
    return { missing: true, data: null, maxHold: null };
  return {
    missing: false,
    data: { bands, ...decode(sample.values, sample.bands) },
    maxHold: options?.withMaxHold && sample.peak.length ? decode(sample.peak, sample.bands) : null,
  };
}

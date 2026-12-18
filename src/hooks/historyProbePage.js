// One frozen Spectrum page per view. The incoming peak covers only rows
// before this page. A cursor may lie just before the nearest visual tick.
export function prepareHistoryPage(pages) {
  return pages.map(({ rows, before, ...metadata }) => {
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
    return { ...metadata, values, peaks };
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
    const i = times.indexOf(time);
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

import { scheduleHistoryScrub } from "./historyScrubProbe.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { historyProbe } from "../ipc/commands.js";
import { encodeCentiDb, decodeCentiDb } from "../lib/packedHistoryCodecs.js";
import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";

let nextToken = 0;
function matches(values, a, b) {
  return (
    values.length === a.length + b.length &&
    values.every((x, i) => x === encodeCentiDb(i < a.length ? a[i] : b[i - a.length]))
  );
}
function decode(values, bands) {
  return {
    dbList: Float32Array.from(values.slice(0, bands), decodeCentiDb),
    dbListB: Float32Array.from(values.slice(bands), (x) => (x === -32768 ? NaN : decodeCentiDb(x))),
  };
}

// During the desktop trial, use a native row only after comparing it against
// the existing intake. No delayed reply may replace a newer cursor selection.
export function useHistoryProbe(source, time, through, resolve) {
  const token = useRef(0);
  const scrub = useRef(null);
  const [reply, setReply] = useState(null);
  useLayoutEffect(() => {
    if (!source) return;
    const id = ++nextToken;
    token.current = id;
    if (import.meta.env.VITE_PLVS_HISTORY_SCRUB === "1" && id === 1)
      scrub.current = scheduleHistoryScrub(id);
    return () => {
      scrub.current?.cancel();
      scrub.current = null;
      void historyProbe(id).catch(() => {});
    };
  }, [source]);
  useLayoutEffect(() => {
    if (scrub.current?.baseline() || !source || !Number.isSafeInteger(time) || time < 0) return;
    const id = token.current;
    let cancelled = false;
    const start = performance.now();
    historyProbe(id, { time, through })
      .then((result) => {
        if (cancelled) return;
        const elapsed = performance.now() - start;
        const samples = new Map();
        let expected = 0,
          bad = 0,
          disk = 0,
          peaks = 0;
        for (const [key, entries] of Object.entries(source.spectrumByKey)) {
          const i = atOrBeforeTimestampIndex(entries, time);
          if (i < 0 || entries.timestampAt(i) !== time) continue;
          expected++;
          const sample = result.samples.find((s) => s.key === key);
          const original = entries.rowAt(i);
          if (
            !sample ||
            sample.time !== time ||
            sample.bands !== original.dbList.length ||
            !matches(sample.values, original.dbList, original.dbListB)
          ) {
            bad++;
            continue;
          }
          const prefix = atOrBeforeTimestampIndex(entries, through);
          const peak = prefix < 0 ? null : entries.maxHoldAt(prefix);
          const peakOK = peak
            ? matches(sample.peak, peak.dbList, peak.dbListB)
            : !sample.peak.length;
          if (peakOK) peaks++;
          if (sample.from_file) disk++;
          samples.set(key, {
            data: { bands: original.bands, ...decode(sample.values, sample.bands) },
            peak: peakOK && peak ? decode(sample.peak, sample.bands) : null,
          });
        }
        setReply({
          source,
          time,
          through,
          samples,
          used: new Set(),
          id,
          details: [
            id,
            time,
            result.sequence,
            expected,
            bad,
            disk,
            peaks,
            result.readUs,
            elapsed.toFixed(2),
          ].join(" "),
        });
      })
      .catch(() => {
        if (!cancelled) void historyProbe(id, { report: "error" }).catch(() => {});
      });
    return () => {
      cancelled = true;
    };
  }, [source, time, through]);
  useLayoutEffect(() => {
    if (!reply) return;
    void historyProbe(reply.id, { report: reply.details + " " + reply.used.size }).catch(() => {});
  }, [reply]);
  return useCallback(
    (key, options) => {
      const current = resolve(key, options);
      if (
        !source ||
        reply?.source !== source ||
        reply.time !== time ||
        reply.through !== through ||
        current.missing
      )
        return current;
      const native = reply.samples.get(key);
      if (!native) return current;
      reply.used.add(key);
      return {
        ...current,
        data: native.data,
        maxHold:
          options?.withMaxHold && !options?.decay && native.peak ? native.peak : current.maxHold,
      };
    },
    [source, time, through, resolve, reply]
  );
}

import { scheduleHistoryScrub } from "./historyScrubProbe.js";
import { useCallback, useMemo, useLayoutEffect, useRef, useState } from "react";
import { historyProbe } from "../ipc/commands.js";
import { encodeCentiDb, decodeCentiDb } from "../lib/packedHistoryCodecs.js";
import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";

const nativeOnly = import.meta.env.VITE_PLVS_HISTORY_NATIVE_ONLY === "1";
import { prepareHistoryPage, selectHistoryPage } from "./historyProbePage.js";
const windowed = nativeOnly && import.meta.env.VITE_PLVS_HISTORY_PAGE === "1";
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

function compareReply(id, source, time, through, result, elapsed) {
  const samples = new Map();
  let expected = 0,
    bad = 0,
    disk = 0,
    peaks = 0;
  for (const [key, entries] of Object.entries(source.spectrumByKey)) {
    const sample = result.samples.find((s) => s.key === key);
    if (nativeOnly && sample && sample.time === time && sample.bands === entries.bands.length) {
      samples.set(key, {
        data: { bands: entries.bands, ...decode(sample.values, sample.bands) },
        peak: sample.peak.length ? decode(sample.peak, sample.bands) : null,
      });
    }
    const i = atOrBeforeTimestampIndex(entries, time);
    if (i < 0 || entries.timestampAt(i) !== time) continue;
    expected++;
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
    const peakOK = peak ? matches(sample.peak, peak.dbList, peak.dbListB) : !sample.peak.length;
    if (peakOK) peaks++;
    if (sample.from_file) disk++;
    if (!nativeOnly)
      samples.set(key, {
        data: { bands: original.bands, ...decode(sample.values, sample.bands) },
        peak: peakOK && peak ? decode(sample.peak, sample.bands) : null,
      });
  }
  return {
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
  };
}

// In the native-only control the JS rows are an independent comparison
// oracle. Only the band grid is shared with the displayed result.
export function useHistoryProbe(source, time, through, resolve) {
  const [hold, setHold] = useState(false);
  const token = useRef(0);
  const scrub = useRef(null);
  const [single, setSingle] = useState(null);
  const [page, setPage] = useState(null);
  const [baseline, setBaseline] = useState(false);
  const reply = useMemo(() => {
    if (!windowed) return single;
    if (!source || page?.source !== source || baseline) return null;
    const samples = selectHistoryPage(page.pages, time, through);
    if (!samples) return null;
    // Zero IPC duration identifies a synchronous projection. Page fetch
    // timings are recorded separately, once per request.
    return compareReply(
      page.id,
      source,
      time,
      through,
      { samples, sequence: page.sequence, readUs: 0 },
      0
    );
  }, [single, page, source, time, through, baseline]);
  const hit = windowed && !!reply;
  useLayoutEffect(() => {
    if (!source) return;
    const id = ++nextToken;
    token.current = id;
    if (import.meta.env.VITE_PLVS_HISTORY_SCRUB === "1" && id === 1)
      scrub.current = scheduleHistoryScrub(id, () => setHold(true), setBaseline);
    return () => {
      scrub.current?.cancel();
      scrub.current = null;
      setPage(null);
      setSingle(null);
      setBaseline(false);
      setHold(false);
      void historyProbe(id).catch(() => {});
    };
  }, [source]);
  useLayoutEffect(() => {
    if (
      hit ||
      baseline ||
      scrub.current?.baseline() ||
      !source ||
      !Number.isSafeInteger(time) ||
      time < 0
    )
      return;
    const id = token.current;
    let cancelled = false;
    const start = performance.now();
    historyProbe(id, { time, through, page: windowed })
      .then((result) => {
        if (cancelled) return;
        const elapsed = performance.now() - start;
        if (windowed) {
          const pages = prepareHistoryPage(result.pages);
          const count = pages.reduce((sum, p) => sum + p.times.length, 0);
          void historyProbe(id, {
            report: ["scrub page", id, time, count, result.readUs, elapsed.toFixed(2)].join(" "),
          }).catch(() => {});
          setPage({ source, id, pages, sequence: result.sequence });
        } else setSingle(compareReply(id, source, time, through, result, elapsed));
      })
      .catch(() => {
        if (!cancelled) void historyProbe(id, { report: "error" }).catch(() => {});
      });
    return () => {
      cancelled = true;
    };
  }, [source, time, through, hit, baseline]);
  useLayoutEffect(() => {
    if (!reply) return;
    void historyProbe(reply.id, { report: reply.details + " " + reply.used.size }).catch(() => {});
  }, [reply]);
  const sameCut = reply?.source === source;
  const ready = sameCut && reply?.time === time && reply?.through === through;
  const keep = sameCut && hold;
  useLayoutEffect(() => {
    if (!nativeOnly || !source || scrub.current?.baseline()) return;
    scrub.current?.committed(
      (ready || keep) && reply?.used.size ? (ready ? "ready" : "previous") : "empty"
    );
  }, [source, ready, keep, reply, time, through]);
  return useCallback(
    (key, options) => {
      if (baseline) return resolve(key, options);
      if (nativeOnly && source && !options?.decay && !scrub.current?.baseline()) {
        const native = (ready || keep) && reply?.samples.get(key);
        if (!native) return { missing: true, data: null, maxHold: null };
        reply.used.add(key);
        return {
          missing: false,
          data: native.data,
          maxHold: options?.withMaxHold ? native.peak : null,
        };
      }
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
    [source, time, through, resolve, reply, ready, keep, baseline]
  );
}

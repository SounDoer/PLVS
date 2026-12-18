import { compareHistoryRange } from "./historyRangeComparison.js";
import { getHistoryViewport } from "../math/historyMath.js";
import { spectrogramTimeWindow } from "../math/spectrogramTimeline.js";
import { scheduleHistoryScrub } from "./historyScrubProbe.js";
import { useEffectEvent, useCallback, useMemo, useLayoutEffect, useRef, useState } from "react";
import { historyProbe } from "../ipc/commands.js";
import { encodeCentiDb, decodeCentiDb } from "../lib/packedHistoryCodecs.js";
import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";

import { prepareHistoryPage, selectHistoryPage } from "./historyProbePage.js";

const nativeOnly = import.meta.env.VITE_PLVS_HISTORY_NATIVE_ONLY === "1";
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
        decay: sample.decay,
        peak: sample.peak.length ? decode(sample.peak, sample.bands) : null,
      });
    }
    // No JS reference exists for the dual-plane series in this control.
    if (import.meta.env.VITE_PLVS_HISTORY_SINGLE === "1" && entries.hasSecondary) continue;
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

// A frozen view owns one read at a time. A new position replaces demand,
// not the in-flight read. Returning to the loaded page clears demand.
function createReader(id, source, setPage, setSingle, setFailed) {
  let wanted = null;
  let reading = false;
  return async (position) => {
    wanted = position;
    setFailed(false);
    if (reading) return;
    reading = true;
    try {
      while (wanted) {
        const target = wanted;
        const start = performance.now();
        const result = await historyProbe(id, { ...target, page: windowed }).catch((error) => {
          if (wanted !== target) return null;
          throw error;
        });
        if (!result && wanted !== target) continue;
        if (!result) throw new Error("Missing history response");
        if (!wanted) break;
        const elapsed = performance.now() - start;
        if (windowed) {
          if (target.viewport !== wanted.viewport) continue;
          const pages = prepareHistoryPage(result.pages);
          if (result.wireBytes) {
            void historyProbe(id, {
              report: [
                "scrub wire",
                id,
                target.time,
                result.wireBytes,
                ...(result.viewport ?? []),
                (performance.now() - start).toFixed(2),
              ].join(" "),
            }).catch(() => {});
          }
          const count = pages.reduce((sum, p) => sum + p.times.length, 0);
          void historyProbe(id, {
            report: ["scrub page", id, target.time, count, result.readUs, elapsed.toFixed(2)].join(
              " "
            ),
          }).catch(() => {});
          if (!selectHistoryPage(pages, wanted.time, wanted.through)) {
            if (wanted === target) throw new Error("History page missed its target");
            continue;
          }
          setPage({ source, id, pages, sequence: result.sequence, viewport: target.viewport });
        } else {
          if (wanted !== target) continue;
          setSingle(compareReply(id, source, target.time, target.through, result, elapsed));
        }
        break;
      }
    } catch {
      if (wanted) {
        setFailed(true);
        void historyProbe(id, { report: "error" }).catch(() => {});
      }
    } finally {
      reading = false;
    }
  };
}

// In the native-only control the JS rows are an independent comparison
// oracle. Only the band grid is shared with the displayed result.
export function useHistoryProbe(
  source,
  time,
  through,
  resolve,
  axis = null,
  sampleSec = 0,
  onToken = null
) {
  const { windowSec, offsetSec } = axis ?? {};
  const viewport = useMemo(() => {
    if (!windowed || !source || windowSec == null || !sampleSec) return null;
    const { visibleSamples, effectiveOffsetSamples } = getHistoryViewport(
      source.loudness.length,
      windowSec,
      offsetSec,
      sampleSec
    );
    const range = spectrogramTimeWindow(
      source.loudness,
      effectiveOffsetSamples,
      visibleSamples,
      sampleSec * 1000
    );
    return range ? [range.oldestMs, range.newestMs] : null;
  }, [source, windowSec, offsetSec, sampleSec]);
  const [failed, setFailed] = useState(false);
  const [hold, setHold] = useState(false);
  const request = useRef(null);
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
    onToken?.(id);
    const controller = new AbortController();
    if (import.meta.env.VITE_PLVS_HISTORY_SCRUB === "1") {
      const { signal } = controller;
      void compareHistoryRange(id, source, signal)
        .then((stats) => {
          if (stats && !signal.aborted)
            return historyProbe(id, {
              report: ["scrub range", id, ...Object.values(stats)].join(" "),
            });
        })
        .catch((error) => {
          if (!signal.aborted)
            void historyProbe(id, {
              report: "scrub range failed " + String(error).slice(0, 200),
            }).catch(() => {});
        });
    }
    request.current = createReader(id, source, setPage, setSingle, setFailed);
    if (
      import.meta.env.VITE_PLVS_HISTORY_SCRUB === "1" &&
      (id === 1 || (id === 2 && import.meta.env.VITE_PLVS_HISTORY_EDGE === "1"))
    )
      scrub.current = scheduleHistoryScrub(id, () => setHold(true), setBaseline);
    return () => {
      onToken?.(null);
      controller.abort();
      request.current(null);
      request.current = null;
      scrub.current?.cancel();
      scrub.current = null;
      setPage(null);
      setSingle(null);
      setBaseline(false);
      setHold(false);
      void historyProbe(id).catch(() => {});
    };
  }, [source, onToken]);
  // Axis motion alone does not change a frozen measurement. Sample the
  // latest bounds on selection, keeping a hit visible during a refill.
  const selectionDemand = useEffectEvent(() => {
    const refresh =
      hit &&
      viewport &&
      page.viewport !== viewport &&
      time >= viewport[0] &&
      time <= viewport[1] &&
      page.pages.some(
        ({ previous, next }) =>
          (previous != null && previous >= viewport[0]) || (next != null && next <= viewport[1])
      );
    return !hit || refresh ? { time, through, viewport } : null;
  });
  useLayoutEffect(() => {
    const active = !baseline && source && Number.isSafeInteger(time) && time >= 0;
    request.current?.(active ? selectionDemand() : null);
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
      if (nativeOnly && source && (windowed || !options?.decay) && !scrub.current?.baseline()) {
        const native = (ready || keep) && reply?.samples.get(key);
        if (!native) {
          if (windowed && !ready && Number.isSafeInteger(time) && time >= 0)
            return {
              readState: failed ? "failed" : "pending",
              missing: false,
              data: null,
              maxHold: null,
            };
          return { missing: true, data: null, maxHold: null };
        }
        reply.used.add(key);
        return {
          missing: false,
          data: native.data,
          maxHold: options?.decay ? native.decay?.() : options?.withMaxHold ? native.peak : null,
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
    [source, time, through, resolve, reply, ready, keep, baseline, failed]
  );
}

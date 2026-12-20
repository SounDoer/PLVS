import { atOrBeforeTimestampIndex } from "../lib/snapshotResolve.js";
import { getHistoryViewport } from "../math/historyMath.js";
import { spectrogramTimeWindow } from "../math/spectrogramTimeline.js";

import { useEffectEvent, useCallback, useMemo, useLayoutEffect, useRef, useState } from "react";
import { readSpectrumPage } from "../ipc/commands.js";
import { decodeCentiDb } from "../lib/packedHistoryCodecs.js";

import { prepareHistoryPage, selectHistoryPage } from "./spectrumPage.js";

let nextToken = 0;
function decode(values, bands) {
  return {
    dbList: Float32Array.from(values.slice(0, bands), decodeCentiDb),
    dbListB: Float32Array.from(values.slice(bands), (x) => (x === -32768 ? NaN : decodeCentiDb(x))),
  };
}

// A frozen view owns one read at a time. A new position replaces demand,
// not the in-flight read. Returning to the loaded page clears demand.
function createReader(id, source, setPage, setFailed) {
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

        const firstByKey = {};
        for (const key of target.keys) {
          const view = source.spectrumByKey?.[key];
          if (view?.length && typeof view.timestampAt === "function")
            firstByKey[key] = view.timestampAt(0);
        }
        const result = await readSpectrumPage(id, { ...target, firstByKey }).catch((error) => {
          if (wanted !== target) return null;
          throw error;
        });
        if (!result && wanted !== target) continue;
        if (!result) throw new Error("Missing history response");
        if (!wanted) break;

        if (target.keys !== wanted.keys || target.viewport !== wanted.viewport) continue;
        const pages = prepareHistoryPage(result.pages, source.spectrumByKey);
        if (!selectHistoryPage(pages, wanted.time, wanted.through)) {
          if (wanted === target) throw new Error("History page missed its target");
          continue;
        }
        const bands = result.bandCentersHz?.map((fc) => ({ fLow: fc, fHigh: fc, fCenter: fc }));
        setPage({ source, pages, bands, keys: target.keys, viewport: target.viewport });
        break;
      }
    } catch {
      if (wanted) setFailed(true);
    } finally {
      reading = false;
    }
  };
}

export function useSpectrumPages(
  source,
  time,
  through,
  resolve,
  axis = null,
  sampleSec = 0,
  onToken = null,
  requestedKeys = null
) {
  const keys = useMemo(
    () => (requestedKeys ? [...requestedKeys] : Object.keys(source?.spectrumByKey ?? {})),
    [requestedKeys, source]
  );
  const { windowSec, offsetSec } = axis ?? {};
  const viewport = useMemo(() => {
    if (!source || windowSec == null || !sampleSec) return null;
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
  const request = useRef(null);
  const [page, setPage] = useState(null);
  const samples = useMemo(
    () =>
      source && page?.source === source && page.keys === keys
        ? selectHistoryPage(page.pages, time, through)
        : null,
    [source, page, time, through, keys]
  );
  const hit = !!samples;
  useLayoutEffect(() => {
    if (!source) return;
    const id = ++nextToken;
    onToken?.(id);
    source.waveformBlocks?.columns?.attach(id);
    source.details?.columns.attach(id);
    for (const view of Object.values(source.spectrumByKey)) view.columns?.attach(id);
    request.current = createReader(id, source, setPage, setFailed);
    return () => {
      onToken?.(null);
      request.current(null);
      request.current = null;
      setPage(null);
      void readSpectrumPage(id).catch(() => {});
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
    return !hit || refresh ? { time, through, viewport, keys } : null;
  });
  useLayoutEffect(() => {
    const active = source && Number.isSafeInteger(time) && time >= 0;
    request.current?.(active ? selectionDemand() : null);
  }, [source, time, through, hit, keys]);
  return useCallback(
    (key, options = null) => {
      if (!source) return resolve(key, options ?? {});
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
        maxHold:
          options?.withMaxHold && sample.peak.length ? decode(sample.peak, sample.bands) : null,
      };
    },
    [source, resolve, time, samples, failed, page]
  );
}

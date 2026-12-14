import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { decayStart, decayWindow } from "../math/peakDecay.js";
import {
  createPeakEnvelope,
  registerPeakEnvelope,
  notifyPeakChange,
} from "../lib/levelMeterPeak.js";

export function usePeakEnvelope({
  panelId,
  epoch,
  enabled,
  frozen,
  values,
  measurement = values,
  history = null,
  samplePeaks = undefined,
  release,
  hold,
  min,
}) {
  const envelope = useMemo(() => createPeakEnvelope(), []);
  // Range and release edits redraw the same frame. A new measurement can
  // have exactly the same dB values, so track the original Live frame by identity across Snapshot.
  const lastInput = useRef(null);
  const cursor = useRef(null);
  const liveValues = useRef(null);
  useLayoutEffect(() => {
    envelope.reset();
    cursor.current = null;
    lastInput.current = null;
    liveValues.current = null;
  }, [envelope, epoch, panelId, enabled]);
  useLayoutEffect(() => {
    envelope.resetHold();
    lastInput.current = null;
    cursor.current = null;
  }, [envelope, hold]);
  useLayoutEffect(() => {
    // Apply rate changes on the Live timeline without ingesting the selected Snapshot.
    if (enabled && frozen && liveValues.current)
      envelope.advance(
        liveValues.current.values,
        release,
        hold,
        performance.now(),
        false,
        liveValues.current.samplePeaks
      );
  }, [enabled, frozen, envelope, release, hold]);
  const [levels, setLevels] = useState([]);
  useLayoutEffect(() => {
    if (!enabled || frozen) return;
    return registerPeakEnvelope(panelId, envelope);
  }, [panelId, enabled, frozen, envelope]);
  useLayoutEffect(() => {
    if (!enabled || frozen) return;
    // Keep equal consecutive measurements. A sustained tone must start falling
    // from its last loud frame, not the first time that value appeared.
    const input = values;
    let frame;
    let timer;
    let nextExpiry = Infinity;
    function paint(measured = false) {
      const now = performance.now();
      if (measured && hold === "decay" && history?.length && history.rowAt) {
        // A delayed paint can skip a transient entirely. Only replay the missed
        // measurements into the line. The bar retains its own Release clock.
        const prior = cursor.current;
        // The intake can already contain later frames when React commits this one.
        let end = history.length - 1;
        while (end >= 0 && history.rowAt(end).peakDb !== measurement) end--;
        const version = history.version - (history.length - 1 - end);
        const missed = prior?.history === history ? version - prior.version : 0;
        if (end >= 0 && missed > 1) {
          const latest = history.timestampAt(end);
          const first = decayStart(history, end, decayWindow(160), Math.max(0, end + 1 - missed));
          // The latest frame is applied below with the current bar input.
          for (let index = first; index < end; index++) {
            const row = history.rowAt(index);
            envelope.replayDecay(row.peakDb, now - (latest - row.timestampMs));
          }
        }
        // A queued render from before a local clear must not recapture its peak.
        if (prior?.history === history && missed <= 0) measured = false;
        else if (end >= 0) cursor.current = { history, version };
      }
      const bars = envelope.advance(input, release, hold, now, measured, samplePeaks);
      if (now >= nextExpiry) notifyPeakChange(panelId);
      nextExpiry = Infinity;
      for (const channel of bars) {
        if (channel.held !== undefined) nextExpiry = Math.min(nextExpiry, channel.until);
      }
      const next = bars.map(({ bar, line, held, captured }) => ({ bar, line, held, captured }));
      setLevels((previous) =>
        previous.length === next.length &&
        next.every(
          ({ bar, line, held, captured }, i) =>
            bar === previous[i].bar &&
            line === previous[i].line &&
            held === previous[i].held &&
            captured === previous[i].captured
        )
          ? previous
          : next
      );
      if (
        bars.some(
          ({ bar, line, until }, i) =>
            bar > Math.max(input[i], min) || (Number.isFinite(until) && line > Math.max(bar, min))
        )
      )
        frame = requestAnimationFrame(() => paint());
      else if (Number.isFinite(nextExpiry)) {
        // Off-scale bars need no animation, but their numbers can still expire.
        timer = setTimeout(
          () => {
            if (bars.some((channel) => channel.held !== undefined)) paint();
          },
          Math.ceil(nextExpiry - now)
        );
      }
    }
    const measured = lastInput.current !== measurement;
    lastInput.current = measurement;
    liveValues.current = { values: input, samplePeaks };
    paint(measured);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    values,
    measurement,
    history,
    samplePeaks,
    epoch,
    panelId,
    enabled,
    frozen,
    envelope,
    release,
    hold,
    min,
  ]);
  const clear = () => {
    cursor.current = history ? { history, version: history.version } : null;
    envelope.resetHold();
    setLevels((previous) => previous.map(({ bar }) => ({ bar, line: -Infinity })));
    notifyPeakChange(panelId);
  };
  return { levels: enabled && !frozen ? levels : [], clear };
}

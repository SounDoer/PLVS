import { useLayoutEffect, useMemo, useState } from "react";
import {
  createPeakEnvelope,
  registerPeakEnvelope,
  notifyPeakChange,
} from "../lib/levelMeterPeak.js";

export function usePeakEnvelope({ panelId, epoch, enabled, frozen, values, release, hold, min }) {
  const envelope = useMemo(() => createPeakEnvelope(), []);
  useLayoutEffect(() => {
    envelope.reset();
  }, [envelope, epoch, panelId, enabled]);
  // Hold can be switched off and back on while Snapshot suspends advance().
  useLayoutEffect(() => {
    envelope.resetHold();
  }, [envelope, hold]);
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
    function paint() {
      const now = performance.now();
      const bars = envelope.advance(input, release, hold, now);
      if (now >= nextExpiry) notifyPeakChange(panelId);
      nextExpiry = Infinity;
      for (const [i, channel] of bars.entries()) {
        if (channel.held !== undefined && channel.held !== input[i])
          nextExpiry = Math.min(nextExpiry, channel.until);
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
        frame = requestAnimationFrame(paint);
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
    paint();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [values, epoch, panelId, enabled, frozen, envelope, release, hold, min]);
  const clear = () => {
    envelope.resetHold();
    setLevels((previous) => previous.map(({ bar }) => ({ bar, line: -Infinity })));
    notifyPeakChange(panelId);
  };
  return { levels: enabled && !frozen ? levels : [], clear };
}

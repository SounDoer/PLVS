import { useLayoutEffect, useMemo, useState } from "react";
import {
  createPeakEnvelope,
  registerPeakEnvelope,
  notifyPeakReset,
} from "../lib/levelMeterPeak.js";

export function usePeakEnvelope({ panelId, epoch, enabled, frozen, values, release, hold, min }) {
  const envelope = useMemo(() => createPeakEnvelope(), []);
  useLayoutEffect(() => {
    envelope.reset();
  }, [envelope, epoch, panelId, enabled]);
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
    function paint() {
      const bars = envelope.advance(input, release, hold, performance.now());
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
    }
    paint();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [values, epoch, panelId, enabled, frozen, envelope, release, hold, min]);
  const clear = () => {
    envelope.resetHold();
    setLevels((previous) => previous.map(({ bar }) => ({ bar, line: -Infinity })));
    notifyPeakReset(panelId);
  };
  return { levels: enabled && !frozen ? levels : [], clear };
}

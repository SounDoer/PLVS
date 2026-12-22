import { usePanelFrames } from "./usePanelFrames.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { notifyPanelHoldClear } from "../lib/panelHoldClear.js";
import { notifyPeakChange } from "../lib/levelMeterPeak.js";
import { createPeakRuntime } from "../lib/peakRuntime.js";

export function usePeakEnvelope({
  panelId,
  epoch,
  readOnly = false,
  enabled,
  frozen = false,
  visible = true,
  values,
  measurement = values,
  history = null,
  samplePeaks = undefined,
  release,
  hold,
  min,
  runtime = null,
}) {
  // Isolated previews have no Workbench display.
  const owner = useMemo(() => runtime ?? createPeakRuntime(), [runtime]);
  const frames = usePanelFrames();
  const ref = useRef(null);
  const [levels, setLevels] = useState([]);

  useLayoutEffect(() => {
    if (!enabled || readOnly) return;
    const { panel, detach } = owner.attach(panelId);
    ref.current = panel;
    return () => {
      ref.current = null;
      detach();
    };
  }, [owner, panelId, enabled, readOnly]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const panel = ref.current;
    const now = performance.now();
    if (!readOnly)
      owner.sync(
        panel,
        { panelId, epoch, release, hold, frozen, measurement, values, history, samplePeaks },
        now
      );
    if (frozen || !visible) return;
    let timer;
    let nextExpiry = Infinity;
    function paint(at) {
      const bars = readOnly ? owner.sample(panelId) : panel.envelope.sample(at);
      const input = readOnly ? values : panel.input;
      if (!readOnly && at >= nextExpiry) notifyPeakChange(panelId);
      nextExpiry = Infinity;
      for (const channel of bars) {
        if (channel.held !== undefined) nextExpiry = Math.min(nextExpiry, channel.until);
      }
      setLevels((previous) =>
        previous.length === bars.length &&
        bars.every(
          ({ bar, line, held, captured }, i) =>
            bar === previous[i].bar &&
            line === previous[i].line &&
            held === previous[i].held &&
            captured === previous[i].captured
        )
          ? previous
          : bars
      );
      if (
        bars.some(
          ({ bar, line, until }, i) =>
            bar > (Number.isFinite(input[i]) ? Math.max(input[i], min) : min) ||
            (Number.isFinite(until) && line > Math.max(bar, min))
        )
      )
        frames.request(paint);
      else if (Number.isFinite(nextExpiry)) {
        // Off-scale bars need no animation, but their numbers can still expire.
        timer = setTimeout(() => paint(performance.now()), Math.ceil(nextExpiry - at));
      }
    }
    paint(now);
    return () => {
      frames.cancel(paint);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    frames,
    owner,
    values,
    measurement,
    history,
    samplePeaks,
    epoch,
    panelId,
    readOnly,
    enabled,
    frozen,
    visible,
    release,
    hold,
    min,
  ]);
  const clear = () => {
    if (readOnly) return;
    if (ref.current) {
      ref.current.cursor = history ? { history, version: history.version } : null;
      ref.current.envelope.resetHold();
    }
    setLevels((previous) => previous.map(({ bar }) => ({ bar, line: -Infinity })));
    notifyPeakChange(panelId);
    notifyPanelHoldClear(panelId);
  };
  return { levels: enabled && !frozen ? levels : [], clear };
}

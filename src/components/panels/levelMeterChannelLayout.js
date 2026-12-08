import { useLayoutEffect, useRef, useState } from "react";
import { fitChannelLabelRail, measureChannelLabels } from "../../lib/channelLabelLayout.js";

const MIN_COMFORTABLE_BAR = 4;

function channelGap(span, count, preferredGap) {
  if (count < 2) return 0;
  const fittingGap = (span - MIN_COMFORTABLE_BAR * count) / (count - 1);
  const minimumGap = span >= 2 * count - 1 ? 1 : 0;
  return Math.min(preferredGap, Math.max(minimumGap, fittingGap));
}

/** Measure the bar region and the intrinsic label sizes, independently of label visibility. */
export function useLevelMeterChannelLayout(names, horizontal, active = true) {
  const barsRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const probesRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [fit, setFit] = useState(null);
  const namesKey = JSON.stringify(names);

  useLayoutEffect(() => {
    const bars = barsRef.current;
    const probes = probesRef.current;
    if (!active || !bars || !probes) return undefined;
    const [gapProbe, railProbe, axisProbe, displayProbe, labelProbes] = [...probes.children];
    const measure = () => {
      const bounds = bars.getBoundingClientRect();
      const span = horizontal ? bounds.height : bounds.width;
      if (!(span > 0)) return;
      const { metrics, overhang } = measureChannelLabels(labelProbes);
      const count = metrics.length;
      if (count === 0) return;
      const preferredGap = gapProbe.getBoundingClientRect().width;
      const gap = channelGap(span, count, preferredGap);
      const thickness = (span - (count - 1) * gap) / count;
      const widthLimit = Math.min(
        railProbe.getBoundingClientRect().width,
        bounds.width - preferredGap - 1
      );
      const visible = fitChannelLabelRail({
        placement: horizontal ? "left" : "bottom",
        span,
        thickness,
        gap,
        widthLimit: widthLimit + overhang,
        metrics,
      });
      const axisHeight = axisProbe.getBoundingClientRect().height;
      const displayHeight = displayProbe.getBoundingClientRect().height;
      const readoutSize =
        !horizontal || thickness >= displayHeight
          ? "display"
          : thickness >= axisHeight
            ? "axis"
            : "hidden";
      const key = JSON.stringify([gap, visible, readoutSize]);
      setFit((previous) => (previous?.key === key ? previous : { key, gap, visible, readoutSize }));
    };
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(bars);
    for (const probe of probes.children) observer.observe(probe);
    for (const probe of labelProbes.querySelectorAll("span")) observer.observe(probe);
    return () => observer.disconnect();
  }, [active, horizontal, namesKey]);

  return { barsRef, probesRef, fit };
}

import { useLayoutEffect, useRef, useState } from "react";

const MIN_COMFORTABLE_BAR = 4;
const LABEL_GAP = 3;

function channelGap(span, count, preferredGap) {
  if (count < 2) return 0;
  const fittingGap = (span - MIN_COMFORTABLE_BAR * count) / (count - 1);
  const minimumGap = span >= 2 * count - 1 ? 1 : 0;
  return Math.min(preferredGap, Math.max(minimumGap, fittingGap));
}

function fitLabels(span, thickness, gap, extents) {
  const candidates = [];
  for (const [index, extent] of extents.entries()) {
    const start = (index + 0.5) * thickness + index * gap - extent / 2;
    // The label stays centered over its bar even when it is wider than the bar.
    if (extent > 0 && start >= 0 && start + extent <= span) {
      candidates.push({ index, start, extent });
    }
  }
  for (let slots = candidates.length; slots > 0; slots--) {
    const visible = Array(extents.length).fill(false);
    let end = 0;
    let overlaps = false;
    for (let slot = 0; slot < slots; slot++) {
      const i =
        slots > 1
          ? Math.round((slot * (candidates.length - 1)) / (slots - 1))
          : Math.floor(candidates.length / 2);
      const { index, start, extent } = candidates[i];
      if (start < end) {
        overlaps = true;
        break;
      }
      visible[index] = true;
      end = start + extent + LABEL_GAP;
    }
    if (!overlaps) return visible;
  }
  return Array(extents.length).fill(false);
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
    const [gapProbe, railProbe, axisProbe, displayProbe, ...labelProbes] = [...probes.children];
    const measure = () => {
      const bounds = bars.getBoundingClientRect();
      const span = horizontal ? bounds.height : bounds.width;
      if (!(span > 0)) return;
      const count = labelProbes.length;
      if (count === 0) return;
      const preferredGap = gapProbe.getBoundingClientRect().width;
      const gap = channelGap(span, count, preferredGap);
      const thickness = (span - (count - 1) * gap) / count;
      const widthLimit = Math.min(
        railProbe.getBoundingClientRect().width,
        bounds.width - preferredGap - 1
      );
      const labelRects = labelProbes.map((probe) => probe.getBoundingClientRect());
      const extents = labelRects.map(({ width, height }) =>
        horizontal ? (width <= widthLimit ? height : 0) : width
      );
      const hasMetrics = labelRects.some(({ width }) => width > 0);
      const visible = hasMetrics ? fitLabels(span, thickness, gap, extents) : null;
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
    return () => observer.disconnect();
  }, [active, horizontal, namesKey]);

  return { barsRef, probesRef, fit };
}

import { useLayoutEffect, useRef, useState } from "react";
import { fitChannelLabelRail, measureChannelLabels } from "../../lib/channelLabelLayout.js";

const MIN_COMFORTABLE_BAR = 4;

// A five-character reading can extend by one whole pixel per side only
// when that leaves at least two pixels between adjacent numbers, as on P4.
export function verticalReadoutOverhang(gap) {
  return gap >= 4 ? 1 : 0;
}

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
    // All channels have the same track and responsive type sizes. Measure once on
    // resize, never from a live number whose character count changes every frame.
    const track = bars.querySelector(
      horizontal ? "[data-level-meter-bar-region]" : "[data-level-meter-bar-fill]"
    );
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
      let readoutGeometry = null;
      if (track && axisHeight > 0 && displayHeight > 0 && readoutSize !== "hidden") {
        const { width, height } = track.getBoundingClientRect();
        const wrap = horizontal && track.querySelector("[data-level-readout-wrap]");
        const padding = wrap ? parseFloat(getComputedStyle(wrap).paddingLeft) || 0 : 0;
        // Match LevelReadout's 3em container queries and endpoint alignment.
        const available = horizontal
          ? width - 2 * padding
          : width + 2 * verticalReadoutOverhang(gap);
        const fontPx =
          readoutSize === "display" && available >= 3 * displayHeight ? displayHeight : axisHeight;
        if (available >= 3 * axisHeight)
          readoutGeometry = {
            length: horizontal ? width : height,
            extent: horizontal ? padding + 3 * fontPx : (axisHeight + fontPx) / 2,
            fontPx,
          };
      }
      const key = JSON.stringify([gap, visible, readoutSize, readoutGeometry]);
      setFit((previous) =>
        previous?.key === key ? previous : { key, gap, visible, readoutSize, readoutGeometry }
      );
    };
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(bars);
    if (track) observer.observe(track);
    for (const probe of probes.children) observer.observe(probe);
    for (const probe of labelProbes.querySelectorAll("span")) observer.observe(probe);
    return () => observer.disconnect();
  }, [active, horizontal, namesKey]);

  return { barsRef, probesRef, fit };
}

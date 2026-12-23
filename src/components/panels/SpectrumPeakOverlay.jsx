import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { placeSpectrumPeakMarkers } from "../../math/spectrumPeakMarkers.js";

const labelStyle =
  "absolute whitespace-nowrap rounded-xs bg-secondary/40 backdrop-blur-[2px] px-1 py-0 font-[family-name:var(--ui-font-mono)] text-[length:var(--ui-font-s)] tabular-nums text-[color:var(--ui-text-annotation)]";

export function SpectrumPeakOverlay({ labels, snapshot }) {
  const plot = useRef(null);
  const probe = useRef(null);
  const [metrics, setMetrics] = useState(null);

  // Measure one monospace cell and the label padding on resize, never per audio frame.
  useLayoutEffect(() => {
    const area = plot.current;
    const cell = probe.current;
    const measure = () => {
      const { width, height } = area.getBoundingClientRect();
      const text = cell.getBoundingClientRect();
      const box = cell.parentElement.getBoundingClientRect();
      setMetrics({
        width,
        height,
        charWidth: text.width,
        padding: box.width - text.width,
        lineHeight: box.height,
        dotSize: 6,
      });
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(cell);
    observer.observe(cell.parentElement, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  const placed = metrics ? placeSpectrumPeakMarkers(labels, metrics) : [];
  return (
    <div
      ref={plot}
      className="pointer-events-none absolute inset-x-0 top-[var(--ui-chart-inset-top)] bottom-[var(--ui-space-0)] z-[9]"
    >
      <div aria-hidden="true" className={`${labelStyle} invisible left-0 top-0`}>
        <span className="inline-block" ref={probe}>
          0
        </span>
      </div>
      {placed.map(({ peak, label, dot }) => (
        <Fragment key={peak.key}>
          <div
            className="absolute rounded-full"
            style={{
              left: dot.x,
              top: dot.y,
              width: dot.w,
              height: dot.h,
              backgroundColor: snapshot
                ? "var(--ui-spectrum-primary-snap)"
                : "var(--ui-spectrum-primary)",
            }}
          />
          <div
            data-spectrum-peak-marker
            className={labelStyle}
            style={{ left: label.x, top: label.y }}
          >
            {peak.freqLabel}
          </div>
        </Fragment>
      ))}
    </div>
  );
}

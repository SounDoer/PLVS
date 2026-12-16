import { useCallback, useLayoutEffect, useRef } from "react";
import { usePanelFrames } from "../../hooks/usePanelFrames.js";
import {
  applyCanvasBackingSize,
  useCanvasSizeObserver,
} from "../../hooks/useCanvasBackingStore.js";
import { panelOrientation } from "../../math/panelOrientation.js";
import { chartEnvelopeWidth, chartTraceWidth } from "../../theme/cssTokens.js";
import { createWaveformWebGL } from "./waveformWebGL.js";

// Snap adjacent edges together. Rounding individual heights accumulates error
// when a compact layout splits a fractional CSS height across many channels.
function measureBands(container, vertical, extent) {
  const bounds = container.getBoundingClientRect();
  const origin = vertical ? bounds.left : bounds.top;
  const span = vertical ? bounds.width : bounds.height;
  if (!(span > 0)) return null;
  const rows = container.querySelectorAll("[data-waveform-lane]");
  const bands = new Float32Array(rows.length * 3);
  let start = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect();
    const edge = (vertical ? r.right : r.bottom) - origin;
    const end = i === rows.length - 1 ? extent : Math.round((edge * extent) / span);
    bands.set([end - start, vertical ? r.width : r.height, start], 3 * i);
    start = end;
  }
  return bands;
}

export function WaveformSurface({ lanes, onBackingWidth, onBackend, lost, maxRatio }) {
  const canvasRef = useRef(null);
  const renderer = useRef(null);
  const layout = useRef(null);
  const snapshot = useRef(null);
  const frames = usePanelFrames();
  const { orientation } = lanes[0];
  const { vertical } = panelOrientation(orientation);
  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const current = snapshot.current;
    const box = layout.current;
    if (
      !canvas ||
      !current ||
      !renderer.current ||
      !box ||
      box.timePixels !== current[0].timePixels ||
      box.orientation !== current[0].orientation ||
      box.bands.length !== 3 * current.length
    )
      return;
    applyCanvasBackingSize(canvas, box.size);
    const root = document.documentElement;
    if (
      !renderer.current.draw(current, box.bands, {
        timeCss: box.timeCss,
        envelopeWidth: chartEnvelopeWidth(root),
        traceWidth: chartTraceWidth(root),
      })
    ) {
      if (!renderer.current.glLost()) onBackend("canvas");
    }
  }, [onBackend]);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const init = () => {
      try {
        renderer.current = createWaveformWebGL(canvas);
      } catch {
        // Some WebViews throw when context creation is blocked.
        renderer.current = null;
      }
      if (!renderer.current) onBackend("canvas");
    };
    const lose = (event) => {
      event.preventDefault();
      frames.cancel(paint);
      renderer.current = null;
      onBackend("lost");
    };
    const restore = () => {
      init();
      if (renderer.current) onBackend("webgl");
    };
    canvas.addEventListener("webglcontextlost", lose);
    canvas.addEventListener("webglcontextrestored", restore);
    init();
    return () => {
      frames.cancel(paint);
      canvas.removeEventListener("webglcontextlost", lose);
      canvas.removeEventListener("webglcontextrestored", restore);
      renderer.current?.dispose();
      renderer.current = null;
    };
  }, [frames, onBackend, paint]);

  const measure = useCallback(
    (size) => {
      const canvas = canvasRef.current;
      const timePixels = vertical ? size.height : size.width;
      const extent = vertical ? size.width : size.height;
      const timeCss = vertical ? canvas.clientHeight : canvas.clientWidth;
      if (!timePixels || !extent || !timeCss) return;
      const bands = measureBands(canvas.closest("[data-waveform-lanes]"), vertical, extent);
      if (!bands) return;
      layout.current = { bands, timePixels, timeCss, size, orientation };
      onBackingWidth(timePixels);
      frames.request(paint);
    },
    [frames, onBackingWidth, orientation, paint, vertical]
  );
  useCanvasSizeObserver(canvasRef, {
    onResize: measure,
    enabled: !lost,
    trackClientSize: true,
    maxDevicePixelRatioX: vertical ? undefined : maxRatio,
    maxDevicePixelRatioY: vertical ? maxRatio : undefined,
  });
  useLayoutEffect(() => {
    const previous = snapshot.current;
    snapshot.current = lanes;
    if (lost) return;
    const box = layout.current;
    if (box && (box.bands.length !== lanes.length * 3 || box.orientation !== orientation))
      measure(box.size);
    if (
      !previous ||
      previous[0].orientation !== orientation ||
      previous[0].timePixels !== lanes[0].timePixels
    ) {
      frames.cancel(paint);
      paint();
    } else frames.request(paint);
  }, [frames, lanes, lost, measure, orientation, paint]);
  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 h-full w-full"
      style={{ visibility: lost ? "hidden" : undefined }}
    />
  );
}

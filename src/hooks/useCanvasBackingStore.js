import { useLayoutEffect, useRef, useState } from "react";

import { watchDevicePixelRatio } from "../lib/devicePixelRatioWatch.js";

const EMPTY_BACKING_SIZE = Object.freeze({ dpr: 1, width: 0, height: 0 });

/**
 * @param {number} dpr
 */
function cappedScale(dpr, cap) {
  return Number.isFinite(cap) && cap > 0 ? Math.min(dpr, cap) : dpr;
}

/**
 * @param {number} cssPx
 * @param {number} dpr
 */
function backingAxis(cssPx, devicePx, dpr, cap) {
  const scale = cappedScale(dpr, cap);
  if (scale === dpr && Number.isFinite(devicePx)) return devicePx;
  return Math.round(cssPx * scale);
}

/**
 * Backing-store size for a canvas box. `box` holds the fractional CSS content box and, where the
 * browser reports it, the device-pixel content box.
 *
 * The device-pixel box is the number of physical pixels the element actually covers after layout
 * snapping, so a backing store of that size maps 1:1 onto the screen and nothing is resampled. The
 * rounded `css x dpr` fallback can be one pixel off, which blurs 1 px lines slightly. A capped axis
 * is resampled by design, so it always uses the cap.
 * @param {any} box
 * @param {number} dpr
 * @param {{ maxDprX?: number, maxDprY?: number }} [options]
 */
export function canvasBackingSize(box, dpr, { maxDprX, maxDprY } = {}) {
  return {
    dpr,
    width: backingAxis(box.cssWidth, box.deviceWidth, dpr, maxDprX),
    height: backingAxis(box.cssHeight, box.deviceHeight, dpr, maxDprY),
  };
}

function observeDevicePixels(observer, canvas) {
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    // WebKit has no device-pixel box; the CSS box plus the DPR watch covers it there.
    observer.observe(canvas);
  }
}

export function applyCanvasBackingSize(canvas, { width, height }) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

/**
 * Measures a canvas's own box without clearing the bitmap. Shared by
 * every PLVS canvas; see "Screen-space sizes" in docs/architecture.md.
 *
 * Sizes come from ResizeObserver after the initial layout read. With trackClientSize,
 * also check the integer CSS dimensions used by canvasCssScale on resize.
 * Notifications and DPR changes coalesce into one animation frame.
 * `onResize({ dpr, width, height })` runs when a tracked dimension changes.
 *
 * `maxDevicePixelRatio` caps both axes; `maxDevicePixelRatioX` / `Y` cap one axis (the Waveform caps
 * width for decimation cost and keeps height sharp).
 */
export function useCanvasSizeObserver(canvasRef, options = {}) {
  const {
    onResize,
    enabled = true,
    trackClientSize = false,
    preserveSizeOnResume = false,
  } = options;
  const maxDprX = options.maxDevicePixelRatioX ?? options.maxDevicePixelRatio;
  const maxDprY = options.maxDevicePixelRatioY ?? options.maxDevicePixelRatio;
  const onResizeRef = useRef(onResize);
  const hasObservedBox = useRef(false);

  useLayoutEffect(() => {
    onResizeRef.current = onResize;
  }, [onResize]);

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let rafId = 0;
    let last = null;
    let lastClientWidth;
    let lastClientHeight;
    let box = { cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight };

    const apply = () => {
      rafId = 0;
      const next = canvasBackingSize(box, window.devicePixelRatio || 1, {
        maxDprX,
        maxDprY,
      });
      // A CSS pen uses the rounded client box. At 2x that box can change
      // by a CSS pixel while the backing store stays exactly the same size.
      const clientWidth = trackClientSize ? canvas.clientWidth : undefined;
      const clientHeight = trackClientSize ? canvas.clientHeight : undefined;
      if (
        last &&
        lastClientWidth === clientWidth &&
        lastClientHeight === clientHeight &&
        last.dpr === next.dpr &&
        last.width === next.width &&
        last.height === next.height
      ) {
        return;
      }
      lastClientWidth = clientWidth;
      lastClientHeight = clientHeight;
      last = next;
      onResizeRef.current?.(next);
    };
    const schedule = () => {
      if (!rafId) rafId = requestAnimationFrame(apply);
    };

    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver((entries) => {
            const entry = entries[entries.length - 1];
            const device = entry.devicePixelContentBoxSize?.[0];
            box = {
              cssWidth: entry.contentRect.width,
              cssHeight: entry.contentRect.height,
              deviceWidth: device?.inlineSize,
              deviceHeight: device?.blockSize,
            };
            hasObservedBox.current = box.cssWidth > 0 && box.cssHeight > 0;
            schedule();
          })
        : null;
    // On resume, keep the last precise size until the new observer reports.
    // A rounded client box can move the plot by a device pixel for one frame.
    if (!preserveSizeOnResume || !observer || !hasObservedBox.current) apply();
    if (observer) observeDevicePixels(observer, canvas);
    // Device-pixel observers can miss changes confined to the CSS box.
    const clientObserver =
      trackClientSize &&
      observer &&
      "devicePixelContentBoxSize" in (globalThis.ResizeObserverEntry?.prototype ?? {})
        ? new ResizeObserver(schedule)
        : null;
    clientObserver?.observe(canvas);
    const unwatchDpr = watchDevicePixelRatio(() => {
      // The device-pixel box belongs to the old ratio. Fall back to the CSS box until the observer
      // reports the new one.
      box = { cssWidth: box.cssWidth, cssHeight: box.cssHeight };
      schedule();
    });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer?.disconnect();
      clientObserver?.disconnect();
      unwatchDpr();
    };
  }, [canvasRef, enabled, maxDprX, maxDprY, trackClientSize, preserveSizeOnResume]);
}

// Changing either dimension erases the bitmap. Resize in the same commit as
// the caller's drawing layout effect, even when ResizeObserver corrects a
// rounded client box one frame after the window becomes visible.
export function useCanvasBackingStoreSize(canvasRef, enabled = true) {
  const [size, setSize] = useState(EMPTY_BACKING_SIZE);
  useCanvasSizeObserver(canvasRef, { enabled, onResize: setSize, preserveSizeOnResume: true });
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (enabled && canvas && size.width > 0 && size.height > 0)
      applyCanvasBackingSize(canvas, size);
  }, [canvasRef, enabled, size]);
  return size;
}

import { panelOrientation } from "../math/panelOrientation.js";
import { applyCanvasBackingSize } from "./useCanvasBackingStore.js";
import { usePanelFrames } from "./usePanelFrames.js";
import { createContext, useContext, useEffect, useEffectEvent, useRef } from "react";
import { SPECTROGRAM_DB_MIN } from "../config/scales.js";
import { heatmapProjection, heatmapLevel } from "../math/heatmapProjection.js";
import { spectrogramFrameEndMs } from "../math/spectrogramTimeline.js";
import { spectrogramColorFrac } from "../theme/spectrogramColormap.js";
import {
  beginPanelCpuSample,
  finishPanelCpuSample,
  recordPanelCpuEvent,
} from "../dev/panelCpuProfiler.js";

// Only the Web Display entry provides a raster budget and optional pixel kernel.
export const SpectrogramRasterContext = createContext(
  /** @type {ReturnType<typeof import("../webDisplay/spectrogramRaster.js").createSpectrogramRaster>|null} */ (
    null
  )
);

/**
 * The colour ramp as whole pixels rather than component bytes, so a painted pixel costs one store
 * instead of four. Packed through a byte view rather than by shifting, which keeps the word order
 * whatever the platform's is.
 *
 * Memoised on the ramp it came from -- one entry, because a session paints from one theme.
 */
let packedLutCache = { source: null, packed: null };

/**
 * @param {number[]} colormapLut
 */
function packedColormap(colormapLut) {
  if (packedLutCache.source === colormapLut) return packedLutCache.packed;
  const packed = new Uint32Array(256);
  const pixel = new Uint8Array(4);
  const asWord = new Uint32Array(pixel.buffer);
  for (let step = 0; step < 256; step++) {
    pixel[0] = colormapLut[step * 3];
    pixel[1] = colormapLut[step * 3 + 1];
    pixel[2] = colormapLut[step * 3 + 2];
    // Alpha rides the same step the colour does: the ramp fades in as it warms up.
    pixel[3] = step;
    packed[step] = asWord[0];
  }
  packedLutCache = { source: colormapLut, packed };
  return packed;
}

// Two bounded generations. A batch includes the cost of populating a cold
// window. Occasional hits must not keep an otherwise unprofitable cache active.
function liveColorSteps(limit, projection, height, dbFloor) {
  let current = new WeakMap();
  let previous = new WeakMap();
  let size = 0;
  let reads = 0;
  let repeats = 0;
  let paused = false;
  return (snap) => {
    if (snap.dbAt || !snap.dbList) return null;
    if (reads === 2 * limit) {
      // In WebKit 10% reuse lost time, while 50% still helped. Leave
      // headroom for the first pass, when even stable rows are cold.
      paused = repeats * 3 < reads;
      reads = repeats = 0;
    }
    const levels = snap.dbList;
    const entry = current.get(levels) ?? previous.get(levels);
    reads++;
    if (entry !== undefined) repeats++;
    if (entry) return entry;
    // A weak marker lets us detect recovery without allocating a step vector.
    if (paused && entry === false) return null;
    if (size === limit) {
      previous = current;
      current = new WeakMap();
      size = 0;
    }
    size++;
    if (paused) {
      current.set(levels, false);
      return null;
    }
    const steps = new Uint8Array(height);
    for (let y = 0; y < height; y++) {
      const db = heatmapLevel(projection, snap, y);
      steps[y] = Math.round(spectrogramColorFrac(db, dbFloor) * 255);
    }
    current.set(levels, steps);
    return steps;
  };
}

/**
 * @param {number} width
 * @param {number} height
 * @param {number} xStart
 * @param {number} xEnd
 * @param {number} dbFloor
 */
function paintSpan(words, width, height, xStart, xEnd, snap, projection, packed, dbFloor) {
  for (let y = 0; y < height; y++) {
    const db = heatmapLevel(projection, snap, y);
    const word = packed[Math.round(spectrogramColorFrac(db, dbFloor) * 255)];
    const rowBase = y * width;
    for (let x = xStart; x < xEnd; x++) {
      words[rowBase + x] = word;
    }
  }
}

/**
 * Slides the painted image left by whole pixels, which is all a live Spectrogram does between one
 * frame and the next: one 40 ms row is a fraction of a pixel wide, so most frames move the image
 * by nothing at all and the ones that move it move it by one or two columns.
 *
 * Whole pixels only, because that is all an image can shift. The remainder is not thrown away --
 * the caller tracks which instant the leftmost column stands for and shifts again once another
 * whole pixel has accrued, so the image lags the true window by less than one column and never
 * accumulates beyond it.
 * @param {number} shiftPx
 * @param {Float64Array|null} [columnTimes] Source timestamps to slide with the pixels.
 */
export function scrollSpectrogramImageData(imageData, shiftPx, columnTimes = null) {
  const { data, width: W, height: H } = imageData;
  if (!(shiftPx > 0) || shiftPx >= W) return false;
  columnTimes?.copyWithin(0, shiftPx);
  const words = new Uint32Array(data.buffer, data.byteOffset, W * H);
  for (let y = 0; y < H; y++) {
    const rowBase = y * W;
    words.copyWithin(rowBase, rowBase + shiftPx, rowBase + W);
  }
  return true;
}

/**
 * How far a slidable image has to move, and which columns it then owes.
 *
 * Split out because it is the whole of the correctness argument: the image's leftmost column
 * stands for `paintedOldestMs`, not for the window's true `oldestMs`, and the two are allowed to
 * differ by up to one column. Returning the new origin rather than deriving it from the window is
 * what keeps that difference bounded instead of accumulating.
 *
 * The strip also reaches back to the newest row the image was painted with. That row had no
 * successor yet, so its end was a guess (`ts + sampleMs`). When the window's edge stood past that
 * guess, the columns beyond it were cleared; the successor then moves the image by fewer columns
 * than that, and a strip of only the columns that scrolled in would leave them as a seam.
 *
 * @returns {{ shiftPx: number, paintedOldestMs: number, xFrom: number }}
 * @param {number} paintedOldestMs
 * @param {number} oldestMs
 * @param {number} span
 * @param {number} width
 * @param {number} [paintedNewestRowMs] timestamp of the newest row in the painted image
 */
export function spectrogramScrollPlan(paintedOldestMs, oldestMs, span, width, paintedNewestRowMs) {
  const shiftPx = Math.floor(((oldestMs - paintedOldestMs) / span) * width);
  if (!(shiftPx >= 0) || shiftPx >= width) {
    return { shiftPx: width, paintedOldestMs: oldestMs, xFrom: 0 };
  }
  const nextOldestMs = paintedOldestMs + (shiftPx / width) * span;
  // Even a frame that has not earned a whole column redraws the newest one: a row lands in it
  // before it has a column of its own, and one column costs nothing.
  let xFrom = width - Math.max(1, shiftPx);
  const newestRowX = Math.floor(((paintedNewestRowMs - nextOldestMs) / span) * width);
  if (newestRowX < xFrom) xFrom = Math.max(0, newestRowX);
  return { shiftPx, paintedOldestMs: nextOldestMs, xFrom };
}

/**
 * @param {number} target
 * @param {number} endIdx
 */
function upperBoundTimestamp(view, target, startIdx, endIdx) {
  let lo = startIdx;
  let hi = endIdx + 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (view.timestampAt(mid) <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Rows a repaint draws, whole or strip: from the row already in progress at its left edge through
 * the newest row at or before its right edge.
 *
 * The row at the left edge is found by timestamp, not by reaching back one `sampleMs`. That period
 * is the newest interval only, and live rows tick at 40-48 ms around a 40 ms gate: a row longer
 * than the newest interval fell outside the reach, and the columns it owned were cleared and left
 * transparent -- a 1 px seam that then slid across the image. Measured in the dev app on 2026-10-14.
 *
 * @param {number} stripOldestMs time of the strip's leftmost column
 * @param {number} newestMs time of the image's right edge
 * @returns {{ startIdx: number, endIdx: number }} empty when `endIdx < startIdx`
 */
export function spectrogramStripRange(view, stripOldestMs, newestMs) {
  const last = view.length - 1;
  const endIdx = upperBoundTimestamp(view, newestMs, 0, last) - 1;
  const startIdx = Math.max(0, upperBoundTimestamp(view, stripOldestMs, 0, last) - 1);
  return { startIdx, endIdx };
}

// Cheap admission hint only. Actual reuse always requires array identity.
function overlaps(previous, view, start, end) {
  if (previous === view) return true;
  if (previous?.liveColorSource !== view.liveColorSource) return false;
  const probes = Math.min(12, end - start + 1);
  let matches = 0;
  for (let j = 0; j < probes; j++) {
    const i = start + Math.floor(((j + 0.5) * (end - start + 1)) / probes);
    const time = view.timestampAt(i);
    const k = upperBoundTimestamp(previous, time, 0, previous.length - 1) - 1;
    if (k < 0 || previous.timestampAt(k) !== time) continue;
    const levels = view.rowAt(i)?.dbList;
    if (levels && levels === previous.rowAt(k)?.dbList) matches++;
  }
  return matches * 3 >= probes;
}

function isDenseWindow(startIdx, endIdx, width) {
  return endIdx - startIdx + 1 > width * 4;
}

/**
 * @param {number} startIdx
 * @param {number} endIdx
 * @param {number} oldestMs
 * @param {number} span
 * @param {number} sampleMs
 * @param {number} dbFloor
 * @param {Float64Array|null} [columnTimes] Frame timestamps per column, NaN in gaps.
 * @param {ReturnType<typeof liveColorSteps>|null} [colors]
 * @param {boolean} [dense] Use the same sampling rule for strips as for the complete window.
 */
export function paintSpectrogramImageData(
  imageData,
  snaps,
  startIdx,
  endIdx,
  oldestMs,
  span,
  sampleMs,
  projection,
  colormapLut,
  dbFloor,
  xFrom = 0,
  xTo = imageData.width,
  columnTimes = null,
  dense = isDenseWindow(startIdx, endIdx, imageData.width),
  colors = null,
  plan = null
) {
  const { data, width: W, height: H } = imageData;
  const words = new Uint32Array(data.buffer, data.byteOffset, W * H);
  // Cleared per column range rather than whole, so an incremental repaint leaves the columns it is
  // not responsible for alone -- and so a real gap in time stays transparent either way.
  if (!plan)
    for (let y = 0; y < H; y++) {
      const rowBase = y * W;
      words.fill(0, rowBase + xFrom, rowBase + xTo);
    }
  // Keep each column's source timestamp alongside its pixels. A ring index
  // would change as old frames expire, and a later strip may use a different cadence.
  columnTimes?.fill(NaN, xFrom, xTo);
  const packed = packedColormap(colormapLut);

  // rowAt may schedule an archive read. Check coverage first so revisiting a real gap never
  // asks for the frame before it again.
  // At long zoom levels, thousands of frames collapse into a few hundred physical pixels. Resolve
  // the newest active frame per pixel instead of walking every retained frame; work is bounded by
  // canvas width while real timestamp gaps remain transparent.
  if (dense) {
    for (let x = xFrom; x < xTo; x++) {
      const targetMs = oldestMs + ((x + 0.5) / W) * span;
      const index = upperBoundTimestamp(snaps, targetMs, startIdx, endIdx) - 1;
      if (index < startIdx || index > endIdx) continue;
      if (!(targetMs < spectrogramFrameEndMs(snaps, index, sampleMs))) continue;
      const snap = snaps.rowAt(index);
      if (!snap || (!snap.dbAt && !snap.dbList) || !Number.isFinite(snap.timestampMs)) continue;
      if (columnTimes) columnTimes[x] = snap.timestampMs;
      if (plan) plan.add(snap, x, x + 1);
      else paintSpan(words, W, H, x, x + 1, snap, projection, packed, dbFloor);
    }
    return plan?.finish(words, packed, projection, dbFloor, paintSpan);
  }

  for (let i = startIdx; i <= endIdx; i++) {
    const ts = snaps.timestampAt(i);
    if (!Number.isFinite(ts)) continue;
    // Place the column at the x of its real timestamp; tiny scheduling jitter is stitched to the
    // next frame, while real gaps in time stay unpainted (blank).
    const xStart = Math.max(xFrom, Math.round(((ts - oldestMs) / span) * W));
    const endMs = spectrogramFrameEndMs(snaps, i, sampleMs);
    const xEnd = Math.min(xTo, Math.round(((endMs - oldestMs) / span) * W));
    if (xEnd <= xStart) continue;
    const snap = snaps.rowAt(i);
    if (!snap || (!snap.dbAt && !snap.dbList)) continue;
    columnTimes?.fill(ts, xStart, xEnd);
    if (plan) {
      plan.add(snap, xStart, xEnd);
      continue;
    }
    // Choose once per span. Keep the direct loop inline in paintSpan:
    // a per-pixel step helper slowed even uncached desktop redraws in WebKit.
    const steps = colors?.(snap);
    if (!steps) {
      paintSpan(words, W, H, xStart, xEnd, snap, projection, packed, dbFloor);
      continue;
    }
    for (let y = 0; y < H; y++) {
      const word = packed[steps[y]];
      const rowBase = y * W;
      for (let x = xStart; x < xEnd; x++) words[rowBase + x] = word;
    }
  }
  return plan?.finish(words, packed, projection, dbFloor, paintSpan);
}

export function useSpectrogramCanvas({
  orientation = "right-to-left",
  canvasRef,
  snapRef,
  oldestMs,
  newestMs,
  sampleMs,
  selectedOffset,
  frozenSnaps,
  colormapLut,
  minHz = 20,
  maxHz = 20000,
  dbFloor = SPECTROGRAM_DB_MIN,
  tiltDbPerOctave = 0,
  sourceVersion = 0,
  canvasSize = null,
  enabled = true,
  onPaint = null,
}) {
  const frames = usePanelFrames();
  const raster = useContext(SpectrogramRasterContext);
  const notifyPaint = useEffectEvent(() => onPaint?.());
  const paramsRef = useRef(/** @type {Record<string, any>} */ ({}));
  const cacheRef = useRef(
    /** @type {Record<string, any>} */ ({
      W: 0,
      H: 0,
      projection: null,
      bands: null,
      tiltDbPerOctave: NaN,
      imageData: null,
      columnTimes: null,
      // Which instant the leftmost painted column stands for, and the view it was painted from.
      // Together they say whether the image on screen can be slid instead of redrawn.
      paintedOldestMs: NaN,
      paintedSpan: NaN,
      paintedSnaps: null,
      // The newest row in that image: its end was a guess, so the next strip redraws from it.
      paintedNewestRowMs: NaN,
      // The colour ramp and floor every painted pixel was mapped through.
      paintedColormapLut: null,
      paintedDbFloor: NaN,
    })
  );
  const lastPaintRef = useRef({
    orientation: "",
    len: -1,
    version: -1,
    oldestMs: NaN,
    newestMs: NaN,
    sel: -1,
    W: 0,
    H: 0,
    minHz: 20,
    maxHz: 20000,
    colormapLut: null,
    dbFloor: NaN,
    tiltDbPerOctave: NaN,
  });

  useEffect(() => {
    paramsRef.current = {
      oldestMs,
      newestMs,
      sampleMs,
      selectedOffset,
      frozenSnaps,
      colormapLut,
      minHz,
      maxHz,
      dbFloor,
      tiltDbPerOctave,
    };
  }, [
    oldestMs,
    newestMs,
    sampleMs,
    selectedOffset,
    frozenSnaps,
    colormapLut,
    minHz,
    maxHz,
    dbFloor,
    tiltDbPerOctave,
  ]);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => raster?.release(cache);
  }, [raster]);

  useEffect(() => {
    if (!enabled) {
      // The other mode can overwrite the shared canvas with identical input data.
      lastPaintRef.current.len = -1;
      raster?.release(cacheRef.current);
      cacheRef.current.colors = null;
      return;
    }

    function draw() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvasSize) {
        if (!canvasSize.width || !canvasSize.height) {
          raster?.release(cacheRef.current);
          return;
        }
        if (!raster) applyCanvasBackingSize(canvas, canvasSize);
      }
      const geometry = panelOrientation(orientation);
      // Keep the last complete canvas visible while a guest prepares a larger bitmap.
      const size = raster && canvasSize ? canvasSize : canvas;
      const W = geometry.vertical ? size.height : size.width;
      const H = geometry.vertical ? size.width : size.height;
      if (W === 0 || H === 0) {
        raster?.release(cacheRef.current);
        return;
      }

      const {
        oldestMs,
        newestMs,
        sampleMs,
        selectedOffset,
        frozenSnaps,
        colormapLut,
        minHz,
        maxHz,
        dbFloor,
      } = paramsRef.current;
      if (!colormapLut || colormapLut.length < 256 * 3) {
        if (cacheRef.current.pendingRaster) raster.release(cacheRef.current);
        return;
      }
      const snaps = frozenSnaps ?? snapRef.current;
      const len = snaps ? snaps.length : 0;
      const version = snaps?.version ?? 0;

      const cache = cacheRef.current;
      const last = lastPaintRef.current;
      const job = cache.pendingRaster;
      const sameMapping =
        last.orientation === orientation &&
        last.W === W &&
        last.H === H &&
        last.minHz === minHz &&
        last.maxHz === maxHz &&
        last.colormapLut === colormapLut &&
        last.dbFloor === dbFloor &&
        last.tiltDbPerOctave === tiltDbPerOctave;
      if (job) {
        if (
          !len ||
          frozenSnaps ||
          selectedOffset >= 0 ||
          job.view.liveColorSource !== snaps.liveColorSource ||
          !sameMapping ||
          cache.bands !== snaps.rowAt(len - 1)?.bands ||
          !(newestMs > oldestMs)
        ) {
          raster.release(cache);
        } else if (!job.done) {
          job.wake = schedule;
          return;
        } else {
          // Completed pixels are donors only until the latest view is checked.
          cache.pendingRaster = null;
          cache.paintedSnaps = job.view;
        }
      }
      // Skip repaint when nothing changed.
      if (
        cache.paintedSnaps === snaps &&
        sameMapping &&
        last.len === len &&
        last.version === version &&
        last.oldestMs === oldestMs &&
        last.newestMs === newestMs &&
        last.sel === selectedOffset
      ) {
        if (job?.done) {
          const ctx = canvas.getContext("2d");
          if (ctx) submit(ctx);
          return;
        }
        recordPanelCpuEvent("spectrogram2d", "signatureSkip");
        return;
      }
      recordPanelCpuEvent("spectrogram2d", "dirtyPaint");
      lastPaintRef.current = {
        orientation,
        len,
        version,
        oldestMs,
        newestMs,
        sel: selectedOffset,
        W,
        H,
        minHz,
        maxHz,
        colormapLut,
        dbFloor,
        tiltDbPerOctave,
      };

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const span = Number.isFinite(oldestMs) && Number.isFinite(newestMs) ? newestMs - oldestMs : 0;
      const firstSnap = snaps && snaps.length > 0 ? snaps.rowAt(snaps.length - 1) : null;
      const bands = firstSnap?.bands;
      if (!bands || bands.length === 0 || len === 0 || span <= 0) {
        // The erased canvas no longer owns a source for incremental painting.
        raster?.release(cache);
        cache.colors = null;
        cache.paintedSnaps = null;
        cache.paintedOldestMs = NaN;
        if (raster && canvasSize) applyCanvasBackingSize(canvas, canvasSize);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        notifyPaint();
        return;
      }
      if (
        cache.W !== W ||
        cache.H !== H ||
        cache.minHz !== minHz ||
        cache.maxHz !== maxHz ||
        cache.tiltDbPerOctave !== tiltDbPerOctave ||
        cache.bands !== bands ||
        !cache.projection
      ) {
        raster?.release(cache);
        cache.projection = heatmapProjection(bands, H, minHz, maxHz, tiltDbPerOctave);
        cache.imageData = null;
        cache.columnTimes = new Float64Array(W);
        cache.W = W;
        cache.H = H;
        cache.minHz = minHz;
        cache.maxHz = maxHz;
        cache.tiltDbPerOctave = tiltDbPerOctave;
        cache.bands = bands;
        // A fresh buffer holds nothing to slide.
        cache.paintedOldestMs = NaN;
      }

      // Including the row already in progress at the left edge: it owns the leftmost columns.
      const { startIdx, endIdx } = spectrogramStripRange(snaps, oldestMs, newestMs);
      if (endIdx < startIdx) {
        raster?.release(cache);
        cache.colors = null;
        cache.paintedSnaps = null;
        if (raster && canvasSize) applyCanvasBackingSize(canvas, canvasSize);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        cache.paintedOldestMs = NaN;
        notifyPaint();
        return;
      }

      // A live window that has only moved forward can slide what is already painted and draw the
      // strip that just came into view. Everything else -- a zoom, a pan, a frozen snapshot, a
      // changed colour ramp, floor, tilt, size or frequency range -- redraws in full, because each
      // of those changes what some already-painted pixel should be. The eligibility test is
      // therefore written as "nothing but time moved", not as a list of things to invalidate: a
      // control added later fails it by default rather than silently keeping a stale image.
      // The window's ends are history timestamps, so its length jitters by milliseconds even when
      // nothing has changed; a zoom is what an actual change looks like. Asking for equality here
      // asked for something a wall clock never gives -- measured at 256 repaints out of 256 -- so
      // the test is in pixels instead: while the image's mapping is within half a column of the
      // live one, the image on screen is still the right image. Measured against the span the
      // image was painted with, not the previous frame's, so a slow drift cannot accumulate past
      // half a column without forcing a repaint that re-anchors it.
      const spanDriftPx = (Math.abs(span - cache.paintedSpan) / span) * W;
      // Named rather than combined, so a profile can say which clause is turning a session's
      // frames into full repaints. Guessing at that cost two rebuilds.
      const blockedBy =
        selectedOffset >= 0
          ? "scrubbing"
          : frozenSnaps
            ? "frozen"
            : cache.paintedSnaps !== snaps
              ? "newView"
              : cache.paintedColormapLut !== colormapLut || cache.paintedDbFloor !== dbFloor
                ? "colourMapping"
                : !Number.isFinite(cache.paintedOldestMs)
                  ? "noPaintedImage"
                  : !(spanDriftPx < 0.5)
                    ? "spanChanged"
                    : !(oldestMs >= cache.paintedOldestMs)
                      ? "wentBackwards"
                      : null;
      const slidable = !job && blockedBy === null;
      if (blockedBy) recordPanelCpuEvent("spectrogram2d", `noSlide:${blockedBy}`);

      // The image carries its own mapping: the span it was painted with, not the live one. A strip
      // drawn against a different scale would not line up with the columns beside it.
      let paintedSpan = span;
      let paintedOldestMs = oldestMs;
      let xFrom = 0;
      if (slidable) {
        const plan = spectrogramScrollPlan(
          cache.paintedOldestMs,
          oldestMs,
          cache.paintedSpan,
          W,
          cache.paintedNewestRowMs
        );
        if (plan.xFrom > 0) {
          raster?.shift(cache, plan.shiftPx, plan.xFrom);
          scrollSpectrogramImageData(cache.imageData, plan.shiftPx, cache.columnTimes);
          paintedSpan = cache.paintedSpan;
          paintedOldestMs = plan.paintedOldestMs;
          xFrom = plan.xFrom;
        }
      }
      // Counted so a profile can tell a strip from a full redraw: they differ by two orders of
      // magnitude, and which one a session actually runs is not visible from the paint's cost
      // alone.
      recordPanelCpuEvent("spectrogram2d", xFrom > 0 ? "slidStrip" : "fullRepaint");

      const dense = isDenseWindow(startIdx, endIdx, W);
      // Reuse only the vertical mapping. A new view still resolves every time column,
      // including gaps and repairs. A rebuilt projection invalidates paintedOldestMs.
      const count = endIdx - startIdx + 1;
      const compatible =
        snaps.liveColorSource &&
        snaps.liveColorSource === cache.paintedSnaps?.liveColorSource &&
        !frozenSnaps &&
        selectedOffset < 0 &&
        last.orientation === orientation &&
        cache.paintedColormapLut === colormapLut &&
        cache.paintedDbFloor === dbFloor &&
        spanDriftPx < 0.5 &&
        oldestMs >= cache.paintedOldestMs &&
        oldestMs < cache.paintedOldestMs + cache.paintedSpan;
      let limit = Math.min(2 * W, Math.floor(1048576 / H));
      let plan = null;
      if (raster) {
        if (!snaps.liveColorSource || frozenSnaps || selectedOffset >= 0) {
          raster.release(cache);
        } else if (xFrom === 0) {
          const large = count > Math.min(4 * W, Math.floor(1048576 / H));
          const allocation = raster.prepare(
            cache,
            count,
            compatible,
            // A resize retired the old image. Seed the new plan from scratch
            // even when the previous large arena also released its history.
            !large ||
              (last.W > 0 && (last.W !== W || last.H !== H)) ||
              overlaps(cache.paintedSnaps, snaps, startIdx, endIdx),
            last.W > 0 && W * H > last.W * last.H
          );
          limit = allocation?.rows ?? 0;
          plan = allocation?.plan;
        } else limit = 0;
      }
      cache.imageData ??= new ImageData(W, H);
      if (!raster || xFrom === 0) {
        cache.colors =
          compatible && count <= limit
            ? (cache.colors ?? liveColorSteps(limit, cache.projection, H, dbFloor))
            : null;
      }

      let resume;
      function paintRange(from, to) {
        const strip =
          from === 0 && to === W
            ? { startIdx, endIdx }
            : spectrogramStripRange(
                snaps,
                paintedOldestMs + (from / W) * paintedSpan,
                paintedOldestMs + (to / W) * paintedSpan
              );
        if (strip.endIdx < strip.startIdx) return NaN;
        function drawRange(colors, remap) {
          return paintSpectrogramImageData(
            cache.imageData,
            snaps,
            strip.startIdx,
            strip.endIdx,
            paintedOldestMs,
            paintedSpan,
            sampleMs,
            cache.projection,
            colormapLut,
            dbFloor,
            from,
            to,
            cache.columnTimes,
            dense,
            colors,
            remap
          );
        }
        // Never submit a partial write. On an untrusted progress marker
        // recompute the whole range before the existing canvas upload.
        let retry;
        try {
          const result = drawRange(cache.colors, plan);
          if (typeof result === "function") resume = result;
          retry = result === false;
        } catch (error) {
          if (!raster || !(plan || cache.colors) || !(error instanceof RangeError)) throw error;
          retry = true;
        }
        if (retry) {
          raster.release(cache);
          cache.imageData ??= new ImageData(W, H);
          drawRange(null, null);
        }
        return snaps.timestampAt(strip.endIdx);
      }

      // Archive reads resolve against the grid that requested them. Even a fraction of a
      // column of Live motion can select entirely different rows on a long time axis.
      // Fill only holes on the scrolled grid so cache eviction cannot erase painted history.
      if (xFrom > 0 && cache.columnsVersion !== snaps.columns?.version) {
        for (let x = 0; x < xFrom;) {
          if (Number.isFinite(cache.columnTimes[x])) {
            x++;
            continue;
          }
          const from = x;
          while (x < xFrom && !Number.isFinite(cache.columnTimes[x])) x++;
          paintRange(from, x);
        }
      }
      cache.paintedNewestRowMs = paintRange(xFrom, W);
      cache.paintedOldestMs = paintedOldestMs;
      cache.paintedSpan = paintedSpan;
      cache.paintedSnaps = snaps;
      cache.columnsVersion = snaps.columns?.version;
      cache.paintedColormapLut = colormapLut;
      cache.paintedDbFloor = dbFloor;
      if (resume) {
        raster.defer(cache, snaps, resume, schedule);
        return;
      }
      submit(ctx);

      function submit(ctx) {
        if (raster && canvasSize) applyCanvasBackingSize(canvas, canvasSize);
        if (orientation === "right-to-left") {
          ctx.putImageData(cache.imageData, 0, 0);
        } else {
          // Keep the incremental cache in chronological coordinates. Only presentation is transformed.
          const source =
            cache.presentationCanvas ??
            (cache.presentationCanvas = document.createElement("canvas"));
          if (source.width !== W) source.width = W;
          if (source.height !== H) source.height = H;
          source.getContext("2d").putImageData(cache.imageData, 0, 0);
          ctx.save();
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          if (geometry.vertical) {
            ctx.setTransform(0, geometry.reversed ? -1 : 1, -1, 0, H, geometry.reversed ? W : 0);
          } else {
            ctx.setTransform(-1, 0, 0, 1, W, 0);
          }
          ctx.drawImage(source, 0, 0);
          ctx.restore();
        }
        notifyPaint();
      }
    }

    recordPanelCpuEvent("spectrogram2d", "scheduled");
    let active = true;
    let pending = false;
    function schedule() {
      if (!active || pending) return;
      pending = true;
      frames.request(paint);
    }
    const paint = () => {
      pending = false;
      const startedAt = beginPanelCpuSample();
      recordPanelCpuEvent("spectrogram2d", "callback");
      draw();
      finishPanelCpuSample("spectrogram2d", "callbackDuration", startedAt);
    };
    schedule();
    return () => {
      active = false;
      if (pending) {
        recordPanelCpuEvent("spectrogram2d", "cancelled");
        frames.cancel(paint);
      }
    };
  }, [
    orientation,
    raster,
    frames,
    canvasRef,
    snapRef,
    sourceVersion,
    canvasSize,
    enabled,
    oldestMs,
    newestMs,
    sampleMs,
    selectedOffset,
    frozenSnaps,
    colormapLut,
    minHz,
    maxHz,
    dbFloor,
    tiltDbPerOctave,
  ]);
  return cacheRef;
}

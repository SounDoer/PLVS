/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameDataProvider } from "../workspace/AudioDataContext.jsx";
import { usePeakEnvelope } from "./usePeakEnvelope.js";
import { useChartHover } from "./useChartHover.js";
import { act, render } from "@testing-library/react";
import { useMemo, useRef } from "react";

import {
  SpectrogramRasterContext,
  paintSpectrogramImageData,
  scrollSpectrogramImageData,
  spectrogramScrollPlan,
  spectrogramStripRange,
  useSpectrogramCanvas,
} from "./useSpectrogramCanvas.js";
import { SPECTROGRAM_DB_MIN } from "../config/scales.js";

import { createSpectrogramRaster } from "../webDisplay/spectrogramRaster.js";
import { standIn } from "../testing/standIn.js";
import { computeSpectrogramHoverPoint } from "../math/hoverMath.js";
import { heatmapProjection } from "../math/heatmapProjection.js";
import { SpectrumHistorySlab } from "../lib/SpectrumHistorySlab.js";
const BANDS = [{ fCenter: 1000 }];

function Harness({
  orientation = "right-to-left",
  snaps,
  colormapLut,
  enabled = true,
  canvasSize = null,
  oldestMs = 0,
  newestMs = 40,
  dbFloor = SPECTROGRAM_DB_MIN,
  tiltDbPerOctave = 0,
  selectedOffset = -1,
  painted = null,
}) {
  const canvasRef = useRef(null);
  const snapRef = useMemo(() => ({ current: snaps }), [snaps]);

  const cache = useSpectrogramCanvas({
    tiltDbPerOctave,
    onPaint: () => painted?.(cache.current),
    orientation,
    canvasRef,
    snapRef,
    oldestMs,
    newestMs,
    sampleMs: 40,
    selectedOffset,
    frozenSnaps: selectedOffset < 0 ? null : snaps,
    colormapLut,
    dbFloor,
    sourceVersion: snaps.version,
    canvasSize,
    enabled,
  });

  return <canvas ref={canvasRef} width={2} height={1} />;
}

function viewOf(row) {
  return {
    length: 1,
    version: 1,
    timestampAt: () => 0,
    rowAt: () => row,
  };
}

describe("useSpectrogramCanvas", () => {
  let rafCallback;
  let putImageData;

  beforeEach(() => {
    rafCallback = null;
    putImageData = vi.fn();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallback = cb;
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() =>
      standIn({
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        drawImage: vi.fn(),
        putImageData,
      })
    );
    vi.stubGlobal(
      "ImageData",
      class ImageDataStub {
        constructor(width, height, rows) {
          if (rows) {
            this.data = width;
            this.width = height;
            this.height = rows;
            return;
          }
          this.width = width;
          this.height = height;
          this.data = new Uint8ClampedArray(width * height * 4);
        }
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // Use a deterministic task queue and clock to interleave real Live renders
  // with the work that would otherwise block an enlargement on a slow guest.
  function resizeGuest() {
    const raster = createSpectrogramRaster("blocked");
    const tasks = [];
    const painted = vi.fn();
    const source = {};
    const lut = Uint8Array.from({ length: 768 }, (_, i) => i % 251);
    const small = { width: 24, height: 20 };
    const large = { width: 272, height: 260 };
    const rows = Array.from({ length: 1400 }, (_, i) => ({
      timestampMs: i * 40,
      bands: BANDS,
      dbList: [-10 - (i % 60)],
    }));
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 9));
    vi.stubGlobal(
      "MessageChannel",
      class {
        port1 = { onmessage: null, close: vi.fn() };
        port2 = { postMessage: () => tasks.push(this.port1.onmessage), close: vi.fn() };
      }
    );
    const view = (start, token = source) => ({
      liveColorSource: token,
      length: rows.length,
      version: start + 1,
      rowAt: (i) => rows[i],
      timestampAt: (i) => rows[i].timestampMs,
    });
    const tree = (size, start, token, options = {}) => (
      <SpectrogramRasterContext.Provider value={raster}>
        <Harness
          snaps={view(start, token)}
          colormapLut={lut}
          canvasSize={size}
          oldestMs={start * 40}
          newestMs={(start + 1300) * 40}
          painted={painted}
          {...options}
        />
      </SpectrogramRasterContext.Provider>
    );
    const ui = render(tree(small, 0));
    const fire = () => {
      const callback = rafCallback;
      rafCallback = null;
      callback();
    };
    fire();
    const draw = (...args) => {
      ui.rerender(tree(...args));
      fire();
    };
    const drain = () => {
      for (let i = 0; tasks.length && i < 100; i++) tasks.shift()();
      expect(tasks).toHaveLength(0);
    };
    draw(large, 1);
    expect(tasks).toHaveLength(1);
    expect(painted).toHaveBeenCalledTimes(1);
    const canvas = ui.container.querySelector("canvas");
    expect(canvas.width).toBe(small.width);
    expect(raster.bytes).toBeGreaterThan(0);
    return { raster, tasks, painted, large, small, draw, drain, fire, canvas, ui, lut, view, tree };
  }

  it("submits only the latest complete enlarged Live image while newer views arrive", () => {
    const { raster, tasks, painted, large, draw, drain, fire, canvas, ui, lut, view } =
      resizeGuest();
    draw(large, 8);
    tasks.shift()();
    draw(large, 14);
    drain();
    expect(painted).toHaveBeenCalledTimes(1);
    fire();
    if (tasks.length) {
      drain();
      fire();
    }
    expect(canvas.width).toBe(large.width);
    expect(painted).toHaveBeenCalledTimes(2);
    const { imageData, columnTimes, projection, paintedSnaps } = painted.mock.calls.at(-1)[0];
    expect(paintedSnaps.version).toBe(15);
    const expected = new ImageData(large.width, large.height);
    const times = new Float64Array(large.width);
    paintSpectrogramImageData(
      expected,
      view(14),
      14,
      1314,
      14 * 40,
      1300 * 40,
      40,
      projection,
      lut,
      SPECTROGRAM_DB_MIN,
      0,
      large.width,
      times
    );
    expect(columnTimes).toEqual(times);
    expect(imageData.data.every((v, i) => v === expected.data[i])).toBe(true);
    ui.unmount();
    expect(raster.bytes).toBe(0);
  });

  it("finishes a paused resize without waiting for another Live message", () => {
    const { raster, painted, drain, fire, canvas, large, ui } = resizeGuest();
    drain();
    expect(painted).toHaveBeenCalledTimes(1);
    fire();
    expect(painted).toHaveBeenCalledTimes(2);
    expect(canvas.width).toBe(large.width);
    expect(painted.mock.calls.at(-1)[0].paintedSnaps.version).toBe(2);
    ui.unmount();
    expect(raster.bytes).toBe(0);
  });

  it.each(["restore", "source", "snapshot", "palette", "hide", "unmount"])(
    "retires an unfinished enlargement on %s without a late canvas submission",
    (change) => {
      const { raster, painted, large, small, draw, drain, ui, tree } = resizeGuest();
      if (change === "unmount") ui.unmount();
      else if (change === "restore") draw(small, 2);
      else if (change === "source") draw(large, 2, {});
      else if (change === "snapshot") draw(large, 2, undefined, { selectedOffset: 0 });
      else if (change === "palette") draw(large, 2, undefined, { dbFloor: -20 });
      else ui.rerender(tree(large, 2, undefined, { enabled: false }));
      const removed = change === "unmount" || change === "hide";
      expect(painted).toHaveBeenCalledTimes(removed ? 1 : 2);
      if (change === "restore")
        expect(painted.mock.calls.at(-1)[0].imageData.width).toBe(small.width);
      drain();
      expect(rafCallback).toBeNull();
      expect(painted).toHaveBeenCalledTimes(removed ? 1 : 2);
      ui.unmount();
      expect(raster.bytes).toBe(0);
    }
  );

  it("reuses only unchanged Live levels while repainting exact column times and repaired colors", () => {
    const bands = [{ fCenter: 500 }, { fCenter: 1000 }];
    const lut = new Uint8Array(768).fill(255);
    const read = vi.fn(() => -35);
    const primary = [-60, -35];
    Object.defineProperty(primary, 1, { get: read });
    const source = {};
    const painted = vi.fn();
    let version = 0;
    const tree = (dbList, options = {}, liveColorSource = source) => {
      const rows = [dbList, [-40, -24]].map((dbList, i) => ({
        dbList,
        bands,
        timestampMs: 40 * i,
      }));
      const snaps = {
        version: ++version,
        liveColorSource,
        length: rows.length,
        timestampAt: (i) => rows[i]?.timestampMs,
        rowAt: (i) => rows[i],
      };
      return (
        <Harness snaps={snaps} colormapLut={lut} newestMs={80} painted={painted} {...options} />
      );
    };
    const { rerender } = render(tree(primary));
    rafCallback();
    const draw = (...args) => {
      read.mockClear();
      rerender(tree(...args));
      rafCallback();
      const { imageData, columnTimes } = painted.mock.calls.at(-1)[0];
      return { pixels: Array.from(imageData.data), times: Array.from(columnTimes) };
    };
    const warm = draw(primary);
    expect(read).toHaveBeenCalled();
    expect(draw(primary, { oldestMs: 1, newestMs: 81 })).toEqual(warm);
    expect(read).not.toHaveBeenCalled();
    expect(draw(primary, { oldestMs: 21, newestMs: 101 }).times).toEqual([40, NaN]);
    const repaired = draw([-60, -10]);
    expect(repaired.pixels[3]).toBeGreaterThan(warm.pixels[3]);
    expect(repaired.times).toEqual([0, 40]);
    draw(primary);
    draw(primary, { tiltDbPerOctave: 3 });
    expect(read).toHaveBeenCalled();
    draw(primary);
    draw(primary);
    expect(draw(primary, { dbFloor: -30 }).pixels[3]).toBe(0);
    expect(read).toHaveBeenCalled();
    expect(draw(primary, { selectedOffset: 0 })).toEqual(warm);
    expect(read).toHaveBeenCalled();
    draw(primary, {}, {});
    expect(read).toHaveBeenCalled();
    // A run of wholly new rows suspends allocation. Check that a stable
    // row is drawn directly during the pause and reused after it ends.
    draw(primary);
    for (let i = 0; i < 4; i++) draw([-60, -40 + i]);
    for (let i = 0; i < 4; i++) {
      expect(draw(primary)).toEqual(warm);
      expect(read).toHaveBeenCalled();
    }
    draw(primary);
    expect(draw(primary)).toEqual(warm);
    expect(read).not.toHaveBeenCalled();
    const mutable = [-60, -35];
    draw(mutable, {}, null);
    draw(mutable, {}, null);
    mutable[1] = -10;
    expect(draw(mutable, {}, null)).toEqual(repaired);
  });

  it("pauses color allocation despite occasional hits and resumes when rows stabilize", () => {
    const lut = new Uint8Array(768).fill(255);
    const liveColorSource = {};
    const stable = [-50];
    const probe = [-25];
    const read = vi.fn(() => -25);
    Object.defineProperty(probe, 0, { get: read });
    let version = 0;
    const tree = (levels) => {
      const snaps = {
        length: 10,
        version: ++version,
        liveColorSource,
        timestampAt: (i) => i * 40,
        rowAt: (i) => ({ timestampMs: i * 40, bands: BANDS, dbList: levels[i] }),
      };
      return (
        <Harness
          snaps={snaps}
          colormapLut={lut}
          newestMs={400}
          canvasSize={{ width: 10, height: 1, dpr: 1 }}
        />
      );
    };
    // Only one in ten rows carries over. A single hit must not cancel the pause.
    const churn = () => [stable, ...Array.from({ length: 9 }, () => [-60])];
    const { rerender } = render(tree(churn()));
    rafCallback();
    const draw = (levels) => {
      read.mockClear();
      rerender(tree(levels));
      rafCallback();
      return Array.from(putImageData.mock.calls.at(-1)[0].data);
    };
    for (let i = 0; i < 4; i++) draw(churn());
    const repeated = churn();
    repeated[9] = probe;
    const direct = draw(repeated);
    expect(read).toHaveBeenCalled();
    expect(draw(repeated)).toEqual(direct);
    expect(read).toHaveBeenCalled();
    for (let i = 0; i < 8; i++) expect(draw(repeated)).toEqual(direct);
    expect(read).not.toHaveBeenCalled();
  });

  it("reads lazy levels and over-budget windows directly even with a Live source", () => {
    const liveColorSource = {};
    const lut = new Uint8Array(768).fill(255);
    let version = 0;
    const dbList = [-60];
    const read = vi.fn(() => -60);
    const tree = (length, dbAt) => {
      const snaps = {
        length,
        liveColorSource,
        version: ++version,
        timestampAt: (i) => i * 40,
        rowAt: (i) => ({ timestampMs: i * 40, bands: BANDS, dbAt, dbList }),
      };
      return <Harness snaps={snaps} colormapLut={lut} newestMs={40 * length} />;
    };
    const { rerender } = render(tree(2, read));
    rafCallback();
    rerender(tree(2, read));
    rafCallback();
    read.mockReturnValue(-10);
    rerender(tree(2, read));
    rafCallback();
    const alpha = () => putImageData.mock.calls.at(-1)[0].data[3];
    const bright = alpha();
    Object.defineProperty(dbList, 0, { get: read });
    for (const length of [5, 12]) {
      for (const level of [-60, -60, -10]) {
        read.mockReturnValue(level);
        rerender(tree(length, null));
        rafCallback();
        if (level === -10) expect(alpha()).toBe(bright);
        else expect(alpha()).toBeLessThan(bright);
      }
    }
  });

  it("keeps a pending Peak draw when a shared Spectrogram draw is cancelled", () => {
    const snaps = viewOf({ timestampMs: 0, bands: BANDS, dbList: [-20] });
    const colormapLut = new Uint8Array(256 * 3);
    function Peak({ values }) {
      usePeakEnvelope({
        panelId: "test",
        epoch: 0,
        enabled: true,
        values,
        hold: "off",
        release: "medium",
        min: -60,
      });
      return null;
    }
    const tree = (values, enabled) => (
      <FrameDataProvider value={{}}>
        <Peak values={values} />
        <Harness snaps={snaps} colormapLut={colormapLut} enabled={enabled} />
      </FrameDataProvider>
    );
    const quiet = [-60];
    const { rerender, unmount } = render(tree([-2], false));
    rerender(tree(quiet, true));
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    rerender(tree(quiet, false));
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
    unmount();
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
  });

  it("schedules one paint when a stable spectrum view advances version without polling", () => {
    const snaps = viewOf({ timestampMs: 0, bands: BANDS, dbList: [-20] });
    const colormapLut = new Uint8Array(256 * 3);
    colormapLut.fill(255);
    const { rerender } = render(<Harness snaps={snaps} colormapLut={colormapLut} />);

    rafCallback();
    expect(putImageData).toHaveBeenCalledTimes(1);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);

    snaps.version = 2;
    rerender(<Harness snaps={snaps} colormapLut={colormapLut} />);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    rafCallback();

    expect(putImageData).toHaveBeenCalledTimes(2);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
  });

  it.each(["left-to-right", "bottom-to-top", "top-to-bottom"])(
    "repaints unchanged history when direction becomes %s",
    (orientation) => {
      const snaps = viewOf({ timestampMs: 0, bands: BANDS, dbList: [-20] });
      const colormapLut = new Uint8Array(256 * 3).fill(255);
      const { rerender } = render(<Harness snaps={snaps} colormapLut={colormapLut} />);
      rafCallback();
      const original = putImageData.mock.calls[0][0];
      rerender(<Harness snaps={snaps} colormapLut={colormapLut} orientation={orientation} />);
      rafCallback();
      expect(putImageData).toHaveBeenCalledTimes(2);
      const presented = putImageData.mock.calls[1][0];
      const vertical = orientation !== "left-to-right";
      expect([presented.width, presented.height]).toEqual(vertical ? [1, 2] : [2, 1]);
      expect([...presented.data]).toEqual([...original.data]);
    }
  );

  it("stays idle while hidden and paints once when revealed", () => {
    const snaps = viewOf({ timestampMs: 0, bands: BANDS, dbList: [-20] });
    const colormapLut = new Uint8Array(256 * 3);
    colormapLut.fill(255);
    const { rerender } = render(
      <Harness snaps={snaps} colormapLut={colormapLut} enabled={false} />
    );

    expect(requestAnimationFrame).not.toHaveBeenCalled();

    snaps.version = 2;
    rerender(<Harness snaps={snaps} colormapLut={colormapLut} enabled={false} />);
    expect(requestAnimationFrame).not.toHaveBeenCalled();

    rerender(<Harness snaps={snaps} colormapLut={colormapLut} enabled />);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    rafCallback();
    expect(putImageData).toHaveBeenCalledTimes(1);
  });

  it("keeps the current image until the frame painting the resized heatmap", () => {
    const snaps = viewOf({ timestampMs: 0, bands: BANDS, dbList: [-20] });
    const colormapLut = new Uint8Array(256 * 3);
    const { rerender, container } = render(<Harness snaps={snaps} colormapLut={colormapLut} />);
    rafCallback();
    const canvas = container.querySelector("canvas");
    rerender(
      <Harness snaps={snaps} colormapLut={colormapLut} canvasSize={{ width: 4, height: 3 }} />
    );
    expect(canvas.width).toBe(2);
    rafCallback();
    expect([canvas.width, canvas.height]).toEqual([4, 3]);
    expect(putImageData).toHaveBeenCalledTimes(2);
  });

  it("repaints an unchanged file when 3D returns the shared canvas to the heatmap", () => {
    const snaps = viewOf({ timestampMs: 0, bands: BANDS, dbList: [-20] });
    const props = { snaps, colormapLut: new Uint8Array(256 * 3) };
    const { rerender } = render(<Harness {...props} />);
    rafCallback();
    rerender(<Harness {...props} enabled={false} />);
    rerender(<Harness {...props} />);
    rafCallback();
    expect(putImageData).toHaveBeenCalledTimes(2);
  });

  // The window does not move between these two paints, which is exactly what a stopped capture or
  // a quiet frame looks like: the slide path would keep every column but the newest. A new colour
  // ramp or floor changes what every painted pixel should be, so it has to redraw them all.
  // Observed 2026-10-14: switching Theme kept the old ramp scrolling until the time axis changed.
  function lutOf(value) {
    const lut = new Uint8Array(256 * 3);
    lut.fill(value);
    return lut;
  }

  // Two rows, so the newest one owns only the right column and the left one is history.
  function twoRowView() {
    const rows = [0, 20].map((timestampMs) => ({ timestampMs, bands: BANDS, dbList: [-20] }));
    return {
      length: 2,
      version: 1,
      timestampAt: (i) => rows[i]?.timestampMs ?? NaN,
      rowAt: (i) => rows[i],
    };
  }

  function oldestColumn() {
    const { data } = putImageData.mock.lastCall[0];
    return Array.from(data.slice(0, 4));
  }

  it("fills archived columns on the painted time grid as Live advances during a read", async () => {
    const span = 1_800_000;
    const canvasSize = { width: 900, height: 1 };
    const colormapLut = lutOf(255);
    const snaps = new SpectrumHistorySlab(50_000, BANDS, async (_, times) =>
      times.map(() => Int16Array.of(-2000))
    );
    const append = (timestampMs) => snaps.push({ timestampMs, bands: BANDS, dbList: [-20] });
    for (let t = 0; t <= span; t += 40) append(t);
    const tree = (oldestMs) => (
      <Harness
        snaps={snaps}
        colormapLut={colormapLut}
        canvasSize={canvasSize}
        oldestMs={oldestMs}
        newestMs={oldestMs + span}
      />
    );
    const nextLoad = () =>
      new Promise((resolve) => {
        const unsubscribe = snaps.columns.subscribe(() => {
          unsubscribe();
          resolve(true);
        });
      });
    const loaded = nextLoad();
    const { rerender } = render(tree(0));
    rafCallback();
    expect(oldestColumn()[3]).toBe(0);
    append(span + 40);
    await loaded;
    rerender(tree(40));
    rafCallback();
    const paintedColumns = () => {
      const { data } = putImageData.mock.lastCall[0];
      return Array.from({ length: canvasSize.width }, (_, x) => data[4 * x + 3] > 0);
    };
    expect(paintedColumns().filter(Boolean)).toHaveLength(canvasSize.width);
    expect(snaps.columns.pending.size).toBe(0);

    // Another reader evicts old rows while the chart advances one pixel across a real gap.
    snaps.columns.capacity = 2;
    const evicted = nextLoad();
    snaps.rowAt(0);
    append(span + 2040);
    await evicted;
    rerender(tree(2040));
    rafCallback();
    const painted = paintedColumns();
    expect(painted.at(-1)).toBe(false);
    expect(painted.filter(Boolean)).toHaveLength(canvasSize.width - 1);
    expect(snaps.columns.pending.size).toBe(0);
  });

  it("redraws every column when the colour ramp changes", () => {
    const snaps = twoRowView();
    const { rerender } = render(<Harness snaps={snaps} colormapLut={lutOf(255)} />);
    rafCallback();
    expect(oldestColumn().slice(0, 3)).toEqual([255, 255, 255]);

    rerender(<Harness snaps={snaps} colormapLut={lutOf(0)} />);
    rafCallback();

    expect(oldestColumn().slice(0, 3)).toEqual([0, 0, 0]);
  });

  it("rebuilds the whole image when live data returns after a clear", () => {
    const snaps = twoRowView();
    const colormapLut = lutOf(255);
    const { rerender } = render(<Harness snaps={snaps} colormapLut={colormapLut} />);
    rafCallback();
    const before = [...putImageData.mock.lastCall[0].data];
    const rowAt = snaps.rowAt;
    snaps.length = 0;
    snaps.version += 1;
    rerender(<Harness snaps={snaps} colormapLut={colormapLut} />);
    rafCallback();
    expect(putImageData).toHaveBeenCalledTimes(1);
    snaps.length = 2;
    snaps.version += 1;
    snaps.rowAt = vi.fn(rowAt);
    rerender(<Harness snaps={snaps} colormapLut={colormapLut} />);
    rafCallback();
    expect(snaps.rowAt).toHaveBeenCalledWith(0);
    expect([...putImageData.mock.lastCall[0].data]).toEqual(before);
  });

  it("redraws every column when the dB floor changes", () => {
    const snaps = twoRowView();
    const colormapLut = lutOf(255);
    const { rerender } = render(<Harness snaps={snaps} colormapLut={colormapLut} />);
    rafCallback();
    expect(oldestColumn()[3]).toBeGreaterThan(0);

    // -20 dB sits below a -10 dB floor, so the column must fade out entirely.
    rerender(<Harness snaps={snaps} colormapLut={colormapLut} dbFloor={-10} />);
    rafCallback();

    expect(oldestColumn()[3]).toBe(0);
  });

  it("paints the row already in progress at the window's left edge", () => {
    // A row that began before the window and is still running owns its leftmost columns. A full
    // paint that took only rows starting inside the window left them blank: a dark line at the
    // left edge on every full repaint, measured 2026-10-14.
    const rows = [-20, 20].map((timestampMs) => ({ timestampMs, bands: BANDS, dbList: [-20] }));
    const snaps = {
      length: 2,
      version: 1,
      timestampAt: (i) => rows[i]?.timestampMs ?? NaN,
      rowAt: (i) => rows[i],
    };
    render(<Harness snaps={snaps} colormapLut={lutOf(255)} />);
    rafCallback();

    expect(oldestColumn()[3]).toBeGreaterThan(0);
  });

  it("refreshes a stationary pointer after the scheduled paint, including a cleared canvas", () => {
    const lut = new Uint8Array(768).fill(255);
    let move;
    function Probe({ view }) {
      const canvasRef = useRef(null);
      const snapRef = useMemo(() => ({ current: view }), [view]);
      const cache = useSpectrogramCanvas({
        canvasRef,
        snapRef,
        oldestMs: 0,
        newestMs: 40,
        sampleMs: 40,
        selectedOffset: -1,
        frozenSnaps: null,
        colormapLut: lut,
        sourceVersion: view.version,
        onPaint: () => refresh(),
      });
      const { onMove, hover, refresh } = useChartHover(
        (x, y) =>
          computeSpectrogramHoverPoint(
            x,
            y,
            view,
            0,
            40,
            40,
            [],
            20,
            20000,
            40,
            false,
            cache.current
          ),
        view.version
      );
      move = onMove;
      return (
        <>
          <canvas ref={canvasRef} width={2} height={1} />
          <output>{hover?.dbLabel}</output>
        </>
      );
    }
    const row = (version, db) => ({
      ...viewOf({ timestampMs: 0, bands: BANDS, dbList: [db] }),
      version,
    });
    const tree = render(<Probe view={row(1, -10)} />);
    act(() => rafCallback());
    act(() => move(1, 1, { width: 2, height: 2, left: 0, top: 0 }));
    act(() => rafCallback());
    expect(tree.container.textContent).toBe("-10.0 dB");
    tree.rerender(<Probe view={row(2, -30)} />);
    act(() => rafCallback());
    expect(tree.container.textContent).toBe("-30.0 dB");
    // A second frozen request can have the same version, length and time interval.
    tree.rerender(<Probe view={row(2, -35)} />);
    act(() => rafCallback());
    expect(tree.container.textContent).toBe("-35.0 dB");
    tree.rerender(<Probe view={row(3, -45)} />);
    const paint = rafCallback;
    act(() => move(0, 1, { width: 2, height: 2, left: 0, top: 0 }));
    // Both callbacks can run before React commits the new pointer position.
    act(() => {
      rafCallback();
      paint();
    });
    expect(tree.container.textContent).toBe("-45.0 dB");
    tree.rerender(<Probe view={{ ...row(4, -30), length: 0 }} />);
    act(() => rafCallback());
    expect(tree.container.textContent).toBe("");
  });

  function fixture(times, W, span) {
    const projection = heatmapProjection(BANDS, 1, 20, 20000);
    const view = {
      length: times.length,
      timestampAt: (i) => times[i] ?? NaN,
      rowAt: (i) => ({ timestampMs: times[i], bands: BANDS, dbList: [-10 - i], dbListB: null }),
    };
    const image = new ImageData(W, 1);
    const columnTimes = new Float64Array(W);
    const draw = (start, from) =>
      paintSpectrogramImageData(
        image,
        view,
        0,
        times.length - 1,
        start,
        span,
        40,
        projection,
        new Uint8Array(768).fill(255),
        -84,
        from,
        W,
        columnTimes
      );
    draw(0, 0);
    const hover = (x) =>
      computeSpectrogramHoverPoint(
        (x + 0.5) / W,
        0.5,
        view,
        0,
        span,
        48,
        [],
        20,
        20000,
        span,
        false,
        { projection, paintedSnaps: view, W, paintedSpan: span, paintedOldestMs: 0, columnTimes }
      );
    return { image, columnTimes, hover, draw };
  }
  it("uses the painted frame at half columns and after scrolling", () => {
    const a = fixture([0, 40, 80, 120], 10, 160);
    expect(a.hover(2)?.dbLabel).toBe("-10.0 dB");
    expect(a.hover(3)?.dbLabel).toBe("-11.0 dB");
    scrollSpectrogramImageData(a.image, 1, a.columnTimes);
    a.draw(16, 9);
    expect(a.hover(2)?.dbLabel).toBe("-11.0 dB");
    expect(a.hover(9)).toBeNull();
  });
  it("does not substitute a nearby frame after eviction", () => {
    const times = [0, 40, 80, 120];
    const a = fixture(times, 10, 160);
    times.shift();
    times.push(160);
    expect(a.hover(0)).toBeNull();
    expect(a.hover(3)?.dbLabel).toBe("-10.0 dB");
  });
  it("leaves gaps blank despite a delayed last interval", () => {
    const a = fixture([0, 40, 148, 188, 236], 280, 280);
    expect(a.image.data[96 * 4 + 3]).toBe(0);
    expect(a.hover(96)).toBeNull();
  });
  it("uses the center sample on dense columns", () => {
    const a = fixture(
      Array.from({ length: 12 }, (_, i) => i * 40),
      2,
      480
    );
    expect(a.hover(0)?.dbLabel).toBe("-13.0 dB");
    expect(a.hover(1)?.dbLabel).toBe("-19.0 dB");
  });
  it("bounds dense long-window painting by canvas width", () => {
    const length = 10_000;
    const rowAt = vi.fn((index) => ({
      timestampMs: index * 40,
      dbList: [-20],
    }));
    const snaps = {
      length,
      timestampAt: (index) => (index >= 0 && index < length ? index * 40 : NaN),
      rowAt,
    };
    const imageData = new ImageData(20, 1);
    const colormapLut = new Uint8Array(256 * 3);
    colormapLut.fill(255);

    paintSpectrogramImageData(
      imageData,
      snaps,
      0,
      length - 1,
      0,
      length * 40,
      40,
      { rows: [{ first: 0, end: 1 }], offsets: [0] },
      colormapLut,
      SPECTROGRAM_DB_MIN
    );

    expect(rowAt.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it("preserves real timestamp gaps on the dense bounded path", () => {
    const timestamps = [
      ...Array.from({ length: 50 }, (_, index) => index * 40),
      ...Array.from({ length: 50 }, (_, index) => 4000 + index * 40),
    ];
    const snaps = {
      length: timestamps.length,
      timestampAt: (index) => timestamps[index] ?? NaN,
      rowAt: vi.fn((index) => ({ timestampMs: timestamps[index], dbList: [-20] })),
    };
    const imageData = new ImageData(20, 1);
    const colormapLut = new Uint8Array(256 * 3);
    colormapLut.fill(255);

    paintSpectrogramImageData(
      imageData,
      snaps,
      0,
      timestamps.length - 1,
      0,
      6000,
      40,
      { rows: [{ first: 0, end: 1 }], offsets: [0] },
      colormapLut,
      SPECTROGRAM_DB_MIN
    );

    const alphas = Array.from({ length: 20 }, (_, index) => imageData.data[index * 4 + 3]);
    // Six column centers fall in the gap, from 2250 through 3750 ms.
    expect(alphas.slice(7, 13)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(alphas.filter((alpha) => alpha > 0)).toHaveLength(14);
    expect(snaps.rowAt).toHaveBeenCalledTimes(14);
  });

  // Proves the default dbFloor value (SPECTROGRAM_DB_MIN) reproduces exactly today's 2D output.
  it("maps a fixed dB to the same pixel bytes at the default floor", () => {
    const snaps = {
      length: 1,
      timestampAt: () => 0,
      rowAt: () => ({ timestampMs: 0, dbList: [-40] }),
    };
    // Distinct RGB per LUT stop so the resolved index is recoverable from the painted colour.
    const colormapLut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      colormapLut[i * 3] = i;
      colormapLut[i * 3 + 1] = 255 - i;
      colormapLut[i * 3 + 2] = 0;
    }

    const atDefaultFloor = new ImageData(1, 1);
    paintSpectrogramImageData(
      atDefaultFloor,
      snaps,
      0,
      0,
      0,
      40,
      40,
      { rows: [{ first: 0, end: 1 }], offsets: [0] },
      colormapLut,
      SPECTROGRAM_DB_MIN
    );
    // -40 dB against the fixed -84..0 range: t = (−40 − (−84)) / 84 ≈ 0.52381, ×255 → lut index 134.
    expect(Array.from(atDefaultFloor.data)).toEqual([134, 121, 0, 134]);
  });

  // Colour is absolute against the fixed dB range, unlike height. A peak above the floor must keep
  // its exact colour bytes no matter where the floor control is set -- raising the floor should only
  // flatten/hide the noise below it, never recolour the peaks above it.
  it("keeps a peak's colour bytes identical when the floor is raised", () => {
    const snaps = {
      length: 1,
      timestampAt: () => 0,
      rowAt: () => ({ timestampMs: 0, dbList: [-40] }),
    };
    const colormapLut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      colormapLut[i * 3] = i;
      colormapLut[i * 3 + 1] = 255 - i;
      colormapLut[i * 3 + 2] = 0;
    }

    const atDefaultFloor = new ImageData(1, 1);
    paintSpectrogramImageData(
      atDefaultFloor,
      snaps,
      0,
      0,
      0,
      40,
      40,
      { rows: [{ first: 0, end: 1 }], offsets: [0] },
      colormapLut,
      SPECTROGRAM_DB_MIN
    );

    const atRaisedFloor = new ImageData(1, 1);
    paintSpectrogramImageData(
      atRaisedFloor,
      snaps,
      0,
      0,
      0,
      40,
      40,
      { rows: [{ first: 0, end: 1 }], offsets: [0] },
      colormapLut,
      -60
    );

    expect(Array.from(atRaisedFloor.data)).toEqual(Array.from(atDefaultFloor.data));
  });
});

describe("spectrogramScrollPlan", () => {
  const W = 600;
  const span = 60_000;

  it("holds the newest column when the window has not moved a whole pixel", () => {
    // One 40 ms row over a 60 s window on 600 px is 0.4 px: most frames earn no column at all.
    const plan = spectrogramScrollPlan(0, 40, span, W);
    expect(plan.shiftPx).toBe(0);
    expect(plan.paintedOldestMs).toBe(0);
    expect(plan.xFrom).toBe(W - 1);
  });

  it("keeps the origin on the pixel grid so the remainder cannot accumulate", () => {
    let paintedOldestMs = 0;
    // Three rows earn one column (3 x 0.4 = 1.2 px), and the 0.2 px left over must survive.
    for (const oldestMs of [40, 80, 120]) {
      paintedOldestMs = spectrogramScrollPlan(paintedOldestMs, oldestMs, span, W).paintedOldestMs;
    }
    expect(paintedOldestMs).toBe(100);

    // Ten thousand frames later the image still stands within one column of the true window.
    for (let frame = 4; frame <= 10_000; frame += 1) {
      paintedOldestMs = spectrogramScrollPlan(paintedOldestMs, frame * 40, span, W).paintedOldestMs;
    }
    const lagPx = ((10_000 * 40 - paintedOldestMs) / span) * W;
    expect(lagPx).toBeGreaterThanOrEqual(0);
    expect(lagPx).toBeLessThan(1);
  });

  it("gives up and repaints in full when the window jumps further than the image is wide", () => {
    const plan = spectrogramScrollPlan(0, span * 2, span, W);
    expect(plan.xFrom).toBe(0);
    expect(plan.paintedOldestMs).toBe(span * 2);
  });

  it("gives up when the window moved backwards", () => {
    expect(spectrogramScrollPlan(5000, 0, span, W).xFrom).toBe(0);
  });
});

describe("sliding versus repainting", () => {
  const W = 64;
  const H = 8;
  const SPAN = 6400;
  const ROW_MS = 100;
  const BAND_COUNT = 8;
  const bands = Array.from({ length: BAND_COUNT }, (_, i) => ({ fCenter: 100 * 2 ** i }));
  const lut = (() => {
    const table = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i += 1) {
      table[i * 3] = i;
      table[i * 3 + 1] = 255 - i;
      table[i * 3 + 2] = (i * 7) % 256;
    }
    return table;
  })();
  const yToBand = {
    rows: Array.from({ length: H }, (_, y) => ({
      first: y % BAND_COUNT,
      end: (y % BAND_COUNT) + 1,
    })),
    offsets: new Float64Array(BAND_COUNT),
  };

  function makeView(rowCount) {
    const rows = Array.from({ length: rowCount }, (_, i) => ({
      timestampMs: i * ROW_MS,
      bands,
      dbAt: (band) => -20 - ((i * 3 + band * 5) % 60),
    }));
    return {
      length: rowCount,
      version: rowCount,
      timestampAt: (i) => (i >= 0 && i < rowCount ? rows[i].timestampMs : NaN),
      rowAt: (i) => rows[i],
    };
  }

  function image() {
    return { data: new Uint8ClampedArray(W * H * 4), width: W, height: H };
  }

  function paint(target, view, oldestMs, xFrom) {
    const newest = oldestMs + SPAN;
    let startIdx = 0;
    while (startIdx < view.length && view.timestampAt(startIdx) < oldestMs - ROW_MS) startIdx += 1;
    let endIdx = view.length - 1;
    while (endIdx >= 0 && view.timestampAt(endIdx) > newest) endIdx -= 1;
    if (endIdx < startIdx) return;
    paintSpectrogramImageData(
      target,
      view,
      startIdx,
      endIdx,
      oldestMs,
      SPAN,
      ROW_MS,
      yToBand,
      lut,
      SPECTROGRAM_DB_MIN,
      xFrom,
      W
    );
  }

  it("lands on the same pixels a full repaint would, after many sliding frames", () => {
    const rowCount = 200;
    const view = makeView(rowCount);
    const slid = image();

    // Start from a full paint, then advance one row at a time the way a live window does.
    let paintedOldestMs = 0;
    paint(slid, view, paintedOldestMs, 0);
    for (let frame = 1; frame < rowCount; frame += 1) {
      const oldestMs = frame * ROW_MS;
      const plan = spectrogramScrollPlan(paintedOldestMs, oldestMs, SPAN, W);
      if (plan.xFrom > 0) {
        scrollSpectrogramImageData(slid, plan.shiftPx);
        paintedOldestMs = plan.paintedOldestMs;
      } else {
        paintedOldestMs = plan.paintedOldestMs;
      }
      paint(slid, view, paintedOldestMs, plan.xFrom);
    }

    // The same instant, drawn from scratch. Identical bytes or the optimisation is not one.
    const repainted = image();
    paint(repainted, view, paintedOldestMs, 0);
    expect(Array.from(slid.data)).toEqual(Array.from(repainted.data));
  });

  it("still slides when the window's length jitters by less than half a column", () => {
    // The window's ends are history timestamps: its length moves by milliseconds every update even
    // when nothing changed. Requiring equality here is what kept the slide path from ever running.
    const rowCount = 120;
    const view = makeView(rowCount);
    const slid = image();
    let paintedOldestMs = 0;
    let paintedSpan = SPAN;
    paint(slid, view, paintedOldestMs, 0);

    for (let frame = 1; frame < rowCount; frame += 1) {
      // A millisecond of jitter on a 6.4 s window is far under half of one of 64 columns.
      const liveSpan = SPAN + (frame % 3) - 1;
      const driftPx = (Math.abs(liveSpan - paintedSpan) / liveSpan) * W;
      expect(driftPx).toBeLessThan(0.5);
      const plan = spectrogramScrollPlan(paintedOldestMs, frame * ROW_MS, paintedSpan, W);
      if (plan.xFrom > 0) scrollSpectrogramImageData(slid, plan.shiftPx);
      paintedOldestMs = plan.paintedOldestMs;
      paint(slid, view, paintedOldestMs, plan.xFrom);
    }

    const repainted = image();
    paint(repainted, view, paintedOldestMs, 0);
    expect(Array.from(slid.data)).toEqual(Array.from(repainted.data));
  });

  // Live capture, as the hook sees it: the view grows one row at a time, rows tick at 40-48 ms
  // around their 40 ms gate, `sampleMs` jitters with the newest interval, and the window's right edge
  // follows the master clock rather than the newest row, `leads[k]` ms past it. Slides the image
  // the way the hook does and returns the columns it left transparent where the same instant
  // drawn from scratch is painted. Seams only: a row boundary that rounds one column differently
  // from another origin is not a defect, and these timestamps land on exact half columns.
  function seamsAfterSlidingLiveRows(leads) {
    const width = 400;
    const span = 1600; // 4 ms per column, so the jitter between rows spans whole columns.
    const intervals = [40, 47, 41, 45, 39, 48, 42, 46];
    const times = [0];
    for (let k = 1; k < 160; k += 1) times.push(times[k - 1] + intervals[k % intervals.length]);
    const rows = times.map((timestampMs, i) => ({
      timestampMs,
      bands,
      dbAt: (band) => -20 - ((i * 3 + band * 5) % 60),
    }));
    const viewUpTo = (count) => ({
      length: count,
      version: count,
      timestampAt: (i) => (i >= 0 && i < count ? rows[i].timestampMs : NaN),
      rowAt: (i) => rows[i],
    });
    const blank = () => ({ data: new Uint8ClampedArray(width * H * 4), width, height: H });
    const paintFrom = (target, view, oldestMs, sampleMs, xFrom) => {
      const { startIdx, endIdx } = spectrogramStripRange(
        view,
        oldestMs + (xFrom / width) * span,
        oldestMs + span
      );
      if (endIdx < startIdx) return NaN;
      paintSpectrogramImageData(
        target,
        view,
        startIdx,
        endIdx,
        oldestMs,
        span,
        sampleMs,
        yToBand,
        lut,
        SPECTROGRAM_DB_MIN,
        xFrom,
        width
      );
      return view.timestampAt(endIdx);
    };

    const first = 60;
    const slid = blank();
    let view = viewUpTo(first);
    let sampleMs = times[first - 1] - times[first - 2];
    let paintedOldestMs = times[first - 1] - span;
    let paintedNewestRowMs = paintFrom(slid, view, paintedOldestMs, sampleMs, 0);
    for (let count = first + 1; count <= rows.length; count += 1) {
      view = viewUpTo(count);
      sampleMs = times[count - 1] - times[count - 2];
      const oldestMs = times[count - 1] + leads[count % leads.length] - span;
      const plan = spectrogramScrollPlan(
        paintedOldestMs,
        oldestMs,
        span,
        width,
        paintedNewestRowMs
      );
      if (plan.xFrom > 0) scrollSpectrogramImageData(slid, plan.shiftPx);
      paintedOldestMs = plan.paintedOldestMs;
      paintedNewestRowMs = paintFrom(slid, view, paintedOldestMs, sampleMs, plan.xFrom);
    }

    const repainted = blank();
    paintFrom(repainted, view, paintedOldestMs, sampleMs, 0);
    const seams = [];
    for (let x = 0; x < width; x += 1) {
      const alpha = (image, y) => image.data[(y * width + x) * 4 + 3];
      let blankInSlid = true;
      let paintedInRepaint = false;
      for (let y = 0; y < H; y += 1) {
        if (alpha(slid, y) !== 0) blankInSlid = false;
        if (alpha(repainted, y) !== 0) paintedInRepaint = true;
      }
      if (blankInSlid && paintedInRepaint) seams.push(x);
    }
    return seams;
  }

  it("redraws the row in progress at a strip's left edge when it is longer than the newest", () => {
    // A strip used to reach back one `sampleMs` for the row already in progress at its left edge. A
    // row longer than the newest interval fell outside that reach and its columns were cleared but
    // never painted: a 1 px seam that then slid across the image. Measured in the dev app on
    // 2026-10-14 as seams born at the right edge and scrolling left until a full repaint.
    expect(seamsAfterSlidingLiveRows([0, 6, 2, 9, 4, 0, 7, 3])).toEqual([]);
  });

  it("redraws the newest row once its successor replaces its guessed end", () => {
    // When the window's edge stands more than one `sampleMs` past the newest row, the columns past
    // that row's guessed end are cleared. The successor arrives a few ms later and moves the image
    // by less than those columns, so a strip of only the columns that scrolled in leaves them
    // behind. Measured as the rarer seam left once the first cause was fixed.
    expect(seamsAfterSlidingLiveRows([0, 6, 55, 20, 4, 62, 30, 3])).toEqual([]);
  });

  it("leaves a gap in time transparent instead of smearing the pixels it slid over", () => {
    const view = makeView(40);
    const gapped = {
      ...view,
      // A silent stretch: the rows stop, then resume far to the right.
      timestampAt: (i) => (i < 20 ? i * ROW_MS : i * ROW_MS + SPAN / 2),
      rowAt: (i) => ({
        ...view.rowAt(i),
        timestampMs: view.timestampAt(i) + (i < 20 ? 0 : SPAN / 2),
      }),
    };
    const slid = image();
    let paintedOldestMs = 0;
    paint(slid, gapped, paintedOldestMs, 0);
    for (let frame = 1; frame < 40; frame += 1) {
      const plan = spectrogramScrollPlan(paintedOldestMs, frame * ROW_MS, SPAN, W);
      if (plan.xFrom > 0) scrollSpectrogramImageData(slid, plan.shiftPx);
      paintedOldestMs = plan.paintedOldestMs;
      paint(slid, gapped, paintedOldestMs, plan.xFrom);
    }
    const repainted = image();
    paint(repainted, gapped, paintedOldestMs, 0);
    expect(Array.from(slid.data)).toEqual(Array.from(repainted.data));
  });
});

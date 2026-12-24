import { computeHistoryHoverPoint } from "./hoverMath.js";
import { adaptiveTimeTicks } from "./historyMath.js";
import { describe, it, expect, vi } from "vitest";
import {
  getHistoryViewport,
  panelHistoryWindow,
  liveHistoryAxis,
  buildHistoryPath,
  buildHistoryPathFromIndex,
  buildLoudnessHistoryPathsFromIndex,
  buildLoudnessYAxisTicks,
  HISTORY_MIN_WINDOW_SEC,
  HISTORY_MAX_WINDOW_SEC,
  HISTORY_TIME_TICK_STEPS,
  buildHistoryTimeAxisLabels,
  buildMediaTimeAxisLabels,
  mediaTimeAxisRangeSec,
} from "./historyMath";
import { LoudnessHistoryIndex } from "./loudnessHistoryIndex.js";
import { LoudnessHistorySlab } from "../lib/LoudnessHistorySlab.js";

it("places the first Live point after the blank part of a fixed window and honors jitter", () => {
  const rows = [
    { timestampMs: 1000, m: 1 },
    { timestampMs: 1110, m: 2 },
    { timestampMs: 1200, m: 3 },
  ];
  const path = buildHistoryPath(rows, "m", 10, 0, (v) => v, 1000, 1000, 100);
  expect(path).toBe("M 800 1 L 910 2 L 1000 3");
});

function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function indexedRows(rows, capacity) {
  const retained = rows.slice(-capacity);
  const index = new LoudnessHistoryIndex(capacity);
  rows.forEach((row) => index.append(row));
  return {
    retained,
    index,
    view: {
      length: retained.length,
      rowAt: (logicalIndex) => retained[logicalIndex],
    },
  };
}

describe("getHistoryViewport", () => {
  it("clamps window below minimum", () => {
    const { clampedWindowSec } = getHistoryViewport(100, 1, 0, 0.1);
    expect(clampedWindowSec).toBe(HISTORY_MIN_WINDOW_SEC);
  });
  it("clamps window above maximum", () => {
    const { clampedWindowSec } = getHistoryViewport(100, 99999, 0, 0.1);
    expect(clampedWindowSec).toBe(HISTORY_MAX_WINDOW_SEC);
  });
  it("uses a caller-provided maximum window", () => {
    const { clampedWindowSec, visibleSamples } = getHistoryViewport(100, 99999, 0, 0.1, 1800);
    expect(clampedWindowSec).toBe(1800);
    expect(visibleSamples).toBe(18000);
  });
  it("keeps the full visible window when fewer samples exist", () => {
    const { visibleSamples } = getHistoryViewport(10, 120, 0, 0.1);
    expect(visibleSamples).toBe(1200);
  });
  it("offset is clamped within available range", () => {
    const { effectiveOffsetSamples, maxOffsetSamples } = getHistoryViewport(100, 5, 9999, 0.1);
    expect(effectiveOffsetSamples).toBeLessThanOrEqual(maxOffsetSamples);
  });
  it("offset of 0 produces effectiveOffsetSec of 0", () => {
    const { effectiveOffsetSec } = getHistoryViewport(100, 10, 0, 0.1);
    expect(effectiveOffsetSec).toBe(0);
  });
  it("maxOffsetSamples is zero when all samples are visible", () => {
    const { maxOffsetSamples } = getHistoryViewport(5, 120, 0, 0.1);
    expect(maxOffsetSamples).toBe(0);
  });
});

describe("buildHistoryTimeAxisLabels", () => {
  it("returns one more label than HISTORY_TIME_TICK_STEPS", () => {
    const labels = buildHistoryTimeAxisLabels(0, 120);
    expect(labels).toHaveLength(HISTORY_TIME_TICK_STEPS + 1);
  });
  it("brackets a 60s window with oldest and youngest tick labels", () => {
    const labels = buildHistoryTimeAxisLabels(0, 60);
    expect(labels[0]).toBe("1m");
    expect(labels[labels.length - 1]).toBe("0s");
  });
});

describe("buildMediaTimeAxisLabels", () => {
  it("returns one more label than HISTORY_TIME_TICK_STEPS", () => {
    expect(buildMediaTimeAxisLabels(0, 120)).toHaveLength(HISTORY_TIME_TICK_STEPS + 1);
  });
  it("counts up from oldest (left) to newest (right) media time", () => {
    const labels = buildMediaTimeAxisLabels(0, 120);
    expect(labels[0]).toBe("0s");
    expect(labels[labels.length - 1]).toBe("2m");
  });
  it("brackets a sub-minute window with second labels", () => {
    const labels = buildMediaTimeAxisLabels(0, 60);
    expect(labels[0]).toBe("0s");
    expect(labels[labels.length - 1]).toBe("1m");
  });
  it("labels are non-decreasing in seconds", () => {
    const labels = buildMediaTimeAxisLabels(10, 200);
    const toSec = (lb) => {
      const m = lb.match(/^(?:(\d+)m)?(?:(\d+)s)?$/);
      return Number(m[1] || 0) * 60 + Number(m[2] || 0);
    };
    for (let i = 0; i < labels.length - 1; i++) {
      expect(toSec(labels[i + 1])).toBeGreaterThanOrEqual(toSec(labels[i]));
    }
  });
});

describe("mediaTimeAxisRangeSec", () => {
  it("spans 0 -> newest when the whole file is visible at offset 0", () => {
    const { startSec, endSec } = mediaTimeAxisRangeSec(600, 0, 600, 0.1);
    expect(startSec).toBe(0);
    expect(endSec).toBeCloseTo(59.9, 5);
  });
  it("shifts the window earlier as the pan offset grows", () => {
    const { startSec, endSec } = mediaTimeAxisRangeSec(1000, 100, 200, 0.1);
    expect(endSec).toBeCloseTo(89.9, 5);
    expect(startSec).toBeCloseTo(70, 5);
  });
  it("clamps to zero for an empty history", () => {
    expect(mediaTimeAxisRangeSec(0, 0, 600, 0.1)).toEqual({ startSec: 0, endSec: 0 });
  });
});

describe("buildHistoryPath", () => {
  it("returns empty string for an empty list", () => {
    expect(buildHistoryPath([], "m", 10, 0, (v) => v)).toBe("");
  });
  it("returns empty string for a single-sample list", () => {
    expect(buildHistoryPath([{ m: -23 }], "m", 10, 0, (v) => v)).toBe("");
  });
  it("starts with 'M' for valid input", () => {
    const list = [{ m: -23 }, { m: -20 }, { m: -18 }];
    const path = buildHistoryPath(list, "m", 10, 0, (v) => v);
    expect(path).toMatch(/^M /);
  });
  it("uses the correct key from each sample", () => {
    const list = [
      { m: -23, st: -20 },
      { m: -18, st: -10 },
      { m: -15, st: -8 },
    ];
    const mPath = buildHistoryPath(list, "m", 10, 0, (v) => v);
    const stPath = buildHistoryPath(list, "st", 10, 0, (v) => v);
    expect(mPath).not.toBe(stPath);
  });
  it("applies the toY transform to each point", () => {
    const list = [{ m: 0 }, { m: 0 }, { m: 0 }];
    const path = buildHistoryPath(list, "m", 10, 0, () => 42);
    expect(path).toContain("42");
  });
  it("right-aligns partial live data inside the full visible window", () => {
    const list = [{ m: -23 }, { m: -20 }, { m: -18 }];
    const path = buildHistoryPath(list, "m", 5, 0, (v) => v, 400);
    expect(path).toBe("M 200 -23 L 300 -20 L 400 -18");
  });
  it("bounds node count by the pixel budget when samples vastly outnumber columns", () => {
    const list = Array.from({ length: 60000 }, (_, i) => ({ m: -40 + (i % 20) }));
    const cols = 600;
    const path = buildHistoryPath(list, "m", 60000, 0, (v) => v, 600, cols);
    const nodes = (path.match(/[ML]/g) ?? []).length;
    // Decimated envelope emits at most 2 points per column; far below the 60000 raw samples.
    expect(nodes).toBeLessThanOrEqual(2 * cols);
    expect(nodes).toBeGreaterThan(cols); // did decimate to an envelope, not a single line
    expect(path).toMatch(/^M /);
  });
  it("preserves per-column peaks in the decimated envelope", () => {
    // One tall spike inside an otherwise flat window must survive decimation.
    const list = Array.from({ length: 6000 }, (_, i) => ({ m: i === 3000 ? 0 : -60 }));
    const path = buildHistoryPath(list, "m", 6000, 0, (v) => v, 600, 600);
    expect(path).toContain(" 0 "); // the spike's y-value is present
  });

  it("matches the raw reference exactly across randomized startup, wrap, offsets, and widths", () => {
    let randomCases = 0;
    for (let seed = 1; seed <= 8; seed += 1) {
      const random = makeRandom(seed);
      for (const capacity of [17, 61, 257]) {
        const rowCount = Math.floor(random() * capacity * 3);
        // Quantized to 1/64 rather than 1/100 so every value is exact in Float32: this path is
        // built partly from summary buckets, which store Float32, and partly from raw rows, which
        // are doubles here -- a value needing rounding would differ between the two halves.
        const quantize = (value) => Math.round(value * 64) / 64;
        const rows = Array.from({ length: rowCount }, (_, index) => ({
          m: index % 47 === 0 ? -Infinity : quantize(random() * 60 - 60),
          st: index % 71 === 0 ? -Infinity : quantize(random() * 50 - 55),
          timestampMs: index * 100,
        }));
        const { retained, index, view } = indexedRows(rows, capacity);
        for (const width of [600, 1200]) {
          for (const key of ["m", "st"]) {
            for (let query = 0; query < 7; query += 1) {
              const visible = 2 + Math.floor(random() * (capacity * 2));
              const offset = Math.floor(random() * (capacity + 4));
              const columns = 1 + Math.floor(random() * width);
              // Monotonic and finite for -Infinity, matching the chart-scale requirement.
              const toY = (value) => (Number.isFinite(value) ? 220 - value * 2 : 999);
              expect(
                buildHistoryPathFromIndex(view, index, key, visible, offset, toY, width, columns)
              ).toBe(buildHistoryPath(retained, key, visible, offset, toY, width, columns));
              randomCases += 1;
            }
          }
        }
      }
    }
    expect(randomCases).toBe(672);
  });

  it("bounds full-window raw reads and index nodes by output columns", () => {
    const capacity = 144_000;
    const rows = Array.from({ length: capacity }, (_, sequence) => ({
      m: -30 + (sequence % 17),
      st: -32 + (sequence % 19),
      timestampMs: sequence * 100,
    }));
    const index = new LoudnessHistoryIndex(capacity);
    rows.forEach((row) => index.append(row));
    let rowReads = 0;
    const view = {
      length: rows.length,
      rowAt(logicalIndex) {
        rowReads += 1;
        return rows[logicalIndex];
      },
    };
    const columns = 1200;

    const path = buildHistoryPathFromIndex(
      view,
      index,
      "m",
      capacity,
      0,
      (value) => value,
      1200,
      columns
    );

    expect((path.match(/[ML]/g) ?? []).length).toBeLessThanOrEqual(columns * 2);
    expect(rowReads).toBeLessThanOrEqual(columns * 2);
    expect(index.batchQueryStats().nodesVisited).toBeLessThanOrEqual(
      columns * (2 * Math.ceil(Math.log2(capacity)) + 2)
    );
  });

  it("builds both indexed traces exactly with one vector query per display column", () => {
    const capacity = 4096;
    const rows = Array.from({ length: capacity }, (_, sequence) => ({
      m: sequence % 53 === 0 ? -Infinity : -45 + (sequence % 31),
      st: sequence % 79 === 0 ? -Infinity : -50 + (sequence % 23),
      timestampMs: sequence * 100,
    }));
    const index = new LoudnessHistoryIndex(capacity);
    rows.forEach((row) => index.append(row));
    const vectorQuery = vi.spyOn(index._index, "queryRange");
    const columns = 300;
    const toY = (value) => (Number.isFinite(value) ? 220 - value * 2 : 999);

    const paths = buildLoudnessHistoryPathsFromIndex(
      rows,
      index,
      capacity - 137,
      43,
      toY,
      600,
      columns
    );

    expect(paths).toEqual({
      m: buildHistoryPath(rows, "m", capacity - 137, 43, toY, 600, columns),
      st: buildHistoryPath(rows, "st", capacity - 137, 43, toY, 600, columns),
    });
    // Columns are anchored to absolute rows, so the window can straddle one extra partial column.
    const queries = vectorQuery.mock.calls.length;
    expect(queries).toBeGreaterThanOrEqual(columns);
    expect(queries).toBeLessThanOrEqual(columns + 1);
    expect(index.batchQueryStats().queries).toBe(queries);
  });

  it("keeps the combined raw path exact when samples fit within columns", () => {
    const rows = [
      { m: -30, st: -31 },
      { m: -20, st: -24 },
      { m: -10, st: -18 },
    ];
    const index = new LoudnessHistoryIndex(3);
    rows.forEach((row) => index.append(row));
    const toY = (value) => value * -2;

    expect(buildLoudnessHistoryPathsFromIndex(rows, index, 5, 0, toY, 600, 600)).toEqual({
      m: buildHistoryPath(rows, "m", 5, 0, toY, 600, 600),
      st: buildHistoryPath(rows, "st", 5, 0, toY, 600, 600),
    });
  });
});

describe("buildLoudnessYAxisTicks", () => {
  const base = [
    { v: -10, lb: "-10" },
    { v: -23, lb: "-23" },
    { v: -40, lb: "-40" },
  ];

  it("does not duplicate a target already in the base list", () => {
    const result = buildLoudnessYAxisTicks(-23, base);
    const count = result.filter((t) => t.v === -23).length;
    expect(count).toBe(1);
  });

  it("inserts the target when not present", () => {
    const result = buildLoudnessYAxisTicks(-18, base);
    expect(result.some((t) => t.v === -18)).toBe(true);
    expect(result.length).toBe(base.length + 1);
  });

  it("returns ticks sorted descending by v", () => {
    const result = buildLoudnessYAxisTicks(-18, base);
    for (let i = 0; i < result.length - 1; i++) {
      expect(result[i].v).toBeGreaterThan(result[i + 1].v);
    }
  });

  it("does not mutate the base array", () => {
    const original = [...base];
    buildLoudnessYAxisTicks(-18, base);
    expect(base).toEqual(original);
  });
});

describe("buildHistoryPath value access", () => {
  it("prefers a packed history's valueAt over materialising a row", () => {
    let rowAtCalls = 0;
    const entries = {
      length: 4,
      valueAt: (index, key) => (key === "m" ? -20 - index : -30),
      rowAt: (index) => {
        rowAtCalls += 1;
        return { m: -20 - index, st: -30 };
      },
    };
    const path = buildHistoryPath(entries, "m", 4, 0, (value) => value, 600, 600);
    expect(path).not.toBe("");
    expect(rowAtCalls).toBe(0);
  });

  it("takes the same route through the decimated branch", () => {
    let rowAtCalls = 0;
    const entries = {
      length: 40,
      valueAt: (index) => -20 - index,
      rowAt: (index) => {
        rowAtCalls += 1;
        return { m: -20 - index };
      },
    };
    // targetColumns below the visible sample count forces the min/max envelope path.
    const path = buildHistoryPath(entries, "m", 40, 0, (value) => value, 600, 8);
    expect(path).not.toBe("");
    expect(rowAtCalls).toBe(0);
  });

  it("still reads a plain array of row objects", () => {
    const entries = [{ m: -20 }, { m: -21 }, { m: -22 }];
    expect(buildHistoryPath(entries, "m", 3, 0, (value) => value, 600, 600)).not.toBe("");
  });
});

describe("anchored history decimation", () => {
  // Parse a decimated min/max path into columns: each column is "x maxY L x minY".
  function columnsOf(path) {
    const numbers = path.match(/-?\d+(\.\d+)?(e-?\d+)?/g).map(Number);
    const columns = [];
    for (let i = 0; i < numbers.length; i += 4) {
      columns.push({ x: numbers[i], maxY: numbers[i + 1], minY: numbers[i + 3] });
    }
    return columns;
  }

  // A row appended to the live edge must only translate the existing columns by one row's width:
  // every column that is still whole on both frames keeps exactly the same envelope.
  function expectTranslatedOnly(before, after, rowWidth) {
    let matched = 0;
    for (const column of before.slice(1, -1)) {
      const shifted = after.find(
        (candidate) => Math.abs(candidate.x - (column.x - rowWidth)) < 1e-6
      );
      if (!shifted) continue; // only the column leaving at the oldest edge may disappear
      expect(shifted.maxY).toBe(column.maxY);
      expect(shifted.minY).toBe(column.minY);
      matched += 1;
    }
    expect(matched).toBeGreaterThanOrEqual(before.length - 4);
  }

  function loudnessRow(sequence, random) {
    return {
      m: -40 + Math.round(random() * 300) / 10,
      st: -45 + Math.round(random() * 300) / 10,
      timestampMs: sequence * 100,
    };
  }

  it("translates existing columns on append, before and after the ring is full", () => {
    const capacity = 500;
    const visibleSamples = 400;
    const columns = 70; // 400 / 70 rows per column is deliberately not an integer
    const viewWidth = 600;
    const rowWidth = viewWidth / (visibleSamples - 1);
    const toY = (value) => 220 - value * 2;
    const random = makeRandom(7);
    const slab = new LoudnessHistorySlab(capacity);
    const index = new LoudnessHistoryIndex(capacity);
    const push = (sequence) => {
      const row = loudnessRow(sequence, random);
      slab.push(row);
      index.append(row);
    };
    let sequence = 0;
    for (; sequence < 450; sequence += 1) push(sequence);

    const render = () => ({
      raw: columnsOf(buildHistoryPath(slab, "m", visibleSamples, 0, toY, viewWidth, columns)),
      indexed: columnsOf(
        buildLoudnessHistoryPathsFromIndex(slab, index, visibleSamples, 0, toY, viewWidth, columns)
          .st
      ),
      single: columnsOf(
        buildHistoryPathFromIndex(slab, index, "m", visibleSamples, 0, toY, viewWidth, columns)
      ),
    });

    let before = render();
    // Crosses capacity at 500, after which slab.length stops growing but rows keep arriving.
    for (; sequence < 640; sequence += 1) {
      push(sequence);
      const after = render();
      expectTranslatedOnly(before.raw, after.raw, rowWidth);
      expectTranslatedOnly(before.indexed, after.indexed, rowWidth);
      expectTranslatedOnly(before.single, after.single, rowWidth);
      expect(after.single).toEqual(after.raw);
      before = after;
    }
    expect(slab.length).toBe(capacity);
    expect(slab.retainedStartSequence).toBe(640 - capacity);
  });

  it("keeps the anchor while scrolled back from the live edge", () => {
    const capacity = 600;
    const random = makeRandom(11);
    const slab = new LoudnessHistorySlab(capacity);
    for (let sequence = 0; sequence < 900; sequence += 1) slab.push(loudnessRow(sequence, random));
    const toY = (value) => 220 - value * 2;
    const rowWidth = 600 / (300 - 1);
    // Scrolling back one more row moves the window one row older: content shifts right one row.
    const at = (offset) => columnsOf(buildHistoryPath(slab, "m", 300, offset, toY, 600, 64));
    expectTranslatedOnly(at(41), at(40), rowWidth);
  });
});

it("keeps complete times at natural positions for vertical and reversed axes", () => {
  const clock = (t) => 943 - 36 * t;
  const ticks = adaptiveTimeTicks(clock, 198, true, 11);
  expect(ticks.map((t) => t.label)).toEqual(["15m\n40s", "15m\n30s", "15m\n20s", "15m\n10s"]);
  expect(ticks[0].frac).toBeCloseTo(3 / 36);
  expect(adaptiveTimeTicks(clock, 198, true, 11, true)[0].frac).toBeCloseTo(33 / 36);
  expect(adaptiveTimeTicks(clock, 78, true, 11).length).toBeLessThan(ticks.length);
});
it("places irregular file times by timestamp", () => {
  const ticks = adaptiveTimeTicks((t) => 100 * t * t, 600, false, 11);
  expect(ticks.find((t) => t.label === "50s").frac).toBeCloseTo(Math.sqrt(0.5));
});

it("can scroll back to the first retained Live tick across resume gaps", () => {
  const rows = Array.from({ length: 61 }, (_, i) => ({
    timestampMs: 100 + i * 100 + (i >= 20 ? 600 : 0),
  }));
  for (const id of ["loudness", "spectrogram"]) {
    const { viewport } = panelHistoryWindow(id, rows, null, { windowSec: 5, offsetSec: 60 }, false);
    const axis = liveHistoryAxis(rows, null, viewport, 0.1);
    expect(axis.startMs).toBeLessThan(rows[0].timestampMs);
    expect(axis.endMs - axis.startMs).toBe(5000);
  }
});

it("keeps a partial File interval and ignores unrelated Waveform blocks on scalar panels", () => {
  const rows = Array.from({ length: 61 }, (_, i) => ({
    timestampMs: i === 60 ? 6043 : (i + 1) * 100,
  }));
  const points = rows.map((row) => ({ ...row, m: -20, st: -22 }));
  const path = buildHistoryPath(points, "m", 50, 0, (v) => v, 5000, 5000, 100);
  expect(Number(path.split(" ")[1])).toBeCloseTo(57);
  expect(
    computeHistoryHoverPoint(57 / 5000, points, 0, 50, 0.1, {}, ["momentary"], true)
  ).not.toBeNull();
  for (const id of ["loudness", "spectrogram"]) {
    const window = panelHistoryWindow(
      id,
      rows,
      { length: 700, firstMs: 0, latestMs: 70000 },
      { windowSec: 5, offsetSec: 0 },
      true
    );
    expect(window.totalSamples).toBe(61);
    expect(window.fileTimeRange).toMatchObject({ startSec: 1.043, endSec: 6.043 });
    expect(window.waveformTime).toBeNull();
  }
});

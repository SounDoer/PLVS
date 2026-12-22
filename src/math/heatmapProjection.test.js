import { it, expect } from "vitest";
import { rangedFreqToXFrac } from "../config/scales.js";
import { heatmapProjection, heatmapLevel } from "./heatmapProjection.js";
import {
  computeSpectrogramHoverPoint,
  hoverSegment,
  spectrumHoverValue,
  spectrumHoverSegment,
  hoverValue,
  stereoHoldHoverValue,
  freqToNote,
  formatSpectrumFreq,
} from "./hoverMath.js";
import { findSpectrumPeakCandidates, buildSpectrumSvgFromBandsAndDb } from "./spectrumMath.js";
import { spectrumReadoutBands } from "../agentControl/spectrumReadout.js";

const grid = (...hz) => hz.map((fCenter) => ({ fCenter }));
it("reads the tilted winner's actual frequency, note and displayed level", () => {
  const bands = grid(100, 200, 400, 800);
  const dbList = [-18, -42, -70, -21];
  const snap = { bands, dbList, dbListB: null, timestampMs: 0, dbAt: (i) => dbList[i] };
  const plan = heatmapProjection(bands, 1, 100, 800, 3);
  const view = { length: 1, rowAt: () => snap, timestampAt: (i) => (i === 0 ? 0 : NaN) };
  expect(heatmapLevel(plan, snap, 0)).toBeCloseTo(-21 + 3 * Math.log2(0.8));
  const result = computeSpectrogramHoverPoint(0.1, 0.7, view, 0, 40, 40, [], 100, 800, 40, false, {
    projection: plan,
    paintedSnaps: view,
    W: 20,
    columnTimes: new Float64Array(20),
    paintedSpan: 40,
    paintedOldestMs: 0,
  });
  expect(result).toMatchObject({
    freqLabel: formatSpectrumFreq(800),
    noteLabel: freqToNote(800),
    dbLabel: "-22.0 dB",
  });
});
it("preserves each cell maximum including endpoints without promoting an out-of-view tone", () => {
  const bands = grid(19, 20, 100, 18000, 19000, 19990, 20000, 21000);
  for (const n of [1, 4, 128, 512, 2048]) {
    const plan = heatmapProjection(bands, n, 20, 20000);
    const snap = { dbList: [0, -30, -45, -50, -65, -12, -42, 0] };
    expect(Math.max(...plan.rows.map((_, j) => heatmapLevel(plan, snap, j)))).toBe(-12);
    for (let i = 1; i <= 6; i++) {
      const y = Math.min(
        n - 1,
        Math.round((n * Math.log(20000 / bands[i].fCenter)) / Math.log(1000))
      );
      expect(heatmapLevel(plan, snap, y)).toBeGreaterThanOrEqual(snap.dbList[i]);
    }
  }
});
it("interpolates empty cells on log frequency, even on a zoom between centers", () => {
  const bands = grid(100, 400);
  for (const [lo, hi] of [
    [100, 400],
    [160, 250],
  ]) {
    const plan = heatmapProjection(bands, 4, lo, hi);
    const reading = {};
    expect(heatmapLevel(plan, { dbList: [-60, -20] }, 2, reading)).toBeCloseTo(-40);
    expect(reading.hz).toBeCloseTo(200);
  }
  const plan = heatmapProjection(bands, 4, 250, 400);
  expect(heatmapLevel(plan, { dbList: [-60, -20] }, 2)).toBe(-20);
});
it("keeps missing Hold samples and infinite ratios out of linear interpolation", () => {
  const seg = hoverSegment(0.4, [100, 400], 100, 400);
  expect(hoverValue([-1, 1], seg)).toBeCloseTo(-0.2);
  expect(hoverValue([null, 1], seg)).toBeNull();
  expect(hoverValue([-Infinity, 1], seg)).toBe(-Infinity);
});
it("fits unsmoothed tones on native neighbors, respecting one-sided edges", () => {
  const bands = grid(
    20,
    984.375,
    985,
    990,
    996,
    996.09375,
    997,
    1007.8125,
    19828.125,
    19875,
    19921.875,
    19968.75,
    20000
  );
  const db = [0, -45, -43, -25, -21, -20, -20.01, -28, -60, -60, -60, -60, -60];
  const [peak] = findSpectrumPeakCandidates(bands, db);
  expect(peak.freq).toBeCloseTo(996.09375 + (11.71875 * 0.5 * 17) / 33);
  expect(findSpectrumPeakCandidates(bands, db, { octaveSmoothing: "1/3" })[0].freq).toBeLessThan(
    997
  );
  expect(
    findSpectrumPeakCandidates(
      bands,
      bands.map((_, i) => -i)
    )
  ).toEqual([]);
});
it("keeps grid boundaries contiguous and distinguishes two grids with the same endpoints", () => {
  const rows = spectrumReadoutBands([20, 50, 200, 20000], "full");
  expect(rows[0].lowHz).toBe(20);
  expect(rows.at(-1).highHz).toBe(20000);
  expect(rows[1].highHz).toBe(100);
  for (let i = 1; i < rows.length; i++) expect(rows[i].lowHz).toBe(rows[i - 1].highHz);
  const path = (f) => buildSpectrumSvgFromBandsAndDb([20, f, 20000], [-50, -10, -50]);
  expect(path(500)).not.toBe(path(1500));
});

it("spaces mesh samples between both endpoints", () => {
  const plan = heatmapProjection(grid(100, 400), 3, 100, 400, 0, 2);
  const snap = { dbList: [-30, -10] };
  expect([0, 1, 2].map((row) => heatmapLevel(plan, snap, row))).toEqual([-10, -20, -30]);
});

it("interpolates raw Spectrum measurements before clipping", () => {
  const read = (values, x = 0.5) =>
    spectrumHoverValue(values, hoverSegment(x, [100, 200], 100, 200));
  expect(read([-30, -110])).toBeCloseTo(-70);
  expect(read([-110, -30])).toBeCloseTo(-70);
  expect(read([10, -20])).toBeCloseTo(-5);
  expect(read([2, 8])).toBeCloseTo(5);
  expect(read([2, 8], 1)).toBe(8);
  expect(read([-100, -70])).toBeLessThan(-60);
  expect(read([-20, -30])).toBeCloseTo(-25);
  expect(read(undefined)).toBeUndefined();
  const mid = hoverSegment(0.5, [100, 200], 100, 200);
  expect(spectrumHoverValue([-160, -160], mid, [-183.5, -183.5])).toBeUndefined();
  expect(spectrumHoverValue([-135, -135], mid, [-155, -155])).toBe(-135);
  expect(read([-30, -110], 1)).toBeLessThan(-60);
});

it("follows horizontal clipping at either end of a zoomed Spectrum", () => {
  expect(spectrumHoverValue([2, 8], spectrumHoverSegment(0, grid(100, 200), 150, 200))).toBeCloseTo(
    2 + 6 * Math.log2(1.5)
  );
  expect(
    spectrumHoverValue([-30, -110], spectrumHoverSegment(1, grid(100, 200), 100, 175))
  ).toBeCloseTo(-30 - 80 * Math.log2(1.75));
  for (const [min, max] of [
    [150, 200],
    [100, 175],
    [110, 180],
  ]) {
    const segment = spectrumHoverSegment(0.5, grid(100, 200), min, max);
    expect(spectrumHoverValue([-110, -30], segment)).toBeCloseTo(
      -110 + 80 * Math.log2(Math.sqrt(min * max) / 100)
    );
    expect(segment.hz).toBeCloseTo(Math.sqrt(min * max));
  }
});

it("keeps the measured level at an exact interior sample after log-axis round trips", () => {
  const bands = grid(390, 400, 410);
  for (const x of [0.5, 0.5 + Number.EPSILON, 0.5 - Number.EPSILON]) {
    expect(spectrumHoverValue([2, 8, 3], spectrumHoverSegment(x, bands, 40, 4000))).toBe(8);
  }
  expect(
    spectrumHoverValue([2, 8, 3], spectrumHoverSegment(0.500001, bands, 40, 4000))
  ).toBeCloseTo(7.99907, 5);
});

it("keeps an exact high-frequency point after a screen coordinate round trip", () => {
  const x = (500 + 400 * rangedFreqToXFrac(18000, 20, 20000) - 500) / 400;
  const segment = spectrumHoverSegment(x, grid(17990, 18000, 18010), 20, 20000);
  expect(spectrumHoverValue([2, 8, 3], segment)).toBe(8);
});

it("interpolates the projected Stereo Map Hold lobes and keeps exact and nonfinite values", () => {
  const range = { lowerBound: -12, upperBound: 12 };
  const read = (values, sign, x = 0.5) =>
    stereoHoldHoverValue(values, spectrumHoverSegment(x, [100, 200], 100, 200), range, sign);
  expect(read([0, 30], 1)).toBeCloseTo(15);
  expect(read([0, -30], -1)).toBeCloseTo(-15);
  expect(read([-6, 30], 1)).toBeCloseTo(15);
  expect(read([0, 30], 1, 1)).toBe(30);
  expect(read([null, 30], 1, 0.1)).toBeNull();
  expect(read([0, -Infinity], -1, 0.9)).toBe(-Infinity);
  expect(
    stereoHoldHoverValue([0, 30], spectrumHoverSegment(0.5, [100, 200], 150, 200), range, 1)
  ).toBeCloseTo(30 * Math.log2(Math.sqrt(150 * 200) / 100));
});

it.each([
  [1000, -40, "-40.0 dB"],
  [8000, -40, "-31.0 dB"],
  [8000, -183.5, "-"],
])("matches Tilt at %s Hz and %s dB in both hover paths", (hz, raw, label) => {
  const bands = grid(hz),
    snap = { bands, dbList: [raw], dbListB: null, timestampMs: 0 };
  const view = { length: 1, rowAt: () => snap, timestampAt: (i) => (i === 0 ? 0 : NaN) };
  const projection = heatmapProjection(bands, 1, 20, 20000, 3);
  for (const cache of [null, { projection, paintedSnaps: view, W: 1, columnTimes: [0] }]) {
    expect(
      computeSpectrogramHoverPoint(0, 0.5, view, 0, 40, 40, [], 20, 20000, 40, false, cache, 3)
        ?.dbLabel
    ).toBe(label);
  }
});

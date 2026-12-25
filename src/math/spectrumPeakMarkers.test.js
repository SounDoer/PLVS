import { describe, expect, it } from "vitest";
import {
  createSpectrumPeakTracker,
  resetSpectrumPeakTracker,
  placeSpectrumPeakMarkers,
  updateSpectrumPeakTracker,
} from "./spectrumPeakMarkers.js";

const bands = [100, 200, 400, 800, 1600].map((fCenter) => ({ fCenter }));
const frame = (db) => ({ bands, db, minHz: 20, maxHz: 20000 });

describe("updateSpectrumPeakTracker", () => {
  it("labels a prominent peak and keeps it while the averaged curve still has it", () => {
    const tracker = createSpectrumPeakTracker();
    expect(updateSpectrumPeakTracker(tracker, frame([-60, -60, -20, -60, -60]))).toHaveLength(1);
    // One flat frame barely moves the slow average.
    expect(updateSpectrumPeakTracker(tracker, frame([-60, -60, -60, -60, -60]))).toHaveLength(1);
    resetSpectrumPeakTracker(tracker);
    expect(updateSpectrumPeakTracker(tracker, frame([-60, -60, -60, -60, -60]))).toEqual([]);
  });

  it("matches the Live conversion to JS numbers before smoothing without tilt", () => {
    const live = createSpectrumPeakTracker();
    const reference = createSpectrumPeakTracker();
    for (const level of [-20, -33, -15]) {
      const db = Float32Array.of(-70, -65, level, -60, -80);
      updateSpectrumPeakTracker(live, { ...frame(db), offsets: null });
      updateSpectrumPeakTracker(reference, frame(Array.from(db)));
      expect(live).toEqual(reference);
    }
  });

  it("matches pre-tilted markers across Float32 frames without changing a saved checkpoint", () => {
    const live = createSpectrumPeakTracker();
    const reference = createSpectrumPeakTracker();
    const offsets = Float64Array.of(-4.1, -2.25, 0.2, 3.1, 6.2);
    let saved;
    for (const level of [-20, -30, -15]) {
      const db = Float32Array.of(-70, -65, level, -60, -80);
      updateSpectrumPeakTracker(live, { ...frame(db), offsets });
      updateSpectrumPeakTracker(reference, frame(Array.from(db, (v, i) => v + offsets[i])));
      expect(live).toEqual(reference);
      saved ??= live.detectDb;
    }
    expect(saved[2]).toBe(-19.8);
  });

  it("labels only peaks in the visible range", () => {
    const tracker = createSpectrumPeakTracker();
    expect(
      updateSpectrumPeakTracker(tracker, { ...frame([-60, -60, -20, -60, -60]), minHz: 1000 })
    ).toEqual([]);
  });
});

describe("placeSpectrumPeakMarkers", () => {
  const metrics = { width: 100, height: 80, charWidth: 5, padding: 8, lineHeight: 18, dotSize: 6 };
  const marker = (x, y) => ({ left: x / 100, top: y / 80, freqLabel: "400 Hz" });

  it("drops a label that would cover an earlier one, by the plot's size", () => {
    const labels = [marker(50, 40), marker(60, 40), marker(60, 72)];
    const fit = (width) =>
      placeSpectrumPeakMarkers(labels, { ...metrics, width }).map((p) => p.peak);
    expect(fit(300)).toEqual([labels[0], labels[2]]);
    expect(fit(1000)).toEqual(labels);
  });

  it("matches the board's edge, dot and accepted-label collision cases", () => {
    // Same boxes as PLVS-Hardware/tools/test_panel_layout.py.
    const labels = [marker(3, 60), marker(52, 60), marker(60, 60), marker(60, 41), marker(99, 2)];
    const placed = placeSpectrumPeakMarkers(labels, metrics);
    expect(placed.map((p) => p.peak)).toEqual([labels[0], labels[2], labels[4]]);
    expect(placed[0].label.x).toBe(0);
    expect(placed[2].label).toMatchObject({ x: 62, y: 9 });
    expect(placeSpectrumPeakMarkers(labels, { ...metrics, width: 30 })).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  createSpectrumPeakTracker,
  resetSpectrumPeakTracker,
  uncrowdedPeakMarkers,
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

  it("labels only peaks in the visible range", () => {
    const tracker = createSpectrumPeakTracker();
    expect(
      updateSpectrumPeakTracker(tracker, { ...frame([-60, -60, -20, -60, -60]), minHz: 1000 })
    ).toEqual([]);
  });
});

describe("uncrowdedPeakMarkers", () => {
  it("drops a label that would cover an earlier one, by the plot's size", () => {
    const labels = [
      { left: 0.5, top: 0.5 },
      { left: 0.6, top: 0.5 },
      { left: 0.6, top: 0.9 },
    ];
    expect(uncrowdedPeakMarkers(labels, 400, 200)).toEqual([labels[0], labels[2]]);
    expect(uncrowdedPeakMarkers(labels, 1000, 200)).toEqual(labels);
  });
});

/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { drawWaveformCanvas } from "./WaveformPanel.jsx";

it.each([
  ["right-to-left", 0, 20],
  ["left-to-right", 200, 20],
  ["bottom-to-top", 150, 0],
  ["top-to-bottom", 150, 80],
])("draws positive amplitude on the correct side in %s", (orientation, x, y) => {
  const context = Object.fromEntries(
    [
      "clearRect",
      "beginPath",
      "moveTo",
      "lineTo",
      "closePath",
      "fill",
      "stroke",
      "setTransform",
    ].map((key) => [key, vi.fn()])
  );
  // Check the point in the backing store, including the transform active
  // when the path was constructed.
  let sx = 1;
  let sy = 1;
  const projected = vi.fn();
  context.setTransform.mockImplementation((a, _b, _c, d) => {
    sx = a;
    sy = d;
  });
  context.moveTo.mockImplementation((px, py) => projected(px * sx, py * sy));
  const canvas = {
    width: 200,
    height: 80,
    clientWidth: 100,
    clientHeight: 80,
    getContext: () => context,
  };
  drawWaveformCanvas(canvas, {
    orientation,
    amplitudeScale: 2,
    mins: [-0.25, -0.25],
    maxes: [0.25, 0.25],
    bucketCount: 2,
    firstBucket: 0,
    lastBucket: 1,
    fracPhase: 0,
    selected: false,
    frequencyColor: false,
    centroid: false,
    lowMidSplitHz: 200,
    midHighSplitHz: 2000,
    dominantFrequencyHz: [],
    spectralCentroidHz: [],
    tonality: [],
  });
  expect(projected).toHaveBeenNthCalledWith(1, x, y);
  expect(context.clearRect).toHaveBeenCalledWith(0, 0, 200, 80);
  expect(context.setTransform).toHaveBeenCalledWith(2, 0, 0, 1, 0, 0);
  expect(context.setTransform).toHaveBeenLastCalledWith(1, 0, 0, 1, 0, 0);
});

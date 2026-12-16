import { expect, it } from "vitest";
import { writeWaveformColumns } from "./waveformColumns.js";

const lane = {
  themeColors: {
    trace: "#ffffff",
    snapshot: "#012345",
    frequencyNeutral: "#123456",
    frequencyNeutralHistory: "#abcdef",
    frequencyLow: "#333333",
    frequencyLowHistory: "#444444",
  },
  bucketCount: 2,
  firstBucket: 0,
  lastBucket: 1,
  mins: [0.25, -1],
  maxes: [1, -0.25],
  lowMidSplitHz: 200,
  midHighSplitHz: 2000,
};

it("keeps classic peaks, one-sided extrema and history styling independent of centroid visibility", () => {
  const data = new Float32Array(8);
  writeWaveformColumns(data, 0, lane);
  expect([...data]).toEqual([0, 0.375, -1, 0xffffff, 0.625, 1, -1, 0xffffff]);
  writeWaveformColumns(data, 0, {
    ...lane,
    selected: true,
    centroid: true,
    spectralCentroidHz: [24000, 0],
  });
  expect([...data]).toEqual([0, 0.375, 0, 0x012345, 0.625, 1, -1, 0x012345]);
});

it("scales both extrema past the lane edges without scaling the centroid", () => {
  const data = new Float32Array(8);
  writeWaveformColumns(data, 0, {
    ...lane,
    amplitudeScale: 2,
    centroid: true,
    spectralCentroidHz: [24000, 0],
  });
  expect([...data]).toEqual([-0.5, 0.25, 0, 0xffffff, 0.75, 1.5, -1, 0xffffff]);
});

it("extends only the frequency body to zero and resolves the active palette", () => {
  const data = new Float32Array(8);
  const colored = { ...lane, frequencyColor: true, dominantFrequencyHz: [20, 0], tonality: [1, 0] };
  writeWaveformColumns(data, 0, colored);
  expect([...data]).toEqual([0, 0.5, -1, 0x333333, 0.5, 1, -1, 0x123456]);
  writeWaveformColumns(data, 0, { ...colored, selected: true });
  expect([data[3], data[7]]).toEqual([0x444444, 0xabcdef]);
});

it("invalidates stale columns on reuse without erasing another channel or valid silence", () => {
  const data = new Float32Array(16);
  writeWaveformColumns(data, 0, lane);
  writeWaveformColumns(data, 8, { ...lane, mins: [0, 0], maxes: [0, 0], gaps: [true, false] });
  expect([...data.slice(11)]).toEqual([-1, 0.5, 0.5, -1, 0xffffff]);
  writeWaveformColumns(data, 8, { ...lane, firstBucket: 1 });
  expect([data[11], data[15]]).toEqual([-1, 0xffffff]);
  writeWaveformColumns(data, 8, { ...lane, lastBucket: 0 });
  expect([data[11], data[15]]).toEqual([0xffffff, -1]);
  writeWaveformColumns(data, 8, { ...lane, firstBucket: -1 });
  expect([data[3], data[7], data[11], data[15]]).toEqual([0xffffff, 0xffffff, -1, -1]);
});

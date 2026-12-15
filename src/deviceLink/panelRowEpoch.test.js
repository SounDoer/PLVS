import { panelRowBoundary } from "./panelRowEpoch.js";
import { expect, it } from "vitest";
import { createSpectrogramStreams } from "./deviceSpectrogram.js";
import { createWaveformStreams } from "./deviceWaveform.js";

it("advances the slot epoch across rapid changes of row format and stream restarts", () => {
  const waveform = createWaveformStreams();
  const spectrogram = createSpectrogramStreams();
  const slot = 2;
  let previous = -1;
  for (let layout = 0; layout < 20; layout++) {
    const streams = layout % 2 ? waveform : spectrogram;
    const stream = streams.get(slot, layout, null, 1);
    expect(stream.epoch).toBeGreaterThan(previous);
    expect(streams.get(slot, layout, null, 1)).toBe(stream);
    streams.restart(slot);
    previous = streams.get(slot, layout, null, 1).epoch;
    expect(previous).toBeGreaterThan(stream.epoch);
  }
});

it("keeps other slots and rows that overtake Config while retiring the replaced stream", () => {
  const wave = createWaveformStreams();
  const spectrum = createSpectrogramStreams();
  const old = spectrum.get(1, "old").epoch;
  const other = spectrum.get(2, "other").epoch;
  spectrum.keep([2]);
  const boundary = panelRowBoundary(spectrum, wave);
  const fresh = wave.get(1, "new", null, 1).epoch;
  expect(boundary.retained).toEqual([other]);
  expect(old).toBeLessThan(boundary.firstNew);
  expect(fresh).toBeGreaterThanOrEqual(boundary.firstNew);
});

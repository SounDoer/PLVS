import {
  createRowConfigRecovery,
  panelRowBoundary,
  retainDrawableStreams,
} from "./panelRowEpoch.js";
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

it("retires the old encoding when the same module stays in the slot", () => {
  const wave = createWaveformStreams();
  const old = wave.get(1, "plain", null, 1).epoch;
  wave.keep([1]);
  const fresh = wave.get(1, "spectral", null, 1).epoch;
  expect(panelRowBoundary(wave).retained).toEqual([fresh]);
  expect(fresh).toBeGreaterThan(old);
});

it("retires a capacity placeholder even if the slot reappears with identical geometry", () => {
  const wave = createWaveformStreams();
  const spec = createSpectrogramStreams();
  const previous = wave.get(2, "same", null, 1).epoch;
  retainDrawableStreams([{ id: 1, moduleId: "waveform" }], spec, wave);
  expect(panelRowBoundary(spec, wave).retained).toEqual([]);
  retainDrawableStreams([{ id: 2, moduleId: "waveform" }], spec, wave);
  expect(wave.get(2, "same", null, 1).epoch).toBeGreaterThan(previous);
});

it("restarts still windows only once after a missed Config catches up", () => {
  const recover = createRowConfigRecovery();
  const streams = [createWaveformStreams(), createSpectrogramStreams()];
  const epochs = () => streams.map((stream) => stream.get(1, "same", null, 1).epoch);
  const old = epochs();
  for (const [reported, expected] of [
    [1, 1],
    [1, 2],
    [null, 2],
    [2, 3],
    [2, 3],
  ]) {
    expect(recover(reported, expected)).toBe(false);
  }
  expect(createRowConfigRecovery(2)(3, 3)).toBe(false);
  if (recover(3, 3)) for (const stream of streams) stream.restart(1);
  epochs().forEach((epoch, i) => expect(epoch).toBeGreaterThan(old[i]));
  expect(recover(3, 3)).toBe(false);
});

it("replays once when a superseding Config hides a lost layout between reports", () => {
  const recover = createRowConfigRecovery(10);
  expect(recover(11, 11)).toBe(false);
  expect(recover(13, 13)).toBe(true);
  expect(recover(13, 13)).toBe(false);
  expect(recover(14, 14)).toBe(false);
});

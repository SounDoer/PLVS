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
  const recovery = createRowConfigRecovery();
  const streams = [createWaveformStreams(), createSpectrogramStreams()];
  const epochs = () => streams.map((stream, i) => stream.get(i, "same", null, 1).epoch);
  const old = epochs();
  old.forEach((epoch, panel) => recovery.sent({ panel, epoch }, 2));
  expect(recovery.confirm(1, 2)).toEqual([]);
  expect(recovery.confirm(null, 2)).toEqual([]);
  expect(createRowConfigRecovery().confirm(2, 2)).toEqual([]);
  for (const panel of recovery.confirm(2, 2)) streams[panel].restart(panel);
  epochs().forEach((epoch, i) => expect(epoch).toBeGreaterThan(old[i]));
  expect(recovery.confirm(2, 2)).toEqual([]);
});

it("replays only unconfirmed epochs when a superseding Config hides a loss", () => {
  const recovery = createRowConfigRecovery();
  recovery.sent({ panel: 1, epoch: 1 }, 11);
  expect(recovery.confirm(11, 11)).toEqual([]);
  recovery.sent({ panel: 1, epoch: 1 }, 12);
  recovery.sent({ panel: 2, epoch: 2 }, 12);
  recovery.sent({ panel: 3, epoch: 3 }, 13);
  expect(recovery.confirm(13, 13)).toEqual([2]);
  recovery.sent({ panel: 2, epoch: 4 }, 13);
  expect(recovery.confirm(13, 13)).toEqual([]);
  expect(recovery.confirm(17, 17)).toEqual([]);
  recovery.sent({ panel: 1, epoch: 5 }, 18);
  expect(recovery.confirm(19, 19)).toEqual([1]);
});

it("accepts intermediate confirmations without marking later slots behind", () => {
  const recovery = createRowConfigRecovery();
  recovery.confirm(11, 11);
  recovery.sent({ panel: 1, epoch: 5 }, 12);
  expect(recovery.confirm(12, 13)).toEqual([]);
  recovery.sent({ panel: 2, epoch: 6 }, 14);
  expect(recovery.confirm(14, 14)).toEqual([]);
});

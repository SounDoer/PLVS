import { expect, it } from "vitest";
import { liveSpectrumDecay, spectrumDecayAt } from "./spectrumDecay.js";
import { SpectrumHistorySlab } from "../lib/SpectrumHistorySlab.js";

it("replays missed paired peaks in a full ring, freezes, and isolates reset boundaries", () => {
  const bands = [{ fCenter: 1000 }];
  const history = new SpectrumHistorySlab(3, bands);
  const push = (timestampMs, a, b) =>
    history.push({ bands, timestampMs, dbList: [a], dbListB: [b] });
  const result = { smoothDb: [-80], smoothDbB: [-70], peakDb: [0] };
  const read = (prev, key = "lr") => liveSpectrumDecay(prev, key, history, result, 9999);
  push(0, -80, -70);
  const first = read(null);
  push(40, -10, -40);
  push(1040, -50, -20);
  push(2190, -80, -70);
  const live = read(first);
  expect(live.a.values[0]).toBeCloseTo(-24.55169, 5);
  expect(live.b.values[0]).toBeCloseTo(-20.399067, 5);
  expect(read(live).a.values[0]).toBeCloseTo(-24.55169, 5);
  expect(read(live, "ms").a.values[0]).toBe(-80);
  const snap = history.freeze();
  const selected = spectrumDecayAt(snap, 2);
  expect(selected.dbList[0]).toBe(live.a.values[0]);
  expect(selected.dbListB[0]).toBe(live.b.values[0]);
  expect(spectrumDecayAt(snap, 0).dbListB[0]).toBe(-40);
  push(2300, 0, 0);
  expect(read(live).a.values[0]).toBe(0);
  expect(selected.dbList[0]).toBeCloseTo(-24.55169, 5);
});

it("preserves the timer phase of a descending pair of transient trains across seeks and missed paints", () => {
  const bands = [{ fCenter: 1000 }];
  const history = new SpectrumHistorySlab(1100, bands);
  const sample = (i) => (i % 20 ? -90 : -10 - i / 10);
  const push = (i) =>
    history.push({ bands, timestampMs: i * 40, dbList: [sample(i)], dbListB: [sample(i) - 3] });
  const read = (prev, i) =>
    liveSpectrumDecay(
      prev,
      "lr",
      history,
      { smoothDb: [sample(i)], smoothDbB: [sample(i) - 3] },
      i * 40
    );
  push(0);
  let live = read(null, 0);
  let delayed = read(null, 0);
  for (let i = 1; i <= 320; i++) {
    push(i);
    live = read(live, i);
  }
  const frozen = history.freeze();
  const selected = spectrumDecayAt(frozen, 320);
  expect(live.a.values[0]).toBe(-42);
  expect(selected.dbList[0]).toBe(-42);
  expect(selected.dbListB[0]).toBe(-45);
  delayed = read(delayed, 320);
  expect(delayed.a.values[0]).toBe(-42);
  expect(spectrumDecayAt(frozen, 280).dbList[0]).toBe(-38);
  expect(selected.dbList[0]).toBe(-42);
});

it("carries both timers across chunk rollover, long gaps, frozen views and clear", () => {
  const history = new SpectrumHistorySlab(2, [{ fCenter: 1000 }]);
  const push = (i) =>
    history.push({
      bands: history.bands,
      timestampMs: i * 40,
      dbList: [i === 1022 ? -10 : -90],
      dbListB: [i === 1022 ? -18 : -90],
    });
  const read = (prev) =>
    liveSpectrumDecay(prev, "lr", history, { smoothDb: [-90], smoothDbB: [-90] }, 0);
  push(0);
  const first = read(null);
  for (let i = 1; i <= 1025; i++) push(i);
  const frozen = history.freeze();
  const result = read(first);
  expect(result.a.values[0]).toBe(-10);
  expect(result.b.values[0]).toBe(-18);
  expect(read(null).a.values[0]).toBe(-90);
  history.clear();
  push(0);
  expect(spectrumDecayAt(history, 0).dbList[0]).toBe(-90);
  for (const i of [1, 0, 1]) {
    const snap = spectrumDecayAt(frozen, i);
    expect(snap.dbList[0]).toBe(-10);
    expect(snap.dbListB[0]).toBe(-18);
  }
});

it("keeps a local start through a long pause without importing an earlier timer", () => {
  const history = new SpectrumHistorySlab(80, [{ fCenter: 1000 }]);
  let paused, live;
  for (let i = 0; i <= 1040; i++) {
    const smoothDb = [i % 20 ? -90 : -10 - i / 20];
    history.push({ bands: history.bands, dbList: smoothDb, timestampMs: i * 40 });
    if (i === 0) continue;
    if (i === 1 || i === 1040)
      paused = liveSpectrumDecay(paused, "key", history, { smoothDb }, i * 40);
    live = liveSpectrumDecay(live, "key", history, { smoothDb }, i * 40);
  }
  expect(live.a.values[0]).toBe(-61);
  expect(paused.a.values[0]).toBe(-61);
});

it("compares Live and frozen Spectrum peaks at centi-dB precision", () => {
  const history = new SpectrumHistorySlab(60, [{ fCenter: 1000 }]);
  let live;
  for (let i = 0; i <= 45; i++) {
    const smoothDb = [i === 0 ? -9.996 : i === 20 ? -10 : -90];
    history.push({ bands: history.bands, dbList: smoothDb, timestampMs: i * 40 });
    live = liveSpectrumDecay(live, "key", history, { smoothDb }, i * 40);
  }
  expect(live.a.values[0]).toBe(-10);
  expect(spectrumDecayAt(history.freeze(), 45).dbList[0]).toBe(-10);
});

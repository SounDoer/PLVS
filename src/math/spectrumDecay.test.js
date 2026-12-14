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
  expect(live.a.values[0]).toBeCloseTo(-18.965001, 5);
  expect(live.b.values[0]).toBeCloseTo(-20.245857, 5);
  expect(read(live).a.values[0]).toBeCloseTo(-18.965001, 5);
  expect(read(live, "ms").a.values[0]).toBe(-80);
  const snap = history.freeze();
  const selected = spectrumDecayAt(snap, 2);
  expect(selected.dbList[0]).toBe(live.a.values[0]);
  expect(selected.dbListB[0]).toBe(live.b.values[0]);
  expect(spectrumDecayAt(snap, 0).dbListB[0]).toBe(-40);
  push(2300, 0, 0);
  expect(read(live).a.values[0]).toBe(0);
  expect(selected.dbList[0]).toBeCloseTo(-18.965001, 5);
});

import { expect, it, vi } from "vitest";
import { WaveformBlockHistory } from "../lib/WaveformBlockHistory.js";
import { createWaveformBlockProjector, sliceWaveformBlockViewport } from "./waveformMath.js";

function append(store, startMs, samples, retention = Infinity) {
  const pairs = Float32Array.from(
    { length: samples * 4 },
    (_, i) => ((i % 2 ? 1 : -1) * (1 + ((startMs + i) % 15))) / 16
  );
  store.append({ startMs, blockMs: 1, pairs, channels: 2 }, 0, retention);
}

it("only queries the two partial edges while a filled window moves within one column", () => {
  const blocks = new WaveformBlockHistory(100, 2, 1);
  append(blocks, 0, 1002);
  const query = vi.spyOn(blocks, "queryRange");
  const project = createWaveformBlockProjector(blocks, 2, 100);
  const first = project({ startMs: 2, endMs: 1002 });
  const retained = first.maxes[1].slice();
  append(blocks, 1002, 3);
  query.mockClear();
  const next = project({ startMs: 5, endMs: 1005 });
  expect(query.mock.calls.map(([start, end]) => [start, end])).toEqual([
    [5, 10],
    [1000, 1005],
  ]);
  expect(first.maxes[1]).toEqual(retained);
  expect(next.fracPhase).toBe(0.5);
  expect(next.timestampAtBucket(100)).toBe(1005);
});

it("matches fresh projections across gaps, retention, zoom, scrolling and partial edges", () => {
  const blocks = new WaveformBlockHistory(16, 2, 1);
  const project = createWaveformBlockProjector(blocks, 2, 31);
  let t = 0;
  for (let step = 0; step < 75; step++) {
    if (step % 9 === 5) t += 19;
    append(blocks, t, 11, 120);
    t += 11;
    const endMs = t - (step % 13 === 8 ? 35 : 0);
    const span = step % 17 === 7 ? 151 : 99;
    const range = { startMs: endMs - span, endMs };
    const actual = project(range);
    const expected = sliceWaveformBlockViewport(blocks, range, 2, 31);
    expect(actual).toEqual({ ...expected, timestampAtBucket: expect.any(Function) });
    for (let i = 0; i < expected.bucketCount; i++) {
      expect(actual.timestampAtBucket(i)).toBe(expected.timestampAtBucket(i));
    }
  }
});

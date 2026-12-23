/** @vitest-environment jsdom */
import { renderHook, waitFor, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useArchivedVisuals } from "./useArchivedVisuals.js";
import { readLiveHistoryRange } from "../ipc/commands.js";
import { polarEnvelopeAt } from "../math/vectorscopePolarMath.js";
import { VectorscopeHistorySlab } from "../lib/VectorscopeHistorySlab.js";
import { StereoMapModeHistorySlab } from "../lib/StereoMapModeHistorySlab.js";
import { VISUAL_HISTORY_CHUNK_ROWS as N } from "../lib/historyChunkConfig.js";

vi.mock("../ipc/commands.js", () => ({ readLiveHistoryRange: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function fixture(drop = -1, missingVector = -1) {
  const rows = [];
  const vector = new VectorscopeHistorySlab(N * 3 + 1, 4, true);
  const stereo = new StereoMapModeHistorySlab(N * 3 + 1, undefined, true);
  const retained = new StereoMapModeHistorySlab(N * 3 + 1);
  let cut;
  for (let i = 0; i < N * 3 + 3; i++) {
    const timestampMs = i * 40;
    const pairs = [0.25, i / 5000, 0.75, -0.5];
    const entry = { pl: [1], pr: [0.25 + i / 4500], c: [0.25] };
    vector.push({ pairs, correlation: 0.25, timestampMs });
    stereo.append({ ...entry, bandCentersHz: [1000], timestampMs, sampleRateHz: 48000 });
    retained.append({ ...entry, bandCentersHz: [1000], timestampMs, sampleRateHz: 48000 });
    rows.push({
      timestampMs,
      vectorscopeByKey: timestampMs === missingVector ? {} : { v: { pairs } },
      stereoMapByKey: { m: entry },
    });
    if (i === N * 2 - 1) cut = { vector: vector.freeze(), stereo: stereo.freeze() };
  }
  vi.mocked(readLiveHistoryRange).mockImplementation(async function* (_token, start, end) {
    const selected = rows.filter(
      (v) => v.timestampMs >= start && v.timestampMs <= end && v.timestampMs !== drop
    );
    for (let i = 0; i < selected.length; i += 200)
      yield {
        cut: rows.length,
        rows: selected.slice(i, i + 200).map((v) => ({
          sequence: v.timestampMs / 40 + 1,
          skipped: 0,
          frame: { visualHistTick: v },
        })),
      };
  });
  const v = vector.freeze(),
    m = stereo.freeze();
  const source = { vectorscopeByKey: { v }, stereoMapByKey: { m } };
  const ref = { current: 7 };
  const hook = renderHook((t) => useArchivedVisuals(source, ref, t, t), { initialProps: 400 });
  return { cut, v, m, retained, ...hook };
}
it("rebuilds only demanded chunks, shares reads, and preserves prior cuts and Hold", async () => {
  const { cut, v, m, retained, result, rerender } = fixture();
  expect(v.rowAt(8)).toBeUndefined();
  expect(m.rowAt(8)).toBeUndefined();
  await waitFor(() => expect(result.current.get(v)?.rowAt).toBeTypeOf("function"));
  const vectors = result.current.get(v);
  expect(vectors.rowAt(8).pairs).toEqual(cut.vector.rowAt(10).pairs);
  const mode = result.current.get(m);
  const range = { lowerBound: -1, upperBound: 1 };
  for (const name of ["position", "correlation", "monoLossDb", "msRatioDb"]) {
    const restored = mode.rowAt(8).derivedForMode(name, range);
    expect(restored).toBeTruthy();
    expect(restored).toEqual(cut.stereo.rowAt(10).derivedForMode(name, range));
  }
  expect(mode.holdAt(8).values).toEqual(retained.holdAt(8).values);
  expect(mode.holdAt(8).values).not.toEqual(cut.stereo.holdAt(10).values);
  rerender(440);
  expect(result.current.get(v).rowAt(9).pairs).toEqual(cut.vector.rowAt(11).pairs);
  expect(readLiveHistoryRange).toHaveBeenCalledTimes(1);
  rerender((N + 8) * 40);
  await waitFor(() => expect(result.current.get(v)?.rowAt).toBeTypeOf("function"));
  expect(result.current.get(v).rowAt(N + 6).pairs).toEqual(cut.vector.rowAt(N + 8).pairs);
  expect(readLiveHistoryRange).toHaveBeenCalledTimes(2);
  // The selected row is resident. The preceding attack and release are
  // in a different archived chunk from the partial oldest Hold chunk.
  rerender(2 * N * 40);
  await waitFor(() => expect(result.current.get(v)?.rowAt).toBeTypeOf("function"));
  const restored = result.current.get(v);
  expect(restored.rowAt(2 * N - 3).pairs).toEqual(cut.vector.rowAt(2 * N - 1).pairs);
  expect(polarEnvelopeAt(restored, 2 * N - 2)).not.toBeNull();
  expect(readLiveHistoryRange).toHaveBeenCalledTimes(2);
});
it("fails closed on missing rows without manufacturing a silent sample", async () => {
  const { v, result } = fixture(400);
  await waitFor(() => expect(result.current.get(v)?.readState).toBe("failed"));
});

it("does not discard stereo data when an independent vector row is missing", async () => {
  const { v, m, result } = fixture(-1, 400);
  await waitFor(() => expect(result.current.get(v)?.readState).toBe("failed"));
  expect(result.current.get(m).rowAt(8)).toBeDefined();
});
it("restores the visible range when the discarded prefix was already recycled", async () => {
  const { v, result, cut } = fixture(0);
  await waitFor(() => expect(result.current.get(v)?.rowAt).toBeTypeOf("function"));
  expect(result.current.get(v).rowAt(8).pairs).toEqual(cut.vector.rowAt(10).pairs);
});

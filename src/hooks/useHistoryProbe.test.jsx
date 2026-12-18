/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { historyProbe } from "../ipc/commands.js";

vi.mock("../ipc/commands.js", () => ({ historyProbe: vi.fn() }));
vi.stubEnv("VITE_PLVS_HISTORY_NATIVE_ONLY", "1");
vi.stubEnv("VITE_PLVS_HISTORY_PAGE", "1");
vi.stubEnv("VITE_PLVS_HISTORY_SCRUB", "0");
const { useHistoryProbe } = await import("./useHistoryProbe.js");
afterAll(() => vi.unstubAllEnvs());
afterEach(cleanup);

function fixture() {
  const requests = [];
  vi.mocked(historyProbe).mockImplementation((_token, args) => {
    if (args?.time == null) return Promise.resolve();
    return new Promise((resolve, reject) => requests.push({ time: args.time, resolve, reject }));
  });
  const fallback = vi.fn();
  const rowAt = (i) => ({ dbList: [i - 100], dbListB: [] });
  const source = {
    spectrumByKey: {
      L: { length: 100, bands: [1000], timestampAt: (i) => i, rowAt, maxHoldAt: rowAt },
    },
  };
  const { result, rerender, unmount } = renderHook(
    ({ time, cut }) => {
      const resolve = useHistoryProbe(cut, time, time, fallback);
      return resolve("L", { withMaxHold: true });
    },
    { initialProps: { time: 5, cut: source } }
  );
  function move(time, cut = source) {
    rerender({ time, cut });
  }
  async function deliver(index) {
    const { time, resolve } = requests[index];
    const start = Math.floor(time / 10) * 10;
    const times = Array.from({ length: 10 }, (_, i) => start + i);
    await act(async () =>
      resolve({
        sequence: 1,
        readUs: 1,
        pages: [
          {
            key: "L",
            bands: 1,
            times,
            rows: times.map((t) => [(t - 100) * 100]),
            before: [],
            sealed: 10,
            previous: start ? start - 1 : null,
            next: start + 10,
          },
        ],
      })
    );
  }
  return { requests, result, move, deliver, unmount, fallback, source };
}

it("uses a pending page for a moving cursor without making a request per move", async () => {
  const { move, deliver, requests, result, fallback } = fixture();
  await deliver(0);
  for (let time = 10; time <= 18; time++) move(time);
  expect(requests.map((r) => r.time)).toEqual([5, 10]);
  await deliver(1);
  expect(result.current.data.dbList[0]).toBe(-82);
  expect(result.current.maxHold.dbList[0]).toBe(-82);
  expect(fallback).not.toHaveBeenCalled();
});

it("skips superseded pages and does not publish a late reply after a reversal", async () => {
  const { move, deliver, requests, result } = fixture();
  await deliver(0);
  move(11);
  move(35);
  move(22);
  await deliver(1);
  expect(requests.map((r) => r.time)).toEqual([5, 11, 22]);
  expect(result.current.missing).toBe(true);
  move(6);
  await deliver(2);
  expect(result.current.data.dbList[0]).toBe(-94);
  expect(requests).toHaveLength(3);
});

it("isolates a new freeze and releases demand on detach", async () => {
  const { move, deliver, requests, result, unmount, source } = fixture();
  const fresh = { ...source };
  move(25, fresh);
  await deliver(1);
  await deliver(0);
  expect(result.current.data.dbList[0]).toBe(-75);
  move(45, fresh);
  move(88, fresh);
  unmount();
  await deliver(2);
  expect(requests.map((r) => r.time)).toEqual([5, 25, 45]);
});

it("reads the latest position when a superseded read failed, without retrying the failed target", async () => {
  const { move, deliver, requests, result } = fixture();
  move(55);
  await act(async () => requests[0].reject(new Error("old read failed")));
  expect(requests.map((r) => r.time)).toEqual([5, 55]);
  await deliver(1);
  expect(result.current.data.dbList[0]).toBe(-45);
  move(85);
  await act(async () => requests[2].reject(new Error("failed")));
  expect(requests).toHaveLength(3);
  expect(result.current.missing).toBe(true);
});

it("passes the frozen shared timeline including pan and zoom to the binary reader", async () => {
  const source = { loudness: { length: 1200, timestampAt: (i) => 100 * i }, spectrumByKey: {} };
  const seen = [];
  vi.mocked(historyProbe).mockImplementation(async (_, args) => {
    if (args?.time == null) return;
    seen.push(args.viewport);
    return {
      pages: [
        {
          key: "M",
          times: [args.time],
          rows: [[-1]],
          before: [],
          previous: args.time - 1,
          next: args.time + 1,
        },
      ],
    };
  });
  const { rerender } = renderHook(
    ({ time, axis }) => useHistoryProbe(source, time, time, vi.fn(), axis, 0.1),
    {
      initialProps: { time: 90000, axis: { windowSec: 60, offsetSec: 0 } },
    }
  );
  await act(async () => {});
  rerender({ time: 45000, axis: { windowSec: 30, offsetSec: 60 } });
  await act(async () => {});
  expect(seen).toEqual([
    [60000, 119900],
    [30000, 59900],
  ]);
});

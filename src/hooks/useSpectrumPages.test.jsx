/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readSpectrumPage } from "../ipc/commands.js";

vi.mock("../ipc/commands.js", () => ({ readSpectrumPage: vi.fn() }));
const { useSpectrumPages } = await import("./useSpectrumPages.js");
afterEach(cleanup);

function fixture() {
  const requests = [];
  vi.mocked(readSpectrumPage).mockImplementation((_token, args) => {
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
      const resolve = useSpectrumPages(cut, time, time, fallback);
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
  expect(result.current.readState).toBe("pending");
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
  expect(result.current.readState).toBe("failed");
});

it("passes the frozen shared timeline including pan and zoom to the binary reader", async () => {
  const source = { loudness: { length: 1200, timestampAt: (i) => 100 * i }, spectrumByKey: {} };
  const seen = [];
  vi.mocked(readSpectrumPage).mockImplementation(async (_, args) => {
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
    ({ time, axis }) => useSpectrumPages(source, time, time, vi.fn(), axis, 0.1),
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

it("only declares a gap after the requested page has arrived", async () => {
  const { result, requests, move, deliver } = fixture();
  expect(result.current).toMatchObject({ missing: false, readState: "pending", data: null });
  await act(async () =>
    requests[0].resolve({ pages: [{ key: "L", times: [], before: [], rows: [], next: 10 }] })
  );
  expect(result.current).toEqual({ missing: true, data: null, maxHold: null });
  move(13);
  await act(async () => requests[1].reject(new Error("unavailable")));
  expect(result.current.readState).toBe("failed");
  move(22);
  expect(result.current.readState).toBe("pending");
  await deliver(2);
  expect(result.current.data.dbList[0]).toBe(-78);
});

it("waits for selection motion before refilling an overlapping pan and keeps the hit visible", async () => {
  const source = {
    loudness: { length: 1200, timestampAt: (i) => 100 * i },
    spectrumByKey: { L: { bands: [1000], length: 0 } },
  };
  const requests = [];
  vi.mocked(readSpectrumPage).mockImplementation((_, args) =>
    args?.time == null
      ? Promise.resolve()
      : new Promise((resolve) => requests.push({ args, resolve }))
  );
  const { result, rerender } = renderHook(
    ({ offsetSec, time }) => {
      const select = useSpectrumPages(
        source,
        time,
        time,
        vi.fn(),
        { windowSec: 30, offsetSec },
        0.1
      );
      return select("L", {});
    },
    { initialProps: { offsetSec: 0, time: 100000 } }
  );
  const deliver = async (i, previous, next) =>
    act(async () =>
      requests[i].resolve({
        pages: [
          {
            key: "L",
            bands: 1,
            times: [100000, 100100],
            rows: [[-100], [-100]],
            before: [],
            previous,
            next,
          },
        ],
      })
    );
  await deliver(0, 89900, null);
  rerender({ offsetSec: 5, time: 100000 });
  expect(requests).toHaveLength(1);
  rerender({ offsetSec: 5, time: 100100 });
  expect(requests[1].args.viewport).toEqual([85000, 114900]);
  expect(result.current.data.dbList[0]).toBe(-1);
  rerender({ offsetSec: 10, time: 100100 });
  rerender({ offsetSec: 10, time: 100000 });
  await deliver(1, 84900, 115000);
  expect(requests[2].args.viewport).toEqual([80000, 109900]);
  await deliver(2, 79900, 110000);
  expect(requests).toHaveLength(3);
  expect(result.current.data.dbList[0]).toBe(-1);
});

it("keeps a frozen local tail readable when the writer has not published its row yet", async () => {
  const { source, fallback, requests, result } = fixture();
  Object.assign(source.spectrumByKey.L, {
    columns: {},
    chunkAt: () => ({ chunk: { dbA: new Int16Array([50]) } }),
  });
  const tail = { data: { dbList: [-21] }, missing: false };
  fallback.mockReturnValue(tail);
  await act(async () => requests[0].resolve({ pages: [] }));
  expect(result.current).toBe(tail);
  expect(fallback).toHaveBeenCalledWith("L", { withMaxHold: true });
});

it("changes requested keys on one frozen cut and uses the native grid for an unseen key", async () => {
  const calls = [];
  const source = { spectrumByKey: { missing: { length: 1, timestampAt: () => 2 } } };
  vi.mocked(readSpectrumPage).mockImplementation(async (token, args) => {
    if (!args) return;
    calls.push([token, args.keys, args.firstByKey]);
    return {
      bandCentersHz: [1000],
      pages: [
        {
          key: args.keys[0],
          bands: 1,
          times: [10],
          rows: [[-1234]],
          before: [],
        },
      ],
    };
  });
  const { result, rerender } = renderHook(
    ({ keys }) => {
      const select = useSpectrumPages(source, 10, 10, vi.fn(), null, 0, null, keys);
      return select([...keys][0]);
    },
    { initialProps: { keys: new Set(["left"]) } }
  );
  await act(async () => {});
  expect(result.current.data.bands[0].fCenter).toBe(1000);
  rerender({ keys: new Set(["right"]) });
  await act(async () => {});
  expect(result.current.data.dbList[0]).toBeCloseTo(-12.34);
  expect(calls).toEqual([
    [calls[0][0], ["left"], {}],
    [calls[0][0], ["right"], {}],
  ]);
});

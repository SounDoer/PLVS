import { expect, it } from "vitest";
import { prepareHistoryPage, selectHistoryPage } from "./spectrumPage.js";

it("keeps peak context and selects the row and hold boundary independently", () => {
  const pages = prepareHistoryPage([
    {
      key: "L",
      bands: 1,
      previous: 5,
      next: 40,
      times: [10, 20, 30],
      rows: [[-300], [-100, -600], [-400, -200]],
      before: [-200],
      sealed: 2,
    },
  ]);
  const select = (time, through) => selectHistoryPage(pages, time, through);
  expect([...select(10, 6)[0].peak]).toEqual([-200]);
  expect([...select(30, 28)[0].peak]).toEqual([-100, -600]);
  expect([...select(30, 30)[0].peak]).toEqual([-100, -200]);
  expect(select(30, 31)[0].from_file).toBe(false);
  expect(select(20, 18)[0].from_file).toBe(true);
  expect(select(15, 15)).toEqual([]);
  expect(select(5, 5)).toBeNull();
  expect(select(10, 4)).toBeNull();
  expect(select(30, 40)).toBeNull();
  expect(select(40, 39)).toBeNull();
});

it("keeps binary rows as views and never mutates packed input while folding peaks", () => {
  const buffer = new Int16Array([-10, -60, -20, -40]);
  const pages = prepareHistoryPage([
    {
      key: "M",
      bands: 1,
      times: [1, 2],
      before: buffer.subarray(0, 0),
      rows: [buffer.subarray(0, 2), buffer.subarray(2)],
      sealed: 2,
    },
  ]);
  const [sample] = selectHistoryPage(pages, 2, 2);
  expect(sample).not.toHaveProperty("decay");
  expect(sample.values.buffer).toBe(buffer.buffer);
  expect([...sample.peak]).toEqual([-10, -40]);
  expect([...buffer]).toEqual([-10, -60, -20, -40]);
});

it("selects the last measurement at an equal clock timestamp", () => {
  const pages = prepareHistoryPage([
    {
      key: "mono",
      bands: 1,
      rows: [new Int16Array([-50]), new Int16Array([-100])],
      before: new Int16Array([-200]),
      times: [42, 42],
    },
  ]);
  expect(selectHistoryPage(pages, 42, 42)[0].values[0]).toBe(-100);
});

it("folds an uncommitted frozen tail on top of the archived peak", () => {
  const view = {
    columns: {},
    length: 3,
    timestampAt: (i) => i * 40,
    chunkAt: () => ({ chunk: { dbA: true } }),
    rowAt: (i) => ({ packedDbList: [-150 * i], packedDbListB: [] }),
  };
  const pages = prepareHistoryPage(
    [{ key: "M", bands: 1, before: [-20], rows: [[-110]], times: [0] }],
    { M: view }
  );
  const [sample] = selectHistoryPage(pages, 80, 80);
  expect([...sample.values]).toEqual([-300]);
  expect([...sample.peak]).toEqual([-20]);
});

it("includes pending peaks at the final committed timestamp", () => {
  const view = {
    columns: {},
    length: 3,
    timestampAt: (i) => [40, 40, 80][i],
    chunkAt: () => ({ chunk: { dbA: true } }),
    rowAt: (i) => ({ packedDbList: [[-200, -25, -300][i]], packedDbListB: [] }),
  };
  const pages = prepareHistoryPage(
    [{ key: "M", bands: 1, before: [-220], rows: [[-200]], times: [40] }],
    { M: view }
  );
  const [sample] = selectHistoryPage(pages, 80, 80);
  expect([...sample.values]).toEqual([-300]);
  expect([...sample.peak]).toEqual([-25]);
});

import { expect, it, vi } from "vitest";
import { HistoryColumns } from "./HistoryColumns.js";
import { MeterDetails } from "./MeterDetails.js";

it("retries a failed batch once without losing another batch or waiting for cursor motion", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce([[1]])
    .mockRejectedValueOnce(new Error("transient"))
    .mockResolvedValueOnce([[2]]);
  const columns = new HistoryColumns(read, false, 1);
  const ready = new Promise((resolve) => columns.subscribe(() => resolve(true)));
  columns.get(1);
  columns.get(2);
  await ready;
  expect(columns.get(1)).toEqual([1]);
  expect(columns.get(2)).toEqual([2]);
  expect(read).toHaveBeenCalledTimes(3);
});

it("aligns equal measurement times after a partial leading eviction", async () => {
  const details = new MeterDetails(
    async () => [-10, -20].map((peak) => ({ timestampMs: 10, peakDb: [peak], rmsDb: [peak] })),
    () => null
  );
  const view = { length: 3, timestampAt: (i) => [10, 20, 30][i] };
  details.columns.attach(1);
  const ready = new Promise((resolve) => details.columns.subscribe(() => resolve(true)));
  details.sample(view, 0, "playback");
  await ready;
  expect(details.sample(view, 0, "playback").peakDb).toEqual([-20]);
});

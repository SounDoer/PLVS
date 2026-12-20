import { afterEach, expect, it, vi } from "vitest";
import { liveAttachment } from "./commands.js";
import { prepareLiveReload, reloadDevice, takeLiveReload } from "./liveReload.js";

vi.mock("./commands.js", () => ({ liveAttachment: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  takeLiveReload();
});

it("waits out a source transition and adopts the running device just once", async () => {
  vi.useFakeTimers();
  const native = { boundary: { streamId: 3 }, continuationKey: ["input", "2:48000"] };
  vi.mocked(liveAttachment)
    .mockRejectedValueOnce("Another source change is in progress")
    .mockResolvedValue(native);
  const ready = prepareLiveReload();
  await vi.runAllTimersAsync();
  await ready;
  expect(reloadDevice()).toBe("input");
  expect(takeLiveReload()).toBe(native);
  expect(takeLiveReload()).toBeNull();
});

it.each([0, 1800])("adopts the active retention before mounting (%s)", async (retentionSec) => {
  const measurementSettings = { channelLabelOverrides: { 2: ["R", "L"] } };
  vi.mocked(liveAttachment).mockResolvedValue({ history: { retentionSec }, measurementSettings });
  const seed = vi.fn();
  await prepareLiveReload(seed);
  expect(seed).toHaveBeenCalledExactlyOnceWith(retentionSec, measurementSettings);
});

it("preserves a newer stopped source selection", async () => {
  vi.mocked(liveAttachment).mockResolvedValue({
    boundary: { streamId: null },
    continuationKey: ["old", "2:48000"],
    selectedDeviceId: "new",
  });
  await prepareLiveReload();
  expect(reloadDevice()).toBe("new");
});

it("reports a persistent failure after bounded retries", async () => {
  vi.useFakeTimers();
  vi.mocked(liveAttachment).mockRejectedValue("Another source change is in progress");
  const ready = prepareLiveReload();
  await vi.runAllTimersAsync();
  await ready;
  expect(takeLiveReload().error).toMatch(/source change/);
  expect(liveAttachment).toHaveBeenCalledTimes(6);
});

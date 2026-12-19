/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { onLiveHistoryStatus } from "../ipc/events.js";
import { useLiveHistoryNotice } from "./useLiveHistoryNotice.js";
vi.mock("../ipc/events.js", () => ({ onLiveHistoryStatus: vi.fn() }));
it("shows storage state until recovery and releases a late subscription", async () => {
  const stop = vi.fn();
  vi.mocked(onLiveHistoryStatus).mockResolvedValue(stop);
  const { result, rerender, unmount } = renderHook(
    (visible) => useLiveHistoryNotice(true, visible),
    { initialProps: true }
  );
  const receive = vi.mocked(onLiveHistoryStatus).mock.calls[0][0];
  act(() => receive("shortened"));
  expect(result.current.text).toContain("shortened");
  act(() => receive("paused"));
  expect(result.current.text).toBe("History recording paused. Low disk space.");
  rerender(false);
  expect(result.current).toBeNull();
  act(() => receive("ready"));
  rerender(true);
  expect(onLiveHistoryStatus).toHaveBeenCalledOnce();
  expect(result.current).toBeNull();
  unmount();
  await Promise.resolve();
  expect(stop).toHaveBeenCalledOnce();
});

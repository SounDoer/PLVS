/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useMeterDisplay } from "./useMeterDisplay.js";
import { liveSnapshot } from "../ipc/liveSnapshot.js";

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/liveSnapshot.js", () => ({
  liveSnapshot: vi.fn(),
  onLiveSnapshot: async () => () => {},
}));

it("anchors reverse seeks to the accepted cut and keeps File local", async () => {
  let revision = 0;
  let edge = 4000;
  const live = {
    current: {
      historyGeneration: 3,
      getLoudnessHistory: () => [{ timestampMs: 40 }, { timestampMs: edge }],
    },
  };
  const source = { current: { mode: "live" } };
  const state = (targetMs) => ({
    stamp: { generation: 3, revision },
    position: targetMs == null ? null : { token: 7, startMs: 40, endMs: 4000, targetMs },
  });
  vi.mocked(liveSnapshot).mockImplementation(async (expected, targetMs) => {
    if (expected) {
      expect(expected.revision).toBe(revision);
      revision++;
    }
    return state(targetMs);
  });
  const { result } = renderHook(() => useMeterDisplay(live, source));
  await act(async () => {});
  const done = result.current.selectSnapshot(1);
  expect(result.current.selectedOffset).toBe(-1);
  await act(async () => done);
  expect(result.current.requestedTimestampMs).toBeNull();
  expect(result.current.snapshotTargetMs).toBe(3000);
  expect(result.current.snapshotToken).toBe(7);
  edge = 8000;
  await act(async () => result.current.selectSnapshot(2));
  expect(result.current.requestedTimestampMs).toBeNull();
  expect(result.current.snapshotTargetMs).toBe(2000);
  await act(async () => result.current.selectSnapshot(2, { timestampMs: 1999.5 }));
  expect(result.current.requestedTimestampMs).toBe(1999.5);
  expect(result.current.snapshotTargetMs).toBe(1999.5);
  await act(async () => result.current.clearSnapshot());
  expect(result.current.snapshotToken).toBeNull();
  source.current.mode = "file";
  await act(async () => result.current.selectSnapshot(1, { timestampMs: 123 }));
  expect(result.current.requestedTimestampMs).toBe(123);
  expect(revision).toBe(4);
});

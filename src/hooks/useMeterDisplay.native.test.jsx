/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useMeterDisplay } from "./useMeterDisplay.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { readHistoryGap } from "../ipc/historyGap.js";
import { liveSnapshot, onLiveSnapshot } from "../ipc/liveSnapshot.js";

vi.mock("../ipc/historyGap.js", () => ({ readHistoryGap: vi.fn() }));
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/liveSnapshot.js", () => ({
  liveSnapshot: vi.fn(),
  onLiveSnapshot: vi.fn(async () => () => {}),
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

it("joins an existing selection and finishes the same pages at the most recent peer seek", async () => {
  const live = { current: new FrameIntake({ live: true }) };
  const source = { current: { mode: "live" } };
  let observe, resolve;
  vi.mocked(onLiveSnapshot).mockImplementation(async (listener) => {
    observe = listener;
    return () => {};
  });
  const state = (revision, targetMs) => ({
    stamp: { generation: 5, revision },
    position: { token: 20, startMs: 0, endMs: 150000, targetMs, sequence: 3, sampleRate: 48000 },
  });
  vi.mocked(liveSnapshot).mockResolvedValue(state(1, 70000));
  vi.mocked(readHistoryGap).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const { result } = renderHook(() => useMeterDisplay(live, source));
  await act(async () => {});
  await act(async () => {
    observe(state(2, 1000));
  });
  expect(readHistoryGap).toHaveBeenCalledTimes(1);
  expect(result.current.snapshotToken).toBeNull();
  await act(async () => {
    resolve({ through: 3, rows: [{ frame: { timestampMs: 500, peakDb: [-2] } }] });
  });
  expect(result.current.snapshotToken).toBe(20);
  expect(result.current.snapshotTargetMs).toBe(1000);
  expect(result.current.snapshotIntake.snapshotPlaybackHistory().length).toBe(1);
  expect(live.current.snapshotPlaybackHistory()).toBeNull();
  await act(async () => {
    observe({ ...state(3, 0), position: null });
  });
  expect(result.current.snapshotIntake).toBeNull();
});

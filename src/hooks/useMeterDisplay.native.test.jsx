/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSnapshot } from "./useSnapshot.js";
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
  let edge = 3200;
  const live = {
    current: {
      historyGeneration: 3,
      matchesPublication: () => true,
      getCorrSnap: () => [],
      getAudioSnap: () => [],
      getLoudnessHistory: () => [{ timestampMs: 40 }, { timestampMs: edge }],
    },
  };
  const source = { current: { mode: "live" } };
  const state = (targetMs) => ({
    stamp: { generation: 3, revision },
    position: targetMs == null ? null : { token: 7, startMs: 40, endMs: 4000, targetMs },
  });
  vi.mocked(liveSnapshot).mockImplementation(async (expected, targetMs, offsetMs) => {
    if (expected) {
      expect(expected.revision).toBe(revision);
      revision++;
    }
    return state(offsetMs == null ? targetMs : 4000 - offsetMs);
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

it.each([1, 2, 3])(
  "freezes exactly the native publication at two rows when local delivery has %i",
  async (count) => {
    const live = { current: new FrameIntake({ live: true, readGap: vi.fn() }) };
    const source = { current: { mode: "live" } };
    const push = (n) =>
      live.current.pushFrame(
        {
          timestampMs: n * 100,
          peakDb: [-n],
          historyGeneration: 7,
          historySequence: n,
        },
        600,
        48000,
        false,
        1500
      );
    for (let i = 1; i <= count; i++) push(i);
    vi.mocked(onLiveSnapshot).mockResolvedValue(() => {});
    vi.mocked(liveSnapshot).mockImplementation(async (expected) => ({
      stamp: { generation: 7, revision: expected ? 1 : 0 },
      position: expected
        ? {
            targetMs: 100,
            token: 90,
            startMs: 100,
            endMs: 200,
            firstSequence: 1,
            sequence: 2,
            sampleRate: 48000,
          }
        : null,
    }));
    vi.mocked(readHistoryGap)
      .mockClear()
      .mockResolvedValue({
        through: 2,
        rows: [1, 2].map((n) => ({ frame: { timestampMs: n * 100, peakDb: [-n] } })),
      });
    const { result } = renderHook(() => {
      const display = useMeterDisplay(live, source);
      useSnapshot({
        selectedOffset: display.selectedOffset,
        audio: display.audio,
        sampleSec: 0.1,
        snapshotToken: display.snapshotToken,
        acceptedSource: display.acceptedSource,
        requestedTimestampMs: display.snapshotTargetMs,
        intake: display.snapshotIntake ?? live.current,
        isFile: source.current.mode === "file",
      });
      return display;
    });
    await act(async () => {});
    await act(async () => {
      await result.current.selectSnapshot(0, { timestampMs: 100 });
      push(count + 1);
    });
    expect(readHistoryGap).toHaveBeenCalledTimes(count === 2 ? 0 : 1);
    const rows =
      result.current.acceptedSource?.playback ??
      result.current.snapshotIntake.snapshotPlaybackHistory();
    expect(rows.length).toBe(2);
    expect(rows.rowAt(1).peakDb).toEqual([-2]);
    source.current.mode = "file";
    act(() => result.current.changeDisplayedSource());
    expect(result.current.snapshotToken).toBeNull();
    await act(async () => result.current.clearSnapshot());
    push(count + 2);
    source.current.mode = "live";
    await act(async () => result.current.changeDisplayedSource());
    expect(result.current.snapshotToken).toBe(90);
    expect(result.current.snapshotTargetMs).toBe(100);
    expect(result.current.acceptedSource).toBeNull();
    const reopened = result.current.snapshotIntake.snapshotPlaybackHistory();
    expect(reopened.length).toBe(2);
    expect(reopened.rowAt(1).peakDb).toEqual([-2]);
  }
);

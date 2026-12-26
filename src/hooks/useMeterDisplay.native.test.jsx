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
      snapshotChannels: () => null,
      freezePublication: (_state, _signal, freeze) => freeze(),
      spectrumKeys: () => [],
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
    resolve({ through: 3, rows: [{ sequence: 3, frame: { timestampMs: 500, peakDb: [-2] } }] });
  });
  expect(result.current.snapshotToken).toBe(20);
  expect(result.current.snapshotTargetMs).toBe(1000);
  expect(result.current.snapshotIntake.snapshotPlaybackHistory().length).toBe(1);
  expect(live.current.snapshotPlaybackHistory()).toBeNull();
  await act(async () => {
    observe({ stamp: { generation: 6, revision: 0 }, position: null });
    observe(state(3, 2000));
  });
  expect(result.current.snapshotIntake).toBeNull();
});

function liveFixture(count) {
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
  return { live, source, push };
}

it.each([1, 2, 3])(
  "freezes exactly the native publication at two rows when local delivery has %i",
  async (count) => {
    const { live, source, push } = liveFixture(count);
    vi.mocked(onLiveSnapshot).mockResolvedValue(() => {});
    vi.mocked(liveSnapshot).mockImplementation(async (expected) => ({
      stamp: { generation: 7, revision: expected ? 1 : 0 },
      position: expected
        ? {
            targetMs: 100,
            token: 90,
            historyWindowSec: 600,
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
        rows: [1, 2].map((n) => ({ sequence: n, frame: { timestampMs: n * 100, peakDb: [-n] } })),
      });
    const { result } = renderHook(() => {
      const display = useMeterDisplay(live, source);
      const snapshot = useSnapshot({
        frozenHistorySec: display.frozenHistorySec,
        selectedOffset: display.selectedOffset,
        audio: display.audio,
        sampleSec: 0.1,
        snapshotToken: display.snapshotToken,
        acceptedSource: display.acceptedSource,
        requestedTimestampMs: display.snapshotTargetMs,
        intake: display.snapshotIntake ?? live.current,
        isFile: source.current.mode === "file",
      });
      return { ...display, limit: snapshot.frozenHistorySec };
    });
    await act(async () => {});
    await act(async () => {
      await result.current.selectSnapshot(0, { timestampMs: 100 });
      push(count + 1);
      push(count + 2);
    });
    expect(result.current.limit).toBe(600);
    expect(readHistoryGap).toHaveBeenCalledTimes(count > 2 ? 1 : 0);
    const rows =
      result.current.acceptedSource?.playback ??
      result.current.snapshotIntake.snapshotPlaybackHistory();
    expect(rows.length).toBe(2);
    expect(rows.rowAt(1).peakDb).toEqual([-2]);
    source.current.mode = "file";
    act(() => result.current.changeDisplayedSource());
    expect(result.current.snapshotToken).toBeNull();
    await act(async () => result.current.clearSnapshot());
    push(count + 3);
    source.current.mode = "live";
    await act(async () => result.current.changeDisplayedSource());
    expect(result.current.snapshotToken).toBe(90);
    expect(result.current.snapshotTargetMs).toBe(100);
    expect(result.current.acceptedSource).toBeNull();
    expect(result.current.limit).toBe(600);
    const reopened = result.current.snapshotIntake.snapshotPlaybackHistory();
    expect(reopened.length).toBe(2);
    expect(reopened.rowAt(1).peakDb).toEqual([-2]);
  }
);

it.each(["recorded", "missing"])(
  "handles a final frame that never arrives on Live and is %s in the pinned archive",
  async (archive) => {
    const { live, source } = liveFixture(1);
    let revision = 0;
    let position = null;
    vi.mocked(onLiveSnapshot).mockResolvedValue(() => {});
    vi.mocked(liveSnapshot).mockImplementation(async (expected, targetMs, offsetMs) => {
      if (expected) {
        revision++;
        position =
          offsetMs == null && targetMs == null
            ? null
            : {
                token: 90,
                firstSequence: 1,
                sequence: 2,
                startMs: 100,
                endMs: 200,
                targetMs: 200,
                historyWindowSec: 600,
                sampleRate: 48000,
              };
      }
      return { stamp: { generation: 7, revision }, position };
    });
    vi.mocked(readHistoryGap)
      .mockClear()
      .mockResolvedValue({
        through: 2,
        rows:
          archive === "recorded"
            ? [{ sequence: 2, frame: { timestampMs: 200, peakDb: [-2] } }]
            : [],
      });
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMeterDisplay(live, source));
      await act(async () => result.current.selectSnapshot(0));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(readHistoryGap).toHaveBeenCalledExactlyOnceWith({
        generation: 7,
        after: 1,
        before: 3,
        keys: [],
        frozen: [90, 100, 200],
      });
      if (archive === "recorded") {
        expect(result.current.snapshotTargetMs).toBe(200);
        expect(result.current.acceptedSource.playback.rowAt(1).peakDb).toEqual([-2]);
        expect(result.current.frozenHistorySec).toBe(600);
      } else {
        expect(result.current.notice.text).toBe("Snapshot Unavailable");
        expect(result.current.selectedOffset).toBe(-1);
        expect(position).toBeNull();
        expect(live.current.snapshotPlaybackHistory().length).toBe(1);
      }
    } finally {
      vi.useRealTimers();
    }
  }
);

it("releases an unreadable local cut so the next seek can reach newer audio", async () => {
  const { live, source, push } = liveFixture(3);
  let cut = null;
  let revision = 0;
  let edge = 200;
  vi.mocked(onLiveSnapshot).mockResolvedValue(() => {});
  vi.mocked(liveSnapshot).mockImplementation(async (expected, targetMs) => {
    if (expected) {
      expect(expected.revision).toBe(revision);
      revision++;
      cut =
        targetMs == null
          ? null
          : {
              targetMs: Math.min(targetMs, cut?.endMs ?? edge),
              token: cut?.token ?? revision,
              startMs: 100,
              endMs: cut?.endMs ?? edge,
              firstSequence: 1,
              sequence: cut?.sequence ?? edge / 100,
              sampleRate: 48000,
            };
    }
    return { stamp: { generation: 7, revision }, position: cut };
  });
  vi.mocked(readHistoryGap).mockClear().mockRejectedValueOnce(new Error("read failed"));
  const { result } = renderHook(() => useMeterDisplay(live, source));
  await act(async () => {});
  await act(async () => result.current.selectSnapshot(0, { timestampMs: 100 }));
  expect(readHistoryGap).toHaveBeenCalledOnce();
  expect(result.current.selectedOffset).toBe(-1);
  expect(cut).toBeNull();
  expect(result.current.notice?.text).toBe("Snapshot Unavailable");
  edge = 400;
  push(4);
  expect(result.current.notice?.text).toBe("Snapshot Unavailable");
  await act(async () => result.current.selectSnapshot(0, { timestampMs: 400 }));
  expect(result.current.snapshotTargetMs).toBe(400);
  expect(result.current.notice).toBeNull();
  await act(async () => result.current.raiseNotice("error", "Input unavailable"));
  await act(async () => result.current.selectSnapshot(0, { timestampMs: 300 }));
  expect(result.current.snapshotTargetMs).toBe(300);
  expect(result.current.notice?.text).toBe("Input unavailable");
});

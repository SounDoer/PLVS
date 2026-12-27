import { expect, it, vi } from "vitest";
import { FrameIntake } from "./FrameIntake.js";
import { loadSnapshot } from "./restoreSnapshot.js";

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function fixture(snapshotPairLabel = null) {
  const gate = deferred();
  const readGap = vi.fn((_request) => gate.promise);
  const intake = new FrameIntake({ live: true, readGap, snapshotPairLabel });
  const push = (historySequence, historyGeneration = 7, historySkipped = false) => {
    const timestampMs = historySequence * 40;
    intake.pushFrame(
      {
        timestampMs,
        historySequence,
        historyGeneration,
        historySkipped,
        historyOffsetMs: 1000,
        peakDb: [-32],
        loudnessHistTick: /** @type {import("../ipc/types.js").MeterHistoryEntry} */ ({
          timestampMs,
        }),
        visualHistTick: /** @type {import("../ipc/types.js").VisualHistEntry} */ ({ timestampMs }),
      },
      600,
      48000,
      false,
      1500
    );
  };
  const complete = async () => {
    gate.resolve({
      through: 2,
      rows: [
        {
          frame: {
            timestampMs: 1080,
            peakDb: [-1],
            loudnessHistTick: { timestampMs: 1080 },
            visualHistTick: { timestampMs: 1080 },
          },
        },
      ],
    });
    await gate.promise;
  };
  return { intake, readGap, push, complete, gate };
}

it("does not replay a repaired peak into Live and appends the waiting rows in order", async () => {
  const { intake, readGap, push, complete } = fixture();
  push(1);
  push(3);
  push(4);
  expect(intake.livePeakFrames.length).toBe(3);
  expect(intake.snapshotPlaybackHistory().length).toBe(1);
  await complete();
  expect(readGap).toHaveBeenCalledTimes(1);
  const history = intake.snapshotPlaybackHistory();
  expect(history.length).toBe(4);
  expect(history.rowAt(1).peakDb).toEqual([-1]);
  expect(Array.from({ length: 4 }, (_, i) => history.timestampAt(i))).toEqual([
    1040, 1080, 1120, 1160,
  ]);
  expect(intake.livePeakFrames.length).toBe(3);
  expect(intake.getLoudnessHistory().length).toBe(4);
});

it("retries an in-flight gap on the replacement reader without losing or replaying rows", async () => {
  const { intake, push, gate, readGap } = fixture();
  const release = intake.bindGapReader(() => gate.promise);
  push(1);
  push(3);
  release();
  const replacement = vi.fn(async () => ({
    through: 2,
    rows: [{ sequence: 2, frame: { timestampMs: 1080, peakDb: [-1] } }],
  }));
  intake.bindGapReader(replacement);
  gate.reject(new Error("reader detached"));
  await vi.waitFor(() => expect(intake.snapshotPlaybackHistory().length).toBe(3));
  expect(replacement).toHaveBeenCalledWith({ generation: 7, after: 1, before: 3, keys: [] });
  expect(readGap).not.toHaveBeenCalled();
  expect(intake.snapshotPlaybackHistory().timestampAt(1)).toBe(1080);
  expect(intake.livePeakFrames.length).toBe(2);
});

it.each([false, true])(
  "catches up a replacement reader across a slow page and more than twelve new frames (overlap %s)",
  async (overlap) => {
    const { intake, push, gate, readGap } = fixture();
    push(1);
    const page = (after, through) => ({
      through,
      rows: Array.from({ length: through - after }, (_, i) => {
        const sequence = after + i + 1;
        return {
          sequence,
          frame: {
            timestampMs: 1000 + sequence * 40,
            loudnessHistTick: { timestampMs: 1000 + sequence * 40 },
            peakDb: [-1],
          },
        };
      }),
    });
    readGap.mockImplementationOnce(() => gate.promise);
    readGap.mockImplementation(async ({ after, before }) => page(after, before - 1));
    intake.joinHistory(7, 20, 48000, 600, 1500, { replacing: true });
    expect(readGap).toHaveBeenCalledWith({ generation: 7, after: 1, before: 21, keys: [] });
    for (let i = 21; i <= 40; i++) {
      intake.setCurrentChannelMetadata({
        frequencyLabel: "left" + i,
        vectorscopePairLabel: "pair" + i,
      });
      if (i === 21 || i === 32) intake.setPendingFrequencyMarker({ from: "L", to: "R" });
      push(i);
    }
    if (overlap) intake.joinHistory(7, 35, 48000, 600, 1500, { replacing: true });
    gate.resolve(page(1, 20));
    await vi.waitFor(() => expect(intake.snapshotPlaybackHistory().length).toBe(40));
    const history = intake.snapshotPlaybackHistory();
    for (let i = 0; i < 40; i++) expect(history.timestampAt(i)).toBe(1040 + i * 40);
    expect(intake.livePeakFrames.length).toBe(21);
    expect(intake.getChannelMetadataSnap().toArray()[31].frequencyLabel).toBe("left32");
    expect(
      intake
        .getSparseFrequencyChannelMarkers()
        .query(0, 40)
        .map((m) => m.logicalIndex)
    ).toEqual([20, 31]);
    expect(intake.getChannelMetadataSnap().toArray()[20]).toMatchObject({
      frequencyLabel: "left21",
      vectorscopePairLabel: "pair21",
    });
  }
);

it("discards a late page on Clear or History Off", async () => {
  for (const clear of [true, false]) {
    const { intake, push, complete } = fixture();
    push(1);
    push(3);
    if (clear) intake.reset();
    else intake.resizeLiveHistory(0, 0);
    await complete();
    expect(intake.snapshotPlaybackHistory()).toBeNull();
    if (clear) {
      push(1, 8);
      expect(intake.snapshotPlaybackHistory().length).toBe(1);
    }
  }
});

it("leaves rejected observations missing and keeps appending during a stalled disk read", async () => {
  const { intake, push, complete, readGap } = fixture();
  push(1);
  push(2, 7, true);
  push(3);
  expect(readGap).not.toHaveBeenCalled();
  for (let n = 5; n <= 50; n++) push(n);
  await complete();
  expect(readGap).toHaveBeenCalledOnce();
  const history = intake.snapshotPlaybackHistory();
  expect(history.length).toBe(48);
  expect(history.timestampAt(1)).toBe(1120);
  expect(history.timestampAt(47)).toBe(3000);
});

it("flushes the real frames when the requested archive has retired", async () => {
  const { intake, push, gate } = fixture();
  push(1);
  push(3);
  gate.reject(new Error("history changed"));
  await gate.promise.catch(() => {});
  const history = intake.snapshotPlaybackHistory();
  expect(history.length).toBe(2);
  expect(history.timestampAt(1)).toBe(1120);
});

it("restores a stopped archive without a new frame and keeps it seekable after releasing a cut", async () => {
  const { intake, complete } = fixture();
  const restored = intake.restoreStoppedHistory(7, 48000, 600, 1500);
  await complete();
  expect(await restored).toBe(true);
  expect(intake.historyGeneration).toBe(7);
  expect(intake.getLoudnessHistory().length).toBe(1);
  expect(intake.livePeakFrames.length).toBe(0);
  expect(await intake.restoreStoppedHistory(7, 48000, 600, 1500)).toBe(false);
});
it("does not repopulate a cleared measurement from a stopped reload", async () => {
  const { intake, complete } = fixture();
  const restored = intake.restoreStoppedHistory(7, 48000, 600, 1500);
  await Promise.resolve();
  intake.reset();
  await complete();
  expect(await restored).toBe(false);
  expect(intake.getLoudnessHistory().length).toBe(0);
});

it("keeps the in-flight Stop read through a positive retention change", async () => {
  const { intake, push, complete } = fixture();
  push(1);
  const stopped = intake.finishHistory();
  await Promise.resolve();
  intake.resizeLiveHistory(1200, 3000);
  await complete();
  await stopped;
  expect(intake.getLoudnessHistory().length).toBe(2);
  expect(intake.livePeakFrames.length).toBe(1);
});

it.each(["delivery", "cancel", "reset", "stop"])(
  "keeps the exact review sequence when a Snapshot tail read races %s",
  async (event) => {
    vi.useFakeTimers();
    try {
      const { intake, push, readGap, gate } = fixture();
      push(1);
      const abort = new AbortController();
      const selection = {
        stamp: { generation: 7, revision: 1 },
        position: { token: 9, firstSequence: 1, sequence: 2, startMs: 1040, endMs: 1080 },
      };
      let release;
      const read = vi.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
          })
      );
      const loading = loadSnapshot(intake, selection, [], read, abort.signal);
      await vi.advanceTimersByTimeAsync(100);
      expect(read).toHaveBeenCalledExactlyOnceWith({
        generation: 7,
        after: 1,
        before: 3,
        keys: [],
        frozen: [9, 1040, 1080],
      });
      let stopping;
      if (event === "delivery") {
        push(2);
        push(3);
      } else if (event === "cancel") abort.abort();
      else if (event === "reset") {
        intake.reset();
        push(1, 8);
      } else {
        stopping = intake.finishHistory();
        await vi.advanceTimersByTimeAsync(0);
        expect(readGap).toHaveBeenCalledOnce();
      }
      const second = { sequence: 2, frame: { timestampMs: 1080, peakDb: [-1] } };
      release({ through: 2, rows: [second] });
      const view = await loading;
      expect(read).toHaveBeenCalledOnce();
      if (event === "cancel" || event === "reset") {
        expect(view).toBeNull();
        expect(intake.snapshotPlaybackHistory().length).toBe(1);
        return;
      }
      expect(view.source.playback.length).toBe(2);
      expect(view.source.playback.rowAt(1).peakDb).toEqual([event === "delivery" ? -32 : -1]);
      if (stopping) {
        const third = { sequence: 3, frame: { timestampMs: 1120, peakDb: [-4] } };
        readGap.mockResolvedValue({ through: 3, rows: [] });
        gate.resolve({ through: 3, rows: [second, third] });
        await stopping;
        expect(intake.snapshotPlaybackHistory().rowAt(2).peakDb).toEqual([-4]);
      }
      expect(intake.snapshotPlaybackHistory().length).toBe(3);
      expect(intake.livePeakFrames.length).toBe(event === "delivery" ? 3 : 1);
    } finally {
      vi.useRealTimers();
    }
  }
);

function meterRow(sequence) {
  const timestampMs = 1000 + sequence * 40;
  return { sequence, frame: { timestampMs, peakDb: [-32], loudnessHistTick: { timestampMs } } };
}

function markers(index) {
  return index
    .query(0, index.length - 1)
    .map(({ logicalIndex, marker }) => [logicalIndex, marker.to]);
}

it.each(["ordered", "gap", "cancel", "overlap", "later"])(
  "keeps a pending channel change on the first Snapshot meter row during %s delivery",
  async (mode) => {
    const { intake, push, gate, readGap } = fixture(() => "R/L");
    intake.setCurrentChannelMetadata({ frequencyLabel: "L/R" });
    push(1);
    intake.setCurrentChannelMetadata({ frequencyLabel: "C" });
    intake.setPendingFrequencyMarker({ from: "L/R", to: "C" });
    const abort = new AbortController();
    const selection = {
      stamp: { generation: 7, revision: 1 },
      position: { token: 9, firstSequence: 1, sequence: 2, startMs: 1040, endMs: 1080 },
    };
    const loading = loadSnapshot(intake, selection, [], readGap, abort.signal);
    const change = () => {
      intake.setCurrentChannelMetadata({ frequencyLabel: "Ls" });
      intake.setPendingFrequencyMarker({ from: "C", to: "Ls" });
    };
    if (mode === "ordered") push(2);
    if (mode === "later") change();
    push(3);
    if (mode === "cancel") abort.abort();
    if (mode !== "later") change();
    push(4);
    const through = mode === "overlap" ? 18 : 2;
    const page = {
      through,
      rows: Array.from({ length: through - 1 }, (_, i) => meterRow(i + 2)),
    };
    if (mode === "overlap") {
      readGap.mockResolvedValueOnce(page);
      intake.joinHistory(7, through, 48000, 600, 1500, { replacing: true });
      for (let i = 5; i <= through; i++) push(i);
    }
    gate.resolve(page);
    const view = await loading;
    await vi.waitFor(() => expect(intake.getLoudnessHistory().length).toBe(Math.max(through, 4)));
    if (mode === "cancel") expect(view).toBeNull();
    else {
      expect(markers(view.source.frequencyMarkerIndex)).toEqual([[1, "C"]]);
      expect(view.source.channelMetadata.rowAt(1).frequencyLabel).toBe("C");
      if (mode !== "ordered")
        expect(view.source.channelMetadata.rowAt(1).vectorscopePairLabel).toBe("R/L");
    }
    expect(markers(intake.getSparseFrequencyChannelMarkers())).toEqual([
      [mode === "cancel" ? 2 : 1, "C"],
      [mode === "later" ? 2 : 3, "Ls"],
    ]);
  }
);

function queuedChannelChange(sequence, pairLabel = null) {
  const { intake, push, gate } = fixture(pairLabel);
  const change = (from, to) => {
    intake.setCurrentChannelMetadata({ frequencyLabel: to });
    intake.setPendingFrequencyMarker({ from, to });
  };
  push(1);
  change("L/R", "R");
  push(3);
  change("R", "C");
  const selection = {
    stamp: { generation: 7, revision: 1 },
    position: {
      token: 9,
      firstSequence: 1,
      sequence,
      startMs: 1040,
      endMs: 1000 + sequence * 40,
      sampleRate: 48000,
    },
  };
  return { intake, push, gate, selection, change };
}

it.each(["archive", "delivery", "queued delivery"])(
  "preserves a Snapshot change past a queued older channel during %s",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const { intake, push, gate, selection, change } = queuedChannelChange(4);
      const read = async () => ({ through: 4, rows: [meterRow(4)] });
      const loading = loadSnapshot(intake, selection, [], read, new AbortController().signal);
      if (mode !== "archive") change("C", "Ls");
      if (mode === "queued delivery") push(4);
      gate.resolve({
        through: 2,
        rows: [{ sequence: 2, frame: { timestampMs: 1080, peakDb: [-32] } }],
      });
      await vi.advanceTimersByTimeAsync(0);
      if (mode === "delivery") push(4);
      await vi.advanceTimersByTimeAsync(100);
      const { source } = await loading;
      push(5);
      const expected = [
        [1, "R"],
        [2, "C"],
      ];
      expect(markers(source.frequencyMarkerIndex)).toEqual(expected);
      expect(source.channelMetadata.rowAt(2).frequencyLabel).toBe("C");
      if (mode !== "archive") expected.push([3, "Ls"]);
      expect(markers(intake.getSparseFrequencyChannelMarkers())).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  }
);

it.each([99, 101])(
  "keeps an older missing meter tick ahead of both queued changes after %i ms",
  async (delay) => {
    vi.useFakeTimers();
    try {
      const { intake, push, gate, selection } = queuedChannelChange(4, () => "R/L");
      const missing = meterRow(2);
      Object.assign(missing.frame.loudnessHistTick, { vectorscopePairX: 0, vectorscopePairY: 1 });
      const read = async ({ after }) => ({
        through: 4,
        rows: [meterRow(1), missing, meterRow(3), meterRow(4)].filter((r) => r.sequence > after),
      });
      const loading = loadSnapshot(intake, selection, [], read, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(delay);
      gate.resolve({ through: 2, rows: [missing] });
      await vi.advanceTimersByTimeAsync(0);
      push(4);
      const { source, intake: review } = await loading;
      const labels = source?.channelMetadata ?? review.getChannelMetadataSnap();
      expect(labels.rowAt(1).vectorscopePairLabel).toBe("R/L");
      expect(labels.rowAt(1).frequencyLabel).not.toBe("C");
      const expected = [
        [2, "R"],
        [3, "C"],
      ];
      expect(
        markers(source?.frequencyMarkerIndex ?? review.getSparseFrequencyChannelMarkers())
      ).toEqual(expected);
      expect(markers(intake.getSparseFrequencyChannelMarkers())).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  }
);

it.each(["blocked", "catch-up", "switch", "reset", "cancel"])(
  "keeps queued channel changes on their own ticks across the 100 ms Snapshot fallback (%s)",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const { intake, push, gate, selection, change } = queuedChannelChange(5, () => "R/L");
      const visual = { sequence: 2, frame: { timestampMs: 1080, peakDb: [-32] } };
      const page = deferred();
      const read = vi.fn(async ({ after }) =>
        after === 0 ? { through: 3, rows: [meterRow(1), visual, meterRow(3)] } : page.promise
      );
      const abort = new AbortController();
      const loading = loadSnapshot(intake, selection, [], read, abort.signal);
      if (mode === "switch") {
        change("C", "Ls");
        push(4);
        push(5);
      }
      await vi.advanceTimersByTimeAsync(99);
      expect(read).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ after: 3 }));
      const catchUp = async () => {
        gate.resolve({ through: 2, rows: [visual] });
        await vi.advanceTimersByTimeAsync(0);
        if (mode !== "switch") {
          push(4);
          push(5);
          change("C", "Ls");
        }
        push(6);
      };
      if (mode === "catch-up") await catchUp();
      if (mode === "reset") {
        intake.reset();
        push(1, 8);
      }
      if (mode === "cancel") abort.abort();
      page.resolve({ through: 5, rows: [meterRow(4), meterRow(5)] });
      const result = await loading;
      if (mode === "reset" || mode === "cancel") {
        expect(result).toBeNull();
      } else {
        const review = result.intake;
        expect(markers(review.getSparseFrequencyChannelMarkers())).toEqual([
          [1, "R"],
          [2, "C"],
        ]);
        expect(
          review
            .getChannelMetadataSnap()
            .toArray()
            .map((row) => row.frequencyLabel)
        ).toEqual(["L/R", "R", "C", "C"]);
        expect(review.getChannelMetadataSnap().rowAt(2).vectorscopePairLabel).toBe("R/L");
      }
      if (mode === "reset") {
        expect(markers(intake.getSparseFrequencyChannelMarkers())).toEqual([]);
      } else {
        if (mode !== "catch-up") await catchUp();
        expect(markers(intake.getSparseFrequencyChannelMarkers())).toEqual([
          [1, "R"],
          [2, "C"],
          [4, "Ls"],
        ]);
      }
    } finally {
      vi.useRealTimers();
    }
  }
);

it.each([true, false])(
  "keeps later Live changes out of a multi-page Snapshot tail (initial marker %s)",
  async (pending) => {
    vi.useFakeTimers();
    try {
      const { intake, push, gate, readGap } = fixture((frame) =>
        frame.timestampMs === 1080 ? "R/L" : "L/R"
      );
      intake.setCurrentChannelMetadata({ frequencyLabel: pending ? "L/R" : "C" });
      push(1);
      intake.setCurrentChannelMetadata({ frequencyLabel: "C" });
      if (pending) intake.setPendingFrequencyMarker({ from: "L/R", to: "C" });
      readGap
        .mockReturnValueOnce(gate.promise)
        .mockResolvedValueOnce({ through: 4, rows: [meterRow(4)] });
      const selection = {
        stamp: { generation: 7, revision: 1 },
        position: { token: 9, firstSequence: 1, sequence: 4, startMs: 1040, endMs: 1160 },
      };
      const loading = loadSnapshot(intake, selection, [], readGap, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(100);
      expect(readGap).toHaveBeenCalledOnce();
      intake.setCurrentChannelMetadata({ frequencyLabel: "Ls" });
      intake.setPendingFrequencyMarker({ from: "C", to: "Ls" });
      gate.resolve({ through: 3, rows: [meterRow(2), meterRow(3)] });
      const { source } = await loading;
      push(5);
      const selected = pending ? [[1, "C"]] : [];
      expect(markers(source.frequencyMarkerIndex)).toEqual(selected);
      expect(source.channelMetadata.toArray().slice(1)).toEqual([
        { frequencyLabel: "C", vectorscopePairLabel: "R/L" },
        { frequencyLabel: "C", vectorscopePairLabel: "L/R" },
        { frequencyLabel: "C", vectorscopePairLabel: "L/R" },
      ]);
      expect(markers(intake.getSparseFrequencyChannelMarkers())).toEqual([...selected, [4, "Ls"]]);
      expect(intake.getChannelMetadataSnap().rowAt(4).frequencyLabel).toBe("Ls");
    } finally {
      vi.useRealTimers();
    }
  }
);

it("recovers the stopped tail without a later Live frame or a Live peak", async () => {
  const { intake, push, complete, readGap } = fixture();
  push(1);
  const stopped = intake.finishHistory();
  await complete();
  await stopped;
  expect(readGap).toHaveBeenCalledWith(
    expect.objectContaining({
      generation: 7,
      after: 1,
      before: Number.MAX_SAFE_INTEGER,
      stopped: true,
    })
  );
  expect(intake.getLoudnessHistory().length).toBe(2);
  expect(intake.livePeakFrames.length).toBe(1);
  expect(intake.snapshotPlaybackHistory().rowAt(1).peakDb).toEqual([-1]);
});

it("rejects a stopped tail arriving after Clear", async () => {
  const { intake, push, complete } = fixture();
  push(1);
  const stopped = intake.finishHistory();
  await Promise.resolve();
  intake.reset();
  await complete();
  await stopped;
  expect(intake.snapshotPlaybackHistory()).toBeNull();
});

it("bounds Stop when storage stalls and ignores the expired read", async () => {
  vi.useFakeTimers();
  try {
    const { intake, push, complete } = fixture();
    push(1);
    const stopped = intake.finishHistory();
    await vi.advanceTimersByTimeAsync(1000);
    await stopped;
    await complete();
    expect(intake.getLoudnessHistory().length).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it("retires an in-flight gap on Stop timeout without dropping delivered rows or blocking resume", async () => {
  vi.useFakeTimers();
  try {
    const { intake, push, complete, readGap } = fixture();
    push(1);
    push(3);
    const stopped = intake.finishHistory();
    await vi.advanceTimersByTimeAsync(1000);
    await stopped;
    expect(intake.snapshotPlaybackHistory().timestampAt(1)).toBe(1120);
    readGap.mockResolvedValueOnce({ through: 4, rows: [] });
    push(5);
    expect(readGap).toHaveBeenCalledTimes(2);
    await complete();
    expect(intake.snapshotPlaybackHistory().length).toBe(3);
    expect(intake.snapshotPlaybackHistory().timestampAt(2)).toBe(1200);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the archived pair across a missed interval and the stopped tail", async () => {
  const { intake, push, gate, readGap } = fixture();
  const row = (timestampMs) => ({
    frame: {
      timestampMs,
      peakDb: [-1, -1],
      loudnessHistTick: {
        timestampMs,
        vectorscopePairX: 1,
        vectorscopePairY: 0,
        autoChannelRoles: ["L", "R"],
      },
    },
  });
  intake.setCurrentChannelMetadata({ vectorscopePairLabel: "L/R" });
  push(1);
  push(3);
  gate.resolve({ through: 2, rows: [row(1080)] });
  await gate.promise;
  expect(intake.getChannelMetadataSnap().rowAt(1).vectorscopePairLabel).toBe("R/L");
  expect(intake.getChannelMetadataSnap().rowAt(2).vectorscopePairLabel).toBe("L/R");
  readGap
    .mockResolvedValueOnce({ through: 4, rows: [row(1160)] })
    .mockResolvedValueOnce({ through: 4, rows: [] });
  await intake.finishHistory();
  expect(intake.getChannelMetadataSnap().rowAt(3).vectorscopePairLabel).toBe("R/L");
});

it.each(["resize", "resume"])("preserves the pending gap on %s", async (action) => {
  const { intake, push, complete } = fixture();
  push(1);
  push(3);
  if (action === "resize") intake.resizeLiveHistory(1200, 3000);
  else intake.beginCaptureSession();
  await complete();
  const history = intake.snapshotPlaybackHistory();
  expect(Array.from({ length: history.length }, (_, i) => history.timestampAt(i))).toEqual([
    1040, 1080, 1120,
  ]);
  if (action === "resize") expect(intake.getLoudnessHistory().capacity).toBe(1200);
});

it("waits for the writer when the published cut has not reached a gap", async () => {
  vi.useFakeTimers();
  try {
    const { intake, push, readGap, complete } = fixture();
    readGap.mockResolvedValueOnce({ through: 1, rows: [] });
    push(1);
    push(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(intake.snapshotPlaybackHistory().length).toBe(1);
    expect(intake.livePeakFrames.length).toBe(2);
    await complete();
    await vi.advanceTimersByTimeAsync(300);
    expect(readGap).toHaveBeenCalledTimes(2);
    const history = intake.snapshotPlaybackHistory();
    expect(Array.from({ length: history.length }, (_, i) => history.timestampAt(i))).toEqual([
      1040, 1080, 1120,
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["clear", "timeout"])("bounds publication retries on %s", async (mode) => {
  vi.useFakeTimers();
  try {
    const { intake, push, readGap } = fixture();
    readGap.mockResolvedValue({ through: 1, rows: [] });
    push(1);
    push(3);
    await vi.advanceTimersByTimeAsync(0);
    if (mode === "clear") intake.reset();
    await vi.advanceTimersByTimeAsync(500);
    const count = readGap.mock.calls.length;
    if (mode === "clear") expect(count).toBe(1);
    else {
      expect(count).toBeGreaterThan(1);
      expect(count).toBeLessThan(10);
      expect(intake.snapshotPlaybackHistory().length).toBe(2);
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(readGap).toHaveBeenCalledTimes(count);
  } finally {
    vi.useRealTimers();
  }
});

it("recovers a new gap after overflow retires a publication retry", async () => {
  vi.useFakeTimers();
  try {
    const { intake, push, readGap, gate } = fixture();
    for (let i = 0; i < 5; i++) readGap.mockResolvedValueOnce({ through: 1, rows: [] });
    push(1);
    push(3);
    await vi.advanceTimersByTimeAsync(120);
    expect(readGap).toHaveBeenCalledTimes(5);
    for (let n = 4; n <= 15; n++) push(n);
    push(17);
    expect(readGap).toHaveBeenLastCalledWith({ generation: 7, after: 15, before: 17, keys: [] });
    await vi.advanceTimersByTimeAsync(128);
    push(18);
    gate.resolve({
      through: 16,
      rows: [
        { frame: { timestampMs: 1640, peakDb: [-1], loudnessHistTick: { timestampMs: 1640 } } },
      ],
    });
    await gate.promise;
    const history = intake.snapshotPlaybackHistory();
    expect(history.length).toBe(17);
    expect(history.timestampAt(14)).toBe(1640);
    expect(history.timestampAt(16)).toBe(1720);
    expect(readGap).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

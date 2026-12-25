import { FrameIntake } from "./FrameIntake.js";
import { frozenPlaybackMax } from "./levelMeterPlaybackMax.js";
import { expect, it, vi } from "vitest";
import { createSnapshotController } from "./snapshotController.js";
import { loadSnapshot, restoreSnapshot } from "./restoreSnapshot.js";

function state(revision, targetMs = null, token = 20) {
  return {
    stamp: { generation: 3, revision },
    position:
      targetMs == null
        ? null
        : { token, targetMs, sequence: 4, startMs: 0, endMs: 100000, sampleRate: 48000 },
  };
}
const move = (targetMs) => ({ generation: 3, targetMs });
function fixture() {
  const pending = [];
  const request = vi.fn(
    (expected, targetMs) =>
      new Promise((resolve, reject) => pending.push({ expected, targetMs, resolve, reject }))
  );
  const publish = vi.fn();
  const failed = vi.fn();
  const controller = createSnapshotController({ request, publish, failed });
  controller.observe(state(0));
  publish.mockClear();
  return { pending, request, publish, failed, controller };
}

it("coalesces reverse seeks, skips unaccepted positions and ignores reordered echoes", async () => {
  const { controller, pending, publish } = fixture();
  const done = controller.select(move(50));
  await Promise.resolve();
  controller.select(move(70));
  controller.select(move(20));
  controller.observe(state(1, 50));
  pending[0].resolve(state(1, 50));
  await Promise.resolve();
  expect(pending.map((p) => p.targetMs)).toEqual([50, 20]);
  expect(publish).not.toHaveBeenCalled();
  pending[1].resolve(state(2, 20));
  await done;
  controller.observe(state(1, 50));
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(2, 20), move(20));
});

it("orders Live before a new entry and never publishes a delayed reply from the old cut", async () => {
  const { controller, pending, publish } = fixture();
  const done = controller.select(move(20));
  await Promise.resolve();
  controller.clear();
  controller.select(move(90));
  pending[0].resolve(state(1, 20));
  await Promise.resolve();
  pending[1].resolve(state(2));
  await Promise.resolve();
  expect(pending.map((p) => p.targetMs)).toEqual([20, null, 90]);
  pending[2].resolve(state(3, 90, 21));
  await done;
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(3, 90, 21), move(90));
});

it("discards local intent if a peer has already advanced the cursor", async () => {
  const { controller, pending, publish } = fixture();
  const done = controller.select(move(10));
  await Promise.resolve();
  controller.select(move(80));
  controller.observe(state(2, 90));
  pending[0].resolve(state(1, 10));
  await done;
  expect(pending).toHaveLength(1);
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(2, 90), null);
});

it("inspects a lost reply and detaches without releasing the Workbench cut", async () => {
  const { controller, pending, request, publish } = fixture();
  const done = controller.select(move(100));
  await Promise.resolve();
  pending[0].reject(new Error("lost reply"));
  await Promise.resolve();
  expect(pending[1].expected).toBeUndefined();
  pending[1].resolve(state(1, 100));
  await done;
  controller.dispose();
  controller.observe(state(2));
  expect(request).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(1, 100), move(100));
});

it.each(["stalled", "cancelled", "trimmed", "skipped"])(
  "protects the pinned boundary when Live delivery is %s",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const live = new FrameIntake({ live: true, readGap: vi.fn() });
      const abort = new AbortController();
      const selected = state(2, 80);
      selected.position.firstSequence = mode === "trimmed" ? 2 : 1;
      const push = (n) =>
        live.pushFrame(
          {
            historyGeneration: 3,
            historySequence: n,
            historySkipped: mode === "skipped" && n === 3,
            peakDb: [-n],
            timestampMs: n * 20,
          },
          600
        );
      push(1);
      push(2);
      // Row 3 is also absent from the archive. Rebuild independently
      // instead of appending row 4 to a supposedly complete Live prefix.
      const read = vi.fn(async () => ({
        through: 4,
        rows: [{ sequence: 4, frame: { timestampMs: 80, peakDb: [-9] } }],
      }));
      const loading = loadSnapshot(live, selected, [], read, abort.signal);
      if (mode === "cancelled") abort.abort();
      if (mode !== "stalled") {
        push(3);
        push(4);
      }
      await vi.advanceTimersByTimeAsync(150);
      const view = await loading;
      if (mode === "cancelled") {
        expect(view).toBeNull();
        expect(read).not.toHaveBeenCalled();
      } else {
        expect(view.intake.snapshotPlaybackHistory().rowAt(0).peakDb).toEqual([-9]);
        expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ after: 0 }));
        if (mode === "stalled") {
          expect(read).toHaveBeenNthCalledWith(1, expect.objectContaining({ after: 2 }));
          expect(live.snapshotPlaybackHistory().length).toBe(2);
        }
        expect(read).toHaveBeenCalledWith(expect.objectContaining({ frozen: [20, 0, 100000] }));
      }
    } finally {
      vi.useRealTimers();
    }
  }
);

it.each([0, 1, 2, 3, 4])(
  "freezes a rolled window between meter ticks at phase %i without replay",
  async (phase) => {
    const read = vi.fn(async () => {
      throw Error("unexpected full read");
    });
    const live = new FrameIntake({
      live: true,
      readGap: read,
      readColumns: read,
      readMeters: read,
    });
    const head = 30 + phase;
    const end = head + 20;
    const push = (n) => {
      const timestampMs = n * 20;
      live.pushFrame(
        {
          historyGeneration: 3,
          historySequence: n,
          timestampMs,
          peakDb: [n === head ? -1 : -30],
          rmsDb: [-50],
          lufsMomentary: -15,
          loudnessHistTick:
            n % 5 === 0
              ? /** @type {import("../ipc/types.js").MeterHistoryEntry} */ ({
                  timestampMs,
                  lufsMomentary: -n,
                  correlation: 0.5,
                })
              : null,
          visualHistTick:
            n % 3 === 0
              ? {
                  timestampMs,
                  waveformMin: [],
                  waveformMax: [],
                  dominantFrequencyHz: [],
                  spectralCentroidHz: [],
                  tonality: [],
                  correlation: 0,
                  sideToMidDb: 0,
                  vectorscopeByKey: {},
                  spectrumByKey: { key: { bandCentersHz: [100], smoothDb: [-n], smoothDbB: [] } },
                  stereoMapByKey: { pair: { bandCentersHz: [100], pl: [1], pr: [1], c: [0] } },
                }
              : null,
        },
        4,
        48000,
        false,
        10
      );
    };
    for (let n = 1; n <= end; n++) {
      if (n === head) live.setPendingFrequencyMarker({ from: "L", to: "R" });
      push(n);
    }
    const selected = state(2, head * 20);
    Object.assign(selected.position, {
      firstSequence: head,
      sequence: end,
      startMs: head * 20,
      endMs: end * 20,
    });
    const { source } = await loadSnapshot(
      live,
      selected,
      ["key"],
      read,
      new AbortController().signal
    );
    expect(read).not.toHaveBeenCalled();
    for (let n = end + 1; n <= end + 25; n++) push(n);
    const seqs = Array.from({ length: 21 }, (_, i) => head + i);
    const times = (view) => Array.from({ length: view.length }, (_, i) => view.timestampAt(i));
    expect(times(source.playback)).toEqual(seqs.map((n) => n * 20));
    expect(source.playback.rowAt(0).peakDb).toEqual([-1]);
    const meters = seqs.filter((n) => n % 5 === 0);
    expect(times(source.loudness)).toEqual(meters.map((n) => n * 20));
    expect(source.loudness.rowAt(0).m).toBe(-meters[0]);
    expect(source.corr.at(0)).toBe(0.5);
    expect(source.frequencyMarkerIndex.query(0, 0)).toMatchObject([
      { logicalIndex: 0, marker: { from: "L", to: "R" } },
    ]);
    expect(source.audio.timestampAt(0)).toBe(meters[0] * 20);
    expect(source.audio.rowAt(meters.length - 1).peakDb).toEqual([-30]);
    for (const view of [
      source.visualWaveform,
      source.spectrumByKey.key,
      source.stereoMapByKey.pair,
    ])
      expect(times(view)).toEqual(seqs.filter((n) => n % 3 === 0).map((n) => n * 20));
  }
);

it.each([
  "skipped",
  "ahead",
  "clock",
  "resize",
  "visual eviction",
  "archive gap",
  "filtered reader",
])(
  "reads the pinned rows independently when the rolling boundary is uncertain (%s)",
  async (reason) => {
    const read = vi.fn(async () => ({
      through: 4,
      rows: [{ sequence: 4, frame: { timestampMs: 80, peakDb: [-7] } }],
    }));
    const live = new FrameIntake({
      live: true,
      readGap: read,
      readMeters: read,
      readColumns: read,
    });
    for (let n = 1; n <= (reason === "ahead" ? 5 : 4); n++) {
      if (n === 4 && reason === "resize") live.resizeLiveHistory(2, 3);
      live.pushFrame(
        {
          historyGeneration: 3,
          historySequence: n,
          historySkipped: n === 3 && reason === "skipped",
          historyProjected: n === 3 && reason === "filtered reader",
          timestampMs: n * 20,
          peakDb: [-n],
          visualHistTick: /** @type {import("../ipc/types.js").VisualHistEntry} */ ({
            timestampMs: n * 20 + (n === 3 && reason === "clock" ? 1 : 0),
          }),
        },
        reason === "resize" && n === 4 ? 2 : 1,
        48000,
        false,
        reason === "visual eviction" ? 2 : 3
      );
    }
    const selected = state(2, 80);
    Object.assign(selected.position, {
      firstSequence: 2,
      startMs: 40,
      endMs: 80,
      hasGaps: reason === "archive gap",
    });
    const result = await loadSnapshot(live, selected, [], read, new AbortController().signal);
    expect(result.intake.snapshotPlaybackHistory().rowAt(0).peakDb).toEqual([-7]);
    expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ after: 0, before: 5 }));
  }
);

it("rejects a rebuilt Snapshot if the archive skipped its final observation", async () => {
  const read = async () => ({
    through: 4,
    rows: [{ sequence: 3, frame: { timestampMs: 60, peakDb: [-1] } }],
  });
  await expect(
    restoreSnapshot(state(2, 80), [], read, new AbortController().signal)
  ).rejects.toThrow("Missing final Snapshot observation");
});

it("rebuilds the retained prefix in bounded pages and drops a released read", async () => {
  const selected = state(2, 80000);
  const abort = new AbortController();
  const read = vi.fn(async ({ after }) => ({
    through: after + 2,
    rows: [
      {
        sequence: after + 2,
        frame: { timestampMs: after ? 80000 : 50, peakDb: [after ? -22 : -1] },
      },
    ],
  }));
  const restored = await restoreSnapshot(selected, ["key"], read, abort.signal);
  expect(read.mock.calls[1][0]).toEqual({
    generation: 3,
    after: 2,
    before: 5,
    keys: ["key"],
    frozen: [20, 0, 100000],
  });
  expect(restored.intake.snapshotPlaybackHistory().length).toBe(2);
  expect(restored.intake.snapshotPlaybackHistory().rowAt(0).peakDb).toEqual([-1]);
  expect(restored.intake.livePeakFrames.length).toBe(0);
  const delayed = restoreSnapshot(selected, [], read, abort.signal);
  abort.abort();
  expect(await delayed).toBeNull();
});

it("does not release another reader's selection when cancelling during inspection", async () => {
  const { controller, pending, request, publish } = fixture();
  const done = controller.select({ ...move(10), generation: 4 });
  await Promise.resolve();
  controller.clear();
  const peer = { ...state(1, 30), stamp: { generation: 4, revision: 1 } };
  pending[0].resolve(peer);
  await done;
  expect(request).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledExactlyOnceWith(peer, null);
});

it("carries an early peak through compacted pages when a reader joins near the end", async () => {
  const source = new FrameIntake({ live: true, readMeters: vi.fn() });
  const sequence = 36000;
  const selected = state(3, 599950);
  Object.assign(selected.position, { endMs: 600000, sequence });
  const read = async ({ after }) => {
    const through = Math.min(sequence, after + 256);
    const rows = Array.from({ length: through - after }, (_, i) => {
      const n = after + i;
      return {
        sequence: n + 1,
        frame: {
          timestampMs: Math.floor((n * 1000) / 60),
          peakDb: [n === 12 ? -1 : -32, -48],
          rmsDb: [-42, -58],
        },
      };
    });
    return { through, rows };
  };
  const view = await restoreSnapshot(
    selected,
    [],
    read,
    new AbortController().signal,
    source.createReviewIndex()
  );
  const playback = view.intake.snapshotPlaybackHistory();
  expect(playback.length).toBe(sequence);
  expect(frozenPlaybackMax(playback, playback)("peak", sequence - 1)).toEqual([-1, -48]);
  expect(source.snapshotPlaybackHistory()).toBeNull();
});

it("keeps a local channel change on its exact tick when a filtered reader rebuilds Snapshot", async () => {
  const frame = (timestampMs) => ({
    timestampMs,
    peakDb: [-10],
    loudnessHistTick: { timestampMs, lufsMomentary: -20 },
  });
  const rows = [2, 3, 4].map((sequence) => ({
    sequence,
    frame: frame(sequence === 4 ? 300 : 200),
  }));
  const read = vi.fn(async () => ({ through: 4, rows }));
  const live = new FrameIntake({ live: true, readGap: read, readMeters: read, readColumns: read });
  for (const row of [{ sequence: 1, frame: frame(100) }, ...rows]) {
    if (row.sequence === 3) {
      live.setPendingFrequencyMarker({ from: "L", to: "R" });
      live.setCurrentChannelMetadata({ frequencyLabel: "R" });
    }
    live.pushFrame(
      /** @type {any} */ ({
        ...row.frame,
        historyGeneration: 3,
        historySequence: row.sequence,
        historyProjected: row.sequence === 2,
      }),
      4
    );
  }
  const selected = state(2, 200);
  Object.assign(selected.position, { firstSequence: 2, startMs: 200, endMs: 300 });
  const { intake } = await loadSnapshot(live, selected, [], read, new AbortController().signal);
  expect(intake.getSparseFrequencyChannelMarkers().query(0, 2)).toMatchObject([
    { logicalIndex: 1, marker: { from: "L", to: "R" } },
  ]);
  expect(intake.getChannelMetadataSnap().rowAt(1).frequencyLabel).toBe("R");
});

it("rebuilds archived channel labels and preserves exact matching local labels", async () => {
  const { FrameIntake } = await import("./FrameIntake.js");
  const live = new FrameIntake({ live: true });
  const row = (timestampMs) => ({
    timestampMs,
    peakDb: [-10, -11, -12],
    autoChannelRoles: ["L", "R", "C"],
    loudnessHistTick: { timestampMs, vectorscopePairX: 2, vectorscopePairY: 1 },
  });
  live.setCurrentChannelMetadata({ frequencyLabel: "C", vectorscopePairLabel: "Center/Right" });
  live.pushFrame(/** @type {any} */ (row(100)), 600, 48000, false, 1500);
  const review = live.createReviewIndex();
  review.appendFrozenRow(row(100), 600, 1500, 48000);
  review.appendFrozenRow(row(200), 600, 1500, 48000);
  expect(review.getChannelMetadataSnap().rowAt(0)).toEqual({
    frequencyLabel: "C",
    vectorscopePairLabel: "Center/Right",
  });
  expect(review.getChannelMetadataSnap().rowAt(1).vectorscopePairLabel).toBe("C/R");
});

it("does not release a peer's cut on read failure or retire a later peer seek", async () => {
  const { controller, request, pending } = fixture();
  const original = state(1, 10);
  controller.observe(original);
  await controller.restoreFailed(original);
  expect(request).not.toHaveBeenCalled();
  const newer = state(2, 50);
  controller.observe(newer);
  await controller.restoreFailed(original);
  expect(request).not.toHaveBeenCalled();
  const done = controller.select(move(60));
  await Promise.resolve();
  expect(pending[0].targetMs).toBe(60);
  pending[0].resolve(state(3, 60));
  await done;
});

it("does not release a seek that commits while the previous read fails", async () => {
  const { controller, request, pending } = fixture();
  const original = state(1, 10);
  controller.observe(original);
  const done = controller.select(move(60));
  await Promise.resolve();
  const rejected = controller.restoreFailed(original);
  pending[0].resolve(state(2, 60));
  await done;
  await rejected;
  expect(request).toHaveBeenCalledOnce();
});

it("releases an unreadable peer cut only on the next explicit local selection", async () => {
  const { controller, request, pending } = fixture();
  const original = state(1, 10);
  controller.observe(original);
  await controller.restoreFailed(original);
  expect(request).not.toHaveBeenCalled();
  const done = controller.select(move(60));
  await Promise.resolve();
  expect(pending[0].targetMs).toBeNull();
  pending[0].resolve(state(2));
  await Promise.resolve();
  expect(pending[1].targetMs).toBe(60);
  pending[1].resolve(state(3, 60, 21));
  await done;
});

it.each(["event", "reconcile"])(
  "keeps a peer selection at identical coordinates after %s",
  async (path) => {
    const { controller, request, pending, publish } = fixture();
    const done = controller.select(move(10));
    await Promise.resolve();
    const peer = state(2, 10);
    if (path === "event") {
      controller.observe(peer);
      pending[0].resolve(state(1, 10));
    } else {
      pending[0].reject(new Error("Snapshot changed"));
      await Promise.resolve();
      pending[1].resolve(peer);
    }
    await done;
    expect(publish.mock.lastCall[0]).toBe(peer);
    await controller.restoreFailed(peer);
    expect(request).toHaveBeenCalledTimes(path === "event" ? 1 : 2);
  }
);

it("keeps the original cut after redisplay successfully retries a failed follower read", async () => {
  const { controller, pending, publish } = fixture();
  const original = state(1, 10);
  controller.observe(original);
  await controller.restoreFailed(original);
  controller.redisplay();
  controller.restored(publish.mock.lastCall[0]);
  const done = controller.select(move(60));
  await Promise.resolve();
  expect(pending[0].targetMs).toBe(60);
  pending[0].resolve(state(2, 60));
  await done;
});

it.each([false, true])(
  "checks the failed stamp after both release and inspection fail (peer advanced: %s)",
  async (advanced) => {
    const { controller, pending, publish } = fixture();
    const selection = controller.select(move(10));
    await Promise.resolve();
    pending[0].resolve(state(1, 10));
    await selection;
    const cleanup = controller.restoreFailed(publish.mock.lastCall[0]);
    await Promise.resolve();
    pending[1].reject(new Error("release failed"));
    await Promise.resolve();
    pending[2].reject(new Error("inspection failed"));
    await cleanup;
    const done = controller.select(move(90));
    await Promise.resolve();
    expect(pending[3].expected).toBeUndefined();
    pending[3].resolve(advanced ? state(2, 50) : state(1, 10));
    await Promise.resolve();
    if (!advanced) {
      expect(pending[4].targetMs).toBeNull();
      pending[4].resolve(state(2));
      await Promise.resolve();
    }
    expect(pending.at(-1).targetMs).toBe(90);
    pending.at(-1).resolve(state(3, 90, advanced ? 20 : 21));
    await done;
  }
);

it.each(["live", "peer", "reset"])(
  "reconciles a lost cleanup reply before a queued seek (%s)",
  async (outcome) => {
    const { controller, pending, publish } = fixture();
    const first = controller.select(move(10));
    await Promise.resolve();
    pending[0].resolve(state(1, 10));
    await first;
    const cleanup = controller.restoreFailed(publish.mock.lastCall[0]);
    await Promise.resolve();
    const next = controller.select(move(90));
    pending[1].reject(new Error("lost reply"));
    await Promise.resolve();
    const inspected =
      outcome === "reset"
        ? { stamp: { generation: 4, revision: 0 }, position: null }
        : state(2, outcome === "peer" ? 50 : null);
    pending[2].resolve(inspected);
    await Promise.resolve();
    if (outcome === "live") {
      expect(pending[3].targetMs).toBe(90);
      pending[3].resolve(state(3, 90, 21));
    } else expect(pending).toHaveLength(3);
    await Promise.all([cleanup, next]);
    expect(publish.mock.lastCall[0]?.position?.targetMs).toBe(
      outcome === "live" ? 90 : outcome === "peer" ? 50 : undefined
    );
  }
);

it.each(["unchanged", "peer", "reset"])(
  "honors Return to Live after a rejected seek only for the original selection (%s)",
  async (outcome) => {
    const { controller, pending, publish } = fixture();
    controller.observe(state(1, 10));
    const done = controller.select(move(60));
    await Promise.resolve();
    controller.clear();
    pending[0].reject(new Error("seek failed"));
    await Promise.resolve();
    const inspected =
      outcome === "reset"
        ? { stamp: { generation: 4, revision: 1 }, position: null }
        : outcome === "peer"
          ? state(2, 10)
          : state(1, 10);
    pending[1].resolve(inspected);
    await Promise.resolve();
    if (outcome === "unchanged") {
      expect(pending[2]?.expected).toEqual(inspected.stamp);
      expect(pending[2].targetMs).toBeNull();
      pending[2].resolve(state(2));
    } else expect(pending).toHaveLength(2);
    await done;
    expect(publish.mock.lastCall[0]).toEqual(outcome === "peer" ? inspected : null);
  }
);

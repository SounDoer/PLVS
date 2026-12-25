import * as stereoMath from "../math/stereoMapMath.js";
import { createDisplayHoldMemory } from "./displayHoldMemory.js";
import { expect, it, vi } from "vitest";
import { readerSession, observation, selection } from "../testing/readerSession.js";
import { liveDisplayView } from "./liveDisplayView.js";
import { getHistoryViewport } from "../math/historyMath.js";
import { displayStats } from "../lib/loudnessProfileEvaluate.js";
import { openLiveReader } from "./liveReader.js";

function statuses(view) {
  return displayStats(view.display.profileDocument, view.displayAudio, true).statuses;
}
function settings(x = 0, threshold = -15) {
  const tabs = ["spec", "pair", "level"];
  return {
    workspace: {
      tree: { type: "leaf", tabs, activeTab: "spec" },
      panelOrder: tabs,
      panelsById: {
        spec: { moduleId: "spectrum" },
        pair: { moduleId: "vectorscope" },
        level: { moduleId: "levelMeter" },
      },
      panelControlsById: {
        spec: { spectrumMaxHold: "hold" },
        pair: { vectorscopePair: { x, y: x + 1 } },
        level: { levelMeterMode: "peak", levelMeterMaxHold: "hold" },
      },
    },
    historyRetentionSec: 60,
    profileDocument: {
      rules: [{ metricId: "integrated", op: ">", value: threshold, severity: "fail" }],
    },
  };
}

function session() {
  const native = readerSession();
  const { attach, clients } = native;
  return {
    ...native,
    async open(
      options = settings(),
      readStopped = undefined,
      desktopInstruments = null,
      holdMemory = null
    ) {
      const paints = [];
      let now = 0;
      const publish = vi.fn();
      const failed = vi.fn();
      const reader = await openLiveReader({
        attach,
        settings: options,
        desktopInstruments,
        holdMemory,
        readStopped,
        publish,
        failed,
        clock: () => now,
        schedule: (callback) => paints.push(callback),
      });
      function paint(time) {
        now = time;
        for (const run of paints.splice(0)) run();
        return publish.mock.lastCall?.[0];
      }
      return { ...reader, paint, publish, failed, channel: clients.at(-1) };
    },
  };
}

it("paces identical panel IDs independently, sharing keys and measuring once per observation", async () => {
  const s = session();
  const a = await s.open();
  const b = await s.open(settings(2, -18));
  const key = a.channel.requests.spectrum[0].key;
  expect(b.channel.requests.spectrum[0].key).toBe(key);
  expect(a.channel.requests.vectorscope[0].key).not.toBe(b.channel.requests.vectorscope[0].key);
  const row = { smoothDb: [-4] };
  const frame = { bandGridId: 1, spectrumResultsByKey: { [key]: row } };
  s.record(observation(1), observation(2));
  a.channel.send(1, 1, frame);
  b.channel.send(1, 1, frame);
  expect(row).not.toHaveProperty("bandCentersHz");
  expect(statuses(a.paint(50)).integrated).toBe("ok");
  expect(b.publish).not.toHaveBeenCalled();
  expect(b.channel.ack).toHaveBeenCalledWith(1, 1, undefined);
  const hold = (r) => r.read().intake.liveSpectrumHolds.read("spec", key);
  expect(hold(a)).not.toBe(hold(b));
  a.clearHold("spec", key, "hold");
  expect(hold(a).primary).toBeNull();
  expect(hold(b).primary[0]).toBe(-4);
  a.channel.send(2);
  b.channel.send(2);
  expect(statuses(b.paint(500)).integrated).toBe("fail");
  expect(b.publish).toHaveBeenCalledTimes(1);
  expect(b.read().displayAudio).toEqual(a.paint(100).displayAudio);
  expect(b.read().displayAudio.frameElapsedMs).toBe(200);
  expect(b.read().intake.peakRuntime.checkpoint("level")[1]).toBe(-2);
  await b.configure({ ...settings(2), profileDocument: null });
  expect(b.channel.configure).not.toHaveBeenCalled();
  expect(statuses(b.read())).toEqual({});
  await b.configure(settings());
  expect(b.channel.configure).toHaveBeenCalledWith(a.channel.requests, 1, 1);
  b.channel.send(3, 3, { readerVersion: 1, integrated: 0 });
  expect(b.read().displayAudio.integrated).toBe(-16);
  expect(b.read().version).toBe(2);
});

it("derives matching Live Stereo Map rows once while each reader keeps its own Hold and history", async () => {
  const s = session();
  const desktop = await s.open();
  const host = desktop.read().intake;
  const follower = await s.open({ ...settings(), followDesktop: true }, undefined, host);
  const local = follower.read().intake;
  const derive = vi.spyOn(stereoMath, "visitSelectedStereoMapDerivedPoints");
  const send = (reader, i, last = 0.5) =>
    reader.channel.send(i, i, {
      bandGridId: 3,
      bandGridCentersHz: [100, 200, 400],
      visualHistTick: {
        timestampMs: i * 100,
        stereoMapByKey: {
          map: {
            pl: Float32Array.of(1, 0, 1),
            pr: Float32Array.of(0.25, 0, 1),
            c: Float32Array.of(0.25, 0, last),
          },
        },
      },
    });
  try {
    send(desktop, 1);
    send(follower, 1);
    send(follower, 2);
    send(desktop, 2);
    const a = host.getVisualStereoMapHistByKey("map");
    const b = local.getVisualStereoMapHistByKey("map");
    expect(a).not.toBe(b);
    expect(a.length).toBe(2);
    expect(b.holdAt(1)).toEqual(a.holdAt(1));
    expect(derive).toHaveBeenCalledTimes(2);
    const correlation = (slab, i) =>
      slab.rowAt(i).derivedForMode("correlation", { lowerBound: -1, upperBound: 1 }).values[2];
    send(desktop, 3);
    send(follower, 3, -0.5);
    expect(derive).toHaveBeenCalledTimes(4);
    expect(correlation(a, 2)).toBeCloseTo(0.5, 3);
    expect(correlation(b, 2)).toBeCloseTo(-0.5, 3);
    const frozen = b.freeze();
    await follower.detach();
    expect(a.length).toBe(3);
    expect(correlation(frozen, 1)).toBeCloseTo(0.5, 3);
    frozen.release();
  } finally {
    derive.mockRestore();
    await follower.detach();
    await desktop.detach();
  }
});

it("shares only the host instruments while following, even for identical panel IDs and keys", async () => {
  const s = session();
  const desktop = await s.open();
  const host = desktop.read().intake;
  const key = desktop.channel.requests.spectrum[0].key;
  const row = (db) => ({ spectrumResultsByKey: { [key]: { smoothDb: [db] } } });
  desktop.channel.send(1, 1, row(-5));
  const follow = { ...settings(), followDesktop: true };
  const follower = await s.open(follow, undefined, host);
  const local = follower.read().intake;
  const held = () => follower.read().instruments.liveSpectrumHolds.read("spec", key)?.primary;
  expect(local).not.toBe(host);
  expect(local.liveSpectrumHolds.read("spec", key)).toBeNull();
  follower.channel.send(1, 2, row(-30));
  follower.clearHold("spec", key, "hold");
  expect(held()[0]).toBe(-5);
  expect(follower.read().displayAudio.spectrumResultsByKey[key].smoothDb).toEqual([-30]);

  await follower.configure(settings());
  expect(follower.read().instruments).toBe(local);
  expect(held()).toBeNull();
  follower.channel.send(2, 3, row(-20));
  expect(held()[0]).toBe(-20);
  follower.clearHold("spec", key, "hold");
  expect(held()).toBeNull();
  await follower.configure(follow);
  expect(held()[0]).toBe(-5);
  expect(local.liveSpectrumHolds.read("spec", key)).toBeNull();
  await follower.detach();
  expect(host.liveSpectrumHolds.read("spec", key).primary[0]).toBe(-5);
  await desktop.detach();
});

it.each([3, 4])(
  "freezes delivery at row four with %i rows already local and a later tied row",
  async (count) => {
    const s = session();
    const r = await s.open();
    s.record(observation(1, 100, -2), observation(2), observation(3), observation(4, 800));
    for (let i = 1; i <= count; i++) r.channel.send(i);
    s.select(selection(1, 800));
    if (count === 3) r.channel.send(4);
    r.channel.send(5, 5, { timestampMs: 800, peakDb: [-1, -1] });
    await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.peakDb).toEqual([-24, -24]));
    expect(r.read().snapshot.snapshotPlaybackMax("peak")).toEqual([-2, -2]);
    expect(r.channel.readGap).not.toHaveBeenCalled();
    s.select(selection(2));
    expect(r.read().displayAudio.peakDb).toEqual([-1, -1]);
    await r.detach();
  }
);

it.each([1, 3])(
  "reads only the missing Snapshot tail when Live stops delivering after row %i",
  async (count) => {
    const s = session();
    const r = await s.open();
    s.record(observation(1, 100, -2), observation(2), observation(3), observation(4, 800, -3));
    for (let i = 1; i <= count; i++) r.channel.send(i);
    r.read().intake.setPendingFrequencyMarker({ from: "L/R", to: "C" });
    s.select(selection(1, 800));
    await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.peakDb).toEqual([-3, -3]));
    expect(r.read().snapshot.snapshotPlaybackMax("peak")).toEqual([-2, -2]);
    expect(r.channel.readGap.mock.calls.map(([request]) => request.after)).toEqual(
      count === 1 ? [1, 3] : [3]
    );
    expect(r.channel.readGap).toHaveBeenLastCalledWith({
      after: 3,
      before: 5,
      generation: 10,
      frozen: [22, 100, 800],
      keys: [r.channel.requests.spectrum[0].key],
    });
    expect(
      r
        .read()
        .intake.getSparseFrequencyChannelMarkers()
        .query(0, 4)
        .map((m) => m.logicalIndex)
    ).toEqual([count]);
    expect(r.read().intake.livePeakFrames.length).toBe(count);
    s.select(selection(2));
    expect(r.read().measurementTimeMs).toBe(count * 100);
    r.channel.send(count + 1, 4);
    r.channel.send(count + 2, 5, { timestampMs: 800, peakDb: [-1, -1] });
    expect(r.read().intake.snapshotPlaybackHistory().length).toBe(5);
    await r.detach();
  }
);

it.each([
  [true, false],
  [true, true],
  [false, false],
  [false, true],
])(
  "keeps the display pair when Snapshot beats Live (follow %s, stop %s)",
  async (followDesktop, stop) => {
    const s = session();
    const r = await s.open({ ...settings(2), followDesktop });
    const last = observation(4, 800);
    Object.assign(last.frame.loudnessHistTick, { vectorscopePairX: 1, vectorscopePairY: 0 });
    s.record(observation(1), observation(2), observation(3), last);
    for (const n of [1, 2, 3]) r.channel.send(n);
    let release;
    if (stop)
      r.channel.readGap.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          })
      );
    s.select(selection(1, 800));
    if (stop) {
      await vi.waitFor(() =>
        expect(r.channel.readGap).toHaveBeenCalledWith(
          expect.objectContaining({ frozen: [22, 100, 800] })
        )
      );
      s.control({ streamId: null });
    }
    await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.peakDb).toEqual([-24, -24]));
    const expected = followDesktop ? "R/L" : "Ls/Rs";
    expect(r.read().snapshot.channelMetadata.vectorscopePairLabel).toBe(expected);
    if (stop) release({ through: 4, rows: [last] });
    else r.channel.send(4);
    expect(r.read().intake.getChannelMetadataSnap().rowAt(3).vectorscopePairLabel).toBe(expected);
    await r.detach();
  }
);

it.each([
  [300, "hold"],
  [200, "decay"],
])("updates Live Polar Level only on delayed delivery at %i ms (%s)", async (time, choice) => {
  const s = session();
  const r = await s.open();
  const key = r.channel.requests.vectorscope[0].key;
  const intake = r.read().intake;
  const peaks = intake.livePanelPeaks;
  peaks.reconcile([{ kind: "polar", panelId: "pair", key, choice }]);
  const row = (n, time, value) => {
    const item = observation(n, time);
    Object.assign(item.frame.visualHistTick, {
      vectorscopeByKey: { [key]: { pairs: [value, value], correlation: 1 } },
    });
    return item;
  };
  s.record(row(1, 100, 0), row(2, 200, 0), row(3, time, 0.75), row(4, 800, 0));
  r.channel.send(1);
  s.select(selection(1, 800));
  await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.peakDb).toEqual([-24, -24]));
  const polar = () => peaks.read("pair", key);
  expect(polar().time).toBe(100);
  r.channel.send(2);
  expect(polar().time).toBe(200);
  expect(Math.max(...polar().held)).toBe(0);
  r.channel.send(3);
  expect(Math.max(...polar().held)).toBeGreaterThan(0);
  r.channel.send(4);
  expect(polar().time).toBe(800);
  expect(intake.getVisualVectorscopeHistByKey(key).length).toBe(4);
  await r.detach();
});

it("freezes a repaired observation before the next Live frame in the same batch", async () => {
  const s = session();
  const r = await s.open();
  s.record(observation(1), observation(2), observation(3), observation(4, 800, -3));
  for (let i = 1; i <= 3; i++) r.channel.send(i);
  s.select(selection(1, 800));
  r.channel.send(4, 5, { timestampMs: 800, peakDb: [-1, -1] });
  await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.peakDb).toEqual([-3, -3]));
  expect(r.channel.readGap.mock.calls.map(([request]) => request.after)).toEqual([3]);
  expect(r.read().intake.snapshotPlaybackHistory().length).toBe(5);
  await r.detach();
});

it("keeps a stalled reader current, restores a peak at tied times and leaves a real gap", async () => {
  const s = session();
  const a = await s.open();
  const b = await s.open();
  s.record(observation(1, 100), observation(2, 100, -2), observation(4, 800));
  for (const c of [a.channel, b.channel]) c.send(1);
  a.channel.send(2);
  a.channel.send(3, 4);
  b.channel.send(2, 4);
  expect(b.paint(1000).displayAudio.peakDb).toEqual([-24, -24]);
  expect(b.read().displayAudio.samplePeakMaxL).toBe(-2);
  await vi.waitFor(() => expect(b.read().intake.getLoudnessHistory().length).toBe(3));
  expect(b.read().intake.livePeakFrames.length).toBe(2);
  expect(a.read().intake.livePeakFrames.length).toBe(3);
  const short = selection(1, 100);
  short.position.historyWindowSec = 600;
  s.select(short);
  const late = await s.open();
  await vi.waitFor(() => expect(late.read().snapshot?.displayAudio?.peakDb).toEqual([-2, -2]));
  const { histSourceList, frozenHistorySec } = liveDisplayView(late.read());
  expect(frozenHistorySec).toBe(600);
  expect(
    getHistoryViewport(histSourceList.length, 30, 0, 0.1, frozenHistorySec).visibleSamples
  ).toBe(300);
  s.select(selection(2, 400));
  await vi.waitFor(() => expect(b.read().snapshot?.displayAudio?.peakDb).toEqual([]));
  s.select(selection(3, 100));
  await vi.waitFor(() => expect(a.read().snapshot?.displayAudio?.peakDb).toEqual([-2, -2]));
  expect(b.read().snapshot.snapshotPlaybackMax("peak")).toEqual([-2, -2]);
  expect(b.channel.readGap.mock.calls.filter(([request]) => request.frozen)).toHaveLength(2);
  await vi.waitFor(() => expect(late.read().snapshot?.displayAudio?.peakDb).toEqual([-2, -2]));
  late.channel.send(1, 5, { integrated: -11 });
  b.channel.send(3, 5, { integrated: -11 });
  await a.detach();
  expect(b.read().snapshot.displayAudio.integrated).toBe(-16);
  expect(late.read().snapshot.displayAudio.integrated).toBe(-16);
  s.select(selection(4));
  expect(b.read().displayAudio.integrated).toBe(-11);
  expect(late.read().displayAudio.integrated).toBe(-11);
  await late.detach();
  a.channel.send(4, 5);
  expect(a.channel.ack).toHaveBeenCalledTimes(3);
  expect(a.channel.detach).toHaveBeenCalledOnce();
});

it("rejects pre-Clear frames and a late archive page, including silent peak-only resets", async () => {
  const s = session();
  const r = await s.open();
  const c = r.channel;
  let resolve;
  const gate = new Promise((done) => {
    resolve = done;
  });
  c.readGap.mockImplementationOnce(() => gate);
  c.send(1);
  c.send(2, 3);
  const old = r.read().boundary;
  s.control({ resetVersion: 2, afterMessages: 2, truePeakReset: 2 });
  await vi.waitFor(() => expect(r.read().displayAudio.tpMax).toBe(-Infinity));
  expect(r.read().displayAudio.samplePeakMaxL).toBe(-2);
  s.control({ resetVersion: 3, afterMessages: 2, samplePeakReset: 3 });
  await vi.waitFor(() => expect(r.read().intake.peakRuntime.checkpoint("level")[1]).toBeNull());
  expect(r.read().displayAudio.samplePeakMaxL).toBe(-Infinity);
  s.select(selection(0, null, 11));
  s.control({ measurementId: 2, resetVersion: 4, afterMessages: 3 });
  c.send(3, 4, { liveBoundary: old });
  await vi.waitFor(() => expect(r.read().displayAudio.peakDb).toEqual([]));
  resolve({ through: 2, rows: [observation(2, 200, -2)] });
  await gate;
  expect(r.read().intake.getLoudnessHistory().length).toBe(0);
  c.send(4, 1, { samplePeakMaxByChannel: [-20, -20] });
  expect(r.paint(5000).displayAudio.samplePeakMaxL).toBe(-20);
  expect(r.read().intake.getLoudnessHistory().length).toBe(1);
  expect(r.failed).not.toHaveBeenCalled();
});

it("joins a rolling archive without PCM, deduplicates overlap and preserves sequence holes", async () => {
  const s = session();
  s.record(observation(5), observation(6), observation(8));
  const r = await s.open();
  r.channel.send(1, 8);
  r.channel.send(2, 9);
  await vi.waitFor(() => expect(r.read().intake.getLoudnessHistory().length).toBe(4));
  const list = r.read().intake.getLoudnessHistory();
  expect(Array.from({ length: list.length }, (_, i) => list.timestampAt(i))).toEqual([
    500, 600, 800, 900,
  ]);
  expect(r.channel.readGap).toHaveBeenCalledWith(expect.objectContaining({ before: 9, after: 0 }));
});

it("keeps History Off live across Stop, compatible restart and an independent loss acknowledgement", async () => {
  const s = session();
  const r = await s.open({ ...settings(), historyRetentionSec: 0 });
  const c = r.channel;
  c.send(1);
  c.receive({
    liveBoundary: { ...r.read().boundary, droppedChunks: 3 },
    lossSeq: 1,
    droppedChunks: 3,
  });
  expect(c.ack).toHaveBeenLastCalledWith(1, 0, 1);
  expect(r.read().boundary.droppedChunks).toBe(3);
  s.control({ streamId: null });
  await vi.waitFor(() => expect(r.read().boundary.streamId).toBeNull());
  s.control({ streamId: 2 });
  c.send(1, 1, { historyOffsetMs: 1000, integrated: -11 });
  await vi.waitFor(() => expect(r.read().displayAudio.integrated).toBe(-11));
  expect(r.read().intake.getLoudnessHistory().length).toBe(0);
  expect(c.readGap).not.toHaveBeenCalled();
  await r.detach();
  r.paint(900);
  expect(r.publish).not.toHaveBeenCalled();
});

it("keeps the latest Live frame during a long prefix read and stops at the retained edge", async () => {
  const s = session();
  s.record(observation(1), observation(2));
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const r = await openLiveReader({
    attach: async (...args) => {
      const client = await s.attach(args[0], args[1], args[2]);
      client.readGap.mockImplementationOnce(() => gate);
      return client;
    },
    settings: settings(),
    publish: vi.fn(),
  });
  const c = s.clients[0];
  for (let n = 3; n <= 30; n++) {
    s.record(observation(n));
    c.send(n - 2, n);
  }
  expect(r.read().measurementTimeMs).toBe(3000);
  expect(c.ack).toHaveBeenCalledTimes(28);
  const intake = r.read().intake;
  const edge = intake.displayHistory.getLoudnessHistory();
  expect(edge.timestampAt(0)).toBe(300);
  expect(edge.timestampAt(edge.length - 1)).toBe(3000);
  expect(intake.getLoudnessHistory().length).toBe(0);
  release({ through: 2, rows: [observation(2)] });
  const history = r.read().intake.getLoudnessHistory();
  await vi.waitFor(() => expect(history.length).toBe(29));
  expect(history.timestampAt(0)).toBe(200);
  expect(history.timestampAt(28)).toBe(3000);
  expect(intake.displayHistory).toBe(intake);
  await r.detach();
});

it.each([1, null])(
  "keeps recorded pairs when Snapshot interrupts attachment to stream %s",
  async (streamId) => {
    const s = session();
    s.control({ streamId });
    const rows = [1, 2, 3, 4].map((n) => {
      const item = observation(n, n === 4 ? 800 : n * 100);
      Object.assign(item.frame.loudnessHistTick, { vectorscopePairX: 1, vectorscopePairY: 0 });
      return item;
    });
    s.record(...rows);
    let release;
    const r = await openLiveReader({
      attach: async (...args) => {
        const client = await s.attach(args[0], args[1], args[2]);
        client.readGap
          .mockResolvedValueOnce({ through: 2, rows: rows.slice(0, 2) })
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                release = resolve;
              })
          );
        return client;
      },
      settings: settings(2),
      publish: vi.fn(),
    });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    s.select(selection(1, 800));
    release({ through: 4, rows: rows.slice(2) });
    await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.integrated).toBe(-16));
    expect(r.read().snapshot.channelMetadata.vectorscopePairLabel).toBe("R/L");
    expect(
      Array.from(r.read().intake.getChannelMetadataSnap(), (row) => row.vectorscopePairLabel)
    ).toEqual(["R/L", "R/L", "R/L", "R/L"]);
    await r.detach();
  }
);

it("restores a stopped reader, keeps the shared selection through rollover and ignores an expired seek", async () => {
  const s = session();
  const first = observation(1);
  Object.assign(first.frame.loudnessHistTick, { vectorscopePairX: 1, vectorscopePairY: 0 });
  s.record(first, observation(2), observation(3), observation(4, 800));
  s.control({ streamId: null });
  s.select(selection(1, 100));
  const r = await s.open();
  await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.integrated).toBe(-16));
  expect(r.read().snapshot.channelMetadata.vectorscopePairLabel).toBe("R/L");
  s.record(observation(5, 900));
  s.select(selection(2, 800));
  await vi.waitFor(() => expect(r.read().snapshot?.targetTimestampMs).toBe(800));
  s.select(selection(1, 100));
  expect(r.read().snapshot.targetTimestampMs).toBe(800);
  s.select(selection(3));
  expect(r.read().snapshot).toBeNull();
  expect(r.read().measurementTimeMs).toBe(800);
  expect(r.failed).not.toHaveBeenCalled();
});

it("drops a retired frozen page after Return to Live and preserves settings after a rejected edit", async () => {
  const s = session();
  const r = await s.open();
  r.channel.send(1);
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  r.channel.readGap.mockImplementationOnce(() => gate);
  s.select(selection(1, 100));
  expect(r.read().snapshot.readState).toBe("pending");
  await vi.waitFor(() => expect(r.channel.readGap).toHaveBeenCalledOnce());
  s.select(selection(2));
  r.channel.send(2, 2, { integrated: -11 });
  release({ through: 4, rows: [observation(1)] });
  await gate;
  const previous = r.read().display;
  r.channel.configure.mockRejectedValueOnce(new Error("Stale version"));
  await expect(r.configure(settings(2))).rejects.toThrow("Stale version");
  expect(r.read().display).toBe(previous);
  expect(r.read().snapshot).toBeNull();
  expect(r.read().displayAudio.integrated).toBe(-11);
  expect(r.failed).not.toHaveBeenCalled();
});

it("retires an attachment that completes after cancellation without publishing it", async () => {
  const s = session();
  const control = new AbortController();
  const publish = vi.fn();
  const pending = openLiveReader({
    attach: s.attach,
    settings: settings(),
    publish,
    signal: control.signal,
  });
  control.abort();
  await expect(pending).rejects.toThrow();
  expect(s.clients[0].detach).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
});

it.each([true, false])(
  "withholds the old archive until App publication (restart %s)",
  async (restart) => {
    const s = session();
    s.record(observation(1, 800));
    s.select(selection(1, 800));
    s.state({ historyPending: true });
    const r = await s.open();
    expect(r.channel.readGap).not.toHaveBeenCalled();
    expect(r.read().snapshot).toBeNull();
    if (restart) {
      s.control({ streamId: null });
      await vi.waitFor(() => expect(r.read().boundary.streamId).toBeNull());
      expect(r.channel.readGap).not.toHaveBeenCalled();
    }
    s.replaceArchive();
    s.state({ historyPending: false });
    s.record(observation(1, 100));
    s.control(restart ? { streamId: 2, measurementId: 2, resetVersion: 2 } : {});
    await vi.waitFor(() => expect(r.read().intake.getLoudnessHistory().length).toBe(1));
    expect(r.read().intake.getLoudnessHistory().timestampAt(0)).toBe(100);
    expect(r.read().snapshot).toBeNull();
  }
);

it("returns the final partial batch and acknowledges retired stream messages without painting", async () => {
  const s = session();
  const r = await s.open();
  r.channel.send(1, 1, { ackRequested: false });
  expect(r.channel.ack).not.toHaveBeenCalled();
  const first = r.read().boundary;
  s.control({ streamId: 2 });
  r.channel.send(2, 2, { liveBoundary: first, ackRequested: false });
  await vi.waitFor(() => expect(r.channel.ack).toHaveBeenCalledWith(1, 2, undefined));
  expect(r.channel.ack).toHaveBeenCalledWith(1, 1, undefined);
  expect(r.read().measurementTimeMs).toBe(100);
  r.channel.send(1, 3);
  expect(r.read().measurementTimeMs).toBe(300);
});

it.each([false, true])(
  "uses the recovered Stop edge without reviving cleared peaks (reset %s)",
  async (reset) => {
    const s = session();
    const r = await s.open();
    r.channel.send(1);
    const last = observation(2, 300);
    Object.assign(last.frame.loudnessHistTick, {
      integrated: -12,
      truePeakMaxDbtp: 1,
      samplePeakMaxL: -0.5,
      samplePeakMaxR: -1,
      samplePeakMaxByChannel: [-0.5, -1],
      truePeakMaxByChannel: [1, 0],
    });
    s.record(observation(1), last);
    s.state({ truePeakAfter: reset ? 2 : 1, samplePeakAfter: reset ? 2 : 1 });
    s.control({ streamId: null, resetVersion: 3, truePeakReset: 2, samplePeakReset: 3 });
    await vi.waitFor(() => expect(r.read().measurementTimeMs).toBe(300));
    expect(r.read().displayAudio.integrated).toBe(-12);
    expect(r.read().displayAudio.tpMax).toBe(reset ? -Infinity : 1);
    expect(r.read().displayAudio.samplePeakMaxL).toBe(reset ? -Infinity : -0.5);
  }
);

it("records local and followed pairs separately when rebuilding a Snapshot", async () => {
  const s = session();
  const r = await s.open(settings(2));
  r.channel.send(1);
  await r.configure({ ...settings(2), followDesktop: true });
  expect(r.channel.requests).toBeNull();
  for (const [seq, x, y] of [
    [2, 0, 1],
    [3, 1, 2],
  ]) {
    r.channel.send(seq, seq, {
      loudnessHistTick: {
        ...observation(seq).frame.loudnessHistTick,
        vectorscopePairX: x,
        vectorscopePairY: y,
      },
    });
  }
  const intake = r.read().intake;
  const review = intake.createReviewIndex();
  for (const seq of [1, 2, 3]) review.appendFrozenRow(observation(seq).frame, 100, 100, 48000);
  expect(Array.from(review.getChannelMetadataSnap(), (row) => row.vectorscopePairLabel)).toEqual([
    "Ls/Rs",
    "L/R",
    "R/Ls",
  ]);
});

it("seeds a stopped reader once and retains it through a silent resume only for that measurement", async () => {
  const s = session();
  s.control({ streamId: null });
  const stopped = vi.fn(() => ({
    displayAudio: { peakDb: [-12, -13], tpMax: -4 },
    getElapsedMs: () => 3456,
  }));
  const options = { ...settings(), followDesktop: true, historyRetentionSec: 0 };
  const r = await s.open(options, stopped);
  expect(r.read().measurementTimeMs).toBe(3456);
  s.control({ streamId: 2 });
  await vi.waitFor(() => expect(r.read().boundary.streamId).toBe(2));
  expect(r.read().measurementTimeMs).toBe(3456);
  expect(r.read().displayAudio.peakDb).toEqual([-12, -13]);
  s.control({ resetVersion: 2, truePeakReset: 2 });
  await vi.waitFor(() => expect(r.read().displayAudio.tpMax).toBe(-Infinity));
  expect(r.read().measurementTimeMs).toBe(3456);
  s.control({ streamId: null, measurementId: 2, resetVersion: 3 });
  await vi.waitFor(() => expect(r.read().measurementTimeMs).toBeNull());
  expect(r.read().displayAudio.peakDb).toEqual([]);
  expect(stopped).toHaveBeenCalledOnce();
  await r.detach();
});

it.each([false, true])(
  "freezes Workbench readings across Stop and reattachment (follow %s)",
  async (followDesktop) => {
    const s = session();
    const desktop = await s.open();
    const instruments = desktop.read().intake;
    const options = { ...settings(), followDesktop };
    const stopped = () => ({
      displayAudio: {
        ...desktop.read().displayAudio,
        momentary: -16.3,
        correlation: 0.95,
        sideToMidDb: -15.2,
      },
      getElapsedMs: () => 200,
    });
    const memory = createDisplayHoldMemory();
    const r = await s.open(options, stopped, instruments, memory);
    desktop.channel.send(1);
    const key = desktop.channel.requests.spectrum[0].key;
    r.channel.send(1, 1, {
      peakDb: [-5, -6],
      lufsMomentary: -16.6,
      correlation: 0.88,
      sideToMidDb: -11.9,
      spectrumResultsByKey: { [key]: { smoothDb: [-4] } },
    });
    expect(r.read().displayAudio.momentary).toBe(-16.6);
    s.record(observation(1), observation(2, 300));
    s.control({ streamId: null });
    const check = async (reader) => {
      await vi.waitFor(() => expect(reader.read().measurementTimeMs).toBe(300));
      expect(reader.read().displayAudio).toMatchObject({
        momentary: -16.3,
        correlation: 0.95,
        sideToMidDb: -15.2,
      });
    };
    await check(r);
    for (const ms of [2000, 3000]) {
      const view = r.paint(ms);
      const checkpoint = view.instruments.peakRuntime.checkpoint("level");
      expect(checkpoint[0]).toBe(view.displayAudio.peakDb[0]);
      expect(checkpoint[1]).toBe(-2);
    }
    expect(r.read().displayAudio.spectrumResultsByKey[key].smoothDb).toEqual([-4]);
    const late = await s.open(options, stopped, instruments, memory);
    await check(late);
    if (!followDesktop) {
      const view = late.paint(3000);
      expect(view.instruments.peakRuntime.checkpoint("level").slice(0, 2)).toEqual([
        view.displayAudio.peakDb[0],
        -2,
      ]);
    }
    await Promise.all([desktop.detach(), r.detach(), late.detach()]);
  }
);

it.each(["timeout", "clear", "ready"])("retires a resumed Spectrum drawing on %s", async (end) => {
  const s = session();
  const r = await s.open();
  const key = r.channel.requests.spectrum[0].key;
  const row = (timestampMs, smoothDb) => ({
    timestampMs,
    bandGridId: 1,
    spectrumResultsByKey: { [key]: { smoothDb } },
  });
  r.channel.send(1, 1, row(100, [-6]));
  s.control({ streamId: null });
  await vi.waitFor(() => expect(r.read().boundary.streamId).toBeNull());
  s.state({ resumed: true, bandGridCentersHz: [1000] });
  s.control({ streamId: 2 });
  await vi.waitFor(() => expect(r.read().boundary.streamId).toBe(2));
  const curve = () => r.read().displayAudio.spectrumResultsByKey[key]?.smoothDb;
  r.channel.send(1, 2, row(20, []));
  expect(curve()).toEqual([-6]);
  if (end === "clear") {
    s.control({ measurementId: 2, resetVersion: 2 });
    await vi.waitFor(() => expect(r.read().boundary.measurementId).toBe(2));
    expect(curve()).toBeUndefined();
  } else if (end === "ready") {
    r.channel.send(2, 3, row(100, [-Infinity]));
    expect(curve()).toEqual([-Infinity]);
  }
  r.channel.send(3, 4, row(end === "timeout" ? 1000 : 200, []));
  expect(curve()).toEqual([]);
  await r.detach();
});

it("never seeds stopped levels or Loudness from a different archive generation", async () => {
  const s = session();
  const desktop = await session().open();
  desktop.channel.send(1);
  const instruments = desktop.read().intake;
  expect(instruments.historyGeneration).toBe(10);
  expect(instruments.getLoudnessHistory().length).toBe(1);
  s.replaceArchive();
  s.control({ streamId: null, measurementId: 2 });
  const r = await s.open(
    settings(),
    () => ({
      displayAudio: { peakDb: [-12, -13] },
      getElapsedMs: () => 3456,
    }),
    instruments
  );
  expect(r.read().displayAudio.peakDb).toEqual([]);
  expect(r.read().measurementTimeMs).toBeNull();
  expect(r.read().stoppedLoudness).toBeNull();
  await desktop.detach();
  await r.detach();
});

it("shows Desktop's stopped curves after switching to Follow Desktop, and its own on return", async () => {
  const s = session();
  const desktop = { displayAudio: { spectrumResultsByKey: { desktop: { smoothDb: [-9] } } } };
  const r = await s.open(settings(), () => ({ ...desktop, getElapsedMs: () => 100 }));
  const key = r.channel.requests.spectrum[0].key;
  r.channel.send(1, 1, { bandGridId: 1, spectrumResultsByKey: { [key]: { smoothDb: [-4] } } });
  s.control({ streamId: null });
  await vi.waitFor(() => expect(r.read().boundary.streamId).toBeNull());
  await r.configure({ ...settings(), followDesktop: true });
  expect(r.read().displayAudio.spectrumResultsByKey.desktop.smoothDb).toEqual([-9]);
  await r.configure(settings());
  expect(r.read().displayAudio.spectrumResultsByKey).toEqual({
    [key]: expect.objectContaining({ smoothDb: [-4] }),
  });
  await r.detach();
});

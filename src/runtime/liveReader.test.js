import { expect, it, vi } from "vitest";
import { openLiveReader } from "./liveReader.js";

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

function selection(revision, targetMs = null, generation = 10) {
  return {
    stamp: { generation, revision },
    position:
      targetMs == null
        ? null
        : {
            token: 22,
            firstSequence: 1,
            sequence: 4,
            startMs: 100,
            endMs: 800,
            sampleRate: 48000,
            targetMs,
          },
  };
}
function observation(sequence, timestampMs = sequence * 100, peak = -24) {
  return {
    sequence,
    frame: {
      timestampMs,
      peakDb: [peak, peak],
      rmsDb: [peak, peak],
      integrated: -16,
      lufsMomentary: -20,
      truePeakMaxDbtp: -1,
      samplePeakMaxByChannel: [-2, -2],
      truePeakMaxByChannel: [-1, -1],
      loudnessHistTick: { timestampMs, integrated: -16, lufsMomentary: -20 },
      visualHistTick: { timestampMs },
    },
  };
}

function session() {
  const frames = new Map();
  const clients = [];
  let boundary = {
    streamId: 1,
    measurementId: 1,
    resetVersion: 1,
    afterMessages: 0,
    droppedChunks: 0,
  };
  let snapshot = selection(0);
  let processedSequence = 0;
  let state = {};
  const attach = vi.fn(async (requests, receive, observe) => {
    const readerId = clients.length + 1;
    let version = 1;
    const inspect = () => ({
      ...state,
      readerId,
      version,
      boundary,
      history: { snapshot, processedSequence },
      format: { channels: 4, sampleRate: 48000 },
      bandGridCentersHz: [1000],
    });
    const client = {
      state: inspect(),
      receive,
      observe,
      requests,
      inspect: vi.fn(async () => inspect()),
      configure: vi.fn(async (replacement, expected, stream) => {
        if (expected !== version || stream !== boundary.streamId) throw new Error("Stale version");
        client.requests = replacement;
        return ++version;
      }),
      ack: vi.fn(async () => {}),
      detach: vi.fn(async () => {}),
      readGap: vi.fn(async ({ after, before }) => {
        const through = Math.min(processedSequence, before - 1, after + 2);
        return {
          through,
          rows: [...frames.values()].filter(
            (row) => row.sequence > after && row.sequence <= through
          ),
        };
      }),
      send(seq, index = seq, extra = {}) {
        const { frame } = frames.get(index) ?? observation(index);
        receive({
          ...frame,
          seq,
          historyGeneration: snapshot.stamp.generation,
          historySequence: index,
          liveBoundary: boundary,
          readerVersion: version,
          ackRequested: true,
          ...extra,
        });
      },
    };
    clients.push(client);
    return client;
  });
  return {
    clients,
    attach,
    state(update) {
      state = update;
    },
    replaceArchive() {
      frames.clear();
      processedSequence = 0;
      snapshot = selection(0, null, snapshot.stamp.generation + 1);
    },
    record(...rows) {
      for (const row of rows) {
        processedSequence = Math.max(processedSequence, row.sequence);
        frames.set(row.sequence, row);
      }
    },
    select(next) {
      snapshot = next;
      for (const c of clients) c.observe(snapshot);
    },
    control(changes) {
      boundary = { ...boundary, ...changes };
      for (const c of clients) c.receive({ readerStateChanged: true });
    },
    async open(options = settings()) {
      const paints = [];
      let now = 0;
      const publish = vi.fn();
      const failed = vi.fn();
      const reader = await openLiveReader({
        attach,
        settings: options,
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
  expect(a.paint(50).statuses.integrated).toBe("ok");
  expect(b.publish).not.toHaveBeenCalled();
  expect(b.channel.ack).toHaveBeenCalledWith(1, 1, undefined);
  const hold = (r) => r.read().intake.liveSpectrumHolds.read("spec", key);
  expect(hold(a)).not.toBe(hold(b));
  a.clearHold("spec", key, "hold");
  expect(hold(a).primary).toBeNull();
  expect(hold(b).primary[0]).toBe(-4);
  a.channel.send(2);
  b.channel.send(2);
  expect(b.paint(500).statuses.integrated).toBe("fail");
  expect(b.publish).toHaveBeenCalledTimes(1);
  expect(b.read().displayAudio).toEqual(a.paint(100).displayAudio);
  expect(b.read().displayAudio.frameElapsedMs).toBe(200);
  expect(b.read().intake.peakRuntime.checkpoint("level")[1]).toBe(-2);
  await b.configure({ ...settings(2), profileDocument: null });
  expect(b.channel.configure).not.toHaveBeenCalled();
  expect(b.read().statuses).toEqual({});
  await b.configure(settings());
  expect(b.channel.configure).toHaveBeenCalledWith(a.channel.requests, 1, 1);
  b.channel.send(3, 3, { readerVersion: 1, integrated: 0 });
  expect(b.read().displayAudio.integrated).toBe(-16);
  expect(b.read().version).toBe(2);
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
  s.select(selection(1, 100));
  const late = await s.open();
  await vi.waitFor(() => expect(late.read().snapshot?.displayAudio?.peakDb).toEqual([-2, -2]));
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
  release({ through: 2, rows: [observation(2)] });
  const history = r.read().intake.getLoudnessHistory();
  await vi.waitFor(() => expect(history.length).toBe(29));
  expect(history.timestampAt(0)).toBe(200);
  expect(history.timestampAt(28)).toBe(3000);
  await r.detach();
});

it("restores a stopped reader, keeps the shared selection through rollover and ignores an expired seek", async () => {
  const s = session();
  s.record(observation(1), observation(2), observation(3), observation(4, 800));
  s.control({ streamId: null });
  s.select(selection(1, 100));
  const r = await s.open();
  await vi.waitFor(() => expect(r.read().snapshot?.displayAudio?.integrated).toBe(-16));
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

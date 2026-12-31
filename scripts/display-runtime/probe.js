// Test only. The native host supplies monotonic time and a serial wakeup queue.
import { openLiveReader } from "../../src/runtime/liveReader.js";
import { displayReaderInputs } from "../../src/runtime/displayReaderInputs.js";
import { DEFAULT_WORKSPACE_STATE as workspace } from "../../src/workspace/constants.js";
import { displayLayout } from "../../src/workspace/displayLayout.js";
import { createPublisher } from "../../src/webDisplay/publisher.js";
import { projectConfig } from "../../src/webDisplay/projectView.js";
import { createViewReceiver } from "../../src/webDisplay/receiveView.js";
import { decodePacket } from "../../src/webDisplay/wire.js";

const host = globalThis;
const timers = new Map();
let token = 0;
if (typeof document === "undefined") {
  host.performance = { now: host.monotonic };
  host.queueMicrotask = (fn) => Promise.resolve().then(fn).catch(fail);
  host.setTimeout = (fn, ms = 0) => {
    timers.set(++token, fn);
    host.wake(token, ms);
    return token;
  };
  host.clearTimeout = (id) => timers.delete(id);
  host.fire = (id) => {
    const fn = timers.get(id);
    timers.delete(id);
    fn?.();
  };
  host.atob = (s) => String.fromCharCode(...Uint8Array.fromBase64(s));
}

let failure;
function fail(error) {
  failure ??= String(error) + "\n" + error.stack;
}

const peers = [];
const grid = Array.from({ length: 128 }, (_, i) => 40 * (i + 1));
const boundary = { streamId: 1, measurementId: 1, resetVersion: 1, afterMessages: 0 };
function observation(seq, key) {
  const timestampMs = seq * 20;
  const levels = Float32Array.from(grid, (_, i) => -20 - ((i + seq) % 50));
  return {
    seq,
    timestampMs,
    liveBoundary: boundary,
    historyGeneration: 1,
    historySequence: seq,
    readerVersion: 1,
    ackRequested: true,
    peakDb: [-4, -6],
    rmsDb: [-14, -18],
    integrated: -19,
    bandGridId: 1,
    spectrumResultsByKey: { [key]: { smoothDb: levels } },
    loudnessHistTick: seq % 5 ? null : { timestampMs, integrated: -19, lufsMomentary: -20 },
    visualHistTick: seq % 2 ? null : { timestampMs, spectrumByKey: { [key]: { dbList: levels } } },
    deviceId: "private-fixture",
  };
}

// Only the Live fields this fixture exercises. No React, actions or File adapter.
export function liveData(view, settings) {
  const x = displayReaderInputs(view, settings);
  const { snapshot, instruments } = x;
  return {
    frameData: {
      ...snapshot,
      peakRuntime: x.peakRuntime,
      livePanelPeaks: instruments.livePanelPeaks,
      liveSpectrumHolds: instruments.liveSpectrumHolds,
      peakFrozen: false,
    },
    historyData: {
      ...snapshot,
      sourceMode: x.sourceMode,
      running: true,
      historyMaxWindowSec: x.historyRetentionSec,
      totalSamples: snapshot.histSourceList.length,
      getSpectrogramSnapsForKey: x.getSpectrogramSnapsForKey,
      getVectorscopeHistoryForKey: x.getVectorscopeHistoryForKey,
    },
    panelChromeData: x.panelPresentation.workspace,
    metricsData: {},
  };
}

function samples() {
  let last,
    max = 0,
    long = 0,
    n = 0;
  return {
    add() {
      const now = performance.now();
      const gap = now - (last ?? now);
      if (gap >= 100) long++;
      max = Math.max(gap, max);
      last = now;
      n++;
    },
    stats: () => ({ n, max: +max.toFixed(2), long }),
  };
}

function verifyHistory(view) {
  const rows = view.historyData.histSourceList;
  for (let i = 0; i < rows.length; i++) {
    if (rows.rowAt(i)?.timestampMs !== (i + 1) * 100) throw Error("Missing or shifted history");
  }
  return rows.length;
}

async function open(index, mode) {
  const settings = {
    workspace,
    running: true,
    historyRetentionSec: 600,
    followDesktop: mode !== "desktop" && index === 1,
  };
  const receiveView = createViewReceiver();
  const receiveSlow = createViewReceiver();
  const input = samples(),
    output = samples();
  let baseline,
    receive,
    ack = 0,
    last = 0,
    maxLag = 0,
    rows = 0,
    duplicates = 0;
  let deferred = 0,
    slowLast = 0,
    slowRows = 0,
    retired = false,
    detached = false;
  let stalled = false;
  const publisher = createPublisher(
    async (ids, text) => {
      if (retired) throw Error("Retired publisher sent a packet");
      const clients = index === 0 ? [1, 2] : [1];
      if (!text) return clients;
      // Measure the sender without charging it for simulated browser decoding.
      if (mode === "encode") {
        const match = /"frameSequence":(\d+)/.exec(text);
        if (!match || !ids.includes(1)) throw Error("Missing encoded reading");
        const seq = Number(match[1]);
        host.record?.(index, text);
        host.observeSend?.(index, seq);
        if (seq < last) throw Error("Sequence reversed");
        if (seq > last) output.add();
        last = seq;
        host.firstPublished ??= performance.now();
        return clients;
      }
      const packet = decodePacket(text);
      const seq = packet.frame.audio.frameSequence;
      if (text.includes("private-fixture") || packet.dashboard)
        throw Error("Unexpected disclosure");
      // Simulate one full viewer queue and one independent, slow IPC reply.
      const blocked = mode !== "steady" && ids.includes(2) && seq >= 100 && seq < 125 ? [2] : [];
      deferred += blocked.length;
      if (ids.includes(2) && !blocked.length) {
        const slow = receiveSlow(decodePacket(text));
        slowLast = slow.frameData.displayAudio.frameSequence;
        if (seq === 250) slowRows = verifyHistory(slow);
      }
      if (ids.includes(1)) {
        const view = receiveView(packet);
        if (view.frameData.displayAudio.frameSequence !== seq) throw Error("Wrong view");
        const bins = view.frameData.displayAudio.spectrumResultsByKey[key]?.smoothDb;
        if (bins?.length !== grid.length || bins[0] !== -20 - (seq % 50))
          throw Error("Stale spectrum");
        if (seq < last) throw Error("Sequence reversed");
        if (seq === last) duplicates++;
        else {
          output.add();
          last = seq;
          if (seq === 250) rows = verifyHistory(view);
        }
        host.firstPublished ??= performance.now();
        if (mode === "churn" && index === 2) {
          await new Promise((resolve) => {
            host.complete = resolve;
            host.replyLater();
          });
        } else if (index === 2 && mode !== "steady" && seq >= 100 && !stalled) {
          stalled = true;
          if (mode === "blocking") host.blockPresentation();
          else await new Promise((resolve) => setTimeout(resolve, 220));
        }
      }
      return { clients, deferred: blocked };
    },
    ({ data }) =>
      (baseline ??= projectConfig(displayLayout(workspace, null), data, { id: "plvs-dark" })),
    fail
  );
  const reader = await openLiveReader({
    settings,
    failed: fail,
    desktopInstruments: settings.followDesktop ? peers[0].reader.read().intake : null,
    attach: async (_, deliver) => {
      receive = deliver;
      return {
        state: {
          readerId: index + 1,
          version: 1,
          boundary,
          bandGridCentersHz: grid,
          format: { channels: 2, sampleRate: 48000 },
          history: {
            processedSequence: 0,
            snapshot: { stamp: { generation: 1, revision: 0 }, position: null },
          },
        },
        async ack(stream, seq) {
          if (stream !== 1 || seq !== ack + 1) throw Error("Invalid credit");
          ack = seq;
        },
        async detach() {
          detached = true;
        },
        async readGap() {
          throw Error("Unexpected archive gap");
        },
      };
    },
    publish(view) {
      if (!view.displayAudio?.frameSequence) return;
      const data = liveData(view, settings);
      if (mode === "desktop") {
        output.add();
        last = view.displayAudio.frameSequence;
      } else if (index === 1 && host.renderReading) {
        host.renderReading(data, publisher);
      } else publisher.update({ data });
    },
  });
  return {
    reader,
    caughtUp: (seq) => last === seq || (mode === "churn" && index === 2 && last > 0),
    push(frame, sent) {
      input.add();
      maxLag = Math.max(maxLag, performance.now() - sent);
      receive(frame);
    },
    retire() {
      retired = true;
      publisher.close();
      void reader.detach().catch(fail);
    },
    finish() {
      if (!detached) throw Error("Leaked registration");
      return {
        input: input.stats(),
        maxLag: +maxLag.toFixed(2),
        output: output.stats(),
        ack,
        last,
        rows,
        duplicates,
        deferred,
        slowLast,
        slowRows,
      };
    },
  };
}

let key, local;
host.start = async (readers, mode) => {
  try {
    const matched = ["reuse", "colocated", "split"].includes(mode);
    for (let i = 0; i < readers; i++) peers.push(await open(i, matched ? "encode" : mode));
    if (mode === "colocated") {
      local = await open(readers, "desktop");
      const view = local.reader.read();
      if (view.instruments !== view.intake) throw Error("Shared local instruments");
      peers.push(local);
    }
    key = peers[0]?.reader.read().display.derived.spectrumRequests[0].key;
    host.ready = true;
  } catch (e) {
    fail(e);
    host.error = failure;
  }
};
host.input = (seq, sent) => {
  const frame = observation(seq, key);
  // Dedicated Desktop intake gets its own copy in both placements.
  for (const peer of peers) peer.push(peer === local ? observation(seq, key) : frame, sent);
};
host.caughtUp = (seq) => peers.every((peer) => peer.caughtUp(seq));
host.retire = () => {
  for (const peer of peers.toReversed()) peer.retire();
};
host.finish = () => {
  const result = peers.map((p) => p.finish());
  if (failure) throw Error(failure);
  if (timers.size) throw Error("Leaked timer");
  return JSON.stringify(result);
};

// One synthetic Spectrum panel with History Off. Model Desktop on the main
// thread and start a second copy of the same reader in a separate heap.
import assert from "node:assert/strict";
import { once } from "node:events";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { openLiveReader } from "../../src/runtime/liveReader.js";
import { captureDisplayHolds, restoreDisplayHolds } from "../../src/runtime/displayHoldMemory.js";

const format = { channels: 2, sampleRate: 48000, centers: [1000] };
const boundary = { streamId: 1, measurementId: 1, resetVersion: 1, afterMessages: 0 };
const workspace = {
  tree: { type: "leaf", tabs: ["spec"], activeTab: "spec" },
  panelOrder: ["spec"],
  panelsById: { spec: { moduleId: "spectrum" } },
  panelControlsById: { spec: { spectrumMaxHold: "hold" } },
};

async function open(id) {
  let receive,
    seq = 0,
    acknowledged = 0,
    clearRevision = 0,
    through = 0;
  const reader = await openLiveReader({
    settings: { workspace, historyRetentionSec: 0, followDesktop: id !== 1 },
    publish() {},
    attach: async (requests, deliver) => {
      if (id !== 1) assert.equal(requests, null);
      receive = deliver;
      return {
        state: {
          readerId: id,
          version: 1,
          format,
          boundary,
          bandGridCentersHz: format.centers,
          history: {
            snapshot: { stamp: { generation: 1, revision: 0 }, position: null },
            processedSequence: 0,
          },
        },
        async ack(stream, n) {
          assert.equal(stream, boundary.streamId);
          acknowledged = n;
        },
        async detach() {},
      };
    },
  });
  const { intake, display } = reader.read();
  const key = display.derived.spectrumRequests[0].key;
  return {
    checkpoint() {
      return { clearRevision, through, saved: captureDisplayHolds(intake, boundary, format) };
    },
    apply({ frame, clear, seed }) {
      // The fixture supplies ordered control events and a common observation
      // number. Reader-local delivery counters cannot identify the same tick.
      if (clear > clearRevision) {
        reader.clearHold("spec", key, "hold");
        clearRevision = clear;
      }
      if (seed && seed.clearRevision === clearRevision && seed.through >= through) {
        restoreDisplayHolds(seed.saved, intake, boundary, format);
        through = seed.through;
      }
      if (frame) {
        const { tick, level } = frame;
        assert.ok(tick > through);
        through = tick;
        receive({
          seq: ++seq,
          ackRequested: true,
          liveBoundary: boundary,
          readerVersion: 1,
          timestampMs: tick * 20,
          bandGridId: 1,
          spectrumResultsByKey: { [key]: { smoothDb: Float32Array.of(level) } },
        });
        assert.equal(acknowledged, seq);
      }
      return intake.liveSpectrumHolds.read("spec", key).primary?.[0] ?? null;
    },
    detach: reader.detach,
  };
}

if (!isMainThread) {
  const peer = await open(workerData);
  parentPort.on("message", async (event) => {
    if (event === "close") {
      await peer.detach();
      parentPort.close();
    } else parentPort.postMessage(peer.apply(event));
  });
} else {
  const desktop = await open(1);
  let worker;
  function start(id) {
    worker = new Worker(new URL(import.meta.url), { workerData: id });
  }
  async function send(event) {
    const reply = once(worker, "message", { signal: AbortSignal.timeout(5000) });
    worker.postMessage(event);
    return (await reply)[0];
  }
  async function stop() {
    const exit = once(worker, "exit", { signal: AbortSignal.timeout(5000) });
    worker.postMessage("close");
    assert.deepEqual(await exit, [0]);
    worker = null;
  }
  async function check(name, event, expected, skip) {
    const values = [
      desktop.apply(skip === "desktop" ? {} : event),
      await send(skip === "peer" ? {} : event),
    ];
    assert.deepEqual(values, expected, name);
    console.log(JSON.stringify({ name, desktop: values[0], external: values[1] }));
  }
  const frame = (tick, level) => ({ frame: { tick, level } });
  try {
    desktop.apply(frame(1, -4));
    start(2);
    await check("cold join", frame(2, -30), [-4, -30]);
    await stop();
    start(3);
    await check(
      "seed before first input",
      { seed: desktop.checkpoint(), ...frame(3, -30) },
      [-4, -4]
    );
    await check("peer misses peak", frame(4, -2), [-2, -4], "peer");
    await check("same next input", frame(5, -30), [-2, -4]);
    await check("repair from current Desktop", { seed: desktop.checkpoint() }, [-2, -2], "desktop");
    const beforeClear = desktop.checkpoint();
    await check("ordered local clear", { clear: 1 }, [null, null]);
    await check("delayed pre-clear seed", { seed: beforeClear, ...frame(6, -28) }, [-28, -28]);
    await check("Desktop misses peak", frame(7, -1), [-28, -1], "desktop");
    await check("same input after Desktop gap", frame(8, -30), [-28, -1]);
    await stop();
    desktop.apply(frame(9, -16));
    start(4);
    await check(
      "fresh worker, Desktop seed only",
      { clear: 1, seed: desktop.checkpoint(), ...frame(10, -30) },
      [-16, -16]
    );
  } finally {
    if (worker) await worker.terminate();
    await desktop.detach();
  }
}

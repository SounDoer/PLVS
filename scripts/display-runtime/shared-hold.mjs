// Offline ordering probe. The source models one Workbench view after analysis,
// before the native ports can independently skip an observation. No audio devices or network.
import assert from "node:assert/strict";
import { on, once } from "node:events";
import { mock } from "node:test";
import { setImmediate } from "node:timers/promises";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { spectrumHoldSubscriptions } from "../../src/analysis/analysisRequests.js";
import { buildDeviceSpectrum } from "../../src/hardwareDisplay/panels/spectrum.js";
import { readSpectrumHold } from "../../src/lib/displayPeakControls.js";
import { displayRowRevision } from "../../src/lib/displayRows.js";
import { createLiveSpectrumHolds } from "../../src/lib/liveSpectrumHolds.js";
import { resolveDisplayConfig } from "../../src/runtime/displayConfig.js";
import { displayLayout } from "../../src/workspace/displayLayout.js";
import { projectConfig } from "../../src/webDisplay/projectView.js";
import { createPublisher } from "../../src/webDisplay/publisher.js";
import { createViewReceiver } from "../../src/webDisplay/receiveView.js";
import { decodePacket } from "../../src/webDisplay/wire.js";

const tabs = ["a", "b"];
const workspace = {
  tree: { type: "leaf", tabs, activeTab: "a" },
  panelOrder: tabs,
  panelsById: Object.fromEntries(tabs.map((id) => [id, { id, moduleId: "spectrum" }])),
  panelControlsById: Object.fromEntries(
    tabs.map((id) => [
      id,
      {
        spectrumMaxHold: "hold",
        spectrumView: "ms",
        spectrumTiltDbPerOctave: 0,
        spectrumYMinDb: -84,
        spectrumYMaxDb: 0,
      },
    ])
  ),
};
const display = resolveDisplayConfig({ workspace }, { channels: 2, sampleRate: 48000 });
const requests = display.derived.spectrumRequests;
assert.equal(requests.length, 1);
const { key } = requests[0];
const subscriptions = spectrumHoldSubscriptions(display.workspace, requests);
assert.deepEqual(
  subscriptions.map((s) => s.panelId),
  tabs
);
const layout = displayLayout(display.workspace, null);
const setup = projectConfig(
  layout,
  { frameData: display.topology, panelChromeData: {} },
  { id: "plvs-dark" }
);

// One owner per logical view, never per viewer or analysis key. Only Hold is
// under test. Decay and the full history stay out of this owner.
function owner() {
  const holds = createLiveSpectrumHolds();
  holds.reconcile(subscriptions.filter((s) => s.mode === "hold"));
  let measurementId = 1,
    revision = 0,
    audio,
    cached,
    versions;
  function publish() {
    // Reuse row change tracking. Never hand a mutable accumulator to a queue.
    const rows = tabs.map((id) => holds.read(id, key));
    const next = rows.flatMap(({ primary, secondary }) => [
      displayRowRevision(primary),
      displayRowRevision(secondary),
    ]);
    if (!versions || next.some((n, i) => n !== versions[i])) {
      cached = rows.map(({ primary, secondary }) => ({
        primary: primary?.slice() ?? null,
        secondary: secondary?.slice() ?? null,
      }));
      versions = next;
    }
    return { measurementId, revision: ++revision, audio, rows: cached };
  }
  return {
    frame(primary, secondary = primary, grid = [100, 1000, 10000]) {
      const row = {
        bandCentersHz: grid,
        smoothDb: new Float32Array(grid.length).fill(primary),
        smoothDbB: new Float32Array(grid.length).fill(secondary),
      };
      return this.observe({ spectrumResultsByKey: { [key]: row }, frameSequence: revision + 1 });
    },
    observe(observation) {
      audio = observation;
      holds.ingest(audio.spectrumResultsByKey);
      return publish();
    },
    clear(id) {
      holds.read(id, key).clear();
      return publish();
    },
    reset() {
      measurementId++;
      revision = 0;
      versions = null;
      holds.reset();
      audio = {};
      return publish();
    },
  };
}

// The fixture orders state changes, including a panel clear without PCM.
// No wall-clock ordering, independent reader sequence or history is required.
function consumer() {
  let current;
  return (packet) => {
    if (
      current &&
      (packet.measurementId < current.measurementId ||
        (packet.measurementId === current.measurementId && packet.revision <= current.revision))
    )
      return null;
    // An omitted section is legal only after a full accepted baseline.
    if (!packet.rows) {
      assert.equal(current?.measurementId, packet.measurementId);
      packet = { ...packet, rows: current.rows };
    }
    current = packet;
    return {
      read(id, request, mode) {
        if (request !== key || mode !== "hold") return null;
        return packet.rows[tabs.indexOf(id)];
      },
    };
  };
}

function values(holds) {
  return tabs.flatMap((id) => {
    const h = readSpectrumHold(holds, id, key, "hold");
    return [h.primary?.[0] ?? null, h.secondary?.[0] ?? null];
  });
}

async function serve() {
  mock.timers.enable({ apis: ["setTimeout"] });
  const accept = consumer(),
    receive = createViewReceiver();
  const historyData = {
    sourceMode: "live",
    running: true,
    selectedOffset: -1,
    historyOff: true,
    histSourceList: [],
  };
  let last, error;
  const publisher = createPublisher(
    async (_, text) => {
      if (text) {
        const packet = decodePacket(text);
        assert.equal(packet.dashboard, undefined);
        const view = receive(packet);
        last = {
          web: values(view.frameData.liveSpectrumHolds),
          middle: view.frameData.liveSpectrumHolds.read("a", key, "hold")?.secondary?.[1],
          changed: packet.sections.holds !== undefined,
        };
      }
      return [1];
    },
    () => setup,
    (e) => {
      error = e;
    }
  );
  try {
    for await (const [packet] of on(parentPort, "message")) {
      if (packet === "close") break;
      const liveSpectrumHolds = accept(packet);
      if (!liveSpectrumHolds) {
        parentPort.postMessage(null);
        continue;
      }
      const frameData = {
        ...display.topology,
        liveSpectrumHolds,
        displayAudio: packet.audio,
        measurementResetEpoch: packet.measurementId,
      };
      const device = buildDeviceSpectrum({
        panelId: "a",
        panel: 1,
        generation: packet.measurementId,
        effectivePanelControls: layout.panelControlsById.a,
        spectrumResultsByKey: packet.audio.spectrumResultsByKey,
        liveSpectrumHolds,
      });
      last = null;
      publisher.update({ data: { frameData, historyData, metricsData: {} } });
      // The first flush discovers the audience. The next publishes the baseline.
      for (let i = 0; i < 2 && !last; i++) {
        mock.timers.tick(0);
        await setImmediate();
        if (error) throw error;
      }
      assert.ok(last);
      parentPort.postMessage({ ...last, fill: device.curves.fill?.[0] ?? null });
    }
  } finally {
    publisher.close();
    mock.timers.reset();
    parentPort.close();
  }
}

async function replay() {
  const source = owner(),
    desktop = consumer(),
    independent = owner(),
    separate = consumer();
  let worker, accepted;
  function join() {
    accepted = null;
    worker = new Worker(new URL(import.meta.url));
  }
  async function send(packet) {
    const reply = once(worker, "message", { signal: AbortSignal.timeout(5000) });
    // Match the publisher's per-consumer accepted cursor, not the most
    // recent source change. One outstanding send in this deterministic probe.
    const omit = packet.rows === accepted;
    worker.postMessage(omit ? { ...packet, rows: undefined } : packet);
    const [result] = await reply;
    if (result) accepted = packet.rows;
    return result;
  }
  async function leave() {
    const exit = once(worker, "exit", { signal: AbortSignal.timeout(5000) });
    worker.postMessage("close");
    assert.deepEqual(await exit, [0]);
    worker = null;
  }
  async function check(name, packet, expected) {
    const local = values(desktop(packet));
    const remote = await send(packet);
    assert.deepEqual(local, expected, name);
    assert.deepEqual(remote.web, expected, name);
    // The fixture uses flat in-range curves, zero tilt and the device's 0..254 scale.
    const level = expected[0];
    assert.equal(remote.fill, level == null ? null : Math.round((254 * (level + 84)) / 84), name);
    console.log(JSON.stringify({ name, ...remote }));
    return remote;
  }
  try {
    assert.deepEqual(values(desktop(source.frame(-4, -9))), [-4, -9, -4, -9]);
    join();
    await check("late join", source.frame(-30), [-4, -9, -4, -9]);
    const missed = source.frame(-2, -10);
    desktop(missed);
    const recovered = source.frame(-30);
    assert.equal(recovered.rows, missed.rows);
    await check("external missed peak", recovered, [-2, -9, -2, -9]);
    assert.equal((await check("unchanged", source.frame(-40), [-2, -9, -2, -9])).changed, false);
    await check("panel clear without PCM", source.clear("a"), [null, null, -2, -9]);
    assert.equal(recovered.rows[0].primary[0], -2);
    assert.equal(desktop(recovered), null);
    assert.equal(await send(recovered), null);
    await check("after delayed packet", source.frame(-28, -31), [-28, -31, -2, -9]);
    const onlyExternal = source.frame(-1, -25);
    assert.deepEqual((await send(onlyExternal)).web, [-1, -25, -1, -9]);
    await leave();
    assert.deepEqual(values(desktop(source.frame(-16))), [-1, -16, -1, -9]);
    join();
    await check("Desktop missed peak and peer restarted", source.frame(-30), [-1, -16, -1, -9]);
    const neither = source.frame(-0.5, -3);
    const afterGap = source.frame(-30);
    await check("both skipped peak", afterGap, [-0.5, -3, -0.5, -3]);
    // A newly enabled independent view starts at this same observation.
    assert.deepEqual(values(separate(independent.observe(afterGap.audio))), [-30, -30, -30, -30]);
    separate(independent.clear("a"));
    const next = source.frame(-45);
    assert.deepEqual(values(separate(independent.observe(next.audio))), [-45, -45, -30, -30]);
    await check("independent panel clear", next, [-0.5, -3, -0.5, -3]);
    await check("new grid", source.frame(-32, -40, [200, 2000, 12000]), [-32, -40, -32, -40]);
    // A change in one interior bin of just the secondary plane must travel too.
    const secondaryOnly = source.observe({
      frameSequence: 99,
      spectrumResultsByKey: {
        [key]: {
          bandCentersHz: [200, 2000, 12000],
          smoothDb: Float32Array.of(-50, -50, -50),
          smoothDbB: Float32Array.of(-50, -5, -50),
        },
      },
    });
    const oneBin = await check("secondary bin changed", secondaryOnly, [-32, -40, -32, -40]);
    assert.equal(oneBin.changed, true);
    assert.equal(oneBin.middle, -5);
    await check("measurement clear", source.reset(), [null, null, null, null]);
    await check("clear again while silent", source.reset(), [null, null, null, null]);
    assert.equal(desktop(neither), null);
    assert.equal(await send(neither), null);
    await check("new measurement", source.frame(-60), [-60, -60, -60, -60]);
    // Count only extra Float32 Hold arrays copied into the worker. These
    // are synthetic extremes, not network rates or CPU measurements.
    const grid = Array.from({ length: 958 }, (_, i) => 20 * 1000 ** (i / 957));
    for (const step of [250, 25, 1]) {
      await send(source.reset());
      let bytes = 0,
        updates = 0,
        webUpdates = 0;
      for (let i = 0; i < 250; i++) {
        const value = -60 + Math.floor(i / step) / 8;
        const frame = source.frame(value, value, grid);
        if (frame.rows !== accepted) {
          updates++;
          for (const row of frame.rows) bytes += row.primary.byteLength + row.secondary.byteLength;
        }
        const result = await send(frame);
        assert.deepEqual(result.web, Array(4).fill(value));
        if (result.changed) webUpdates++;
      }
      assert.equal(updates, 250 / step);
      assert.equal(webUpdates, updates);
      console.log(JSON.stringify({ step, updates, webUpdates, bytes }));
    }
    await leave();
  } finally {
    if (worker) await worker.terminate();
  }
}

if (isMainThread) await replay();
else await serve();

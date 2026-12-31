// Offline Rust-to-JS replay. No application, device, sockets or UI.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import process from "node:process";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { startAudioCapture, stopAudioCapture } from "../../src/ipc/commands.js";
import { frameFromChannelMessage } from "../../src/ipc/frameWire.js";
import { createLiveDelivery } from "../../src/lib/liveDelivery.js";
import { createLiveSpectrumHolds } from "../../src/lib/liveSpectrumHolds.js";
import { buildDeviceSpectrum } from "../../src/hardwareDisplay/panels/spectrum.js";
import { resolveDisplayConfig } from "../../src/runtime/displayConfig.js";
import { projectConfig, projectView } from "../../src/webDisplay/projectView.js";
import { displayLayout } from "../../src/workspace/displayLayout.js";

const log = execFileSync(
  "cargo",
  [
    "test",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--locked",
    "--offline",
    "--jobs",
    "3",
    "--lib",
    "engine::live_session::readers::hold_probe::",
    "--",
    "--test-threads=1",
    "--nocapture",
  ],
  { env: { ...process.env, PLVS_HOLD_TRACE: "1" }, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" }
);
const packets = new Map();
const sizes = {};
for (const [, name, text] of log.matchAll(/HOLD (\w+) ([\w+/=]+)/g)) {
  assert.ok(!packets.has(name));
  const bytes = Buffer.from(text, "base64");
  sizes[name] = bytes.length;
  packets.set(name, frameFromChannelMessage(Uint8Array.from(bytes).buffer));
}
assert.deepEqual([...packets.keys()].sort(), [
  "clear",
  "desktopStart",
  "desktopStop",
  "fresh",
  "live",
  "old",
  "pcm",
  "recovery",
  "resume",
  "stop",
]);
const { pcm, live, stop, resume, clear, recovery, old, fresh } = Object.fromEntries(packets);
const ids = ["a", "b"];
const controls = {
  spectrumView: "lr",
  spectrumMaxHold: "hold",
  spectrumTiltDbPerOctave: 0,
  spectrumYMinDb: -84,
  spectrumYMaxDb: 0,
};
const workspace = {
  tree: { type: "leaf", tabs: ids, activeTab: "a" },
  panelOrder: ids,
  panelsById: Object.fromEntries(ids.map((id) => [id, { id, moduleId: "spectrum" }])),
  panelControlsById: Object.fromEntries(ids.map((id) => [id, controls])),
};
const display = resolveDisplayConfig({ workspace }, live.state.format);
assert.equal(display.requests.spectrum.length, 1);
const { key } = display.requests.spectrum[0];
const grid = live.state.bandGridCentersHz;
const holds = createLiveSpectrumHolds();
holds.reconcile(ids.map((panelId) => ({ panelId, key })));
function restore(packet) {
  assert.equal(packet.seq, undefined);
  assert.equal(packet.key, key);
  assert.deepEqual(packet.state.bandGridCentersHz, grid);
  const saved = new Map();
  for (const [id, [primary, secondary]] of Object.entries(packet.panels)) {
    assert.ok(ids.includes(id));
    assert.equal(primary.length, grid.length);
    assert.equal(secondary.length, grid.length);
    saved.set(id, { key, grid, primary, secondary });
  }
  holds.reset();
  holds.restoreHolds(saved, grid);
}
function read(id) {
  return holds.read(id, key);
}
const level = () => ids.map((id) => read(id).primary?.[0] ?? null);
const measured = pcm.spectrumResultsByKey[key];
assert.ok(measured.smoothDb.some(Number.isFinite));
assert.ok(measured.smoothDbB.some(Number.isFinite));
assert.notDeepEqual(measured.smoothDb, measured.smoothDbB);
assert.deepEqual(
  [live, stop, resume].map((p) => p.state.boundary.streamId),
  [1, null, 2]
);
for (const packet of [live, stop, resume]) {
  assert.equal(packet.state.boundary.measurementId, pcm.liveBoundary.measurementId);
  restore(packet);
  for (const id of ids) {
    assert.deepEqual(read(id).primary, measured.smoothDb);
    assert.deepEqual(read(id).secondary, measured.smoothDbB);
  }
}
// Simulate the joined Desktop Stop reply with the matching native checkpoint.
// Rejoin avoids starting a source. No invocation escapes the Tauri mock.
const { desktopStart, desktopStop } = Object.fromEntries(packets);
assert.equal(globalThis.window, undefined);
globalThis.window = { crypto: globalThis.crypto };
let input,
  detached = false,
  applied = 0;
mockIPC((cmd, args) => {
  switch (cmd) {
    case "attach_live_reader":
      assert.equal(args.desktopStreamId, 1);
      input = args.onFrame;
      return desktopStart.state;
    case "audio_stop":
      assert.equal(args.streamId, 1);
      return { ...desktopStop.state.boundary, continuable: true };
    case "detach_live_reader":
      assert.equal(args.readerId, desktopStart.state.readerId);
      detached = true;
      return;
    default:
      throw new Error("Unexpected mock command " + cmd);
  }
});
let meter;
try {
  restore(desktopStart);
  meter = await startAudioCapture({
    deviceId: "offline",
    rejoinId: 1,
    onFrame() {
      applied++;
    },
  });
  meter.beginStop();
  input.onmessage(pcm);
  const final = await stopAudioCapture(meter.streamId);
  assert.equal(applied, 0);
  assert.deepEqual(level(), [null, null]);
  assert.equal(final.streamId, null);
  assert.equal(final.measurementId, desktopStart.state.boundary.measurementId);
  assert.equal(desktopStart.state.readerId, desktopStop.state.readerId);
  assert.equal(detached, false);
  restore(desktopStop);
  meter.closeMeterResets(final);
  meter = null;
  assert.equal(detached, true);
  input.onmessage(pcm);
  assert.equal(applied, 0);
  assert.deepEqual(read("a").primary, measured.smoothDb);
  assert.deepEqual(read("a").secondary, measured.smoothDbB);
} finally {
  meter?.closeMeterResets();
  clearMocks();
  delete globalThis.window;
}
restore(clear);
assert.equal(clear.through, 200);
assert.deepEqual(level(), [null, -1]);
const acks = [];
let through;
const inbox = createLiveDelivery({
  stream: () => recovery.state.boundary.streamId,
  install() {
    restore(recovery);
    through = recovery.through;
  },
  deliver(frame, received) {
    assert.equal(frame.readerVersion, recovery.state.version);
    assert.equal(frame.liveBoundary.measurementId, recovery.state.boundary.measurementId);
    if (received <= through) return false;
    const row = frame.spectrumResultsByKey[key];
    holds.ingest({ [key]: { ...row, bandCentersHz: grid } });
  },
});
try {
  await inbox.start({
    state: recovery.state,
    async ack(stream, seq) {
      acks.push([stream, seq]);
    },
  });
  assert.equal(through, 120);
  assert.equal(fresh.seq, through + 1);
  assert.deepEqual(level(), [-2, -1]);
  inbox.receive(old);
  assert.deepEqual(acks, [[1, 1]]);
  assert.deepEqual(level(), [-2, -1]);
  inbox.receive(fresh);
  assert.deepEqual(level(), [-0.5, -0.5]);
} finally {
  inbox.close();
}

const mid = Math.floor(grid.length / 2);
const result = { ...fresh.spectrumResultsByKey[key], bandCentersHz: grid };
const frameData = {
  ...display.topology,
  liveSpectrumHolds: holds,
  displayAudio: { ...fresh, spectrumResultsByKey: { [key]: result } },
};
const layout = displayLayout(display.workspace, null);
const data = {
  frameData,
  panelChromeData: {},
  metricsData: {},
  historyData: {
    sourceMode: "live",
    running: true,
    historyOff: true,
    selectedOffset: -1,
    histSourceList: [],
  },
};
const { frame } = projectView(projectConfig(layout, data, { id: "plvs-dark" }), data);
for (const [i, id] of ids.entries()) {
  const expected = i === 0 ? -2 : -1;
  assert.equal(read(id).primary[1], expected);
  assert.equal(read(id).secondary[mid], -3);
  assert.deepEqual(frame.holds[id].primary, read(id).primary);
  assert.deepEqual(frame.holds[id].secondary, read(id).secondary);
  const { curves } = buildDeviceSpectrum({
    panelId: id,
    panel: i + 1,
    generation: 1,
    effectivePanelControls: layout.panelControlsById[id],
    spectrumResultsByKey: frameData.displayAudio.spectrumResultsByKey,
    liveSpectrumHolds: holds,
  });
  assert.equal(curves.fill.at(-1), Math.round((254 * (84 + expected)) / 84));
  assert.equal(Math.max(...curves.fillB), Math.round((254 * 81) / 84));
}
console.log(
  JSON.stringify({
    bins: grid.length,
    pcmSamplesChecked: 3 * 2 * 2 * grid.length,
    through,
    restored: [read("a").primary[1], read("b").primary[1]],
    sizes,
  })
);

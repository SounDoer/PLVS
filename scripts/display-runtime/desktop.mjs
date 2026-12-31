// Run the Desktop publisher and the installed Tauri Channel against a real
// test meter and invited loopback guests. Only the IPC bridge is substituted.
import { FrameIntake } from "../../src/lib/FrameIntake.js";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { startWebDisplayHost } from "../../src/ipc/webDisplayHost.js";
import { buildTauriFrameApply } from "../../src/lib/tauriFrameApply.js";
import { openWebDisplayConnection } from "../../src/ipc/webDisplayConnection.js";

function rustTestBinary() {
  const logs = execFileSync(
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
      "--no-run",
      "--message-format=json",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  const binary = logs
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row))
    .find(
      (row) => row.executable && row.target.src_path.replaceAll("\\", "/").endsWith("/src/lib.rs")
    );
  assert.ok(binary);
  return binary.executable;
}

function guest(invite, show) {
  const url = new URL(invite);
  assert.ok(url.hostname === "127.0.0.1" && url.protocol === "http:" && url.hash);
  return openWebDisplayConnection("ws://" + url.host + "/ws", {
    invitation: url.hash.slice(1),
    WebSocketImpl: class {
      constructor(address, protocols) {
        return new WebSocket(address, { protocols, headers: { Origin: url.origin } });
      }
    },
    show,
  });
}

const child = spawn(
  rustTestBinary(),
  ["web_display::desktop_probe::desktop_recovery", "--exact", "--ignored", "--nocapture"],
  { stdio: ["pipe", "pipe", "inherit"] }
);
const done = once(child, "close");
const pending = new Map(),
  callbacks = new Map(),
  viewers = [];
const started = Promise.withResolvers();
let failure,
  host,
  request = 0,
  attached = 0,
  rejected = 0,
  lostIndex = false;
function fail(error) {
  failure ??= error;
  started.reject(error);
  for (const item of pending.values()) item.reject(error);
  pending.clear();
}
const deadline = setTimeout(() => fail(Error("Desktop probe deadline")), 45000);
child.stdin.on("error", fail);
child.on("exit", (code) => {
  if (code !== 0) fail(Error("Rust exited " + code));
});
createInterface({ input: child.stdout }).on("line", (line) => {
  try {
    const i = line.indexOf("HOST ");
    if (i < 0) return;
    const { share, boundary, callback, bytes, id, reply } = JSON.parse(line.slice(i + 5));
    if (share) return started.resolve({ share, boundary });
    if (callback) {
      const current = callbacks.get(callback);
      if (!current) return;
      const index = current.index++;
      if (callback === 1 && index === 8) {
        lostIndex = true;
        return;
      }
      current.fn({ index, message: Uint8Array.from(Buffer.from(bytes, "base64")).buffer });
      return;
    }
    const item = pending.get(id);
    pending.delete(id);
    if (reply?.error) {
      assert.equal(
        reply.error,
        rejected === 0 ? "Live display changed" : "Live meter unresponsive"
      );
      rejected++;
      item.reject(reply.error);
    } else item.resolve(reply);
  } catch (error) {
    fail(error);
  }
});

function invoke(command, args) {
  if (failure) return Promise.reject(failure);
  const id = ++request;
  const item = Promise.withResolvers();
  pending.set(id, item);
  if (command === "attach_live_reader")
    args = {
      callback: args.onFrame.id,
      requests: args.requests,
      desktopStreamId: args.desktopStreamId,
    };
  child.stdin.write(JSON.stringify({ command, args, id }) + "\n");
  return item.promise;
}
globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke,
    transformCallback(fn) {
      callbacks.set(++attached, { fn, index: 0 });
      return attached;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
  },
};
async function until(test, ms, stage) {
  const end = performance.now() + ms;
  while (!test()) {
    if (failure) throw failure;
    if (performance.now() > end) throw Error("Timeout: " + stage);
    await wait(10);
  }
}
try {
  const { share, boundary } = await started.promise;
  const output = [[], []],
    expired = new Map();
  for (const rows of output)
    viewers.push(
      guest(share.url, (view, status) => {
        if (status === "lost" && !expired.has(rows)) expired.set(rows, performance.now());
        else if (view)
          rows.push({ peak: view.frameData.displayAudio.peakDb[0], time: performance.now() });
      })
    );
  const workspace = {
    tree: { type: "leaf", tabs: ["meter"], activeTab: "meter" },
    panelOrder: ["meter"],
    panelsById: { meter: { id: "meter", moduleId: "stats" } },
  };
  host = startWebDisplayHost(share.session);
  // One Workbench commit, followed only by native deliveries.
  buildTauriFrameApply({
    histMaxSamples: 0,
    visualMaxSamples: 0,
    intake: new FrameIntake({ live: true }),
    frameRef: { current: 0 },
    defaultSampleRateRef: { current: 48000 },
    latestAudioRef: { current: {} },
    setAudio(displayAudio) {
      host.update({
        workspace,
        data: {
          frameData: { displayAudio },
          panelChromeData: {},
          metricsData: {},
          historyData: {
            sourceMode: "live",
            selectedOffset: -1,
            running: true,
            histSourceList: [],
          },
        },
      });
    },
  }).applyFrame({ liveBoundary: boundary, seq: 1, peakDb: [-42, -42] });
  await until(() => output.every((rows) => rows.length), 4000, "baseline");
  assert.equal(attached, 1);
  const tick = (gain) => invoke("tick", { gain });
  for (let i = 0; i < 21; i++) {
    await tick(i < 8 ? 0.25 : 0.9);
    await wait(20);
  }
  assert.ok(lostIndex);
  await until(() => attached === 2 && callbacks.size === 1, 5500, "replace broken channel");
  assert.equal(rejected, 1);
  assert.ok(output.every((rows) => rows.some((row) => row.peak > -13 && row.peak < -11)));
  assert.ok(output.every((rows) => rows.every((row) => row.peak < -10)));
  await tick(0.5);
  await until(() => output.every((rows) => rows.at(-1).peak > -7), 1500, "reader recovery");
  const counts = output.map((rows) => rows.length);
  for (let i = 0; i < 27; i++) {
    await tick();
    await wait(200);
  }
  assert.equal(attached, 2);
  assert.ok(output.every((rows, i) => rows.length > counts[i] + 8));
  const frozen = performance.now();
  await until(() => rejected >= 2, 5200, "unresponsive meter");
  const blocked = performance.now();
  const before = output.map((rows) => rows.length);
  await until(() => expired.size === 2, 14000, "both guest timeouts");
  assert.deepEqual(
    output.map((rows) => rows.length),
    before
  );
  assert.equal(attached, 2);
  assert.equal(rejected, 2);
  const expiry = output.map((rows) => Math.round(expired.get(rows) - rows.at(-1).time));
  for (const ms of expiry) assert.ok(ms >= 11900 && ms < 13500);
  await tick();
  await until(() => callbacks.size === 1, 4500, "resume after freeze");
  for (let i = 0; i < 40 && !output.every((rows) => rows.at(-1).peak > -4); i++) {
    await tick(0.75);
    await wait(100);
  }
  assert.ok(output.every((rows) => rows.at(-1).peak > -4));
  for (const page of viewers) page.close();
  await until(() => callbacks.size === 0, 2500, "retire last reader");
  console.log(
    JSON.stringify({
      guests: output.length,
      desktopCommits: 1,
      lostIndex,
      quietMs: 5400,
      freezeBlockedMs: Math.round(blocked - frozen),
      expiry,
      attached,
      rejected,
      recovered: output.map((rows) => rows.at(-1).peak),
      remaining: callbacks.size,
    })
  );
} finally {
  clearTimeout(deadline);
  host?.close();
  for (const page of viewers) page.close();
  child.stdin.end();
  const force = setTimeout(() => {
    if (child.exitCode == null && !child.signalCode) child.kill("SIGKILL");
  }, 1500);
  const [code] = await done.finally(() => clearTimeout(force));
  assert.equal(code, 0);
  if (failure) throw failure;
}

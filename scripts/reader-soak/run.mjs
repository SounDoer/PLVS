import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { withCaptureRig } from "../capture-rig.mjs";
import {
  launchDesktopPerfRig,
  parseRigArgs,
  startLiveCapture,
  stopDesktopPerfRig,
} from "../desktop-perf-rig.mjs";
import { configureStereoSoak, stereoCaptureFailure } from "../soak-desktop.mjs";
import { readProcessTree } from "../webview-observability.mjs";
import { checkFaults, checkLive, checkHistory } from "./verify.mjs";

const root = resolve("artifacts/reader-soak");
const options = parseRigArgs(process.argv.slice(2), {
  seconds: 15300,
  every: 10,
  out: join(root, String(Date.now()), "samples.jsonl"),
});
if (options.help) {
  console.log(
    "npm run soak:readers:build && npm run soak:readers -- --wait [--seconds 15300] [--every 10] [--out new-directory/samples.jsonl]"
  );
  process.exit(0);
}
const build = JSON.parse(readFileSync(join(root, "build.json"), "utf8"));
assert.equal(
  createHash("sha256").update(readFileSync(build.exe)).digest("hex"),
  build.sha256,
  "diagnostic binary changed"
);
const directory = dirname(options.out);
mkdirSync(directory, { recursive: true });
const resultFile = join(directory, "result.json");
const controller = new AbortController();
const { signal } = controller;
const wait = (ms) => sleep(ms, undefined, { signal });
const stop = () => controller.abort();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
const record = (row) =>
  appendFileSync(options.out, JSON.stringify({ at: Date.now(), ...row }) + "\n");
writeFileSync(options.out, "", { flag: "wx" });
writeFileSync(resultFile, JSON.stringify({ status: "running", build, options }), { flag: "wx" });
console.log("Reader soak:", options.out);
async function run() {
  const rig = await launchDesktopPerfRig({
    ...options,
    exe: build.exe,
    stereoSoak: true,
    keepLease: true,
    seconds: options.seconds + 120,
  });
  const s = rig.session;
  const command = (...args) =>
    s.control([...args, "--expected-revision", String(s.inspect().revision), "--json"]);
  function read(stage, generation) {
    signal.throwIfAborted();
    assert.ok(
      [rig.app, rig.player].every(
        (p) => p.exitCode === null && p.signalCode === null && !p.launchError
      ),
      "rig process exited"
    );
    const { readers, native } = s.readPerformanceSnapshot();
    assert.ok(readers, "Build the instrumented dev app first");
    const m = s.control(["measurement", "inspect", "--json"]);
    const row = {
      stage,
      readers,
      native,
      level: m.loudness?.integratedLufs,
      desktop: m.sample?.elapsedMs,
      generation: m.source.sessionGeneration,
    };
    record(row);
    const failure = stereoCaptureFailure(m, generation);
    if (failure) throw Error(failure);
    return row;
  }
  try {
    const layout = await configureStereoSoak(s, directory);
    const device = await startLiveCapture(s, options.device);
    record({ stage: "start", build, layout, device });
    async function untilEvent(name) {
      const deadline = performance.now() + 15000;
      while (performance.now() < deadline) {
        const { readers } = s.readPerformanceSnapshot();
        assert.ok(readers, "Build the instrumented dev app first");
        assert.deepEqual(readers.errors, []);
        if (readers.events.some((e) => e.name === name)) return;
        await wait(200);
      }
      throw Error("Missing probe event " + name);
    }
    await untilEvent("blocked");
    const blocked = read("blocked");
    assert.ok(blocked.readers.holding);
    await wait(750);
    const still = read("still-blocked", blocked.generation);
    assert.ok(still.desktop > blocked.desktop);
    assert.equal(still.readers.peers[1].frames, blocked.readers.peers[1].frames);
    await untilEvent("release");
    await wait(1300);
    const recovered = read("released", blocked.generation);
    checkLive(recovered, Date.now());
    assert.ok(recovered.readers.peers[1].skipped > 0);
    await untilEvent("reattach");
    await wait(1600);
    let last = read("reattached", blocked.generation);
    checkLive(last, Date.now(), recovered);
    assert.deepEqual(
      last.readers.events.map((e) => e.name),
      ["hold", "blocked", "release", "recovered", "detach", "reattach"]
    );
    checkFaults(last.readers.events);
    for (const action of ["hide", "minimize"]) {
      command("window", action);
      await wait(12000);
      const state = s.control(["window", "inspect", "--json"]);
      const w = state.window ?? state;
      const hidden = read(action, last.generation);
      command("window", "show");
      assert.equal(action === "hide" ? w.visible : w.minimized, action !== "hide");
      checkLive(hidden, Date.now(), last);
      for (const [index, p] of hidden.readers.peers.entries()) {
        const before = last.readers.peers[index];
        assert.ok(
          p.frames > before.frames + 100 && p.last > before.last + 9000 && p.maxGap < 3000,
          "hidden delivery paused"
        );
      }
      await wait(1200);
      last = read("shown", last.generation);
      checkLive(last, Date.now(), hidden);
    }
    for (let round = 0; round < 2; round++) {
      command("transport", "live", "stop");
      await wait(1100);
      const paused = s.readPerformanceSnapshot().readers;
      record({ stage: "stop", readers: paused });
      assert.ok(paused.peers.every((p) => p.stream === null));
      command("transport", "live", "start");
      await wait(2200);
      const resumed = read("resume");
      checkLive(resumed, Date.now());
      for (const [i, p] of resumed.readers.peers.entries()) {
        assert.notEqual(p.stream, last.readers.peers[i].stream);
        assert.equal(p.measurement, last.readers.peers[i].measurement);
        assert.ok(p.time > last.readers.peers[i].time);
      }
      command("transport", "live", "clear");
      await wait(1800);
      // Agent Control advances the session generation on an explicit Clear.
      // The reader's stream stays open while its measurement changes.
      last = read("clear");
      assert.ok(last.generation > resumed.generation);
      checkLive(last, Date.now());
      for (const [i, p] of last.readers.peers.entries()) {
        assert.equal(p.stream, resumed.readers.peers[i].stream);
        assert.ok(
          p.measurement > resumed.readers.peers[i].measurement &&
            p.time < resumed.readers.peers[i].time
        );
        checkHistory(p, false);
      }
    }
    console.log("Fault, visibility and transport checks passed. Starting continuous run.");
    const start = performance.now();
    let total = 0;
    for (;;) {
      const elapsed = (performance.now() - start) / 1000;
      const row = read("live", last.generation);
      checkLive(row, Date.now(), total ? last : null);
      const processes = await readProcessTree(rig.app.pid, process.platform, {
        macRendererPid: rig.macRendererPid,
      });
      assert.ok(
        processes.some((p) => p.kind === "renderer"),
        "renderer missing"
      );
      record({
        stage: "resources",
        elapsed,
        processes: processes.map(({ pid, kind, workingSetMb, cpuMs }) => ({
          pid,
          kind,
          workingSetMb,
          cpuMs,
        })),
      });
      total++;
      last = row;
      if (
        elapsed >= options.seconds &&
        !row.readers.holding &&
        !row.readers.reconnecting &&
        row.readers.peers.every((p) => p.last && Math.abs(p.time - p.last) < 2000)
      )
        break;
      assert.ok(elapsed < options.seconds + 90, "final history repair timed out");
      await wait(1000 * Math.min(options.every, Math.max(1, options.seconds - elapsed)));
    }
    const rollover = options.seconds >= 14460;
    assert.ok(
      last.readers.repeats >= 1 + Math.floor(options.seconds / 1800),
      "missing fault cycle"
    );
    for (const p of last.readers.peers) checkHistory(p, rollover);
    return {
      status: "passed",
      build,
      options,
      total,
      rollover,
      elapsed: (performance.now() - start) / 1000,
      last,
    };
  } finally {
    await stopDesktopPerfRig(rig);
  }
}
try {
  const result = await withCaptureRig(run, { wait: options.wait, signal });
  writeFileSync(resultFile, JSON.stringify(result, null, 2));
  console.log("Passed", result.total, "continuous samples. Rollover checked:", result.rollover);
} catch (error) {
  writeFileSync(
    resultFile,
    JSON.stringify({ status: "failed", build, options, error: error.stack }, null, 2)
  );
  throw error;
}

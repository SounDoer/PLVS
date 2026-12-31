// Drive a test-only Rust meter and a macOS display host over private pipes.
// The existing server delivers to two invited WebSocket clients on loopback.
import { Worker } from "node:worker_threads";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import process from "node:process";
import { createInterface } from "node:readline";
import { frameFromChannelMessage } from "../../src/ipc/frameWire.js";
import { openWebDisplayConnection } from "../../src/ipc/webDisplayConnection.js";
import { ids } from "./linkedWorkspace.js";

const decode = (body) =>
  frameFromChannelMessage(Uint8Array.from(Buffer.from(body, "base64")).buffer);
// Node requires an explicit browser origin. Keep each viewer on loopback.
export function guest(invite, slow, show, fail) {
  const url = new URL(invite);
  assert.ok(url.hostname === "127.0.0.1" && url.protocol === "http:");
  return openWebDisplayConnection("ws://" + url.host + "/ws", {
    invitation: url.hash.slice(1),
    WebSocketImpl: class {
      constructor(address, protocols) {
        const options = { protocols, headers: { Origin: url.origin } };
        if (!slow) return new globalThis.WebSocket(address, options);
        this.worker = new Worker(new URL("./slowSocket.mjs", import.meta.url), {
          workerData: { address, options },
        });
        this.worker.on("error", fail);
        this.worker.on("message", ({ data, code }) => {
          if (code != null) this.onclose({ code });
          else this.onmessage({ data });
        });
      }
      close(code) {
        this.worker.postMessage(code);
      }
    },
    show(view, status) {
      try {
        show(view, status);
      } catch (error) {
        fail(error);
      }
    },
  });
}

function compareCurve(actual, expected, name) {
  assert.equal(actual?.length, expected.length, name);
  for (let i = 0; i < expected.length; i++)
    if (!Object.is(actual[i], expected[i]))
      assert.fail(name + " bin " + i + ": " + actual[i] + " vs " + expected[i]);
}

function round(cut, previous, frames, send, invite, fail) {
  const stream = cut.state.boundary.streamId;
  const key = cut.key;
  assert.equal(cut.through, 0);
  if (stream === 2) assert.deepEqual(cut.panels, previous);
  else assert.deepEqual(cut.panels, {});
  const held =
    cut.panels.a ??
    Array.from({ length: 2 }, () =>
      new Float32Array(cut.state.bandGridCentersHz.length).fill(-Infinity)
    );
  const expected = new Map(),
    guests = new Map(),
    stopped = new Set();
  const summary = {
    stream,
    frames,
    bins: held[0].length,
    native: 0,
    desktop: 0,
    desktopMaxAckGapMs: 0,
    desktopAcks: 0,
    duringStall: 0,
    hidden: 0,
    follow: 0,
    unique: 0,
    maxGapMs: 0,
    long: 0,
    deferred: 0,
    recovered: 0,
    rejoined: 0,
    verified: 0,
  };
  let last = 0,
    time,
    desktopTime,
    viewed = false,
    stop;
  function observe(frame) {
    assert.equal(frame.seq, ++summary.native);
    const result = frame.spectrumResultsByKey[key];
    const curves = [result.smoothDb, result.smoothDbB];
    curves.forEach((row, index) => {
      assert.equal(row.length, held[index].length);
      for (let i = 0; i < row.length; i++) {
        if (Number.isFinite(row[i]) && row[i] > held[index][i]) held[index][i] = row[i];
      }
    });
    expected.set(frame.seq, { curves, peaks: held.map((row) => row.slice()) });
    expected.delete(frame.seq - 120);
  }
  let quiet,
    retiring = false,
    attached = 0,
    settled = false,
    rejected = false;
  const lastViews = new Map();
  const expired = new Set();
  function join(id) {
    guests.set(
      id,
      guest(
        invite,
        id === 2 && stream <= 2,
        (view, status) => {
          if (view) {
            assert.ok(!quiet, "Retired input kept refreshing a viewer");
            check(id, view);
            if (stream === 4 && view.frameData.displayAudio.frameSequence === frames)
              lastViews.set(id, (lastViews.get(id) ?? 0) + 1);
            advance();
            return;
          }
          assert.ok(
            quiet && (stream === 3 || (stream === 4 && rejected)) && status === "lost",
            "Unexpected viewer state " + status
          );
          const elapsed = performance.now() - quiet;
          assert.ok(elapsed >= 11900 && elapsed < 14500);
          expired.add(id);
          guests.get(id).close();
          if (expired.size === 2) {
            console.log(JSON.stringify({ stream, expired: 2, ms: Math.round(elapsed), rejected }));
            if (stream === 4) send("retire");
            else send("done");
          }
        },
        fail
      )
    );
  }
  join(1);
  join(2);
  function check(id, view) {
    const audio = view.frameData.displayAudio;
    const seq = audio.frameSequence;
    assert.ok(expected.has(seq), "Viewer outside verification window at " + seq);
    const { curves, peaks } = expected.get(seq);
    const result = audio.spectrumResultsByKey[key];
    compareCurve(result.smoothDb, curves[0], "L at " + seq);
    compareCurve(result.smoothDbB, curves[1], "R at " + seq);
    for (const panel of ids) {
      const hold = view.frameData.liveSpectrumHolds.read(panel);
      compareCurve(hold.primary, peaks[0], panel + " Hold L at " + seq);
      compareCurve(hold.secondary, peaks[1], panel + " Hold R at " + seq);
    }
    summary.verified++;
    assert.equal(typeof view.historyData.running, "boolean");
    if (!view.historyData.running) {
      assert.ok(stop);
      assert.equal(seq, frames);
      stopped.add(id);
    } else if (id === 1) {
      assert.ok(seq >= last);
      if (seq !== last) {
        const now = performance.now(),
          gap = now - (time ?? now);
        summary.maxGapMs = Math.max(summary.maxGapMs, Math.round(gap * 100) / 100);
        if (gap >= 100) summary.long++;
        summary.unique++;
        if (seq >= 55 && seq < 130) summary.duringStall++;
        time = now;
        last = seq;
      }
      if (stream <= 2 && seq >= 175 && guests.has(2)) {
        guests.get(2).close();
        guests.delete(2);
      }
      if (stream <= 2 && seq >= 200 && !guests.has(3)) join(3);
    } else if (id === 2 && seq >= 135 && seq < 175) summary.recovered++;
    else if (id === 3) summary.rejoined++;
  }
  function reply(line) {
    const [kind, value, flag] = line.split(" ", 3);
    if (kind === "D" || kind === "F") {
      const seq = Number(value);
      if (kind === "D") {
        const now = performance.now();
        summary.desktopMaxAckGapMs = Math.max(
          summary.desktopMaxAckGapMs,
          Math.round((now - (desktopTime ?? now)) * 100) / 100
        );
        desktopTime = now;
        summary.desktopAcks++;
        summary.desktop = seq;
        if (flag === "1") summary.hidden++;
      } else summary.follow = seq;
      if (kind === "F" || stream !== 2) send(kind + " " + seq);
    } else if (kind === "P") {
      assert.ok(!quiet || (stream === 4 && !rejected), "Publication after retirement");
      if (!retiring) send(line);
    } else if (kind === "retired") {
      if (stream === 3) quiet = performance.now();
      else {
        for (const page of guests.values()) page.close();
        send("done");
      }
    } else if (kind === "ready" || kind === "attached") {
      if (++attached === 2) send("ready");
    } else if (kind === "missing") {
      summary.beforeRestore = Number(value);
      assert.equal(summary.beforeRestore > 0, stream === 2);
    } else if (kind === "settled") {
      assert.ok(Number.isInteger(summary.beforeRestore));
      settled = true;
    } else assert.fail(line.slice(0, 500));
    advance();
  }
  function advance() {
    if (
      !viewed &&
      summary.desktop === (stream === 2 ? 120 : frames) &&
      summary.follow === frames &&
      last === frames &&
      (stream !== 4 || (lastViews.size === 2 && Math.min(...lastViews.values()) >= 3))
    ) {
      if (stream === 4) {
        assert.equal(summary.native, frames);
        assert.ok(summary.unique > frames * 0.9);
        console.log(JSON.stringify({ ...summary, quietReceipts: [...lastViews.values()] }));
        quiet = performance.now();
      }
      viewed = true;
      send("viewed");
    }
    if (stopped.size === 2 && stop && settled) {
      assert.deepEqual([...stopped].sort(), stream === 3 ? [1, 2] : [1, 3]);
      assert.equal(summary.native, frames);
      assert.ok(summary.unique > frames * 0.9, "Healthy viewer stalled");
      if (stream === 1) assert.equal(summary.hidden, summary.desktopAcks);
      if (stream <= 2) assert.ok(summary.duringStall >= 65);
      if (stream <= 2) assert.ok(summary.deferred && summary.recovered && summary.rejoined);
      stop = null;
      console.log(JSON.stringify(summary));
      retiring = true;
      send("retire");
    }
  }
  return {
    reply,
    accepted(audience) {
      if (audience == null) {
        assert.ok(stream === 4 && quiet && !rejected);
        rejected = true;
      } else if (audience.deferred) summary.deferred++;
    },
    observe,
    finish(packet) {
      assert.equal(packet.state.boundary.streamId, null);
      assert.ok(held[0].some(Number.isFinite));
      for (const id of ids) assert.deepEqual(packet.panels[id], held);
      stop = packet;
    },
    close() {
      for (const page of guests.values()) page.close();
    },
  };
}

export function rustTestBinary() {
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

export async function runLinked(host, script, page, count) {
  assert.ok([300, 5100].includes(count));
  const rust = spawn(
    rustTestBinary(),
    [
      "engine::live_session::readers::hold_probe::joined_probe::joined_display",
      "--exact",
      "--ignored",
      "--nocapture",
      "--test-threads=1",
    ],
    { env: { ...process.env, PLVS_LINK_FRAMES: String(count) }, stdio: ["pipe", "pipe", "inherit"] }
  );
  const app = spawn(host, [script, page, "0", "minimized", "linked"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  await monitorLinked(rust, app, count);
}

export async function monitorLinked(rust, app, count) {
  let active,
    forceExit,
    invite,
    previous,
    completed = false,
    failure,
    stream = 0;
  const send = (line) => rust.stdin.write(line + "\n");
  function fail(error) {
    if (failure) return;
    failure = error;
    // Let both probes finish on EOF. A wedged JS queue or main thread
    // may never return to its input loop. Only signal these owned children.
    forceExit = setTimeout(() => {
      for (const child of [rust, app]) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
    }, 1000);
    rust.stdin.end();
    app.stdin.end();
  }
  const timeout = setTimeout(() => fail(Error("Linked deadline")), count * 20 + 60000);
  function watch(child, handle) {
    const lines = createInterface({ input: child.stdout });
    child.stdin.on("error", fail);
    lines.on("line", (line) => {
      if (failure) return;
      try {
        handle(line);
      } catch (error) {
        fail(error);
      }
    });
    return new Promise((resolve) => {
      child.on("error", fail);
      child.on("close", (code) => {
        if (code !== 0 || !completed)
          fail(Error("Unexpected exit " + code + " in " + child.spawnfile));
        resolve();
      });
    });
  }
  try {
    await Promise.all([
      watch(app, (line) => active.reply(line)),
      watch(rust, (line) => {
        const index = line.indexOf("LINK ");
        if (index < 0) return;
        const message = line.slice(index + 5);
        if (message === "complete") {
          completed = true;
          app.stdin.end();
          rust.stdin.end();
          return;
        }
        const [kind, body] = message.split(" ");
        if (kind === "I") {
          invite = Buffer.from(body, "base64").toString();
          return;
        }
        if (kind === "A") active.accepted(JSON.parse(body));
        if (kind === "B") {
          active?.close();
          const cut = decode(body);
          assert.equal(cut.state.boundary.streamId, ++stream);
          active = round(cut, previous, [count, 300, 90, 90][stream - 1], send, invite, fail);
        } else if (kind === "F") active.observe(decode(body));
        else if (kind === "S") {
          const cut = decode(body);
          active.finish(cut);
          previous = cut.panels;
        } else assert.ok(["D", "A", "R", "W", "T"].includes(kind));
        app.stdin.write(message + "\n");
      }),
    ]);
    if (failure) throw failure;
    assert.ok(completed && stream === 4);
  } finally {
    active?.close();
    clearTimeout(timeout);
    clearTimeout(forceExit);
  }
}

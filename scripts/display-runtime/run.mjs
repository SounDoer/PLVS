import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { build } from "vite";
import { runLinked } from "./linked.mjs";
import { compare } from "./matched.mjs";
import { windowProbe } from "./window.mjs";

assert.equal(process.platform, "darwin");
const linked = process.argv[2] === "--linked";
const windowed = linked || process.argv[2] === "--window";
const matched = process.argv[2] === "--compare";
const lifecycle = process.argv[2] === "--lifecycle";
const source = process.argv[2] ?? "--schedule";
const files = new Map([
  ["--linked", "window.m"],
  ["--window", "window.m"],
  ["--compare", "matched.m"],
  ["--lifecycle", "lifecycle.m"],
  ["--schedule", "host.m"],
]);
assert.ok(files.has(source), "Unknown probe");
const root = realpathSync(".");
const artifacts = resolve("artifacts");
mkdirSync(artifacts, { recursive: true });
assert.equal(realpathSync(artifacts), join(root, "artifacts"));
const dir = mkdtempSync(join(artifacts, "display-runtime-"));
assert.equal(realpathSync(dir), dir);
try {
  const host = join(dir, "host");
  const script = join(dir, "probe.js");
  execFileSync("xcrun", [
    "clang",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-fobjc-arc",
    "-framework",
    "Foundation",
    "-framework",
    "JavaScriptCore",
    ...(windowed
      ? ["-framework", "AppKit", "-framework", "WebKit", "-mmacosx-version-min=14.0"]
      : []),
    "scripts/display-runtime/" + files.get(source),
    "-o",
    host,
  ]);
  async function bundle(entry, file) {
    const result = await build({
      configFile: false,
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      logLevel: "error",
      resolve: { alias: { "@": resolve("src") } },
      build: {
        write: false,
        minify: false,
        target: "esnext",
        lib: { entry, name: "probe", formats: ["iife"] },
      },
    });
    const [chunk] = (Array.isArray(result) ? result[0] : result).output;
    writeFileSync(file, chunk.code);
  }
  await bundle(
    linked ? "scripts/display-runtime/linked.js" : "scripts/display-runtime/probe.js",
    script
  );
  if (linked) {
    const page = join(dir, "desktop.js");
    await bundle("scripts/display-runtime/linkedDesktop.js", page);
    await runLinked(host, script, page, Number(process.argv[3] ?? 300));
  } else if (windowed) {
    const page = join(dir, "window.js");
    await bundle("scripts/display-runtime/window.js", page);
    windowProbe(
      host,
      script,
      page,
      Number(process.argv[3] ?? 15),
      process.argv[4] ?? "hidden",
      process.argv[5] ?? "direct"
    );
  } else if (matched) {
    compare(host, script);
  } else if (lifecycle) {
    const order = process.argv[3] ?? "0";
    assert.ok(["0", "1", "idle"].includes(order));
    const idle = order === "idle";
    const cycles = Number(process.argv[4] ?? 24);
    assert.ok([24, 192].includes(cycles));
    const lines = execFileSync(host, [script, order, String(cycles)], {
      encoding: "utf8",
      timeout: cycles === 24 ? 45000 : 90000,
    })
      .trim()
      .split("\n");
    const entries = lines.map((line) => JSON.parse(line));
    const {
      ticks,
      dropped,
      overlap,
      desktop: [local],
    } = entries.pop();
    assert.equal(entries.length, 8 + cycles);
    assert.equal(dropped, idle ? 0 : cycles);
    if (!idle) assert.ok(overlap > 0);
    const counts = [0, 1, 3, 0, 3, 1, 0];
    assert.deepEqual([local.input.n, local.ack, local.last, local.output.n], Array(4).fill(ticks));
    for (const [i, row] of entries.entries()) {
      const churn = i >= 7 && i < 7 + cycles;
      assert.equal(row.phase, i);
      assert.equal(row.readers, idle ? 0 : churn ? 3 : (counts[i] ?? 0));
      assert.ok(row.desktopTicks > 0);
      assert.equal(row.peers.length, row.readers);
      const encode = i < 3 !== (order === "1");
      assert.equal(row.mode, !row.readers ? "off" : churn ? "churn" : encode ? "encode" : "steady");
      if (row.readers) assert.ok(row.firstMs > row.bootMs);
      for (const [index, peer] of row.peers.entries()) {
        const count = churn ? 5 : 100;
        assert.equal(peer.input.n, count);
        assert.equal(peer.ack, count);
        if (churn && index === 2) assert.equal(peer.output.n, 1);
        else assert.equal(peer.last, count);
      }
    }
    console.log(lines.join("\n"));
  } else {
    for (const [mode, readers] of [
      ["direct", 1],
      ["input", 1],
      ["timer", 1],
      ["direct", 3],
      ["blocking", 3],
      ["idle", 0],
    ]) {
      const row = JSON.parse(
        execFileSync(host, [script, mode, String(readers)], { encoding: "utf8", timeout: 15000 })
      );
      console.log(JSON.stringify(row));
      assert.equal(row.result.length, readers);
      for (const [i, peer] of row.result.entries()) {
        assert.deepEqual([peer.input.n, peer.ack, peer.last, peer.rows], [250, 250, 250, 50]);
        if (i === 0) {
          assert.ok(peer.deferred > 0);
          assert.deepEqual([peer.slowLast, peer.slowRows], [250, 50]);
        }
        assert.equal(peer.input.long, mode === "input" ? 5 : mode === "blocking" ? 1 : 0);
        const coupled = mode === "input" || mode === "timer";
        assert.equal(peer.output.long, coupled ? 5 : mode === "blocking" || i === 2 ? 1 : 0);
      }
    }
  }
} finally {
  assert.equal(realpathSync(dir), dir);
  rmSync(dir, { recursive: true });
}

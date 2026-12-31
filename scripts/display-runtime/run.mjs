import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { build } from "vite";

assert.equal(process.platform, "darwin");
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
    "-fobjc-arc",
    "-framework",
    "Foundation",
    "-framework",
    "JavaScriptCore",
    "scripts/display-runtime/host.m",
    "-o",
    host,
  ]);
  const result = await build({
    configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    logLevel: "error",
    resolve: { alias: { "@": resolve("src") } },
    build: {
      write: false,
      minify: false,
      target: "esnext",
      lib: { entry: "scripts/display-runtime/probe.js", name: "probe", formats: ["iife"] },
    },
  });
  const [chunk] = (Array.isArray(result) ? result[0] : result).output;
  writeFileSync(script, chunk.code);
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
} finally {
  assert.equal(realpathSync(dir), dir);
  rmSync(dir, { recursive: true });
}

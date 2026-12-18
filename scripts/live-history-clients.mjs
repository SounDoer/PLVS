// A separate Rust test process owns the file. No GUI or installed PLVS instance is used.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { attachHistoryReader } from "../src/ipc/historyReader.js";

const build = execFileSync(
  "cargo",
  ["test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "--no-run", "--message-format=json"],
  { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }
);
const binary = build
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .find((artifact) => artifact.target?.name === "app_lib" && artifact.executable)?.executable;
assert.ok(binary);
const child = spawn(
  binary,
  ["history_replay::clients::live_history_clients", "--ignored", "--nocapture"],
  { stdio: ["pipe", "pipe", "inherit"] }
);
const done = once(child, "close");
let bands = 0;
let verified = 0;
let frozenReads = 0;
const responses = [];
const lines = createInterface({ input: child.stdout });
lines.on("line", (line) => {
  const pos = line.indexOf("REPLY ");
  if (pos >= 0) {
    const result = JSON.parse(line.slice(pos + 6));
    if (result?.bands) bands = result.bands;
    responses.shift().resolve(result);
  }
});
lines.on("close", () => {
  for (const response of responses) response.reject(new Error("Replay process closed"));
});
function send(command) {
  if (command.op === "read" && command.token) frozenReads++;
  return new Promise((resolve, reject) => {
    responses.push({ resolve, reject });
    child.stdin.write(JSON.stringify(command) + "\n");
  });
}

const append = (count) => send({ op: "append", count });
const status = () => send({ op: "status" });
let pages = 0,
  points = 0;
function check(page) {
  assert.ok(page.rows.length <= 256);
  assert.deepEqual(
    page.timestamps,
    page.rows.map((_, i) => (page.start + i) * 40)
  );
  assert.ok(bands > 100);
  for (const [i, row] of page.rows.entries()) {
    assert.equal(row.length, bands * 2);
    for (let j = 0; j < row.length; j++)
      assert.equal(row[j], -((page.start + i + j) % 127) * 100 || 0);
    verified += row.length;
  }
}
async function attach() {
  const state = { next: null, resets: 0, selected: [] };
  const reader = await attachHistoryReader(send, {
    visibleRows: 256,
    onReset(mark) {
      state.next = mark.start;
      state.resets++;
    },
    onPage(page) {
      assert.ok(page.rows.length <= 32);
      check(page);
      if (state.next !== null) assert.equal(page.start, state.next);
      state.next = page.next;
      pages++;
    },
    onSelection(page) {
      check(page);
      // All frozen selections here have at least one full 127-row cycle
      // or start at sequence zero. A single point cannot recover this peak.
      for (let j = 0; j < bands * 2; j++) {
        const initial = j % 127;
        const best = page.selected + initial >= 127 ? 0 : initial;
        assert.equal(page.peak[j], -best * 100 || 0);
      }
      state.selected.push(page.selected);
      points++;
    },
  });
  return { reader, state };
}
try {
  await append(65);
  const a = await attach();
  await append(17);
  await a.reader.follow();
  assert.equal(a.state.next, 82);
  const frozen = await a.reader.freeze();
  assert.equal(frozen.end, 82);
  const b = await attach();
  const catchUp = b.reader.follow();
  const mark = await append(100);
  await Promise.all([catchUp, b.reader.follow(mark)]);
  assert.equal(b.state.next, 182);
  const drag = a.reader.select(4);
  for (let i = 0; i < 1000; i++) a.reader.select(i % 82);
  a.reader.select(4);
  await drag;
  assert.equal(frozenReads, 2);
  assert.deepEqual(a.state.selected, [4]);
  const stalled = await send({ op: "stall", count: 1200 });
  assert.equal(stalled.end, 182);
  await a.reader.select(41, 16, 64);
  assert.deepEqual(a.state.selected, [4, 41]);
  const rolled = await send({ op: "resume" });
  await b.reader.follow(rolled);
  assert.equal(b.state.resets, 1);
  assert.equal(b.state.next, 1382);
  await a.reader.select(81, 0, 82);
  assert.deepEqual(a.state.selected, [4, 41, 81]);
  await b.reader.freeze();
  assert.deepEqual(await status(), { clients: 2, frozen: 2 });
  const stale = a.reader.select(8);
  await a.reader.detach();
  await stale;
  assert.deepEqual(a.state.selected, [4, 41, 81]);
  assert.deepEqual(await status(), { clients: 1, frozen: 1 });
  const c = await attach();
  const beforeReconnect = pages;
  await c.reader.follow();
  assert.equal(pages - beforeReconnect, 8);
  assert.equal(c.state.next, 1382);
  await b.reader.select(1381);
  assert.deepEqual(b.state.selected, [1381]);
  await b.reader.release();
  const abandoned = b.reader.freeze();
  b.reader.release();
  await abandoned;
  assert.deepEqual(await status(), { clients: 2, frozen: 0 });
  await c.reader.freeze();
  const clear = await send({ op: "clear" });
  await Promise.all([b.reader.follow(clear), c.reader.follow(clear)]);
  await c.reader.select(1000);
  assert.deepEqual(c.state.selected, []);
  await c.reader.detach();
  await c.reader.detach();
  await b.reader.follow(await append(10));
  assert.equal(b.state.next, 10);
  await b.reader.detach();
  assert.deepEqual(await status(), { clients: 0, frozen: 0 });
  console.log("Live history reader replay", { pages, points, bands, verified });
} finally {
  child.stdin.end();
  const [code] = await done;
  assert.equal(code, 0);
}

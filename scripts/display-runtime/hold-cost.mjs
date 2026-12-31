// Compare sending every changed Hold with reusing local JS between repairs.
// The Rust stdout dump is an oracle input for this probe, never a proposed wire format.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { endianness } from "node:os";
import { createLiveDelivery } from "../../src/lib/liveDelivery.js";
import { createLiveSpectrumHolds } from "../../src/lib/liveSpectrumHolds.js";

const bins = 958,
  samples = bins * 2,
  frames = 250;
const grid = Array.from({ length: bins }, (_, i) => 20 * 1000 ** (i / (bins - 1)));
const ids = ["a", "b"];
const subscriptions = ids.map((panelId) => ({ panelId, key: "ms" }));

function view() {
  const holds = createLiveSpectrumHolds();
  holds.reconcile([...subscriptions, { panelId: "unrelated", key: "other" }]);
  holds.ingest({ other: { bandCentersHz: [1000], smoothDb: Float32Array.of(-7) } });
  return holds;
}

function fixture(pattern) {
  const input = new Float32Array(frames * (1 + samples));
  return Array.from({ length: frames }, (_, t) => {
    const base = t * (samples + 1);
    const row = input.subarray(base + 1, base + samples + 1);
    const clear = pattern === "gaps" && t === 180 ? 1 : 0;
    input[base] = clear;
    if (pattern === "gaps") {
      for (let i = 0; i < samples; i++) row[i] = -80 + ((t * 17 + i * 29) % 173) / 8;
      row[0] = NaN;
      row[1] = Infinity;
      row[bins] = -Infinity;
      if (t === 110) row[7] = -3; // Both readers see this before A clears.
      if (t === 165) row[bins + 473] = -1;
      if (t === 200) row[3] = -2;
      if (t === 201) row.fill(-Infinity); // An unchanged miss must not cancel a pending repair.
      if (t === frames - 1) row[4] = -0.5;
    } else row.fill(-90 + Math.floor(t / pattern) / 8);
    return {
      input,
      clear,
      data: {
        ms: { bandCentersHz: grid, smoothDb: row.subarray(0, bins), smoothDbB: row.subarray(bins) },
      },
    };
  });
}

function check(holds, expected, label) {
  for (const [i, id] of ids.entries()) {
    const actual = holds.read(id, "ms");
    const start = i * samples;
    assert.deepEqual(actual.primary, expected.subarray(start, start + bins), label);
    assert.deepEqual(actual.secondary, expected.subarray(start + bins, start + samples), label);
  }
}

// restoreHolds merges maxima. A full replacement must first retire older
// values, including a panel clear missed while this reader was blocked.
function replace(holds, snapshot) {
  for (const id of ids) holds.read(id, "ms").clear();
  const rows = new Map(
    ids.map((id, i) => {
      const start = i * samples;
      return [
        id,
        {
          key: "ms",
          grid,
          primary: snapshot.subarray(start, start + bins),
          secondary: snapshot.subarray(start + bins, start + samples),
        },
      ];
    })
  );
  holds.restoreHolds(rows, grid);
  assert.equal(holds.read("unrelated", "other").primary?.[0], -7);
}

function replay(rows, snapshots, joinAt, refuse, name) {
  const holds = view();
  let previous,
    repairs = 0,
    changes = 0,
    missed = 0;
  // A fresh measurement starts empty. A later attachment needs a baseline.
  let pending = joinAt > 0,
    blind = pending,
    blindRepairs = 0;
  for (let t = joinAt; t < frames; t++) {
    if (refuse(t)) {
      pending ||= rows[t].changed;
      blind = true;
      missed++;
      continue;
    }
    if (blind) blindRepairs++;
    blind = false;
    const snapshot = snapshots[t];
    if (!previous || !previous.every((v, i) => Object.is(v, snapshot[i]))) changes++;
    previous = snapshot;
    if (pending) {
      replace(holds, snapshot);
      repairs++;
      pending = false;
    } else {
      if (rows[t].clear) holds.read("a", "ms").clear();
      holds.ingest(rows[t].data);
    }
    check(holds, snapshot, `${name} frame ${t}`);
  }
  if (pending) {
    // Stop before another successful frame. A next-frame-only design fails here.
    assert.ok(holds.read("a", "ms").primary[4] < -50);
    assert.equal(snapshots.at(-1)[4], -0.5);
    replace(holds, snapshots.at(-1));
    check(holds, snapshots.at(-1), "stopped checkpoint");
    changes++;
    repairs++;
  }
  return { missed, changes, blindRepairs: blindRepairs + Number(blind), repairs, stopped: pending };
}

// Even with no admission failures, Stop can retire a stream before the
// final frame leaves the real JS inbox. An ACK releases credit either way.
async function stopDuringInstall(rows, snapshots) {
  const holds = view();
  const active = { streamId: 1, measurementId: 1 };
  const stopped = { ...active, streamId: null };
  const acks = [];
  let current,
    applied = 0;
  const delivery = createLiveDelivery({
    stream: () => current.streamId,
    install(state) {
      current = state;
    },
    deliver(message) {
      applied++;
      holds.ingest(message.data);
    },
  });
  try {
    await delivery.start({
      state: active,
      async inspect() {
        return stopped;
      },
      async ack(id, seq) {
        acks.push([id, seq]);
      },
    });
    replace(holds, snapshots.at(-2));
    await delivery.configure(async () => {
      delivery.receive({
        seq: 1,
        liveBoundary: active,
        data: rows.at(-1).data,
        ackRequested: true,
      });
      delivery.receive({ readerStateChanged: true });
    });
    assert.equal(current, stopped);
    assert.deepEqual(acks, [[1, 1]]);
    assert.equal(applied, 0);
    check(holds, snapshots.at(-2), "credit returned before final peak was applied");
    assert.notEqual(holds.read("a", "ms").primary[4], snapshots.at(-1)[4]);
    // Supply a matching final checkpoint separately from the retired Live stream.
    replace(holds, snapshots.at(-1));
    check(holds, snapshots.at(-1), "stop during install");
    console.log(JSON.stringify({ stopDuringInstall: { acks, applied, checkpoint: true } }));
  } finally {
    delivery.close();
  }
}

function summary(values) {
  values.sort((a, b) => a - b);
  assert.equal(values.length, 9);
  return [values[0], values[4], values[8]];
}

async function run(exe, pattern) {
  const rows = fixture(pattern);
  const result = spawnSync(exe, [], {
    input: rows[0].input,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr?.toString());
  const data = new Float32Array(
    result.stdout.buffer,
    result.stdout.byteOffset,
    result.stdout.length / 4
  );
  const stride = samples * ids.length + 1;
  assert.equal(data.length, frames * stride);
  const flags = new Uint32Array(data.buffer, data.byteOffset, data.length);
  let previous;
  const reference = view();
  const snapshots = rows.map(({ clear, data: frame }, t) => {
    if (clear) reference.read("a", "ms").clear();
    reference.ingest(frame);
    const snapshot = data.subarray(t * stride + 1, (t + 1) * stride);
    rows[t].changed = flags[t * stride] === 1;
    assert.equal(
      rows[t].changed,
      !!clear || !previous || !previous.every((v, i) => Object.is(v, snapshot[i]))
    );
    previous = snapshot;
    check(reference, snapshot, `Rust vs JS ${pattern} frame ${t}`);
    return snapshot;
  });
  const times = [[], [], []];
  for (const line of result.stderr.toString().trim().split("\n")) {
    const [copies, ns] = line.split(" ").map(Number);
    times[copies].push(ns);
  }
  const gaps = pattern === "gaps";
  const desktop = replay(rows, snapshots, 0, (t) => gaps && t >= 165 && t <= 201, "Desktop");
  // External joins at 10. Simulate 120 admissions without credit return,
  // then refusal through 200, including a failed first retry. Drop the last frame too.
  const external = replay(
    rows,
    snapshots,
    10,
    (t) => gaps && ((t >= 130 && t <= 200) || t === 249),
    "external"
  );
  assert.equal(desktop.repairs, gaps ? 1 : 0);
  assert.equal(external.repairs, gaps ? 3 : 1);
  if (!gaps) assert.equal(desktop.changes, frames / pattern);
  if (gaps) await stopDuringInstall(rows, snapshots);
  if (pattern === 250) {
    // Negative control for the cost model. Blind repair can be worse on a flat signal.
    const alternating = replay(rows, snapshots, 10, (t) => t % 2 === 0, "alternating");
    assert.equal(alternating.changes, 1);
    assert.equal(alternating.blindRepairs, 120);
    assert.equal(alternating.repairs, 1);
    console.log(JSON.stringify({ alternating }));
  }
  console.log(
    JSON.stringify({
      pattern,
      nsPerFrameByCopies: times.map(summary),
      bytesPerSnapshot: snapshots[0].byteLength,
      desktop,
      external,
    })
  );
}

assert.equal(endianness(), "LE");
const root = realpathSync(".");
mkdirSync(join(root, "artifacts"), { recursive: true });
assert.equal(realpathSync("artifacts"), join(root, "artifacts"));
const dir = mkdtempSync(join(root, "artifacts", "hold-cost-"));
assert.equal(realpathSync(dir), dir);
try {
  const exe = join(dir, process.platform === "win32" ? "hold-cost.exe" : "hold-cost");
  execFileSync("rustc", [
    "--edition=2021",
    "-O",
    "-Dwarnings",
    "scripts/display-runtime/hold-cost.rs",
    "-o",
    exe,
  ]);
  for (const pattern of [250, 25, 1, "gaps"]) await run(exe, pattern);
} finally {
  assert.equal(realpathSync(dir), dir);
  rmSync(dir, { recursive: true });
}

// Run with node scripts/live-history-replay.mjs after worktree setup.
// The Rust test emits both its inputs and the results read from its single-file model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { join } from "node:path";
import { deriveAnalysisRequests } from "../src/analysis/analysisRequests.js";
import { FrameIntake } from "../src/lib/FrameIntake.js";
import { encodeCentiDb } from "../src/lib/packedHistoryCodecs.js";
import { nearestTimestampIndex, atOrBeforeTimestampIndex } from "../src/lib/snapshotResolve.js";
import { copySpectrumDecay, stepSpectrumDecay } from "../src/math/spectrumDecay.js";

function requests(gram) {
  return deriveAnalysisRequests({
    tree: { type: "leaf", tabs: ["plot", "gram"], activeTab: "plot" },
    panelsById: {
      plot: { id: "plot", moduleId: "spectrum" },
      gram: { id: "gram", moduleId: "spectrogram" },
    },
    panelOrder: ["plot", "gram"],
    panelControlsById: { plot: { spectrumView: "lr" }, gram },
  }).spectrumRequests;
}
const shared = requests({ spectrumView: "lr", spectrumTiltDbPerOctave: 1.25 });
assert.equal(shared.length, 1);
assert.deepEqual(shared[0].panelIds, ["plot", "gram"]);
assert.equal(requests({ spectrumView: "combined" }).length, 2);

const full = new FrameIntake({ live: true });
const delivered = new FrameIntake({ live: true });
const totals = { cuts: 0, rows: 0, bins: 0, queries: 0, sent: 0, skipped: 0 };

function ingest(intake, tick) {
  intake.setRetainedVisualKeys(
    { spectrum: new Set(tick.retained), vectorscope: new Set(), stereoMap: new Set() },
    60000
  );
  const spectrumByKey = {};
  for (const [key, row] of Object.entries(tick.rows)) {
    // The production wire exposes Float32 arrays. JSON numbers alone can round differently.
    spectrumByKey[key] = {
      bandCentersHz: tick.grid,
      smoothDb: Float32Array.from(row.smoothDb, (x) => x ?? -Infinity),
      smoothDbB: Float32Array.from(row.smoothDbB, (x) => x ?? -Infinity),
    };
  }
  if (tick.anchor) intake.pushHistRow({ timestampMs: tick.time }, 1030);
  intake.pushVisualHistRow({ timestampMs: tick.time, spectrumByKey }, 1030, 48000, tick.channels);
}

function packed(row) {
  return [...row.dbList, ...row.dbListB].map(encodeCentiDb);
}

let checkpointRows;
let decayChecks = 0;
function compare(intake, { anchors, keys, targets }) {
  totals.cuts++;
  const scalar = intake.getLoudnessHistory();
  assert.deepEqual(
    Array.from({ length: scalar.length }, (_, i) => scalar.timestampAt(i)),
    anchors
  );
  const views = intake.snapshotVisualSpectrumByKey();
  try {
    assert.deepEqual(Object.keys(views).sort(), Object.keys(keys).sort());
    for (const [key, reference] of Object.entries(keys)) {
      const view = views[key];
      const { grid, times, rows, queries } = reference;
      assert.deepEqual(
        view.bands.map((b) => b.fCenter),
        grid
      );
      assert.equal(view.length, times.length);
      for (const [i, row] of rows.entries()) {
        assert.equal(view.timestampAt(i), times[i]);
        assert.deepEqual(packed(view.rowAt(i)), row, `cut ${totals.cuts} key ${key} row ${i}`);
        totals.rows++;
        totals.bins += row.length;
      }
      for (const [i, t] of targets.entries()) {
        const { nearest, prefix, max } = queries[i];
        assert.equal(nearestTimestampIndex(view, t), nearest);
        assert.equal(atOrBeforeTimestampIndex(view, t), prefix);
        assert.deepEqual(packed(view.maxHoldAt(nearest)), max);
        totals.queries++;
      }
      // Preserve the expired prefix only in this oracle. Production needs a checkpoint
      // at the left boundary so scrubbing does not replay the entire session.
      if (times.length === 1025) checkpointRows = { times, rows };
      if (times.length >= 1025) {
        const state = copySpectrumDecay(null);
        const step = (row, time) =>
          stepSpectrumDecay(state, row.slice(0, grid.length), row.slice(grid.length), time, true);
        const expired = checkpointRows.times.indexOf(times[0]);
        assert.ok(expired >= 0);
        for (let i = 0; i < expired; i++) step(checkpointRows.rows[i], checkpointRows.times[i]);
        for (const [i, row] of rows.entries()) {
          step(row, times[i]);
          if (i === 0 || i === rows.length - 1 || Math.abs(i + expired - 1024) <= 1) {
            assert.deepEqual(view.decayStateAt(i), state);
            decayChecks++;
          }
        }
      }
    }
  } finally {
    for (const view of Object.values(views)) view.release();
  }
}

const dir = mkdtempSync(join(tmpdir(), "plvs-history-"));
try {
  const path = join(dir, "trace.jsonl");
  execFileSync(
    "cargo",
    ["test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "history_replay::"],
    {
      stdio: "inherit",
      env: { ...process.env, PLVS_REPLAY_TRACE: path },
    }
  );
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const event = JSON.parse(line);
    if (event.tick) {
      ingest(full, event.tick);
      if (event.send) {
        ingest(delivered, event.tick);
        totals.sent++;
      }
      if (event.send === false) totals.skipped++;
    } else if (event.clear) full.reset();
    else if (event.resume) full.beginCaptureSession();
    else if (event.delivered) compare(delivered, event.delivered);
    else compare(full, event);
  }
  assert.equal(totals.sent, 130);
  assert.equal(totals.skipped, 20);
  assert.equal(totals.cuts, 13);
  assert.ok(decayChecks > 0);
  console.log("Live history parity", { ...totals, decayChecks });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// Cross the native history writer, page encoders and desktop decoders without a GUI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { prepareHistoryPage, selectHistoryPage } from "../src/hooks/spectrumPage.js";
import { decodeHistoryRows } from "../src/ipc/commands.js";
import { decodeFrameWire } from "../src/ipc/frameWire.js";

const dir = mkdtempSync(join(tmpdir(), "plvs-session-"));
function read(name) {
  const bytes = readFileSync(join(dir, name));
  return decodeFrameWire(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function verify(rows) {
  const expected = Array.from({ length: 160 }, (_, i) => i + 1).filter((n) => n !== 103);
  assert.deepEqual(
    rows.map((row) => row.sequence),
    expected
  );
  for (const { sequence, frame, skipped } of rows) {
    const time =
      sequence <= 80 ? (sequence === 65 ? 63 : sequence - 1) * 40 : 3161 + (sequence - 81) * 40;
    assert.equal(frame.timestampMs, time);
    assert.equal(frame.visualHistTick.timestampMs, time);
    assert.equal(skipped, sequence === 104 ? 1 : 0);
    assert.deepEqual(frame.autoChannelRoles, ["L", "R"]);
    assert.deepEqual(frame.peakDb, [sequence === 75 ? -1 : -32, -48]);
    const vectors = frame.visualHistTick.vectorscopeByKey;
    const pair = sequence <= 80 ? "0:1" : "1:0";
    assert.deepEqual(Object.keys(vectors), [pair]);
    assert.deepEqual([...vectors[pair].pairs], [sequence, -0.25]);
  }
}

try {
  execFileSync(
    "cargo",
    ["test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "production_reader_replay"],
    { stdio: "inherit", env: { ...process.env, PLVS_SESSION_TRACE: dir } }
  );
  const healthy = read("healthy");
  assert.equal(healthy.historySequence, 75);
  assert.equal(healthy.peakDb[0], -1);
  for (const name of ["desktop", "observer"]) {
    const recovered = read(name);
    assert.equal(recovered.seq, 121);
    assert.equal(recovered.historySequence, 81);
    assert.equal(recovered.peakDb[0], -32);
  }
  const early = read("early");
  const late = read("late");
  const catchup = read("catchup");
  assert.equal(early.generation, late.generation);
  assert.equal(catchup.generation, late.generation);
  const decode = (page, after = 0, previous = 0) =>
    decodeHistoryRows(page.frames, after, page.sequence, previous, 10000);
  const first = decode(early);
  const resumed = first.concat(decode(catchup, early.sequence, first.at(-1).frame.timestampMs));
  verify(resumed);
  assert.deepEqual(resumed, decode(late));

  // Force the oracle to distinguish a delivery stall from an actual recording gap.
  assert.throws(() => verify(resumed.filter((row) => row.sequence !== 75)), assert.AssertionError);
  assert.throws(() => verify([...first, ...resumed]), assert.AssertionError);
  for (const change of [
    { peakDb: [-1, -48] },
    { visualHistTick: { ...resumed.at(-1).frame.visualHistTick, vectorscopeByKey: {} } },
  ]) {
    const last = resumed.at(-1);
    const corrupt = { ...last, frame: { ...last.frame, ...change } };
    assert.throws(() => verify([...resumed.slice(0, -1), corrupt]), assert.AssertionError);
  }
  const trailing = read("trailing");
  assert.equal(trailing.sequence, 160);
  assert.equal(trailing.processedSequence, 163);
  assert.deepEqual(trailing.bounds, { firstSequence: 1, startMs: 0, endMs: 6321 });
  assert.equal(trailing.frames.length, 0);
  const spectrum = read("spectrum");
  assert.deepEqual(spectrum.bandCentersHz, [100, 200]);
  const pages = prepareHistoryPage(spectrum.pages);
  const [sample] = selectHistoryPage(pages, 5601, 5601);
  assert.deepEqual([...sample.peak], [-100, -4000, -6000, -6400]);
  assert.deepEqual([...sample.values], [-3200, -4000, -6000, -6400]);
  assert.deepEqual(selectHistoryPage(pages, 4041, 4041), []);
  console.log(
    "Production archive replay passed: two readers, 159 records, one internal gap and three trailing losses."
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

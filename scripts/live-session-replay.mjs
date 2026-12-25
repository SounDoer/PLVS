// Cross the native history writer, page encoders and desktop decoders without a GUI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setImmediate } from "node:timers/promises";
import { openLiveReader } from "../src/runtime/liveReader.js";
import { StereoMapModeHistorySlab } from "../src/lib/StereoMapModeHistorySlab.js";
import { FrameIntake } from "../src/lib/FrameIntake.js";
import { loadSnapshot } from "../src/lib/restoreSnapshot.js";
import { frozenPlaybackMax } from "../src/lib/levelMeterPlaybackMax.js";
import { decodeHistoryGap } from "../src/ipc/historyGap.js";
import { prepareHistoryPage, selectHistoryPage } from "../src/hooks/spectrumPage.js";
import { decodeHistoryRows } from "../src/ipc/commands.js";
import { decodeFrameWire } from "../src/ipc/frameWire.js";

const dir = mkdtempSync(join(tmpdir(), "plvs-session-"));
function read(name) {
  const bytes = readFileSync(join(dir, name));
  return decodeFrameWire(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function verifyWaveform(frame, time) {
  assert.equal(frame.waveformBlocks.length, 1);
  const [batch] = frame.waveformBlocks;
  assert.equal(batch.startMs, time - 16);
  assert.equal(batch.blockMs, 256000 / 48000);
  assert.equal(batch.channels, 2);
  assert.deepEqual(
    batch.pairs,
    Float32Array.of(0, 0, 0, 0, -0.125, 0.875, 0, 0, -0.25, 0.25, 0, 0)
  );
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
    if (sequence === 75 || sequence === 90) verifyWaveform(frame, time);
    if (sequence === 75) assert.equal(frame.loudnessHistTick.precisionLimited, 1);
    if (sequence === 81) assert.equal(frame.loudnessHistTick.precisionLimited, 2);
    if (sequence === 90) assert.equal(frame.loudnessHistTick.precisionLimited, 0);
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
  assert.equal(healthy.precisionLimited, 1);
  assert.equal(healthy.peakDb[0], -1);
  for (const name of ["desktop", "observer", "third"]) {
    const recovered = read(name);
    assert.equal(recovered.readerVersion, 1);
    assert.equal(recovered.seq, 121);
    assert.equal(recovered.historySequence, 81);
    assert.equal(recovered.precisionLimited, 2);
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

  // Drive the production desktop intake, including the native repair wire.
  const gap = read("gap");
  const rejected = read("rejected");
  assert.equal(gap.historyProjected, false);
  // The unrequested Spectrum key still exists in the archive at sequence 104.
  const filtered = decodeHistoryGap(rejected, {
    generation: early.generation,
    after: 102,
    before: 105,
  });
  assert.equal(filtered.rows.find((row) => row.sequence === 104).frame.historyProjected, true);
  assert.throws(() =>
    decodeHistoryGap(gap, { generation: early.generation + 1, after: 64, before: 81 })
  );
  // Stop delivery at 64. The same native gap page must supply the rest
  // of a cut at 80 without receiving frame 81 to expose the loss.
  const stalled = new FrameIntake({ live: true, readGap: assert.fail });
  for (const { sequence, frame } of first) {
    stalled.pushFrame(
      { ...frame, historyGeneration: early.generation, historySequence: sequence },
      600,
      48000,
      false,
      1500
    );
  }
  const { source } = await loadSnapshot(
    stalled,
    {
      stamp: { generation: early.generation, revision: 1 },
      position: {
        token: 7,
        firstSequence: 1,
        sequence: 80,
        startMs: 0,
        endMs: 3160,
        sampleRate: 48000,
      },
    },
    ["lr"],
    async (request) => {
      assert.equal(request.after, 64);
      assert.equal(request.before, 81);
      assert.deepEqual(request.frozen, [7, 0, 3160]);
      const repaired = decodeHistoryGap(gap, request);
      verifyWaveform(repaired.rows.find((row) => row.sequence === 75).frame, 74 * 40);
      return repaired;
    },
    new AbortController().signal
  );
  assert.equal(source.playback.length, 80);
  assert.equal(source.playback.timestampAt(64), source.playback.timestampAt(63));
  assert.deepEqual(frozenPlaybackMax(source.playback, source.playback)("peak", 79), [-1, -48]);
  assert.equal(source.spectrumByKey.lr.rowAt(10).dbList[0], -1);
  assert.equal(stalled.livePeakFrames.length, 64);

  // The first range was decoded without a grid. The recovered 16 rows
  // carry the native packed payload and must rebuild all historical modes.
  const recovered = source.stereoMapByKey.pair;
  const reference = new StereoMapModeHistorySlab(16);
  assert.equal(recovered.length, 16);
  for (let i = 0; i < 16; i++) {
    const sequence = 65 + i;
    assert.equal(
      resumed[sequence - 1].frame.visualHistTick.stereoMapByKey.pair.packedV1.length,
      16
    );
    reference.append({
      timestampMs: resumed[sequence - 1].frame.visualHistTick.timestampMs,
      sampleRateHz: 48000,
      bandCentersHz: [100, 200],
      pl: Float32Array.of(1, 1e-5),
      pr: Float32Array.of(1, 0),
      c: Float32Array.of(((sequence % 9) - 4) / 4, 0),
    });
    assert.equal(recovered.timestampAt(i), reference.timestampAt(i));
    for (const mode of ["position", "correlation", "monoLossDb", "msRatioDb"]) {
      const range = { lowerBound: -48, upperBound: 24 };
      assert.deepEqual(
        recovered.rowAt(i).derivedForMode(mode, range),
        reference.rowAt(i).derivedForMode(mode, range)
      );
    }
    assert.deepEqual(recovered.holdAt(i).values, reference.holdAt(i).values);
  }

  // Feed the real observer envelope and its writer pages through the
  // transport-neutral reader, with the first 64 records already published.
  const observer = read("observer");
  assert.equal(observer.readerVersion, 1);
  let deliver;
  const reader = await openLiveReader({
    settings: {
      workspace: { tree: null, panelsById: {}, panelOrder: [] },
      followDesktop: true,
      historyRetentionSec: 60,
    },
    publish() {},
    attach: async (requests, receive) => {
      assert.equal(requests, null);
      deliver = receive;
      return {
        state: {
          readerId: 1,
          version: 1,
          boundary: observer.liveBoundary,
          format: { channels: 2, sampleRate: 48000 },
          history: {
            snapshot: { stamp: { generation: early.generation, revision: 0 }, position: null },
            processedSequence: early.sequence,
          },
        },
        readGap: async (request) =>
          request.after === 0
            ? { through: early.sequence, rows: first }
            : decodeHistoryGap(gap, request),
        ack: async () => {},
        detach: async () => {},
      };
    },
  });
  deliver(observer);
  await setImmediate();
  const resumedView = reader.read();
  assert.equal(resumedView.measurementTimeMs, 3161);
  assert.equal(resumedView.displayAudio.precisionLimited, 2);
  assert.equal(resumedView.intake.getAudioSnap().rowAt(0).precisionLimited, 1);
  assert.equal(resumedView.displayAudio.peakDb[0], -32);
  assert.equal(resumedView.intake.livePeakFrames.length, 1);
  const prefix = resumedView.intake.snapshotPlaybackHistory();
  assert.equal(prefix.length, 81);
  assert.deepEqual(frozenPlaybackMax(prefix, prefix)("peak", 80), [-1, -48]);
  prefix.release();
  await reader.detach();

  const calls = [];
  const intake = new FrameIntake({
    live: true,
    readGap: async (request) => {
      calls.push(request);
      return decodeHistoryGap(request.after === 64 ? gap : rejected, request);
    },
  });
  intake.setRetainedVisualKeys(
    { vectorscope: new Set(["0:1", "1:0"]), spectrum: new Set(["lr"]), stereoMap: new Set() },
    60000
  );
  for (const { frame, sequence } of resumed) {
    if ((sequence > 64 && sequence <= 80) || sequence === 104) continue;
    intake.pushFrame(
      {
        ...frame,
        historyGeneration: early.generation,
        historySequence: sequence,
        historyOffsetMs: 0,
      },
      600,
      48000,
      false,
      1500
    );
    if (sequence === 81 || sequence === 105) await setImmediate();
  }
  assert.deepEqual(
    calls.map(({ after, before, keys }) => [after, before, keys]),
    [
      [64, 81, ["lr"]],
      [102, 105, ["lr"]],
    ]
  );
  const history = intake.snapshotPlaybackHistory();
  assert.equal(history.length, 159);
  assert.equal(intake.livePeakFrames.length, 142);
  assert.equal(intake.getVisualVectorscopeHistByKey("0:1").length, 80);
  assert.equal(intake.getVisualVectorscopeHistByKey("1:0").length, 79);
  assert.equal(intake.getVisualSpectrumHistByKey("lr").rowAt(10).dbList[0], -1);
  const maximum = frozenPlaybackMax(history, history);
  assert.deepEqual(maximum("peak", history.length - 1), [-1, -48]);
  assert.deepEqual(maximum("peak", 63), [-32, -48]);
  assert.equal(history.timestampAt(102), 4081);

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
    "Production archive replay passed: three readers, 159 records, one internal gap and three trailing losses."
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

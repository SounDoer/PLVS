import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeFrameWire } from "../../src/ipc/frameWire.js";
import { buildFileAnalysisReport } from "../../src/lib/fileAnalysisReport.js";
import { CAL_OFFSET_DB } from "../../src/math/stereoMapMath.js";
import { dialogueReference, displayOffset } from "./analysisReference.mjs";
import { spectrumFixtures, stereoFixtures, spatialFixtures } from "./analysisSignals.mjs";
import { evaluate } from "./report.mjs";

const controls = { key: "probe", speedPercent: 0, octaveSmoothing: "off" };

function requests({ kind, pair = [0, 1] }) {
  const [x, y] = pair;
  return {
    spectrum:
      kind === "spectrum"
        ? [{ ...controls, channel: { type: "single", ch: 0 }, view: "combined" }]
        : [],
    vectorscope: kind === "stereo" ? [{ key: "probe", x, y }] : [],
    stereoMap: kind === "stereo" ? [{ ...controls, pair: { first: x, second: y } }] : [],
    spatialFrequency: kind === "spatial",
    spectralWaveform: false,
  };
}

function describe(fixture) {
  const { id, reference, input, checks } = fixture;
  return { id, reference, input, checks };
}

async function readFrame(path) {
  const bytes = await readFile(path);
  return decodeFrameWire(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function maskCase(path) {
  const checks = Object.entries(dialogueReference()).map(([metric, expected]) => ({
    metric,
    expected,
    unit: metric.endsWith("Percent") ? "pp" : metric.endsWith("Lufs") ? "LUFS" : "LU",
    min: expected - 0.01,
    max: expected + 0.01,
  }));
  return {
    id: "dialogue/" + path,
    reference: "90 × 100 ms, −28 / −23 / −18 LUFS, speech in first and last thirds",
    input: { path, detector: "fixed mask" },
    checks,
  };
}

export function createAnalysis() {
  const fixtures = [...spectrumFixtures(), ...stereoFixtures(), ...spatialFixtures()];
  const calibration = {
    id: "calibration",
    reference: "Power density display offset",
    checks: ["rust", "javascript"].map((metric) => ({
      metric,
      expected: displayOffset,
      unit: "dB",
    })),
  };
  const masks = ["live", "file"].map(maskCase);
  return {
    cases: [calibration, ...fixtures.map(describe), ...masks],
    async prepare(dir) {
      const inputs = [];
      for (const [index, fixture] of fixtures.entries()) {
        const {
          signals,
          input: { rate, chunks },
        } = fixture;
        const channels = signals.length;
        const count = chunks.reduce((a, b) => a + b, 0);
        if (!signals.every((signal) => signal.length === count))
          throw new Error("Bad PCM length " + fixture.id);
        const data = new DataView(new ArrayBuffer(count * channels * 4));
        for (let frame = 0; frame < count; frame++) {
          for (let c = 0; c < channels; c++)
            data.setFloat32(4 * (frame * channels + c), signals[c][frame], true);
        }
        await writeFile(join(dir, index + ".f32"), data);
        inputs.push({ channels, rate, chunks, requests: requests(fixture) });
      }
      await writeFile(join(dir, "inputs.json"), JSON.stringify(inputs));
    },
    async judge(dir, data) {
      const rows = [evaluate(calibration, { rust: data.calibrationDb, javascript: CAL_OFFSET_DB })];
      for (const [index, fixture] of fixtures.entries()) {
        try {
          const base = join(dir, String(index));
          const last = await readFrame(base + ".last");
          const first = fixture.input.chunks.length > 1 ? await readFrame(base + ".first") : last;
          if (last.bandGridId !== first.bandGridId)
            throw new Error("Grid changed within " + fixture.id);
          const values = fixture.measure(last, first);
          rows.push(evaluate(describe(fixture), values, fixture.input));
        } catch (error) {
          console.error(fixture.id, error.message);
          rows.push({
            id: fixture.id,
            status: "blocked",
            reason: "Missing or invalid frame for " + fixture.id,
            checks: [],
          });
        }
      }
      for (const item of masks) {
        const report = buildFileAnalysisReport({
          state: "complete",
          analysisSettings: { dialogue: { enabled: true } },
          summary: data[item.input.path],
        });
        rows.push(evaluate(item, report.summary, item.input));
      }
      return rows;
    },
  };
}

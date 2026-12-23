import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { applyBandGrid } from "../../src/lib/tauriFrameApply.js";
import { decodeFrameWire } from "../../src/ipc/frameWire.js";
import { displaySignals, writeSignals } from "./displaySignals.mjs";
import { waveformCases } from "./displayWaveform.mjs";
import { spectrogramCases } from "./displaySpectrogram.mjs";
import { statsCases } from "./displayStats.mjs";
import { evaluate } from "./report.mjs";

async function frames(dir, id, path, count) {
  const cache = {};
  const result = [];
  for (let i = 0; i < count; i++) {
    const bytes = await readFile(join(dir, id + "." + path + "." + i));
    const frame = decodeFrameWire(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    );
    result.push(applyBandGrid(frame, cache));
  }
  return result;
}

export function createDisplay() {
  const signals = displaySignals();
  const fixtures = [...waveformCases(signals), ...spectrogramCases(), ...statsCases(signals)];
  const cases = fixtures.map(({ id, input, reference, checks }) => ({
    id,
    input,
    reference,
    checks,
  }));
  return {
    cases,
    prepare: (dir) => writeSignals(dir, signals),
    async judge(dir, data) {
      const observations = {};
      for (const id of Object.keys(signals)) {
        try {
          const { decoded, live: raw, fileFrames, summary } = data[id];
          if (decoded * 2 !== signals[id].length || !fileFrames || raw.at(-1).samples !== decoded)
            throw new Error("Incomplete observation window");
          const live = await frames(dir, id, "live", raw.length);
          const file = await frames(dir, id, "file", fileFrames);
          observations[id] = { decoded, live, raw, file, summary };
        } catch (error) {
          console.error(id, error.message);
        }
      }
      return fixtures.map((fixture, i) => {
        try {
          return evaluate(cases[i], fixture.measure(observations), fixture.input);
        } catch (error) {
          console.error(fixture.id, error.message);
          return {
            id: fixture.id,
            status: "blocked",
            reason: "Missing or invalid observation for " + fixture.id,
            checks: [],
          };
        }
      });
    },
  };
}

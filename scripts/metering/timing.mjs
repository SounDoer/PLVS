import { spawnSync } from "node:child_process";
import process from "node:process";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { withFileAnalysisSidecars } from "../file-analysis-sidecars.mjs";
import { media, officialCases } from "./cases.mjs";
import { loadMembers } from "./official.mjs";
import { evaluate } from "./report.mjs";

// EBU Tech 3341 v4 Table 1, original 48 kHz stereo sequences. Live maxima
// are cumulative. In 11 and 14 the level rises by 1 LU in each segment,
// so the maximum at each segment end must reflect that segment's tone.
const sequences = [
  { number: 9, ticks: 150, field: "S", start: 30 },
  { number: 11, ticks: 1200, field: "Max S", segment: 60 },
  { number: 12, ticks: 100, field: "M", start: 10 },
  { number: 14, ticks: 160, field: "Max M", segment: 8 },
];

const columns = ["time", "M", "S", "Max M", "Max S"];

export const timingCases = sequences.flatMap((seq) => {
  const signal = officialCases.find((item) => item.id === "3341/" + seq.number);
  const checks = [{ metric: "timeline", expected: "complete" }];
  for (let tick = seq.start ?? seq.segment; tick <= seq.ticks; tick += seq.segment ?? 1) {
    const expected = seq.segment ? -38 + (tick / seq.segment - 1) : -23;
    checks.push({
      metric: `${seq.field} @ ${tick * 100} ms`,
      unit: "LUFS",
      tick,
      expected,
      min: expected - 0.1,
      max: expected + 0.1,
    });
  }
  return ["live", "file"].map((path) => ({
    ...seq,
    id: signal.id + "/" + path,
    name: signal.name,
    reference: signal.reference,
    source: "ebu",
    path,
    checks,
  }));
});

export async function decodeTiming(mediaDir, tmp) {
  const members = await loadMembers(mediaDir, media.ebu, timingCases);
  await withFileAnalysisSidecars("plvs-timing-", async (dir) => {
    const ffmpeg = join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    for (const { number, name, ticks } of timingCases.filter((item) => item.path === "live")) {
      if (!members[name]) throw new Error("Missing EBU signal " + name);
      const file = join(tmp, number + ".f32");
      const result = spawnSync(ffmpeg, ["-v", "error", "-i", "pipe:0", "-f", "f32le", file], {
        input: members[name],
      });
      if (result.error) throw result.error;
      if (result.status !== 0 || (await stat(file)).size !== ticks * 4800 * 2 * 4)
        throw new Error("Could not decode the complete signal " + name);
    }
  });
}

export function judgeTiming(item, blocks) {
  const values = { timeline: "complete" };
  for (let index = 0; index < Math.max(item.ticks, blocks.length); index++) {
    const expected = (index + 1) * 100;
    const observed = blocks[index]?.[0];
    if (index >= item.ticks || observed !== expected) {
      values.timeline =
        index >= item.ticks
          ? `extra checkpoint at ${observed} ms`
          : `expected ${expected} ms, received ${observed ?? "no checkpoint"}`;
      break;
    }
  }
  const index = columns.indexOf(item.field);
  for (const { metric, tick } of item.checks.slice(1)) values[metric] = blocks[tick - 1]?.[index];
  return evaluate(item, values, {
    sampleRateHz: 48000,
    channels: 2,
    durationMs: item.ticks * 100,
    stepMs: 100,
  });
}

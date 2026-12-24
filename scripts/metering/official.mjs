import { spawnSync } from "node:child_process";
import process from "node:process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { harnessArgs, locateHarness } from "../capture-rig.mjs";
import { withFileAnalysisSidecars } from "../file-analysis-sidecars.mjs";
import { media, officialCases, quickCases } from "./cases.mjs";
import { evaluate } from "./report.mjs";

export function checkHash(bytes, asset) {
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256)
    throw new Error("SHA-256 mismatch for " + asset.file);
}

export function analyze(harness, path, decoderDir, run = spawnSync) {
  const result = run(harness, harnessArgs(["analyze", path, "--json"]), {
    encoding: "utf8",
    env: { ...process.env, PLVS_FFMPEG_DIR: decoderDir },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not analyze ${path}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  const { summary, source } = JSON.parse(result.stdout);
  if (
    !Number.isSafeInteger(source.durationMs) ||
    source.durationMs <= 0 ||
    !summary.channelPeaks.length
  )
    throw new Error("Empty decoded audio window");
  // The probe and File summary both round to the nearest millisecond for these WAVs.
  if (summary.durationMs !== source.durationMs)
    throw new Error(
      `Unexpected decoded duration ${summary.durationMs} ms, expected ${source.durationMs} ms`
    );
  if (
    !Number.isSafeInteger(source.selectedTrack.channels) ||
    source.selectedTrack.channels !== summary.channelPeaks.length ||
    summary.channelPeaks.some(
      (peak) => peak?.samplePeakMaxDb !== null && !Number.isFinite(peak?.samplePeakMaxDb)
    ) ||
    (summary.channelCount !== undefined && summary.channelCount !== summary.channelPeaks.length)
  )
    throw new Error("Incomplete channel peaks for decoded track");
  const active = summary.channelPeaks.filter((peak) => Number.isFinite(peak.samplePeakMaxDb));
  const { sampleRateHz, channels, channelLayout, sampleFormat, bitsPerSample } =
    source.selectedTrack;
  return {
    input: {
      sampleRateHz,
      channels,
      channelLayout,
      sampleFormat,
      bitsPerSample,
      durationMs: source.durationMs,
      decodedDurationMs: summary.durationMs,
    },
    values: {
      ...summary,
      active: active.map((peak) => peak.label).join(","),
      audible: active.length,
    },
  };
}

export async function loadMembers(mediaDir, asset, items, quick = false) {
  const bytes = await readFile(join(mediaDir, asset.file));
  if (!quick) checkHash(bytes, asset);
  if (asset.file.endsWith(".wav")) return { [items[0].name]: bytes };
  const names = new Set(items.map((item) => item.name));
  return unzipSync(bytes, { filter: ({ name }) => names.has(name) });
}

export async function measureOfficial(mediaDir, { quick = false } = {}) {
  const harness = locateHarness();
  const cases = quick ? quickCases : officialCases;
  return withFileAnalysisSidecars("plvs-official-audio-", async (directory) => {
    const rows = [];
    for (const [source, asset] of Object.entries(media)) {
      const items = cases.filter((item) => item.source === source);
      let members;
      try {
        members = await loadMembers(mediaDir, asset, items, quick);
      } catch (error) {
        if (quick) throw error;
        console.error(error.message);
        const reason =
          error.code === "ENOENT" ? "Missing " + asset.file : "Cannot verify " + asset.file;
        for (const { id } of items)
          rows.push({ id, source, status: "blocked", reason, checks: [] });
        continue;
      }
      for (const item of items) {
        try {
          if (!members[item.name]) throw new Error("Missing " + item.name + " in " + asset.file);
          const path = join(directory, source === "adm" ? "adm.wav" : item.name);
          await writeFile(path, members[item.name]);
          const { values, input } = analyze(harness, path, directory);
          rows.push(evaluate(item, values, input));
        } catch (error) {
          if (quick) throw error;
          console.error(error.message);
          rows.push({
            id: item.id,
            source,
            status: "blocked",
            reason: "Cannot read or analyze " + item.name,
            checks: [],
          });
        }
      }
    }
    return rows;
  });
}

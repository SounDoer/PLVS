import { readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  desktopContract,
  MAX_SAMPLE_GAP_SECONDS,
  desktopStorageSample,
  desktopStorageStats,
  DESKTOP_STORAGE_FIELDS,
  DESKTOP_SOAK_INTERVAL_SECONDS,
  desktopMemorySummary,
} from "./soak-desktop.mjs";
import { SOAK_PROFILES } from "./soak-profiles.mjs";

const BASELINES = fileURLToPath(new URL("../fixtures/desktop-soak-baselines/", import.meta.url));

function assertComplete(recording) {
  const { meta, samples } = recording;
  if (
    meta.contract !== desktopContract(meta.seconds, meta.layout?.historyRetentionSec) ||
    meta.scenario !== "default" ||
    !Object.values(SOAK_PROFILES).some(
      (profile) =>
        profile.seconds === meta.seconds &&
        profile.historyRetentionSec === meta.layout?.historyRetentionSec
    ) ||
    meta.every !== DESKTOP_SOAK_INTERVAL_SECONDS ||
    !/^[0-9a-f]{40}$/.test(meta.commit) ||
    !["darwin", "linux", "win32"].includes(meta.platform) ||
    meta.layout?.panelIds?.length !== 9 ||
    meta.layout.visibleSeconds !== 60 ||
    samples[0]?.t > meta.every ||
    samples.at(-1)?.t < meta.seconds ||
    samples.at(-1)?.t > meta.seconds + MAX_SAMPLE_GAP_SECONDS ||
    samples.length < meta.seconds / MAX_SAMPLE_GAP_SECONDS ||
    samples.some(
      ({ t, rendererRssMiB, hostRssMiB }, index) =>
        ![t, rendererRssMiB, hostRssMiB].every(Number.isFinite) ||
        rendererRssMiB <= 0 ||
        hostRssMiB <= 0 ||
        (index && (t <= samples[index - 1].t || t - samples[index - 1].t > MAX_SAMPLE_GAP_SECONDS))
    )
  ) {
    throw new Error(
      "Desktop baseline needs a complete supported default stereo run with attributable RSS."
    );
  }
  return recording;
}

export function sanitizeDesktopRecording(result, rows, { requireComplete = true } = {}) {
  const { meta, summary } = result;
  const metadata = rows.filter(({ type }) => type === "meta");
  const summaries = rows.filter(({ type }) => type === "summary");
  if (
    metadata.length !== 1 ||
    summaries.length !== 1 ||
    !isDeepStrictEqual(metadata[0], meta) ||
    !isDeepStrictEqual(summaries[0], { type: "summary", ...summary })
  ) {
    throw new Error("The JSONL metadata and final summary must match result.json.");
  }
  if (
    summary.uiDroppedFrames !== 0 ||
    summary.audioDroppedChunks !== 0 ||
    rows.some(({ type }) => type === "failure")
  ) {
    throw new Error("A failed desktop run cannot become a baseline.");
  }
  const {
    contract,
    commit,
    platform,
    arch,
    osRelease,
    surface,
    rigRevision,
    runId,
    runAttempt,
    scenario,
    seconds,
    every,
    layout,
  } = meta;
  const rawSamples = rows.filter(({ type }) => type === "sample");
  if (
    rawSamples.length !== summary.sampleCount ||
    !isDeepStrictEqual(desktopMemorySummary(rawSamples, meta.seconds), summary.memory)
  ) {
    throw new Error("The raw sample count and memory readings must match the reported summary.");
  }
  const samples = rawSamples.map(desktopStorageSample);
  if (
    summary.storage &&
    !isDeepStrictEqual(desktopStorageStats(samples, seconds), summary.storage)
  ) {
    throw new Error("The raw samples must match the storage report.");
  }
  const recording = {
    meta: {
      contract,
      commit,
      platform,
      arch,
      osRelease,
      surface,
      rigRevision,
      runId,
      runAttempt,
      scenario,
      seconds,
      every,
      layout,
    },
    samples,
  };
  return requireComplete ? assertComplete(recording) : recording;
}

export function matchesDesktopBaseline(left, right) {
  return (
    [
      "contract",
      "platform",
      "arch",
      "osRelease",
      "surface",
      "rigRevision",
      "scenario",
      "seconds",
      "every",
    ].every((key) => left[key] === right[key]) && isDeepStrictEqual(left.layout, right.layout)
  );
}

function stats({ meta, samples }) {
  return desktopStorageStats(samples, meta.seconds);
}

export function desktopReport(run, references, qualityGap, summary) {
  const current = stats(run);
  const retention = run.meta.layout?.historyRetentionSec;
  const lines = [
    "### Desktop Soak",
    "",
    `${run.meta.seconds / 3600} h run, ${Number.isFinite(retention) ? retention / 60 + " min history" : "history unavailable"}. ` +
      (qualityGap ?? `${references.length} matching reviewed runs. Comparisons are diagnostic.`),
    "",
    `UI frame drops: ${summary.uiDroppedFrames}. Audio chunk drops: ${summary.audioDroppedChunks}. Stereo checks in one Live session: ${summary.signalChecks ?? "Unavailable"}.`,
  ];
  for (const [key, label] of Object.entries(DESKTOP_STORAGE_FIELDS)) {
    const data = current[key];
    lines.push(
      "",
      `#### ${label}`,
      "",
      `${data.missing} unavailable samples.`,
      "",
      "| Measurement | Current | Reviewed range |",
      "| --- | ---: | ---: |"
    );
    const compare = (title, read, precision = 1) => {
      const values = references.map((ref) => read(ref[key])).filter(Number.isFinite);
      const range = values.length
        ? `${Math.min(...values).toFixed(precision)}–${Math.max(...values).toFixed(precision)} (n=${values.length})`
        : "No matching reference";
      lines.push(`| ${title} | ${read(data)?.toFixed(precision) ?? "Unavailable"} | ${range} |`);
    };
    for (const second of Object.keys(data.checkpoints))
      compare(`${Number(second) / 60} min (MiB)`, (entry) => entry.checkpoints[second]);
    compare("Peak (MiB)", (entry) => entry.peak);
    compare("Hour 2 (MiB/min)", (entry) => entry.hourTwoMiBPerMin, 3);
  }
  return [...lines, ""].join("\n");
}

async function main() {
  const [command, directoryFlag, directory, outFlag, out] = process.argv.slice(2);
  if (
    !["compare", "prepare"].includes(command) ||
    directoryFlag !== "--run-dir" ||
    !directory ||
    (command === "prepare" && (outFlag !== "--out" || !out))
  ) {
    throw new Error(
      "Usage: node scripts/desktop-soak-baselines.mjs compare|prepare --run-dir DIR [--out reviewed-baseline.json.gz]"
    );
  }
  const result = JSON.parse(await readFile(join(directory, "result.json"), "utf8"));
  const sampleFile = result.meta?.sampleFile;
  if (
    typeof sampleFile !== "string" ||
    sampleFile !== basename(sampleFile) ||
    !sampleFile.endsWith(".jsonl")
  ) {
    throw new Error("The desktop result does not name a local JSONL sample file.");
  }
  const raw = (await readFile(join(directory, sampleFile), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const run = sanitizeDesktopRecording(result, raw, { requireComplete: command === "prepare" });
  if (command === "prepare") {
    if (!run.meta.runId || !run.meta.runAttempt)
      throw new Error("Use a reviewed Actions artifact to prepare a reference.");
    await writeFile(resolve(out), gzipSync(JSON.stringify(run) + "\n"), { flag: "wx" });
    return;
  }
  let qualityGap = null;
  try {
    assertComplete(run);
  } catch (error) {
    qualityGap = error.message;
  }
  const files = (await readdir(BASELINES)).filter((name) => name.endsWith(".json.gz"));
  const references = [];
  for (const file of qualityGap ? [] : files) {
    try {
      const reference = JSON.parse(gunzipSync(await readFile(join(BASELINES, file))));
      if (
        matchesDesktopBaseline(run.meta, reference.meta) &&
        !(
          run.meta.runId === reference.meta.runId &&
          run.meta.runAttempt === reference.meta.runAttempt
        )
      ) {
        references.push(stats(assertComplete(reference)));
      }
    } catch (error) {
      console.warn(`Skipping unusable desktop soak reference ${file}: ${error.message}`);
    }
  }
  const report = desktopReport(run, references, qualityGap, result.summary);
  await writeFile(join(directory, "comparison.md"), report);
  const series = run.samples.map(
    ({ t, rendererRssMiB, hostRssMiB, historyMiB }) =>
      `${t},${rendererRssMiB ?? ""},${hostRssMiB ?? ""},${historyMiB ?? ""}`
  );
  await writeFile(
    join(directory, "memory.csv"),
    ["elapsed_seconds,renderer_rss_mib,host_rss_mib,history_mib", ...series, ""].join("\n")
  );
  console.log(report);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

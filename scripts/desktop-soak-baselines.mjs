import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  DESKTOP_SOAK_CONTRACT,
  DESKTOP_SOAK_INTERVAL_SECONDS,
  DESKTOP_SOAK_SECONDS,
  desktopMemorySummary,
} from "./soak-desktop.mjs";

const BASELINES = fileURLToPath(new URL("../fixtures/desktop-soak-baselines/", import.meta.url));
const MAX_SAMPLE_GAP_SECONDS = 10;

function assertComplete(recording) {
  const { meta, samples } = recording;
  if (
    meta.contract !== DESKTOP_SOAK_CONTRACT ||
    meta.scenario !== "default" ||
    meta.seconds !== DESKTOP_SOAK_SECONDS ||
    meta.every !== DESKTOP_SOAK_INTERVAL_SECONDS ||
    !/^[0-9a-f]{40}$/.test(meta.commit) ||
    !["darwin", "linux", "win32"].includes(meta.platform) ||
    meta.layout?.panelIds?.length !== 9 ||
    meta.layout.historyRetentionSec !== DESKTOP_SOAK_SECONDS ||
    meta.layout.visibleSeconds !== 60 ||
    samples[0]?.t > meta.every ||
    samples.at(-1)?.t < meta.seconds ||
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
      "Desktop baseline needs a complete four-hour default stereo run with attributable RSS."
    );
  }
  return recording;
}

export function sanitizeDesktopRecording(result, rows) {
  const { meta, summary } = result;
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
    rigRevision,
    runId,
    runAttempt,
    scenario,
    seconds,
    every,
    layout,
  } = meta;
  const samples = rows
    .filter(({ type }) => type === "sample")
    .map((sample) => {
      const { end } = desktopMemorySummary([sample], sample.t);
      return { t: sample.t, rendererRssMiB: end.rendererRssMiB, hostRssMiB: end.hostRssMiB };
    });
  return assertComplete({
    meta: {
      contract,
      commit,
      platform,
      arch,
      osRelease,
      rigRevision,
      runId,
      runAttempt,
      scenario,
      seconds,
      every,
      layout,
    },
    samples,
  });
}

function matches(left, right) {
  return (
    [
      "contract",
      "platform",
      "arch",
      "osRelease",
      "rigRevision",
      "scenario",
      "seconds",
      "every",
    ].every((key) => left[key] === right[key]) &&
    left.layout.panelIds.join() === right.layout.panelIds.join()
  );
}

function stats({ samples }) {
  return {
    "1 hour": samples.find(({ t }) => t >= 3600).rendererRssMiB,
    "4 hours": samples.find(({ t }) => t >= DESKTOP_SOAK_SECONDS).rendererRssMiB,
    Peak: samples.reduce((peak, sample) => Math.max(peak, sample.rendererRssMiB), 0),
  };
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
  const raw = (await readFile(join(directory, "samples.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const run = sanitizeDesktopRecording(result, raw);
  if (command === "prepare") {
    if (!run.meta.runId || !run.meta.runAttempt)
      throw new Error("Use a reviewed Actions artifact to prepare a reference.");
    await writeFile(resolve(out), gzipSync(JSON.stringify(run) + "\n"), { flag: "wx" });
    return;
  }
  const files = (await readdir(BASELINES)).filter((name) => name.endsWith(".json.gz"));
  const references = [];
  for (const file of files) {
    const reference = assertComplete(JSON.parse(gunzipSync(await readFile(join(BASELINES, file)))));
    if (
      matches(run.meta, reference.meta) &&
      !(
        run.meta.runId === reference.meta.runId && run.meta.runAttempt === reference.meta.runAttempt
      )
    ) {
      references.push(stats(reference));
    }
  }
  const comparisons = Object.entries(stats(run)).map(([name, current]) => {
    const values = references.map((reference) => reference[name]);
    const range = values.length
      ? `${Math.min(...values).toFixed(1)}–${Math.max(...values).toFixed(1)}`
      : "No matching reference";
    return `| ${name} | ${current.toFixed(1)} | ${range} |`;
  });
  const report = [
    "### Renderer resident memory",
    "",
    "| Time | Current (MiB) | Reviewed range (MiB) |",
    "| --- | ---: | ---: |",
    ...comparisons,
    "",
    `${references.length} matching reviewed runs. Memory comparisons are diagnostic.`,
    "",
  ].join("\n");
  await writeFile(join(directory, "comparison.md"), report);
  const series = run.samples.map(
    ({ t, rendererRssMiB, hostRssMiB }) => `${t},${rendererRssMiB},${hostRssMiB}`
  );
  await writeFile(
    join(directory, "memory.csv"),
    ["elapsed_seconds,renderer_rss_mib,host_rss_mib", ...series, ""].join("\n")
  );
  console.log(report);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

#!/usr/bin/env node

import process from "node:process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { harnessArgs, locateHarness, runCli } from "./capture-rig.mjs";
import { generateDialogueBenchmarkFixtures } from "./dialogue-benchmark-fixtures.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT_ROOT = join(ROOT, "artifacts/dialogue-benchmark");
const formatScore = (value) => (Number.isFinite(value) ? value.toFixed(3) : "—");

export function aggregateDialogueBenchmark(report) {
  const groups = new Map();
  for (const run of report.runs) {
    const key = `${run.engine}\0${run.fusion}`;
    const group = groups.get(key) ?? {
      engine: run.engine,
      fusion: run.fusion,
      truePositiveBlocks: 0,
      falsePositiveBlocks: 0,
      falseNegativeBlocks: 0,
      trueNegativeBlocks: 0,
      dialogueLoudnessAbsoluteErrors: [],
      loudnessToDialogueRatioAbsoluteErrors: [],
      coverageAbsoluteErrors: [],
      dialogueRangeAbsoluteErrors: [],
      boundaryErrors: [],
      readinessExcludedDurations: [],
      realtimeFactors: [],
    };
    for (const field of [
      "truePositiveBlocks",
      "falsePositiveBlocks",
      "falseNegativeBlocks",
      "trueNegativeBlocks",
    ]) {
      group[field] += run.confusion[field];
    }
    if (Number.isFinite(run.metrics.dialogueLoudnessErrorLu)) {
      group.dialogueLoudnessAbsoluteErrors.push(Math.abs(run.metrics.dialogueLoudnessErrorLu));
    }
    if (Number.isFinite(run.metrics.loudnessToDialogueRatioErrorLu)) {
      group.loudnessToDialogueRatioAbsoluteErrors.push(
        Math.abs(run.metrics.loudnessToDialogueRatioErrorLu)
      );
    }
    if (Number.isFinite(run.metrics.dialogueCoverageErrorPercentagePoints)) {
      group.coverageAbsoluteErrors.push(
        Math.abs(run.metrics.dialogueCoverageErrorPercentagePoints)
      );
    }
    if (Number.isFinite(run.metrics.dialogueRangeErrorLu)) {
      group.dialogueRangeAbsoluteErrors.push(Math.abs(run.metrics.dialogueRangeErrorLu));
    }
    if (Number.isFinite(run.meanBoundaryErrorMs)) {
      group.boundaryErrors.push(run.meanBoundaryErrorMs);
    }
    group.readinessExcludedDurations.push(run.readinessExcludedMs);
    group.realtimeFactors.push(run.realtimeFactor);
    groups.set(key, group);
  }
  const mean = (values) =>
    values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  return [...groups.values()].map((group) => {
    const precision =
      group.truePositiveBlocks / (group.truePositiveBlocks + group.falsePositiveBlocks);
    const recall =
      group.truePositiveBlocks / (group.truePositiveBlocks + group.falseNegativeBlocks);
    return {
      engine: group.engine,
      fusion: group.fusion,
      precision,
      recall,
      f1: precision === 0 && recall === 0 ? 0 : (2 * precision * recall) / (precision + recall),
      falsePositiveDurationMs: group.falsePositiveBlocks * report.blockDurationMs,
      falseNegativeDurationMs: group.falseNegativeBlocks * report.blockDurationMs,
      meanBoundaryErrorMs: mean(group.boundaryErrors),
      meanAbsoluteDialogueLoudnessErrorLu: mean(group.dialogueLoudnessAbsoluteErrors),
      meanAbsoluteLoudnessToDialogueRatioErrorLu: mean(group.loudnessToDialogueRatioAbsoluteErrors),
      meanAbsoluteCoverageErrorPercentagePoints: mean(group.coverageAbsoluteErrors),
      meanAbsoluteDialogueRangeErrorLu: mean(group.dialogueRangeAbsoluteErrors),
      meanReadinessExcludedMs: mean(group.readinessExcludedDurations),
      meanRealtimeFactor: mean(group.realtimeFactors),
    };
  });
}

export function renderDialogueBenchmarkSummary(report) {
  const rows = aggregateDialogueBenchmark(report).sort(
    (left, right) => right.f1 - left.f1 || left.engine.localeCompare(right.engine)
  );
  const lines = [
    "# Dialogue benchmark summary",
    "",
    `Corpus: \`${report.corpusId}\`  `,
    `Manifest SHA-256: \`${report.corpusManifestSha256}\`  `,
    `Block duration: ${report.blockDurationMs} ms`,
    "",
    "| Engine | Fusion | F1 | Precision | Recall | FP ms | FN ms | Boundary ms | DL err | LDR err | Coverage err | Range err | Readiness ms | RTF |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.engine} | ${row.fusion} | ${formatScore(row.f1)} | ${formatScore(row.precision)} | ${formatScore(row.recall)} | ${row.falsePositiveDurationMs} | ${row.falseNegativeDurationMs} | ${row.meanBoundaryErrorMs?.toFixed(0) ?? "—"} | ${row.meanAbsoluteDialogueLoudnessErrorLu?.toFixed(2) ?? "—"} LU | ${row.meanAbsoluteLoudnessToDialogueRatioErrorLu?.toFixed(2) ?? "—"} LU | ${row.meanAbsoluteCoverageErrorPercentagePoints?.toFixed(1) ?? "—"} pp | ${row.meanAbsoluteDialogueRangeErrorLu?.toFixed(2) ?? "—"} LU | ${row.meanReadinessExcludedMs?.toFixed(0) ?? "—"} | ${row.meanRealtimeFactor.toFixed(3)} |`
    );
  }
  lines.push(
    "",
    "## Individual scenes",
    "",
    "| Scene | Engine | Fusion | F1 | Precision | Recall | FP ms | FN ms | Boundary ms |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const run of report.runs) {
    lines.push(
      `| ${run.caseId} | ${run.engine} | ${run.fusion} | ${formatScore(run.f1)} | ${formatScore(run.precision)} | ${formatScore(run.recall)} | ${run.falsePositiveDurationMs} | ${run.falseNegativeDurationMs} | ${run.meanBoundaryErrorMs?.toFixed(0) ?? "—"} |`
    );
  }
  return `${lines.join("\n")}\n`;
}

export function parseDialogueBenchmarkArgs(args) {
  if (args.includes("--disjoint")) {
    if (args.length !== 1) throw new Error("--disjoint must be used alone");
    return { disjoint: true };
  }
  let manifestPath = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--manifest") {
      throw new Error(`Unknown dialogue benchmark option: ${args[index]}`);
    }
    manifestPath = resolve(args[index + 1] ?? "");
    if (!args[index + 1]) throw new Error("--manifest requires a path");
    index += 1;
  }
  return { manifestPath };
}

export function verifyDisjointRuns(corpus, report) {
  const pairs = new Set();
  const engines = report.engines.map(({ id }) => id);
  if (
    report.corpusId !== corpus.corpusId ||
    report.corpusManifestSha256 !== corpus.manifestSha256 ||
    engines.length !== 2 ||
    new Set(engines).size !== 2 ||
    corpus.cases.length !== 4
  )
    throw new Error("Unexpected dialogue corpus or engines");
  for (const engine of engines) {
    for (const fusion of [
      "average-all-channels-v1",
      "non-lfe-energy-weighted-v1",
      "independent-non-lfe-max-v1",
      "center-priority-fallback-v1",
    ]) {
      for (const scene of corpus.cases) pairs.add([scene.id, engine, fusion].join("/"));
    }
  }
  for (const run of report.runs) {
    if (
      !pairs.delete([run.caseId, run.engine, run.fusion].join("/")) ||
      !(run.evaluatedDurationMs > 0)
    )
      throw new Error("Unexpected, duplicate or empty dialogue result for " + run.caseId);
    const scene = corpus.cases.find((item) => item.id === run.caseId);
    const validMs = scene.validSpansMs.reduce((sum, [start, end]) => sum + end - start, 0);
    const counts = [
      "truePositiveBlocks",
      "trueNegativeBlocks",
      "falsePositiveBlocks",
      "falseNegativeBlocks",
    ].map((key) => run.confusion?.[key]);
    if (
      report.blockDurationMs !== 100 ||
      run.audioDurationMs !== scene.durationMs ||
      !Number.isSafeInteger(run.readinessExcludedMs) ||
      run.readinessExcludedMs < 0 ||
      run.evaluatedDurationMs + run.readinessExcludedMs !== validMs ||
      !counts.every((n) => Number.isSafeInteger(n) && n >= 0) ||
      counts.reduce((sum, n) => sum + n, 0) * report.blockDurationMs !== run.evaluatedDurationMs
    )
      throw new Error("Incomplete dialogue evaluation for " + run.caseId);
  }
  if (pairs.size) throw new Error("Missing dialogue runs for " + [...pairs].join(", "));
}

function isWithinRepository(path) {
  const pathFromRoot = relative(ROOT, path);
  return pathFromRoot === "" || (!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot));
}

export async function runDialogueBenchmark({ manifestPath = null, disjoint = false } = {}) {
  if (disjoint && manifestPath) throw new Error("--disjoint must be used alone");
  const root = disjoint ? join(ARTIFACT_ROOT, "disjoint") : ARTIFACT_ROOT;
  const resultPath = join(root, "results.json");
  const summaryPath = join(root, "summary.md");
  let corpus;
  if (manifestPath) {
    manifestPath = resolve(manifestPath);
    if (isWithinRepository(manifestPath)) {
      throw new Error("A local programme manifest must stay outside the repository.");
    }
    corpus = JSON.parse(await readFile(manifestPath, "utf8"));
  } else {
    corpus = await generateDialogueBenchmarkFixtures({
      disjoint,
      outputRoot: join(root, "corpus"),
    });
    manifestPath = join(root, "corpus/manifest.resolved.json");
  }
  const harness = locateHarness();
  await mkdir(root, { recursive: true });
  const result = runCli(
    harness,
    harnessArgs(["dialogue-benchmark", "--manifest", manifestPath, "--out", resultPath])
  );
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `Dialogue benchmark exited ${result.status}.`);
  }
  const report = JSON.parse(await readFile(resultPath, "utf8"));
  if (disjoint) verifyDisjointRuns(corpus, report);
  const summary = renderDialogueBenchmarkSummary(report);
  await writeFile(summaryPath, summary);
  process.stdout.write(
    `${JSON.stringify({ corpusId: corpus.corpusId, resultPath, summaryPath }, null, 2)}\n`
  );
  process.stdout.write(summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await runDialogueBenchmark(parseDialogueBenchmarkArgs(process.argv.slice(2)));
}

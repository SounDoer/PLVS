import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const probes = [
  {
    file: "src/transfer/portablePreset.js",
    from: "raw.panelOpacityPercent > 100",
    to: "raw.panelOpacityPercent > 101",
    detector: "rejects panelOpacityPercent 101",
  },
  {
    file: "src/lib/loudnessProfileEvaluate.js",
    from: "statReadingValue(metricId, sample.values?.[metricId])",
    to: "sample.values?.[metricId]",
    detector: "judges integrated at the precision shown in Stats (0)",
  },
  {
    file: "src/persistence/multiInstanceBackend.js",
    from: "hasPendingDelete(keys[index]) ? index + 1 : index",
    to: "index + 1",
    detector: "retries the failed write and any later queued domains after a conflict",
  },
];

export function verdict(report, code, detector, control) {
  const cases = report.testResults.flatMap((file) => file.assertionResults);
  const target = cases.filter((test) => test.title === detector);
  if (
    target.length !== 1 ||
    report.testResults.length !== 1 ||
    cases.some((t) => !["passed", "failed"].includes(t.status))
  )
    return "inconclusive";
  const failures = cases.filter((test) => test.status === "failed");
  if (code === 0 && report.success && !failures.length) return control ? "control" : "survived";
  if (
    !control &&
    code === 1 &&
    !report.success &&
    target[0].status === "failed" &&
    failures.every(
      (t) =>
        t.failureMessages.length > 0 &&
        t.failureMessages.every((message) => message.startsWith("AssertionError:"))
    )
  )
    return "detected";
  return "inconclusive";
}

function run(probe, index, dir) {
  const control = index === -1;
  const output = join(dir, control ? "clean.json" : "modified-" + index + ".json");
  const test = probe.file.replace(/\.js$/, ".test.js");
  const result = spawnSync(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      "scripts/mutation.config.mjs",
      test,
      "--reporter=json",
      "--outputFile=" + output,
    ],
    {
      env: { ...process.env, PLVS_MUTATION_INDEX: String(index) },
      timeout: 60000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (result.error) throw result.error;
  if (!existsSync(output))
    throw new Error("Missing test report for " + test + "\n" + result.stderr + result.stdout);
  if (!control && !result.stdout.includes("Applied test mutation to " + probe.file))
    throw new Error(
      "No confirmed transform for " + probe.file + "\n" + result.stdout + result.stderr
    );
  const report = JSON.parse(readFileSync(output, "utf8"));
  const outcome = verdict(report, result.status, probe.detector, control);
  console.log(probe.file, probe.detector, outcome);
  if (outcome !== (control ? "control" : "detected")) {
    console.error(
      JSON.stringify(
        report.testResults.map((t) => [
          t.message,
          t.assertionResults.filter((c) => c.status === "failed").slice(0, 3),
        ])
      ).slice(0, 2500)
    );
    throw new Error("Mutation check " + outcome + " for " + probe.file);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  for (const [index, probe] of probes.entries()) {
    const dir = mkdtempSync(join(tmpdir(), "plvs-mutation-"));
    try {
      run(probe, -1, dir);
      run(probe, index, dir);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

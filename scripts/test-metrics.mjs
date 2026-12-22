import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const coverageKeys = ["lines", "branches", "functions", "statements"];
export function measure(report, sha, coverage) {
  const elapsed = Math.max(...report.testResults.map((file) => file.endTime)) - report.startTime;
  if (
    !report.success ||
    report.numFailedTests ||
    !report.numPassedTests ||
    !Number.isFinite(elapsed) ||
    elapsed <= 0
  )
    throw new Error("Expected a complete passing Vitest JSON report");
  const metrics = {
    sha,
    mode: coverage ? "coverage" : "default",
    files: report.testResults.length,
    cases: report.numTotalTests,
    skipped: report.numPendingTests + report.numTodoTests,
    seconds: Math.round(elapsed) / 1000,
  };
  if (coverage)
    for (const key of coverageKeys) {
      const percent = coverage.total[key]?.pct;
      if (!Number.isFinite(percent)) throw new Error("Missing coverage for " + key);
      metrics[key] = percent;
    }
  return metrics;
}

export function trend(current, previous) {
  const comparable = previous?.mode === current.mode && /^[a-f0-9]{40}$/.test(previous.sha);
  const warnings = [];
  const lines = [
    "## Default Vitest suite (" + current.mode + ")",
    "",
    comparable
      ? "Compared with main at " + previous.sha
      : "No matching successful main baseline available.",
    "",
    "| Metric | Current | Previous | Change |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const [key, value] of Object.entries(current)) {
    if (typeof value !== "number") continue;
    const old = comparable ? previous[key] : null;
    const delta = Number.isFinite(old) ? Number((value - old).toFixed(3)) : null;
    if (delta !== null) {
      if (coverageKeys.includes(key) && delta < 0)
        warnings.push(key + " coverage decreased by " + -delta + " percentage points");
      if (key === "seconds" && value > old * 1.25)
        warnings.push("Test runtime grew by more than 25%");
      if (key === "skipped" && delta > 0) warnings.push("More cases skipped");
      if (["files", "cases"].includes(key) && Math.abs(delta) > old * 0.05)
        warnings.push("Review the change in " + key + " (over 5%)");
    }
    lines.push(
      "| " +
        key +
        (coverageKeys.includes(key) ? " (%)" : "") +
        " | " +
        value +
        " | " +
        (delta === null ? "—" : old) +
        " | " +
        (delta === null ? "—" : delta) +
        " |"
    );
  }
  lines.push(
    "",
    "Time runs from Vitest start to the last suite finish. Compare several runs before acting.",
    ...warnings.map((w) => "- " + w),
    ""
  );
  return { summary: lines.join("\n"), warnings };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  const metrics = measure(
    read("artifacts/vitest.json"),
    process.env.GITHUB_SHA,
    process.argv.includes("--coverage") ? read("coverage/coverage-summary.json") : undefined
  );
  const path = "artifacts/prior/metrics.json";
  const result = trend(metrics, existsSync(path) ? read(path) : null);
  writeFileSync("artifacts/metrics.json", JSON.stringify(metrics, null, 2) + "\n");
  console.log(result.summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.summary);
  for (const message of result.warnings) console.log("::warning::" + message);
}

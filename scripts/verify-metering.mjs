import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import process from "node:process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { coreCases, officialCases, media } from "./metering/cases.mjs";
import { measureOfficial } from "./metering/official.mjs";
import { decodeTiming, judgeTiming, timingCases } from "./metering/timing.mjs";
import { main as ensureSidecars, TAG as decoder } from "./fetch-ffmpeg-sidecar.mjs";
import { compareBaseline, evaluate, markdown, summarize } from "./metering/report.mjs";

async function observe(suite, directory, generatedSuite) {
  const tmp = await mkdtemp(join(tmpdir(), "plvs-metering-"));
  try {
    const file = join(tmp, "observations.json");
    const timing = suite === "timing";
    if (timing) await decodeTiming(resolve(directory), tmp);
    if (generatedSuite) await generatedSuite.prepare(tmp);
    const writers = {
      core: "write_generated_observations",
      timing: "write_timing_observations",
      analysis: "analysis::write_analysis_frames",
      display: "display::write_display_frames",
    };
    execFileSync(
      "cargo",
      [
        "test",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "--lib",
        "dsp::metering_observations::" + writers[suite],
        "--",
        "--exact",
        "--ignored",
      ],
      {
        stdio: "inherit",
        env: { ...process.env, PLVS_METERING_OUTPUT: file },
      }
    );
    // No matching test also exits successfully. Only accept fresh observations.
    const data = JSON.parse(await readFile(file, "utf8"));
    if (generatedSuite) return await generatedSuite.judge(tmp, data);
    if (timing) return timingCases.map((item) => judgeTiming(item, data[item.number][item.path]));
    return coreCases.map((item) => evaluate(item, data[item.id]));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function output(cmd, ...args) {
  return execFileSync(cmd, args, { encoding: "utf8" }).trim();
}

async function main() {
  const {
    values: { suite, media: directory, baseline },
  } = parseArgs({
    options: {
      suite: { type: "string", default: "core" },
      media: { type: "string" },
      baseline: { type: "string" },
    },
  });
  const run = await verifyMetering({ suite, directory, baseline });
  if (run.status !== "pass") process.exitCode = 1;
}

export const caseSetVersions = { core: 3, official: 2, timing: 1, analysis: 2, display: 1 };

export async function verifyMetering({ suite, directory, baseline }) {
  const analysis =
    suite === "analysis" ? (await import("./metering/analysis.mjs")).createAnalysis() : null;
  const display =
    suite === "display" ? (await import("./metering/display.mjs")).createDisplay() : null;
  const suites = {
    core: coreCases,
    official: officialCases,
    timing: timingCases,
    analysis: analysis?.cases,
    display: display?.cases,
  };
  const generated = suite === "core" || suite === "analysis" || suite === "display";
  if (!Object.hasOwn(suites, suite) || (generated && directory !== undefined))
    throw new Error(
      "Usage: npm run verify:metering -- --suite <core|analysis|display> | --suite <official|timing> --media <directory> [--baseline <report.json>]"
    );
  const cases = suites[suite];
  const revision = output("git", "rev-parse", "HEAD");
  const run = {
    schemaVersion: 1,
    caseSetVersion: caseSetVersions[suite],
    suite,
    revision,
    dirty: Boolean(output("git", "status", "--porcelain")),
    started: new Date().toISOString(),
    platform: process.platform + "-" + process.arch,
    node: process.version,
    build: suite === "official" ? "harness + capture-harness" : "cargo test --lib",
    selected: cases.map((item) => item.id),
    ...(suite === "official" ? { media, decoder } : {}),
    ...(suite === "display" ? { decoder } : {}),
    ...(suite === "timing" ? { media: { ebu: media.ebu }, decoder } : {}),
  };
  const dir = join("artifacts", "metering", revision, randomUUID());
  await mkdir(dir, { recursive: true });
  try {
    if (!generated && !directory)
      throw new Error("Provide the publisher media root with --media <directory>.");
    run.rust = output("rustc", "--version");
    await ensureSidecars();
    run.rows =
      suite === "official"
        ? await measureOfficial(resolve(directory))
        : await observe(suite, directory, analysis ?? display);
  } catch (error) {
    console.error(error.message);
    // Keep local paths and child diagnostics in the terminal only.
    const reason = generated
      ? "Generated observations unavailable"
      : directory
        ? suite === "timing"
          ? "Check the EBU archive, decoder and replay test"
          : "Check the harness and decoder prerequisites"
        : "Missing --media directory";
    run.rows = cases.map(({ id, source }) => ({
      id,
      source,
      status: "blocked",
      reason,
      checks: [],
    }));
  }
  run.totals = summarize(cases, run.rows);
  run.status = run.totals.fail ? "fail" : run.totals.blocked ? "blocked" : "pass";
  if (baseline !== undefined && !run.totals.blocked) {
    try {
      run.baseline = compareBaseline(cases, run, JSON.parse(await readFile(baseline, "utf8")));
    } catch (error) {
      console.error(error.message);
      run.baselineError = true;
      if (run.status === "pass") run.status = "blocked";
    }
  }
  const json = JSON.stringify(run, null, 2) + "\n";
  await writeFile(join(dir, "report.json"), json);
  await writeFile(join(dir, "report.md"), markdown(run));
  console.log(
    `${run.status.toUpperCase()} ${suite} · ${run.totals.pass} passed, ${run.totals.fail} failed, ${run.totals.blocked} blocked, ${run.totals["observed only"]} observed only`
  );
  console.log(join(dir, "report.md"));
  if (run.status !== "pass") {
    const row = run.rows.find((item) => ["fail", "blocked"].includes(item.status));
    if (row)
      console.error(row.id, row.reason ?? row.checks.find((check) => check.status === "fail"));
  }
  return run;
}

if (import.meta.main)
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }

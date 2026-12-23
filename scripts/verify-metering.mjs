import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { coreCases, officialCases, media } from "./metering/cases.mjs";
import { measureOfficial } from "./metering/official.mjs";
import { main as ensureSidecars, TAG as decoder } from "./fetch-ffmpeg-sidecar.mjs";
import { compareBaseline, evaluate, markdown, summarize } from "./metering/report.mjs";

async function core() {
  const tmp = await mkdtemp(join(tmpdir(), "plvs-metering-"));
  try {
    const file = join(tmp, "observations.json");
    execFileSync(
      "cargo",
      [
        "test",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "--lib",
        "dsp::metering_observations::write_generated_observations",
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
  if (!["core", "official"].includes(suite) || (suite === "core" && directory !== undefined))
    throw new Error(
      "Usage: npm run verify:metering -- --suite core | --suite official --media <directory> [--baseline <report.json>]"
    );
  const cases = suite === "core" ? coreCases : officialCases;
  const revision = output("git", "rev-parse", "HEAD");
  const run = {
    schemaVersion: 1,
    caseSetVersion: 1,
    suite,
    revision,
    dirty: Boolean(output("git", "status", "--porcelain")),
    started: new Date().toISOString(),
    platform: process.platform + "-" + process.arch,
    node: process.version,
    build: suite === "core" ? "cargo test --lib" : "harness + capture-harness",
    selected: cases.map((item) => item.id),
    ...(suite === "official" ? { media, decoder } : {}),
  };
  const dir = join("artifacts", "metering", revision, randomUUID());
  await mkdir(dir, { recursive: true });
  try {
    if (suite === "official" && !directory)
      throw new Error("Provide the publisher media root with --media <directory>.");
    run.rust = output("rustc", "--version");
    await ensureSidecars();
    run.rows = suite === "core" ? await core() : await measureOfficial(resolve(directory));
  } catch (error) {
    console.error(error.message);
    // Keep local paths and child diagnostics in the terminal only.
    const reason =
      suite === "core"
        ? "Generated observations unavailable"
        : directory
          ? "Check the harness and decoder prerequisites"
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
  if (run.status !== "pass") process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { verifyMetering } from "./verify-metering.mjs";
import {
  cases,
  collectPlatforms,
  platforms,
  projectPlatform,
  referenceResult,
} from "./metering/public.mjs";

const directory = "artifacts/metering-acceptance";
const read = async (path) => JSON.parse(await readFile(path, "utf8"));
const { version } = await read("package.json");
const { COMMIT_SHA: revision, GITHUB_RUN_ID: runId, PLATFORM: platform } = process.env;
const identity = { version, revision, runId };
const output = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
function checkSource() {
  assert.equal(output("git", ["rev-parse", "HEAD"]), revision);
  assert.equal(output("git", ["status", "--porcelain"]), "", "Dirty metering checkout");
  assert.match(runId, /^[1-9]\d*$/);
}
async function save(file, report) {
  checkSource();
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, file), JSON.stringify(report) + "\n", { flag: "wx" });
  console.log("Verified", file, version, revision);
}

checkSource();
if (process.argv[2] === "run") {
  assert.equal(platforms[platform], process.platform + "-" + process.arch);
  const media = process.env.PLVS_METERING_MEDIA || join(homedir(), ".plvs", "test-media");
  const binary = process.env.PLVS_REFERENCE_FFMPEG ?? "ffmpeg";
  const ffmpeg = /^ffmpeg version (\S+)/.exec(output(binary, ["-version"]))?.[1];
  assert.ok(ffmpeg, "Missing FFmpeg version");
  const runs = [];
  for (const suite of Object.keys(cases)) {
    const directory = ["official", "timing"].includes(suite) ? media : undefined;
    const run = await verifyMetering({ suite, directory });
    assert.equal(run.status, "pass", suite + " did not pass");
    runs.push(run);
  }
  const stdout = output("cargo", [
    "test",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--lib",
    "ffmpeg_reference",
    "--",
    "--ignored",
    "--show-output",
    "--test-threads=1",
    "--format=pretty",
    "--color=never",
  ]);
  console.log(stdout);
  await save(
    platform + ".json",
    projectPlatform(runs, referenceResult(stdout, ffmpeg), platform, identity)
  );
} else if (process.argv[2] === "collect") {
  const records = {};
  for (const key of Object.keys(platforms)) {
    records[key] = await read(join(directory, "metering-platform-" + key, key + ".json"));
  }
  await save("metering.json", collectPlatforms(records, identity));
} else {
  throw new Error("Expected run or collect");
}

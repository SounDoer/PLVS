import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import process from "node:process";

const root = resolve("artifacts/reader-soak");
const target = join(root, "target");
const config = join(root, "probe.conf.json");
mkdirSync(root, { recursive: true });
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const changes = git("status", "--porcelain");
writeFileSync(
  config,
  JSON.stringify({
    build: {
      beforeBuildCommand: "node scripts/reader-soak/frontend.mjs",
      frontendDist: "../artifacts/reader-soak/frontend",
    },
  })
);
const mac = process.platform === "darwin";
execFileSync(
  process.execPath,
  [
    process.env.npm_execpath,
    "run",
    "desktop:dev-optimized",
    "--",
    "--config",
    config,
    ...(mac ? ["--bundles", "app"] : ["--no-bundle"]),
  ],
  { stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: target } }
);
const exe = join(
  target,
  "release",
  mac
    ? "bundle/macos/PLVS Dev.app/Contents/MacOS/plvs"
    : process.platform === "win32"
      ? "plvs.exe"
      : "plvs"
);
const sha256 = createHash("sha256").update(readFileSync(exe)).digest("hex");
writeFileSync(
  join(root, "build.json"),
  JSON.stringify({ commit, changes, exe, sha256, built: new Date() }, null, 2)
);

// Run from the trusted main checkout before loading anything from a candidate.
import process from "node:process";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { latestStableTag } from "./release-tag.mjs";

const repository = "SounDoer/PLVS";
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const shaPattern = /^[a-f0-9]{40}$/;

function requireCondition(ok, message) {
  if (!ok) throw new Error(message);
}

export function releaseBranch(mode, version) {
  requireCondition(
    versionPattern.test(version) &&
      version.split(".").every((n) => Number.isSafeInteger(Number(n))),
    "Invalid version."
  );
  if (mode === "main") return "main";
  requireCondition(mode === "hotfix" || mode === "rehearsal", "Unknown release mode.");
  return mode + "/" + version;
}

function api(endpoint) {
  return JSON.parse(
    execFileSync("gh", ["api", "repos/" + repository + "/" + endpoint], { encoding: "utf8" })
  );
}

export function verifyRehearsal(id, read = api) {
  requireCondition(/^[1-9]\d*$/.test(id), "Desktop 1.0.0 requires a successful rehearsal run ID.");
  const run = read("actions/runs/" + id);
  requireCondition(
    run.path === ".github/workflows/release.yml" &&
      run.head_branch === "main" &&
      run.head_repository?.full_name === repository &&
      run.event === "workflow_dispatch" &&
      run.status === "completed" &&
      run.conclusion === "success",
    "Invalid rehearsal run."
  );
  const { jobs } = read(
    "actions/runs/" + id + "/attempts/" + run.run_attempt + "/jobs?per_page=100"
  );
  requireCondition(
    jobs.some((job) => job.name === "verify-rehearsal" && job.conclusion === "success") &&
      ["prepare-draft", "publish-release", "deploy-website"].every((name) =>
        jobs.some((job) => job.name === name && job.conclusion === "skipped")
      ),
    "Expected completed rehearsal with publication skipped."
  );
}

// Walk newest first. A reverted revert must not cancel the original port, and a
// fresh cherry-pick after a revert is an independent way to restore the fix.
function activePorts(git, range) {
  const records = git("log", "--topo-order", "-z", "--format=%H%x00%B", range).split("\0");
  const reverted = new Set();
  const ports = new Map();
  for (let i = 0; i + 1 < records.length; i += 2) {
    const sha = records[i];
    if (reverted.has(sha)) continue;
    const body = records[i + 1];
    const revert = body.match(/^This reverts commit ([a-f0-9]{40})\.$/m);
    if (revert) {
      reverted.add(revert[1]);
      continue;
    }
    for (const [, source] of body.matchAll(/^\(cherry picked from commit ([a-f0-9]{40})\)$/gm)) {
      if (!ports.has(source)) ports.set(source, sha);
    }
  }
  return ports;
}

// The drill uses a new, named case so a documentation-only diff or a test
// dropped while resolving a cherry-pick cannot satisfy the exercise.
function addedCases(git, from, to) {
  const diff = git(
    "diff",
    "--no-renames",
    "-U0",
    from,
    to,
    "--",
    "*.test.js",
    "*.test.jsx",
    "*.test.mjs",
    "src-tauri/*.rs"
  );
  const cases = new Set();
  for (const file of diff.split(/^\+\+\+ b\//m).slice(1)) {
    const [path, ...lines] = file.split("\n");
    const added = lines.map((line) => (line.startsWith("+") ? line.slice(1) : "")).join("\n");
    const pattern = path.endsWith(".rs")
      ? /^\s*#\[test\]\s+fn\s+(\w+)\s*\(/gm
      : /^\s*(?:it|test)\(\s*["']([^"'\n]+)["']\s*,/gm;
    for (const [, name] of added.matchAll(pattern)) cases.add(path + "\0" + name);
  }
  return cases;
}

function requireForwardPorts(git, from, to, main, rehearsal = false) {
  if (from === to) return;
  const ports = activePorts(git, from + ".." + main);
  const fixes = git("log", "--format=%H %s", from + ".." + to)
    .split("\n")
    .filter((line) => /^[a-f0-9]{40} (fix|test)\(/.test(line))
    .map((line) => line.slice(0, 40));
  for (const fix of fixes) {
    requireCondition(ports.has(fix), "Missing main forward port for " + fix);
  }
  if (!rehearsal) return;
  const patchCases = addedCases(git, from, to);
  const mainCases = addedCases(git, from, main);
  for (const fix of fixes) {
    const port = ports.get(fix);
    const tests = [...addedCases(git, fix + "^", fix)].filter(
      (name) => patchCases.has(name) && mainCases.has(name)
    );
    if (!tests.length) continue;
    const portCases = addedCases(git, port + "^", port);
    if (tests.some((name) => portCases.has(name))) return;
  }
  throw new Error("A named regression test must survive the rehearsal and its main forward port.");
}

export function verifySource({
  mode,
  version,
  sha,
  rehearsalRun,
  cwd = process.cwd(),
  read = api,
}) {
  const branch = releaseBranch(mode, version);
  requireCondition(shaPattern.test(sha), "Expected a full lowercase commit SHA.");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  const main = git("rev-parse", "refs/remotes/origin/main");
  const remote = read("branches/" + encodeURIComponent(branch));
  requireCondition(
    remote.name === branch &&
      remote.commit.sha === sha &&
      git("rev-parse", "refs/remotes/origin/" + branch) === sha,
    "Release branch moved or does not match the candidate."
  );
  requireCondition(remote.protected === true, "A protected release source is required.");
  const tag = latestStableTag(cwd);
  requireCondition(tag, "Missing stable tag.");
  const baseline = git("rev-parse", tag + "^{commit}");
  const published = read("releases/tags/" + tag);
  requireCondition(
    published.tag_name === tag &&
      published.immutable === true &&
      published.draft === false &&
      published.prerelease === false &&
      published.target_commitish === baseline,
    "Expected the most recent immutable stable release."
  );
  const current = tag.slice(1).split(".").map(Number);
  const next = version.split(".").map(Number);
  const different = current.findIndex((n, i) => n !== next[i]);
  requireCondition(
    different >= 0 && next[different] > current[different],
    "Version must advance beyond " + tag
  );
  const versionAt = (ref) => JSON.parse(git("show", ref + ":package.json")).version;
  requireCondition(versionAt(sha) === version, "Package version mismatch.");
  const fork = git("merge-base", main, baseline);
  if (mode === "main") {
    requireForwardPorts(git, fork, baseline, main);
    if (current[0] === 0 && next[0] >= 1) verifyRehearsal(rehearsalRun, read);
  } else {
    requireCondition(
      next[0] === current[0] && next[1] === current[1] && next[2] === current[2] + 1,
      "Only the next stable patch is eligible."
    );
    const common = git("merge-base", main, sha);
    const base = mode === "rehearsal" ? common : baseline;
    if (mode === "rehearsal") {
      requireCondition(
        base !== main &&
          versionAt(base) === tag.slice(1) &&
          git("merge-base", base, baseline) === fork,
        "Use a version-matched rehearsal snapshot before main advanced."
      );
    } else {
      requireCondition(common === fork, "The hotfix contains newer main work.");
    }
    requireCondition(base !== sha && git("merge-base", base, sha) === base, "Wrong patch base.");
    const range = base + ".." + sha;
    requireCondition(!git("rev-list", "--merges", range), "Patch history must be linear.");
    const subjects = git("log", "--format=%s", range).split("\n");
    requireCondition(
      subjects.every((s) => /^(?:(?:fix|test|docs)\([^)]+\)|chore\(release\)): .+/.test(s)) &&
        subjects.some((s) => s.startsWith("fix(")),
      "Expected scoped fixes, tests, documentation and release metadata only."
    );
    requireCondition(
      !git("diff", "--name-only", base, sha, "--", ".github/workflows"),
      "Patch candidates cannot replace trusted workflows."
    );
    if (mode === "rehearsal") {
      requireForwardPorts(git, base, sha, main, true);
      const {
        workflow_runs: [run],
      } = read(
        "actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + main + "&per_page=1"
      );
      requireCondition(
        run?.event === "push" &&
          run.head_branch === "main" &&
          run.head_sha === main &&
          run.head_repository?.full_name === repository &&
          run.status === "completed" &&
          run.conclusion === "success",
        "Rehearsal requires passing push CI for the exact main forward port."
      );
    }
  }
  return { branch, tag, baseline, main };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const env = process.env;
  requireCondition(
    env.GITHUB_REPOSITORY === repository &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch",
    "Dispatch only from the repository main workflow."
  );
  const source = verifySource({
    mode: env.RELEASE_MODE,
    version: env.VERSION,
    sha: env.RELEASE_SHA,
    rehearsalRun: env.REHEARSAL_RUN,
  });
  const review = JSON.parse(
    execFileSync("git", ["show", env.RELEASE_SHA + ":docs/release-content-review.json"], {
      encoding: "utf8",
    })
  );
  requireCondition(
    review.baselineTag === source.tag && review.baselineRevision === source.baseline,
    "The stable baseline changed after content review."
  );
  console.log(source);
}

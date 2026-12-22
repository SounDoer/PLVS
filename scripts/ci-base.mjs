import { execFileSync } from "node:child_process";
import process from "node:process";
import { pathToFileURL } from "node:url";

// A run that failed, was cancelled or never got a runner leaves its changes unverified, and the
// next push event starts after them. Range from the last revision that passed CI instead.
export function lastPassingAncestor(shas, head, cwd = process.cwd()) {
  return shas.find((sha) => {
    if (sha === head) return false;
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", sha, head], { cwd, stdio: "pipe" });
      return true;
    } catch {
      return false;
    }
  });
}

// Stay well inside the scope job's five minutes: a stalled lookup must still select every lane.
export function passingRuns({ timeout = 60_000, env = process.env } = {}) {
  const args = "run list --workflow ci.yml --branch main --event push --status success --limit 50";
  const output = execFileSync("gh", [...args.split(" "), "--json", "headSha"], {
    encoding: "utf8",
    timeout,
    env,
  });
  return JSON.parse(output).map((run) => run.headSha);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let base;
  try {
    base = lastPassingAncestor(passingRuns(), process.argv[2]);
  } catch (error) {
    console.error(`Cannot list passing CI runs: ${error.message}`);
  }
  // check-changes.mjs cannot resolve this name, so it selects every lane.
  console.log(base ?? "no-passing-ci-run");
}

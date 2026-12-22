import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function receipt(cwd) {
  return resolve(cwd, git(cwd, "rev-parse", "--git-path", "plvs-check.json").trim());
}

// A dirty checkout can mask a failure in the commit being pushed.
function state(cwd) {
  return {
    head: git(cwd, "rev-parse", "HEAD").trim(),
    clean:
      git(
        cwd,
        "status",
        "--porcelain=v1",
        "--untracked-files=normal",
        "--ignore-submodules=none"
      ) === "",
  };
}

export function beginCheck(cwd) {
  rmSync(receipt(cwd), { force: true });
  return state(cwd);
}

export function finishCheck(cwd, before, base) {
  if (!before.clean) {
    console.warn(
      "Dirty checkout checked. No main push authorized. Run npm run check:changes on the clean committed tree."
    );
    return;
  }
  const after = state(cwd);
  if (after.head !== before.head || !after.clean)
    throw new Error("Checkout changed during validation. Run npm run check:changes again.");
  writeFileSync(receipt(cwd), JSON.stringify({ ...after, base }));
}

export function verifyPush(cwd, input) {
  for (const line of input.trim().split(/\r?\n/)) {
    const [, local, destination, remote] = line.split(" ");
    if (destination !== "refs/heads/main") continue;
    const file = receipt(cwd);
    const checked = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    const current = state(cwd);
    if (
      !checked ||
      checked.base !== remote ||
      checked.head !== local ||
      current.head !== local ||
      !current.clean ||
      checked.clean !== true
    )
      throw new Error(
        "No passing check for this main update. Reconcile origin/main and run npm run check:changes on the final checkout."
      );
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  verifyPush(process.cwd(), readFileSync(0, "utf8"));

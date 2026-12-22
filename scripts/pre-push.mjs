import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function receipt(cwd) {
  return resolve(cwd, git(cwd, "rev-parse", "--git-path", "plvs-check.json").trim());
}

// Git owns the index object IDs. Also hash unstaged and new files, even when
// their paths and porcelain status have not changed since the last check.
export function state(cwd) {
  const hash = createHash("sha256");
  hash.update(git(cwd, "ls-files", "--stage", "-z"));
  const paths = git(cwd, "ls-files", "--modified", "--others", "--exclude-standard", "-z")
    .split("\0")
    .filter(Boolean)
    .sort();
  for (const name of paths) {
    const file = resolve(cwd, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    const content = stat?.isSymbolicLink()
      ? readlinkSync(file)
      : stat?.isFile()
        ? readFileSync(file)
        : "";
    hash.update(
      JSON.stringify([name, stat?.mode, createHash("sha256").update(content).digest("hex")])
    );
  }
  return { head: git(cwd, "rev-parse", "HEAD").trim(), fingerprint: hash.digest("hex") };
}

export function beginCheck(cwd) {
  rmSync(receipt(cwd), { force: true });
  return state(cwd);
}

export function finishCheck(cwd, before, base) {
  const after = state(cwd);
  if (after.head !== before.head || after.fingerprint !== before.fingerprint)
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
      checked.fingerprint !== current.fingerprint
    )
      throw new Error(
        "No passing check for this main update. Reconcile origin/main and run npm run check:changes on the final checkout."
      );
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  verifyPush(process.cwd(), readFileSync(0, "utf8"));

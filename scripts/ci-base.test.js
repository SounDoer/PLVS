import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { inspectChanges } from "./check-changes.mjs";
import { lastPassingAncestor, passingRuns } from "./ci-base.mjs";

let cwd;
let passed, cancelledNative, docsOnly, unrelated;

function git(...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

function commit(file) {
  writeFileSync(join(cwd, file), file);
  git("add", file);
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    file
  );
  return git("rev-parse", "HEAD");
}

beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "plvs-ci-base-"));
  git("init", "-q", "-b", "main");
  git("config", "core.hooksPath", join(cwd, "no-hooks"));
  passed = commit("README.md");
  git("checkout", "-q", "-b", "other");
  unrelated = commit("AGENTS.md");
  git("checkout", "-q", "main");
  cancelledNative = commit("rust-toolchain.toml");
  docsOnly = commit("CHANGELOG.md");
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

describe("CI comparison base", () => {
  it("keeps native checks selected when a docs push follows a cancelled native run", () => {
    const fromEvent = inspectChanges({
      base: cancelledNative,
      head: docsOnly,
      working: false,
      cwd,
    });
    expect(fromEvent.lanes.native).toBe(false);

    const base = lastPassingAncestor([passed], docsOnly, cwd);
    expect(base).toBe(passed);
    const result = inspectChanges({ base, head: docsOnly, working: false, cwd });
    expect(result.reason).toBeUndefined();
    expect(result.lanes.native).toBe(true);
  });

  it("takes the newest passing ancestor and skips the head, other branches and missing commits", () => {
    const shas = [docsOnly, unrelated, "0".repeat(40), cancelledNative, passed];
    expect(lastPassingAncestor(shas, docsOnly, cwd)).toBe(cancelledNative);
    expect(lastPassingAncestor([unrelated], docsOnly, cwd)).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("gives up on a stalled GitHub lookup", () => {
    const bin = mkdtempSync(join(tmpdir(), "plvs-ci-gh-"));
    try {
      writeFileSync(join(bin, "gh"), "#!/bin/sh\nexec sleep 10\n");
      chmodSync(join(bin, "gh"), 0o755);
      const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
      expect(() => passingRuns({ timeout: 200, env })).toThrow("ETIMEDOUT");
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32").each([
    ["no run has passed", "echo '[]'"],
    ["GitHub cannot be queried", "exit 1"],
  ])("selects every lane when %s", (_reason, body) => {
    const bin = mkdtempSync(join(tmpdir(), "plvs-ci-gh-"));
    try {
      writeFileSync(join(bin, "gh"), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, "gh"), 0o755);
      const child = spawnSync(process.execPath, [resolve("scripts/ci-base.mjs"), docsOnly], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
      });
      expect(child.status).toBe(0);
      const base = child.stdout.trim();
      expect(base).toBe("no-passing-ci-run");
      const { lanes } = inspectChanges({ base, head: docsOnly, working: false, cwd });
      expect(Object.values(lanes).every(Boolean)).toBe(true);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

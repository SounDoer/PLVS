import process from "node:process";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { inspectChanges } from "./check-changes.mjs";
import { beginCheck, finishCheck, verifyPush } from "./pre-push.mjs";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "plvs-push-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "client");
  const remote = join(dir, "remote.git");
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file, content) => writeFileSync(join(cwd, file), content);
  mkdirSync(cwd);
  git("init", "--bare", "-b", "main", remote);
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", ".git/hooks");
  git("remote", "add", "origin", remote);
  mkdirSync(join(cwd, "scripts"));
  for (const file of ["check-changes.mjs", "pre-push.mjs"])
    copyFileSync(new URL("./" + file, import.meta.url), join(cwd, "scripts", file));
  write(
    "package.json",
    JSON.stringify({
      "simple-git-hooks": {
        "pre-push": JSON.parse(readFileSync("package.json", "utf8"))["simple-git-hooks"][
          "pre-push"
        ],
      },
      scripts: {
        "check:firmware":
          "node -e \"console.log('fixture-firmware');process.exit(Number(process.env.PLVS_FIRMWARE_EXIT)||0)\"",
        "check:contracts": 'node -e "process.exit(Number(process.env.PLVS_FIXTURE_EXIT))"',
        check:
          "node -e \"console.log('fixture-full-gate');process.exit(Number(process.env.PLVS_FIXTURE_EXIT)||0)\"",
      },
    })
  );
  write("README.md", "initial\n");
  git("add", ".");
  git("commit", "-m", "base");
  git("push", "origin", "main");
  const base = git("rev-parse", "HEAD");
  write("README.md", "changed\n");
  git("commit", "-am", "update");
  const head = git("rev-parse", "HEAD");
  return {
    cwd,
    git,
    write,
    base,
    head,
    input: "refs/heads/main " + head + " refs/heads/main " + base + "\n",
  };
}

it("blocks a real main push until the current range passes and invalidates a failed recheck", () => {
  const { cwd, git, write, head, base } = fixture();
  execFileSync(process.execPath, [resolve("node_modules/simple-git-hooks/cli.js")], {
    cwd,
    stdio: "pipe",
  });
  const check = (exit, ...args) =>
    spawnSync(process.execPath, ["scripts/check-changes.mjs", "--run", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, PLVS_FIXTURE_EXIT: String(exit), GITHUB_OUTPUT: "" },
    });
  const push = () => git("push", "origin", "main");
  expect(push).toThrow(/check:changes/);
  expect(check(0, "--base", base).status).toBe(0);
  expect(push).toThrow(/check:changes/);
  expect(check(0).status).toBe(0);
  expect(check(1).status).toBe(1);
  expect(push).toThrow(/check:changes/);
  expect(check(2, "--full").status).toBe(2);
  write("README.md", "uncommitted fix");
  expect(check(0).status).toBe(0);
  expect(push).toThrow(/check:changes/);
  git("restore", "README.md");
  expect(push).toThrow(/check:changes/);
  const release = check(0, "--full");
  expect(release.status, release.stderr).toBe(0);
  expect(release.stdout).toMatch(/^fixture-full-gate\r?$/m);
  write("scratch", "new");
  expect(push).toThrow(/check:changes/);
  expect(git("ls-remote", "origin", "refs/heads/main")).toContain(base);
  rmSync(join(cwd, "scratch"));
  push();
  rmSync(join(cwd, "scripts/pre-push.mjs"));
  git("tag", "fixture");
  git("push", "origin", "refs/tags/fixture");
  expect(git("ls-remote", "origin", "refs/heads/main")).toContain(head);
}, 60000);

it("rejects a whole missing notice pair but allows a later push to restore it", () => {
  const { cwd, git, write } = fixture();
  const dir = "firmware/notices/0.2.0";
  mkdirSync(join(cwd, dir), { recursive: true });
  for (const model of ["jc1060p470c", "jc8012p4a1c"]) {
    write(join(dir, "guition-" + model + "-i-w-y-lcd2.txt"), "notice");
  }
  git("add", ".");
  git("commit", "-m", "published notices");
  const base = git("rev-parse", "HEAD");
  git("push", "origin", "main");
  git("rm", "-r", dir);
  git("commit", "-m", "accidental deletion");
  const check = (...args) =>
    spawnSync(process.execPath, ["scripts/check-changes.mjs", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: "", PLVS_FIXTURE_EXIT: "0" },
    });
  const range = ["--committed-only", "--base", base, "--head", "HEAD"];
  for (const result of [check("--run"), check(...range)]) {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Retain published firmware notices");
  }
  git("restore", "--source", base, "--staged", "--worktree", dir);
  git("commit", "-m", "restore both");
  expect(check(...range).status).toBe(0);
  expect(check("--run").status).toBe(0);
}, 30000);

it("requires firmware verification before certifying a catalog push", () => {
  const { cwd, git, write, input, head } = fixture();
  mkdirSync(join(cwd, "firmware"));
  write("firmware/catalog.json", "fixture");
  git("add", ".");
  git("commit", "-m", "catalog");
  const update = input.replace(head, git("rev-parse", "HEAD"));
  const check = (exit) =>
    spawnSync(process.execPath, ["scripts/check-changes.mjs", "--run"], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        PLVS_FIRMWARE_EXIT: String(exit),
        PLVS_FIXTURE_EXIT: "0",
        GITHUB_OUTPUT: "",
      },
    });
  const failed = check(3);
  expect(failed.stdout).toMatch(/^fixture-firmware\r?$/m);
  expect(failed.status).toBe(3);
  expect(() => verifyPush(cwd, update)).toThrow(/check:changes/);
  const passed = check(0);
  expect(passed.status, passed.stderr).toBe(0);
  expect(passed.stdout).not.toContain("fixture-full-gate");
  expect(() => verifyPush(cwd, update)).not.toThrow();
}, 30000);

it("binds a receipt to exact file contents, index, checkout and advertised remote commit", () => {
  const { cwd, input, write, git, base, head } = fixture();
  const verify = () => verifyPush(cwd, input);
  const record = () => finishCheck(cwd, beginCheck(cwd), base);
  record();
  verify();
  write("README.md", "draft");
  expect(verify).toThrow(/check:changes/);
  git("add", "README.md");
  expect(verify).toThrow(/check:changes/);
  git("restore", "--staged", "--worktree", "README.md");
  const before = beginCheck(cwd);
  write("extra", "three");
  expect(() => finishCheck(cwd, before, base)).toThrow(/changed/);
  expect(verify).toThrow(/check:changes/);
  rmSync(join(cwd, "extra"));
  record();
  expect(() => verifyPush(cwd, input.replace(base, head))).toThrow(/check:changes/);
  expect(() => verifyPush(cwd, input.replace(head, base))).toThrow(/check:changes/);
  expect(() => verifyPush(cwd, input.replace(" refs/heads/main ", " refs/tags/v1 "))).not.toThrow();
  git("commit", "--allow-empty", "-m", "new head");
  expect(verify).toThrow(/check:changes/);
});

it("keeps the verified range for a full fallback after a Git diff error", () => {
  const { cwd, git, base, head, input } = fixture();
  const before = beginCheck(cwd);
  git("config", "diff.algorithm", "invalid");
  const result = inspectChanges({ base, cwd });
  // The broken Git config also prevents git status, so isolate classification
  // from the pre-push checkout check and use CI's explicit commit range.
  const run = spawnSync(
    process.execPath,
    ["scripts/check-changes.mjs", "--run", "--base", base, "--head", head, "--committed-only"],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: "", PLVS_FIRMWARE_EXIT: "0", PLVS_FIXTURE_EXIT: "0" },
    }
  );
  git("config", "--unset", "diff.algorithm");
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain("fixture-full-gate");
  expect(result).toMatchObject({
    base,
    head,
    scope: "native",
    reason: expect.stringContaining("Cannot establish"),
  });
  finishCheck(cwd, before, result.base);
  expect(() => verifyPush(cwd, input)).not.toThrow();
});

it("binds the complete check to the first patch push and each later remote tip", () => {
  const { git, cwd, base, head, write } = fixture();
  const branch = "hotfix/1.0.1";
  git("switch", "-c", branch);
  const verify = (local, remote) =>
    verifyPush(cwd, "HEAD " + local + " refs/heads/" + branch + " " + remote);
  const check = (...args) =>
    execFileSync(process.execPath, ["scripts/check-changes.mjs", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: "", PLVS_FIRMWARE_EXIT: "0", PLVS_FIXTURE_EXIT: "0" },
    });
  const empty = "0".repeat(40);
  expect(() => verify(head, empty)).toThrow(/check:changes/);
  expect(check("--run")).toContain("fixture-full-gate");
  verify(head, empty);
  expect(() => verifyPush(cwd, "HEAD " + head + " refs/heads/rehearsal/1.0.1 " + empty)).toThrow(
    /check:changes/
  );
  git("push", "origin", branch);
  write("README.md", "new fix");
  git("commit", "-am", "fix(ui): another fix");
  const next = git("rev-parse", "HEAD");
  expect(check("--run")).toContain("fixture-full-gate");
  verify(next, head);
  expect(() => verify(next, empty)).toThrow(/check:changes/);
  const result = JSON.parse(check("--base", base, "--head", next, "--committed-only", "--full"));
  expect(Object.values(result.lanes)).toEqual(Array(7).fill(true));
}, 30000);

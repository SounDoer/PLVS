import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { verifySource, verifyRehearsal } from "./release-source.mjs";
import { dispatchOptions } from "./release-dispatch.mjs";
import { contentSnapshot } from "./release-content-review.mjs";
import { updateAcceptanceChangesSinceLastTag } from "./update-acceptance-code-changed.mjs";

const regression = 'it("handles device loss", () => { expect(recover()).toBe(true); });\n';
function fixture(mode = "hotfix", stable = "1.0.0", withTest = true, previousTest = "") {
  const cwd = mkdtempSync(join(tmpdir(), "plvs-repair-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", ".git/hooks");
  function commit(file, value, message) {
    mkdirSync(join(cwd, file, ".."), { recursive: true });
    writeFileSync(join(cwd, file), value);
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  }
  const bump = (version) =>
    commit("package.json", JSON.stringify({ version }), "chore(release): prepare " + version);
  const tip = (branch) => git("update-ref", "refs/remotes/origin/" + branch, "HEAD");
  if (previousTest) writeFileSync(join(cwd, "update.test.js"), previousTest);
  const base = bump(stable);
  git("tag", "v" + stable);
  const snapshot = commit("policy", "rehearsal enabled", "chore(release): add policy");
  const main = commit("future", "1.1 feature", "feat(ui): add panel");
  tip("main");
  const branch = mode + "/1.0.1";
  git("switch", "-c", branch, mode === "hotfix" ? base : snapshot);
  if (withTest) writeFileSync(join(cwd, "update.test.js"), regression);
  const fix = commit("src-tauri/src/update_worker.rs", "fix", "fix(update): prevent crash");
  const sha = bump("1.0.1");
  tip(branch);
  const read = (path) => {
    if (path.startsWith("actions/workflows/ci.yml/runs?")) {
      return {
        workflow_runs: [
          {
            event: "push",
            head_branch: "main",
            head_sha: git("rev-parse", "origin/main"),
            head_repository: { full_name: "SounDoer/PLVS" },
            status: "completed",
            conclusion: "success",
          },
        ],
      };
    }
    if (path.startsWith("branches/")) {
      const name = decodeURIComponent(path.slice(9));
      return { name, protected: true, commit: { sha: git("rev-parse", "origin/" + name) } };
    }
    if (path.startsWith("releases/tags/")) {
      const tag_name = path.slice(14);
      return {
        tag_name,
        immutable: true,
        draft: false,
        prerelease: false,
        target_commitish: git("rev-parse", tag_name),
      };
    }
    throw new Error(path);
  };
  const verify = (overrides = {}) =>
    verifySource({ mode, version: "1.0.1", sha, cwd, read, ...overrides });
  return { git, cwd, commit, bump, tip, branch, fix, sha, main, verify, read };
}

it("ships a separated patch, compares the next release with it and requires its fix on main", () => {
  const { cwd, git, verify, fix, tip, bump } = fixture();
  expect(verify().tag).toBe("v1.0.0");
  git("tag", "v1.0.1");
  git("switch", "main");
  const version = "1.1.0";
  const sha = bump(version);
  tip("main");
  git("tag", "preview-abc");
  git("tag", "v1.1.0-beta.1");
  expect(contentSnapshot(cwd).baselineTag).toBe("v1.0.1");
  expect(updateAcceptanceChangesSinceLastTag({ cwd })).toMatchObject({
    tag: "v1.0.1",
    paths: ["src-tauri/src/update_worker.rs"],
  });
  expect(() => verify({ mode: "main", version, sha })).toThrow(/forward port/);
  git("cherry-pick", "-x", fix);
  tip("main");
  expect(verify({ mode: "main", version, sha: git("rev-parse", "HEAD") }).tag).toBe("v1.0.1");
  expect(updateAcceptanceChangesSinceLastTag({ cwd }).paths).toEqual([]);
}, 30000);

it("rejects reverted fixes until a replacement port survives on main", () => {
  const { git, verify, fix, tip, bump } = fixture();
  git("tag", "v1.0.1");
  git("switch", "main");
  git("cherry-pick", "-x", fix);
  const port = git("rev-parse", "HEAD");
  const version = "1.1.0";
  bump(version);
  const check = () => {
    tip("main");
    return verify({ mode: "main", version, sha: git("rev-parse", "HEAD") });
  };
  git("revert", "--no-edit", port);
  expect(check).toThrow(/forward port/);
  git("revert", "--no-edit", "HEAD");
  expect(check().branch).toBe("main");
  git("revert", "--no-edit", "HEAD");
  expect(check).toThrow(/forward port/);
  git("cherry-pick", "-x", fix);
  expect(check().branch).toBe("main");
}, 30000);

it("allows a second patch only from the shipped first patch and checks every outstanding port", () => {
  const { git, tip, verify, fix, commit, bump } = fixture();
  git("tag", "v1.0.1");
  const branch = "hotfix/1.0.2";
  git("switch", "-c", branch);
  const second = commit("second", "patched", "fix(audio): handle a device switch");
  const sha = bump("1.0.2");
  tip(branch);
  expect(verify({ sha, version: "1.0.2" }).tag).toBe("v1.0.1");
  git("tag", "v1.0.2");
  git("switch", "main");
  git("cherry-pick", "-x", second);
  const version = "1.1.0";
  const candidate = bump(version);
  tip("main");
  expect(() => verify({ mode: "main", version, sha: candidate })).toThrow(fix);
  git("cherry-pick", "-x", fix);
  tip("main");
  expect(verify({ mode: "main", version, sha: git("rev-parse", "HEAD") }).tag).toBe("v1.0.2");
}, 30000);

it("prevents the first 1.x release before rehearsal even with a higher version", () => {
  const { git, tip, verify, bump } = fixture("hotfix", "0.30.0");
  git("switch", "main");
  for (const version of ["1.0.0", "1.0.1"]) {
    const sha = bump(version);
    tip("main");
    expect(() => verify({ mode: "main", version, sha })).toThrow(/run ID/);
  }
}, 20000);

it("refuses a fix-only rehearsal even with a valid cherry-pick trailer", () => {
  const { git, verify, tip, fix } = fixture("rehearsal", "1.0.0", false);
  git("switch", "main");
  git("cherry-pick", "-x", fix);
  tip("main");
  expect(() => verify()).toThrow(/regression test/);
}, 20000);

it.each([
  ["update.test.js", regression],
  [
    "src-tauri/src/worker_tests.rs",
    String.raw`const QUOTE: char = '"';
const PREFIX: &str = r"\\?\";
#[test]
fn recovers_device() { assert!(recover("device")); }
`,
  ],
])(
  "requires a separate regression commit in %s to survive on main",
  (path, body) => {
    const { git, verify, tip, branch, fix, commit } = fixture("rehearsal", "1.0.0", false);
    const sha = commit(path, body, "test(update): check recovery");
    tip(branch);
    git("switch", "main");
    git("cherry-pick", "-x", fix);
    tip("main");
    expect(() => verify({ sha })).toThrow(sha);
    git("cherry-pick", "-x", sha);
    tip("main");
    expect(verify({ sha }).branch).toBe(branch);
    commit(path, "// removed", "chore(test): remove test");
    tip("main");
    expect(() => verify({ sha })).toThrow(/regression test/);
  },
  30000
);

it.each([
  ["existing case with an async callback", regression.replace("() =>", "async () =>"), false],
  ["only an updated title", regression.replace("handles", "recovers from"), false],
  [
    "options before both suite and test callbacks",
    regression +
      'describe("device", { timeout: 30000 }, () => { test("recovers", { timeout: 10000 }, async () => { expect(await recover()).toBe(true); }); });',
    true,
  ],
  [
    "skipped suite with an options object",
    regression + 'describe("device", { skip: true }, () => { it("recovers", () => {}); });',
    false,
  ],
  [
    "pending test with an options object",
    regression + 'it("recovers", { todo: true }, () => {});',
    false,
  ],
  [
    "literal apostrophe",
    regression + 'it("doesn\'t lose the device", () => { expect(recover()).toBe(true); });',
    true,
  ],
  [
    "escaped apostrophe",
    regression + "test('doesn\\'t lose the device', () => { expect(recover()).toBe(true); });",
    true,
  ],
  [
    "example inside a comment",
    regression + "/*\n" + regression.replace("handles", "prevents") + "*/",
    false,
  ],
])(
  "checks the full rehearsal inventories for %s",
  (_label, text, allowed) => {
    const { git, verify, tip, branch, fix, commit } = fixture(
      "rehearsal",
      "1.0.0",
      false,
      regression
    );
    const sha = commit("update.test.js", text, "test(update): check device recovery");
    tip(branch);
    git("switch", "main");
    git("cherry-pick", "-x", fix, sha);
    tip("main");
    if (allowed) expect(verify({ sha }).branch).toBe(branch);
    else expect(() => verify({ sha })).toThrow(/regression test/);
  },
  30000
);

it("requires a separate rehearsal snapshot and a recorded port to main", () => {
  const { git, verify, tip, fix, read } = fixture("rehearsal");
  expect(() => verify()).toThrow(/forward port/);
  git("switch", "main");
  git("cherry-pick", "-x", fix);
  tip("main");
  const main = git("rev-parse", "HEAD");
  const run = {
    event: "push",
    head_branch: "main",
    head_sha: main,
    head_repository: { full_name: "SounDoer/PLVS" },
    status: "completed",
    conclusion: "failure",
  };
  const remote = (path) =>
    path === "actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + main + "&per_page=1"
      ? { workflow_runs: [run] }
      : read(path);
  expect(() => verify({ read: remote })).toThrow(/passing push CI/);
  run.conclusion = "success";
  expect(verify({ read: remote }).branch).toBe("rehearsal/1.0.1");
  git("revert", "--no-edit", "HEAD");
  tip("main");
  expect(() => verify({ read: remote })).toThrow(/forward port/);
}, 20000);

it("blocks an unprotected, moved, mixed or wrongly based patch", () => {
  const { verify, commit, branch, tip, git, main, read, bump } = fixture();
  expect(() => verify({ read: (path) => ({ ...read(path), protected: false }) })).toThrow(
    /protected/
  );
  expect(() => verify({ read: (path) => ({ ...read(path), immutable: false }) })).toThrow(
    /immutable/
  );
  const mixed = commit("extra", "feature", "feat(ui): extra");
  tip(branch);
  expect(() => verify()).toThrow(/moved/);
  expect(() => verify({ sha: mixed })).toThrow(/scoped fixes/);
  git("switch", "--detach", main);
  commit("fix", "fix", "fix(ui): fix");
  const sha = bump("1.0.1");
  tip(branch);
  expect(() => verify({ sha })).toThrow(/newer main/);
}, 20000);

it("refuses patch workflows that changed on the branch and skips in patch numbering", () => {
  const { verify, commit, tip, branch, bump } = fixture();
  const sha = commit(".github/workflows/ci.yml", "fake", "fix(ci): replace gate");
  tip(branch);
  expect(() => verify({ sha })).toThrow(/workflows/);
  const next = bump("1.0.3");
  tip("hotfix/1.0.3");
  expect(() => verify({ sha: next, version: "1.0.3" })).toThrow(/next stable patch/);
}, 20000);

it("does not infer permission to publish from a rehearsal or an unrelated branch", () => {
  expect(dispatchOptions(["rehearsal"], "1.0.1", "rehearsal/1.0.1").mode).toBe("rehearsal");
  expect(() => dispatchOptions([], "1.0.1", "hotfix/1.0.1")).toThrow(/Expected branch/);
  expect(() => dispatchOptions(["hotfix"], "1.0.1", "rehearsal/1.0.1")).toThrow(/Expected branch/);
  expect(() => dispatchOptions(["hotfix"], "1.0.1", "topic")).toThrow(/Expected branch/);
  expect(() => dispatchOptions(["other"], "1.0.1", "main")).toThrow(/Unknown/);
});

it("requires a successful main rehearsal attempt with publication skipped", () => {
  const run = {
    path: ".github/workflows/release.yml",
    head_branch: "main",
    head_repository: { full_name: "SounDoer/PLVS" },
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    run_attempt: 2,
  };
  const jobs = [
    { name: "verify-rehearsal", conclusion: "success" },
    ...["prepare-draft", "publish-release", "deploy-website"].map((name) => ({
      name,
      conclusion: "skipped",
    })),
  ];
  const read = (path) =>
    path === "actions/runs/70"
      ? run
      : path === "actions/runs/70/attempts/2/jobs?per_page=100"
        ? { jobs }
        : null;
  expect(() => verifyRehearsal("", read)).toThrow(/run ID/);
  expect(() => verifyRehearsal("70", read)).not.toThrow();
  jobs[1].conclusion = "success";
  expect(() => verifyRehearsal("70", read)).toThrow(/publication skipped/);
  jobs[1].conclusion = "skipped";
  jobs[0].conclusion = "skipped";
  expect(() => verifyRehearsal("70", read)).toThrow(/completed rehearsal/);
  run.head_branch = "other";
  expect(() => verifyRehearsal("70", read)).toThrow(/Invalid/);
});

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./run.mjs", import.meta.url));
let root;
let repo;
let output;

function git(...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function run(...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8" });
}

function review(...args) {
  return run("--base", "HEAD^", "--intent", "The candidate does X", "--out-dir", output, ...args);
}

function requestDirectory() {
  return join(output, readdirSync(output)[0]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plvs-review-test-"));
  repo = join(root, "repo");
  output = join(root, "output");
  mkdirSync(repo);
  git("init", "-q");
  git("config", "user.name", "Review test");
  git("config", "user.email", "review@example.test");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "original.txt"), "old\n");
  writeFileSync(join(repo, "deleted.txt"), "removed by candidate\n");
  writeFileSync(join(repo, "neighbor.txt"), "pinned context\n");
  git("add", ".");
  git("commit", "-qm", "base");
  writeFileSync(join(repo, "original.txt"), "new\n");
  rmSync(join(repo, "deleted.txt"));
  git("add", "-A");
  git("commit", "-qm", "candidate");
  writeFileSync(join(repo, "original.txt"), "uncommitted\n");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("independent change review", () => {
  it("passes the pinned request and attachments to a provider-neutral adapter", () => {
    const adapter = join(root, "adapter.mjs");
    writeFileSync(join(repo, "run.log"), "observed intended behavior\n");
    writeFileSync(join(repo, "dependency.txt"), "related dependency excerpt\n");
    writeFileSync(join(repo, "decisions.md"), "Example: accept\n");
    writeFileSync(join(repo, "followup.md"), "Follow-up: fix\n");
    writeFileSync(
      adapter,
      `
      import assert from 'node:assert/strict';
      import { spawnSync } from 'node:child_process';
      import { readFileSync } from 'node:fs';
      const request = JSON.parse(readFileSync('request.json', 'utf8'));
      assert.notEqual(spawnSync('git', ['rev-parse', '--git-dir']).status, 0);
      assert.equal(request.intent, 'The candidate does X');
      assert.match(readFileSync(0, 'utf8'), /Independent Change Review/);
      assert.match(readFileSync('change.diff', 'utf8'), /deleted.txt/);
      assert.equal(readFileSync('source/original.txt', 'utf8'), 'new\\n');
      assert.equal(readFileSync('source/neighbor.txt', 'utf8'), 'pinned context\\n');
      assert.equal(readFileSync(request.context[0], 'utf8'), 'related dependency excerpt\\n');
      assert.equal(readFileSync(request.evidence[0], 'utf8'), 'observed intended behavior\\n');
      assert.equal(readFileSync(request.prior[0], 'utf8'), 'Example: accept\\n');
      assert.equal(readFileSync(request.prior[1], 'utf8'), 'Follow-up: fix\\n');
      assert.deepEqual(request.snapshotFiles, ['original.txt', 'neighbor.txt']);
      console.error('reviewer diagnostic');
      console.log(JSON.stringify({head: request.head, findings: [{path: 'original.txt', line: 1,
        title: 'Example', severity: 'should-fix', origin: 'change', trigger: 'Open the panel', impact: 'It moves', reasoning: 'Changed behavior'}],
        unverified: []}));
    `
    );
    const result = review(
      "--include",
      "neighbor.txt",
      "--context",
      "dependency.txt",
      "--evidence",
      "run.log",
      "--prior",
      "decisions.md",
      "--prior",
      "followup.md",
      "--",
      process.execPath,
      adapter
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const directory = requestDirectory();
    const saved = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
    expect(saved.head).toBe(git("rev-parse", "HEAD"));
    expect(saved.findings[0]).toMatchObject({ path: "original.txt", line: 1 });
    expect(readFileSync(join(directory, "adapter.log"), "utf8")).toMatch(/reviewer diagnostic/);
  });

  it("validates manual results for the requested commit and supplied line locations", () => {
    expect(review("--prepare-only").status).toBe(0);
    const directory = requestDirectory();
    const file = join(root, "manual.json");
    const validate = (value) => {
      writeFileSync(file, JSON.stringify(value));
      return run("--validate", directory, file);
    };
    const clean = { head: git("rev-parse", "HEAD"), findings: [], unverified: ["Linux"] };
    const finding = {
      path: "original.txt",
      line: 1,
      title: "Title",
      severity: "edge",
      origin: "pre-existing",
      trigger: "Trigger",
      impact: "Impact",
      reasoning: "Reason",
    };
    expect(validate(clean).status).toBe(0);
    expect(validate({ ...clean, head: git("rev-parse", "HEAD^") }).stderr).toMatch(
      /head does not match/
    );
    expect(
      validate({ ...clean, findings: [{ ...finding, path: "../original.txt" }] }).stderr
    ).toMatch(/Unknown snapshot path/);
    expect(validate({ ...clean, findings: [{ ...finding, line: 2 }] }).stderr).toMatch(
      /Invalid snapshot line/
    );
    expect(validate({ ...clean, findings: [finding] }).status).toBe(0);
    expect(validate({ ...clean, findings: [{ ...finding, severity: "minor" }] }).stderr).toMatch(
      /severity must be one of/
    );
    expect(validate({ ...clean, findings: [], extra: true }).stderr).toMatch(/unexpected fields/);
    expect(validate({ ...clean, findings: [{ ...finding, origin: "unknown" }] }).stderr).toMatch(
      /origin must be one of/
    );
    const legacy = { ...finding };
    delete legacy.origin;
    expect(validate({ ...clean, findings: [legacy] }).status).toBe(1);
    delete legacy.severity;
    expect(validate({ ...clean, findings: [legacy] }).status).toBe(1);

    const requestFile = join(directory, "request.json");
    const request = JSON.parse(readFileSync(requestFile, "utf8"));
    writeFileSync(requestFile, JSON.stringify({ ...request, version: 1 }));
    expect(validate({ ...clean, findings: [legacy] }).status).toBe(0);
    expect(validate({ ...clean, findings: [finding] }).status).toBe(1);
    expect(validate({ ...clean, findings: [{ ...legacy, line: 2 }] }).stderr).toMatch(
      /Invalid snapshot line/
    );
    writeFileSync(requestFile, JSON.stringify({ ...request, version: 3 }));
    expect(validate(clean).stderr).toMatch(/Unsupported review request version/);
  });

  it("keeps the diagnostics when the adapter fails and omits a result", () => {
    const adapter = join(root, "failed.mjs");
    writeFileSync(adapter, "console.error('reviewer unavailable'); process.exitCode = 3;");
    const result = review("--", process.execPath, adapter);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Adapter failed \(3\)/);
    const directory = requestDirectory();
    expect(readdirSync(directory)).not.toContain("result.json");
    expect(readFileSync(join(directory, "adapter.log"), "utf8")).toMatch(/reviewer unavailable/);
  });
});

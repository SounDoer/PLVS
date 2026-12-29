import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cwd } from "node:process";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(cwd(), ".github", "workflows", "ci.yml"), "utf8");
const workflow = parse(source);
const packageWorkflow = parse(
  readFileSync(join(cwd(), ".github", "workflows", "package-check.yml"), "utf8")
);

function commands(job) {
  return (job.steps ?? [])
    .map((step) => step.run)
    .filter(Boolean)
    .join("\n");
}

describe("ordinary CI lanes", () => {
  it("adds full push CI for fixes and rehearsals while keeping PRs on main", () => {
    expect(workflow.on.push).toEqual({ branches: ["main", "hotfix/*", "rehearsal/*"] });
    const changes = workflow.jobs.scope.steps.find((step) => step.id === "changes");
    expect(changes.run).toMatch(
      /refs\/heads\/hotfix\/\*.*refs\/heads\/rehearsal\/\*[^]*?--committed-only .*--full/
    );
    expect(workflow.on.pull_request).toEqual({ branches: ["main"] });
  });

  it("cancels superseded work and exports every classifier lane", () => {
    expect(workflow.concurrency).toEqual({
      group: "ci-${{ github.workflow }}-${{ github.ref }}",
      "cancel-in-progress": true,
    });
    expect(workflow.jobs.scope.outputs).toEqual({
      scope: "${{ steps.changes.outputs.scope }}",
      contracts: "${{ steps.changes.outputs.contracts }}",
      firmware: "${{ steps.changes.outputs.firmware }}",
      frontend: "${{ steps.changes.outputs.frontend }}",
      native: "${{ steps.changes.outputs.native }}",
      package_windows: "${{ steps.changes.outputs.package_windows }}",
      package_macos: "${{ steps.changes.outputs.package_macos }}",
      package_linux: "${{ steps.changes.outputs.package_linux }}",
    });
  });

  it("ranges a main push from the last passing CI run", () => {
    const step = workflow.jobs.scope.steps.find((step) => step.id === "changes");
    expect(step.env.PR_BASE_SHA).toBe("${{ github.event.pull_request.base.sha }}");
    expect(step.env.GH_TOKEN).toBe("${{ github.token }}");
    expect(step.run).toContain('${PR_BASE_SHA:-$(node scripts/ci-base.mjs "$HEAD_SHA")}');
    expect(source).not.toContain("github.event.before");
  });

  it("puts the cheap license gate ahead of every expensive lane", () => {
    expect(workflow.jobs.licenses.needs).toBe("scope");
    expect(workflow.jobs.licenses.if).toBeUndefined();
    for (const name of [
      "contracts",
      "frontend",
      "rust",
      "rust-windows",
      "rust-macos",
      "package-check",
    ]) {
      expect(workflow.jobs[name].needs, name).toEqual(["scope", "licenses"]);
    }
    expect(workflow.jobs.contracts.if).toBe("needs.scope.outputs.contracts == 'true'");
    expect(workflow.jobs.frontend.if).toBe("needs.scope.outputs.frontend == 'true'");
    for (const name of ["rust", "rust-windows", "rust-macos"]) {
      const native = commands(workflow.jobs[name]);
      const fetch = native.indexOf("node scripts/fetch-ffmpeg-sidecar.mjs");
      expect(fetch, name).toBeGreaterThanOrEqual(0);
      expect(native.indexOf("cargo test --workspace"), name).toBeGreaterThan(fetch);
      expect(workflow.jobs[name].if).toBe("needs.scope.outputs.native == 'true'");
    }
    const signals = commands(workflow.jobs.rust);
    expect(signals).toContain("npm run verify:metering\n");
    for (const suite of ["analysis", "display"])
      expect(signals).toContain("npm run verify:metering -- --suite " + suite);
    expect(workflow.jobs["package-check"].uses).toBe("./.github/workflows/package-check.yml");
    expect(workflow.jobs["package-check"].with).toEqual({
      windows: "${{ needs.scope.outputs.package_windows == 'true' }}",
      macos: "${{ needs.scope.outputs.package_macos == 'true' }}",
      linux: "${{ needs.scope.outputs.package_linux == 'true' }}",
    });
  });

  it("executes the Dock policy check on macOS even without the frontend lane", () => {
    const job = workflow.jobs["rust-macos"];
    expect(job["runs-on"]).toMatch(/^macos-/);
    const step = job.steps.find((step) => step.run === "node scripts/macos/check-dock-policy.mjs");
    expect(step).toBeDefined();
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeFalsy();
    expect(job["continue-on-error"]).toBeFalsy();
  });

  it("checks the signed feed on Linux independently of desktop builds", () => {
    const job = workflow.jobs.contracts;
    expect(job["runs-on"]).toMatch(/^ubuntu-/);
    const step = job.steps.find((s) => s.run?.includes("npm run check:firmware"));
    expect(step.if).toBe("needs.scope.outputs.firmware == 'true'");
    expect(step["continue-on-error"]).toBeFalsy();
    const command = JSON.parse(readFileSync("package.json", "utf8")).scripts["check:firmware"];
    expect(command).toContain("-p plvs-firmware-verifier --all-features && cargo run --locked");
    expect(command).toContain(
      "--catalog-only --public-key firmware/firmware.pub --catalog firmware/catalog.json"
    );
  });

  it("checks product publication inputs in the contracts lane", () => {
    expect(commands(workflow.jobs.contracts)).toContain("node scripts/privacy-review.mjs check");
    expect(commands(workflow.jobs.contracts)).toContain("npm run sharesets:source:check");
    expect(workflow.jobs.website).toBeUndefined();
  });

  it("uses the reviewed decoder sidecar for tests without an apt FFmpeg download", () => {
    const contractCommands = commands(workflow.jobs.contracts);
    expect(contractCommands).toContain("npm run ffmpeg:fetch");
    expect(contractCommands).toContain("npm test");
    expect(contractCommands).toContain("npm run test:coverage");
    expect(workflow.jobs.contracts.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          env: {
            PLVS_FFMPEG:
              "${{ github.workspace }}/src-tauri/binaries/ffmpeg-x86_64-unknown-linux-gnu",
          },
        }),
      ])
    );
    expect(source).not.toContain("name: Install ffmpeg");
  });

  it("collects metrics in either test lane and keeps mutation failures blocking", () => {
    const steps = workflow.jobs.contracts.steps;
    const tests = steps.filter((step) => /^npm (test|run test:coverage)\b/.test(step.run ?? ""));
    expect(tests).toHaveLength(2);
    for (const step of tests) expect(step.run).toContain("--outputFile.json=artifacts/vitest.json");
    const mutation = steps.find((step) => step.run === "npm run test:mutations");
    expect(mutation).toBeDefined();
    expect(mutation.if).toBeUndefined();
    expect(mutation["continue-on-error"]).toBeFalsy();
    const metrics = steps.find((step) => step.run?.startsWith("node scripts/test-metrics.mjs "));
    const upload = steps.find((step) => step.with?.path === "artifacts/metrics.json");
    for (const step of [metrics, upload]) {
      expect(step).toBeDefined();
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeFalsy();
    }
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload.with["if-no-files-found"]).toBe("error");
    expect(steps.indexOf(metrics)).toBeGreaterThan(steps.indexOf(tests[1]));
    expect(steps.indexOf(upload)).toBeGreaterThan(steps.indexOf(metrics));
    const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
    for (const command of ["check", "check:contracts"])
      expect(scripts[command]).toContain("&& npm run test:mutations");
  });

  it("runs platform-independent Rust formatting once and bounds network work", () => {
    expect(commands(workflow.jobs.rust)).toContain("cargo fmt --all -- --check");
    expect(commands(workflow.jobs["rust-windows"])).not.toContain("cargo fmt");
    expect(commands(workflow.jobs["rust-macos"])).not.toContain("cargo fmt");
    expect(commands(workflow.jobs.rust)).toContain("Acquire::Retries=3");
    expect(workflow.jobs.rust["timeout-minutes"]).toBe(35);
    expect(workflow.jobs["rust-windows"]["timeout-minutes"]).toBe(30);
    expect(workflow.jobs["rust-macos"]["timeout-minutes"]).toBe(30);
  });

  it("bypasses the slow Azure mirror before bounded Linux dependency installs", () => {
    const job = workflow.jobs.rust;
    const install = job.steps.find((step) => step.run?.includes("sudo apt-get"));
    expect(install["timeout-minutes"]).toBe(10);
    expect(install.run).toContain(
      "sudo sed -i '/azure\\.archive\\.ubuntu\\.com/d' /etc/apt/apt-mirrors.txt"
    );
    expect(install.run.indexOf("sudo sed")).toBeLessThan(install.run.indexOf("sudo apt-get"));
    expect(install.run).toContain("Acquire::Retries=3");
  });

  it("uses refreshed signed indexes for the Ubuntu package build and its clean install", () => {
    const job = packageWorkflow.jobs.linux;
    const install = job.steps.find((step) => step.run?.includes("--download-only"));
    expect(install["timeout-minutes"]).toBe(10);
    expect(install.run).toContain("--error-on=any update");
    expect(install.run).toContain("signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg");
    expect(install.run).toContain("PLVS_UBUNTU_MIRRORS=${available[*]}");
    expect(commands(job)).toContain("--preserve-env=PLVS_UBUNTU_MIRRORS");
  });
});

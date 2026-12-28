import assert from "node:assert/strict";
import { coreCases, officialCases } from "./cases.mjs";
import { createAnalysis } from "./analysis.mjs";
import { createDisplay } from "./display.mjs";
import { timingCases } from "./timing.mjs";
import { compare } from "./report.mjs";
import { caseSetVersions } from "../verify-metering.mjs";
import { TAG as decoder } from "../fetch-ffmpeg-sidecar.mjs";

export const platforms = { windows: "win32-x64", macos: "darwin-arm64", linux: "linux-x64" };
export const referenceTests = [
  "compare_mono_reproduction_and_peaks_with_ffmpeg",
  "plvs_meters_agree_with_ffmpeg_ebur128",
];
export const cases = {
  core: coreCases,
  official: officialCases,
  timing: timingCases,
  analysis: createAnalysis().cases,
  display: createDisplay().cases,
};
const credit = "EBU test sequences © EBU";

export function referenceResult(stdout, ffmpeg) {
  const lines = stdout.split(/\r?\n/);
  for (const name of referenceTests)
    assert.ok(lines.includes(`test dsp::ffmpeg_reference::${name} ... ok`), "Missing test " + name);
  assert.match(stdout, /test result: ok\. 2 passed; 0 failed; 0 ignored;/);
  return { ffmpeg, passed: referenceTests };
}

// Rebuild every public field from the candidate's rules. Never copy inputs,
// filesystem paths, child process output or raw reports into a public artifact.
function publicSuite(name, run) {
  const { started, rows } = run;
  assert.equal(new Date(started).toISOString(), started);
  assert.equal(rows.length, cases[name].length);
  return {
    started,
    caseSetVersion: caseSetVersions[name],
    ...(["official", "display", "timing"].includes(name) ? { decoder } : {}),
    rows: cases[name].map(({ id, checks, reason }, index) => {
      const row = rows[index];
      assert.equal(row.id, id);
      if (!checks.length) {
        assert.ok(reason && name === "official" && Number.isFinite(row.integratedLufs));
        return { id, integratedLufs: row.integratedLufs };
      }
      assert.equal(row.checks.length, checks.length);
      return {
        id,
        checks: checks.map((rule, i) => {
          const { observed } = row.checks[i];
          const { metric, unit, expected, min, max, finite, status } = compare(rule, observed);
          assert.equal(status, "pass", `${name} ${id} ${metric} failed`);
          return { metric, unit, expected, min, max, finite, observed };
        }),
      };
    }),
  };
}

function canonicalPlatform({ environment, reference, suites }, platform, identity) {
  const { version, revision, runId } = identity;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.match(runId, /^[1-9]\d*$/);
  assert.ok(Object.hasOwn(platforms, platform));
  const { node, rust } = environment;
  assert.match(node, /^v\d+\.\d+\.\d+$/);
  assert.match(rust, /^rustc \d+\.\d+\.\d+ \([a-f0-9]+ \d{4}-\d\d-\d\d\)$/);
  assert.match(reference.ffmpeg, /^[a-zA-Z0-9][a-zA-Z0-9.+_~-]{0,95}$/);
  const result = {
    environment: { version, revision, runId, platform: platforms[platform], node, rust },
    reference: { ffmpeg: reference.ffmpeg, passed: referenceTests },
    suites: Object.fromEntries(
      Object.keys(cases).map((name) => [name, publicSuite(name, suites[name])])
    ),
  };
  return JSON.parse(JSON.stringify(result));
}

export function projectPlatform(runs, reference, platform, identity) {
  const suites = {};
  const { revision, node, rust } = runs[0];
  const environment = { ...identity, platform: runs[0].platform, node, rust };
  assert.equal(revision, identity.revision);
  assert.equal(runs.length, Object.keys(cases).length);
  for (const run of runs) {
    assert.equal(run.schemaVersion, 1);
    assert.equal(run.status, "pass", run.suite + " did not pass");
    assert.equal(run.dirty, false, "Metering requires a clean checkout");
    assert.deepEqual(
      [run.revision, run.platform, run.node, run.rust],
      [revision, environment.platform, node, rust]
    );
    assert.equal(run.caseSetVersion, caseSetVersions[run.suite]);
    if (["official", "timing", "display"].includes(run.suite)) assert.equal(run.decoder, decoder);
    for (const row of run.rows) {
      if (run.suite === "official") {
        assert.ok(row.input.durationMs > 0);
        assert.equal(row.input.durationMs, row.input.decodedDurationMs);
      }
      assert.equal(row.status, row.checks.length ? "pass" : "observed only");
    }
    suites[run.suite] = run;
  }
  const result = canonicalPlatform({ environment, reference, suites }, platform, identity);
  assert.deepEqual(environment, result.environment);
  assert.deepEqual(reference, result.reference);
  return result;
}

export function collectPlatforms(records, { version, revision, runId }) {
  const identity = { version, revision, runId };
  assert.deepEqual(Object.keys(records).sort(), Object.keys(platforms).sort());
  for (const platform of Object.keys(platforms)) {
    const record = records[platform];
    assert.deepEqual(
      record,
      canonicalPlatform(record, platform, identity),
      "Invalid metering evidence for " + platform
    );
  }
  return { schemaVersion: 1, credit, ...identity, platforms: records };
}

export function validateMetering(report, version, revision, runId = report.runId) {
  assert.deepEqual(report, collectPlatforms(report.platforms, { version, revision, runId }));
}

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { collectPlatforms, referenceResult, referenceTests, validateMetering } from "./public.mjs";
import { samplePlatforms } from "./publicFixture.mjs";

const identity = { version: "1.2.3", revision: "a".repeat(40), runId: "73" };
const records = samplePlatforms(identity);
describe("public metering evidence", () => {
  it("publishes the reviewed Analysis v2 rules exactly across native math implementations", () => {
    // Fingerprint only the reviewed rules (0f0ba7b7), never the readings or environment.
    const { caseSetVersion, rows } = records.macos.suites.analysis;
    const rules = rows.map(({ id, checks }) => ({
      id,
      checks: checks.map(({ observed: _observed, ...rule }) => rule),
    }));
    expect(caseSetVersion).toBe(2);
    expect(createHash("sha256").update(JSON.stringify(rules)).digest("hex")).toBe(
      "a365242364be01dbea9cae8887f26f72756d5650999782b6b5fe2dd0834cfd75"
    );
  });

  it("accepts the measured off-bin level but rejects both rule drift and out-of-range data", () => {
    const copy = structuredClone(records);
    const row = copy.macos.suites.analysis.rows.find(({ id }) => id === "spectrum/44100/off-bin");
    const level = row.checks.find(({ metric }) => metric === "level @ 1388.8916015625 Hz");
    level.observed = -10.047164916992188;
    expect(collectPlatforms(copy, identity).platforms.macos).toEqual(copy.macos);
    // The old arm64 target from the failed rehearsal must still fail strict collection.
    level.expected = -10.047164314625697;
    expect(() => collectPlatforms(copy, identity)).toThrow(/Invalid metering evidence/);
    level.expected = -10.047164314625704;
    level.observed = level.max;
    expect(collectPlatforms(copy, identity).platforms.macos).toEqual(copy.macos);
    level.observed += 1e-13;
    expect(() => collectPlatforms(copy, identity)).toThrow(/level @ .* failed/);
  });

  it("keeps only approved fields and validates the complete report", () => {
    const report = collectPlatforms(records, identity);
    expect(JSON.stringify(report)).not.toMatch(/private|\.wav|\.zip|input|baseline/i);
    validateMetering(JSON.parse(JSON.stringify(report)), identity.version, identity.revision);
    expect(() => validateMetering(report, identity.version, "f".repeat(40))).toThrow();
  });
  it.each([
    ["missing platform", (r) => delete r.linux],
    ["substituted platform", (r) => (r.macos = r.windows)],
    ["another workflow run", (r) => (r.windows.environment.runId = "99")],
    ["another version", (r) => (r.macos.environment.version = "1.2.4")],
    ["unapproved data", (r) => (r.linux.path = "/home/runner")],
    ["missing case", (r) => r.windows.suites.analysis.rows.pop()],
    ["failed reading", (r) => (r.macos.suites.official.rows[0].checks[0].observed = -22)],
    ["looser tolerance", (r) => (r.windows.suites.core.rows[0].checks[0].max = 0)],
    ["missing reference", (r) => r.linux.reference.passed.pop()],
  ])("rejects %s", (_, mutate) => {
    const copy = structuredClone(records);
    mutate(copy);
    expect(() => collectPlatforms(copy, identity)).toThrow();
  });
  it.each(["7.1.1-1~deb13u1", "9.0.2", "n8.1-12-gabcd+build_1", "a".repeat(96)])(
    "preserves reference FFmpeg version %s",
    (ffmpeg) => {
      const copy = structuredClone(records);
      copy.linux.reference.ffmpeg = ffmpeg;
      expect(collectPlatforms(copy, identity).platforms.linux.reference.ffmpeg).toBe(ffmpeg);
    }
  );
  it.each(["~build", "a".repeat(97), "9.0 PATH", "9.0/path", "9.0<tag>"])(
    "rejects unsafe or oversized reference FFmpeg version %s",
    (ffmpeg) => {
      const copy = structuredClone(records);
      copy.linux.reference.ffmpeg = ffmpeg;
      expect(() => collectPlatforms(copy, identity)).toThrow();
    }
  );
  it("requires both independent tests even when cargo returns success", () => {
    const stdout =
      referenceTests.map((name) => "test dsp::ffmpeg_reference::" + name + " ... ok").join("\n") +
      "\ntest result: ok. 2 passed; 0 failed; 0 ignored;";
    expect(referenceResult(stdout, "8.1").passed).toEqual(referenceTests);
    expect(() => referenceResult(stdout.replace(referenceTests[0], "other"), "8.1")).toThrow();
    expect(() => referenceResult("test result: ok. 0 passed;", "8.1")).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { collectPlatforms, referenceResult, referenceTests, validateMetering } from "./public.mjs";
import { samplePlatforms } from "./publicFixture.mjs";

const identity = { version: "1.2.3", revision: "a".repeat(40), runId: "73" };
const records = samplePlatforms(identity);
describe("public metering evidence", () => {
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

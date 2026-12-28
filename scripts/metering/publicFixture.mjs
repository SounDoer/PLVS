// Test-only records use the target for each observed value.
import { TAG as decoder } from "../fetch-ffmpeg-sidecar.mjs";
import { caseSetVersions } from "../verify-metering.mjs";
import { cases, platforms, projectPlatform, referenceTests } from "./public.mjs";
function fixture(key, identity) {
  const runs = Object.entries(cases).map(([suite, items]) => ({
    schemaVersion: 1,
    caseSetVersion: caseSetVersions[suite],
    suite,
    decoder,
    revision: identity.revision,
    dirty: false,
    status: "pass",
    platform: platforms[key],
    started: "2026-01-02T03:04:05.000Z",
    node: "v24.0.0",
    rust: "rustc 1.100.0 (123abcd 2026-11-09)",
    rows: items.map(({ id, checks }) => ({
      id,
      input: { durationMs: 100, decodedDurationMs: 100, path: "private.wav" },
      status: checks.length ? "pass" : "observed only",
      integratedLufs: -23,
      checks: checks.map((rule) => ({ observed: rule.finite ? 0 : rule.expected })),
    })),
  }));
  return projectPlatform(runs, { ffmpeg: "8.1", passed: referenceTests }, key, identity);
}

export function samplePlatforms(identity) {
  return Object.fromEntries(Object.keys(platforms).map((key) => [key, fixture(key, identity)]));
}

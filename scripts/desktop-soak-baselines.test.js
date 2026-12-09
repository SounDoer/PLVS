import { describe, expect, it } from "vitest";

import { desktopMemorySummary } from "./soak-desktop.mjs";
import { sanitizeDesktopRecording } from "./desktop-soak-baselines.mjs";

const result = {
  meta: {
    type: "meta",
    contract: 1,
    commit: "a".repeat(40),
    platform: "darwin",
    arch: "arm64",
    osRelease: "24.6.0",
    rigRevision: "1",
    runner: "private-runner-name",
    device: "private-device-name",
    appPid: 10,
    scenario: "default",
    seconds: 14_400,
    every: 2,
    layout: {
      panelIds: ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
      historyRetentionSec: 14_400,
      visibleSeconds: 60,
    },
  },
  summary: { uiDroppedFrames: 0, audioDroppedChunks: 0 },
};

const sample = (t) => ({
  type: "sample",
  t,
  processes: [
    { kind: "host", pid: 10, workingSetMb: 90 },
    { kind: "renderer", pid: 11, workingSetMb: 400 },
    { kind: "network", pid: 12, workingSetMb: 60 },
  ],
});
const samples = Array.from({ length: 7201 }, (_, index) => sample(index * 2));
function withSamples(run, raw) {
  return {
    ...run,
    summary: {
      ...run.summary,
      sampleCount: raw.length,
      memory: desktopMemorySummary(raw, run.meta.seconds),
    },
  };
}
const evidence = (run, raw) => [run.meta, ...raw, { type: "summary", ...run.summary }];
Object.assign(result, withSamples(result, samples));

describe("desktop soak fixture preparation", () => {
  it("keeps anonymous host and renderer data for a complete capture", () => {
    const fixture = sanitizeDesktopRecording(result, evidence(result, samples));
    expect(fixture.samples.at(-1)).toEqual({ t: 14_400, rendererRssMiB: 400, hostRssMiB: 90 });
    expect(fixture.meta).not.toHaveProperty("runner");
    expect(fixture.meta).not.toHaveProperty("device");
    expect(fixture.meta).not.toHaveProperty("appPid");
  });

  it("rejects incomplete timelines and missing process attribution", () => {
    const truncated = samples.slice(0, -1);
    const short = withSamples(result, truncated);
    expect(() => sanitizeDesktopRecording(short, evidence(short, truncated))).toThrow(/complete/);
    expect(() =>
      sanitizeDesktopRecording(result, evidence(result, samples.toSpliced(3, 1)))
    ).toThrow(/sample count/);
    const missing = samples.with(1, { ...sample(2), processes: [sample(2).processes[0]] });
    const missingResult = withSamples(result, missing);
    expect(() => sanitizeDesktopRecording(missingResult, evidence(missingResult, missing))).toThrow(
      /attributable RSS/
    );
  });

  it("rejects a run carrying a failure or dropped audio", () => {
    expect(() =>
      sanitizeDesktopRecording(result, [...evidence(result, samples), { type: "failure" }])
    ).toThrow(/failed/);
    const failed = { ...result, summary: { ...result.summary, audioDroppedChunks: 1 } };
    expect(() => sanitizeDesktopRecording(failed, evidence(failed, samples))).toThrow(/failed/);
  });

  it("rejects mixed run identities but retains diagnostic samples when attribution is missing", () => {
    const other = { ...result, meta: { ...result.meta, commit: "b".repeat(40) } };
    expect(() => sanitizeDesktopRecording(result, evidence(other, samples))).toThrow(/must match/);
    const missing = samples.with(1, { ...sample(2), processes: [sample(2).processes[0]] });
    const missingResult = withSamples(result, missing);
    const advisory = sanitizeDesktopRecording(missingResult, evidence(missingResult, missing), {
      requireComplete: false,
    });
    expect(advisory.samples[1].rendererRssMiB).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { sanitizeDesktopRecording } from "./desktop-soak-baselines.mjs";

const result = {
  meta: {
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
const rows = Array.from({ length: 7201 }, (_, index) => sample(index * 2));

describe("desktop soak fixture preparation", () => {
  it("keeps anonymous host and renderer data for a complete capture", () => {
    const fixture = sanitizeDesktopRecording(result, rows);
    expect(fixture.samples.at(-1)).toEqual({ t: 14_400, rendererRssMiB: 400, hostRssMiB: 90 });
    expect(fixture.meta).not.toHaveProperty("runner");
    expect(fixture.meta).not.toHaveProperty("device");
    expect(fixture.meta).not.toHaveProperty("appPid");
  });

  it("rejects incomplete timelines and missing process attribution", () => {
    expect(() => sanitizeDesktopRecording(result, rows.slice(0, -1))).toThrow(/complete/);
    const missing = rows.with(1, { ...sample(2), processes: [sample(2).processes[0]] });
    expect(() => sanitizeDesktopRecording(result, missing)).toThrow(/attributable RSS/);
  });

  it("rejects a run carrying a failure or dropped audio", () => {
    expect(() => sanitizeDesktopRecording(result, [...rows, { type: "failure" }])).toThrow(
      /failed/
    );
    expect(() =>
      sanitizeDesktopRecording(
        { ...result, summary: { ...result.summary, audioDroppedChunks: 1 } },
        rows
      )
    ).toThrow(/failed/);
  });
});

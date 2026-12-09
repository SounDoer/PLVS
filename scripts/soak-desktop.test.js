import { describe, expect, it } from "vitest";

import {
  desktopMemorySummary,
  desktopSurfaceFailure,
  MAX_VISIBLE_FRAME_GAP_MS,
  stereoCaptureFailure,
} from "./soak-desktop.mjs";

function sample(runtime = {}) {
  return {
    runtime: {
      documentHidden: false,
      latestRafAgeMs: 10,
      rafGapMaxMs: 54,
      ...runtime,
    },
  };
}

describe("desktop soak surface validation", () => {
  it("accepts a visible renderer with fresh animation frames", () => {
    expect(desktopSurfaceFailure(sample())).toBeNull();
  });

  it("rejects a hidden renderer", () => {
    expect(desktopSurfaceFailure(sample({ documentHidden: true }))).toMatch(/hidden/);
  });

  it("rejects both a currently stale renderer and a recovered long pause", () => {
    expect(desktopSurfaceFailure(sample({ latestRafAgeMs: MAX_VISIBLE_FRAME_GAP_MS + 1 }))).toMatch(
      /stale/
    );
    expect(desktopSurfaceFailure(sample({ rafGapMaxMs: MAX_VISIBLE_FRAME_GAP_MS + 1 }))).toMatch(
      /maximum gap/
    );
  });

  it("does not invent a failure for unsupported animation metrics", () => {
    expect(desktopSurfaceFailure(sample({ latestRafAgeMs: null, rafGapMaxMs: null }))).toBeNull();
  });
});

describe("desktop stereo soak measurements", () => {
  it("requires a fresh signal on both lanes and a continuous capture session", () => {
    const reading = {
      source: { state: "running", sessionGeneration: 3 },
      sample: { freshness: "fresh" },
      topology: { channelCount: 2 },
      levels: { channels: [{ peakDbfs: -20 }, { peakDbfs: -26 }] },
    };
    expect(stereoCaptureFailure(reading, 3)).toBeNull();
    expect(stereoCaptureFailure(reading, 4)).toMatch(/restarted/);
    expect(
      stereoCaptureFailure(
        {
          ...reading,
          levels: { channels: [...reading.levels.channels].reverse() },
        },
        3
      )
    ).toMatch(/expected rig signal/);
    expect(
      stereoCaptureFailure(
        {
          ...reading,
          levels: { channels: [{ peakDbfs: -20 }, { peakDbfs: null }] },
        },
        3
      )
    ).toMatch(/both stereo channels/);
  });

  it("reports the first sample at or after each checkpoint and the renderer-only peak", () => {
    const memory = (t, renderer, host) => ({
      t,
      processes: [
        { kind: "renderer", workingSetMb: renderer },
        { kind: "host", workingSetMb: host },
      ],
    });
    const summary = desktopMemorySummary(
      [memory(0, 10, 500), memory(3599, 80, 60), memory(3600.2, 30, 65), memory(14400.1, 70, 65)],
      14400
    );
    expect(summary.afterOneHour).toMatchObject({ elapsedSeconds: 3600.2, rendererRssMiB: 30 });
    expect(summary.afterFourHours).toMatchObject({ elapsedSeconds: 14400.1, rendererRssMiB: 70 });
    expect(summary.peak.rendererRssMiB).toBe(80);
  });
});

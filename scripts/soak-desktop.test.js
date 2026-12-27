import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { launchDesktopPerfRig, stopDesktopPerfRig } from "./desktop-perf-rig.mjs";
import { leasePath, machineLeaseDirectory } from "./rig-lease.mjs";
import {
  configureStereoSoak,
  desktopMemorySummary,
  desktopSurfaceFailure,
  MAX_VISIBLE_FRAME_GAP_MS,
  runDesktopSoak,
  stereoCaptureFailure,
} from "./soak-desktop.mjs";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));
vi.mock("./rig-lease.mjs", async (importOriginal) => ({
  ...(await importOriginal()),
  machineLeaseDirectory: vi.fn(),
}));
vi.mock("./desktop-perf-rig.mjs", () => ({
  launchDesktopPerfRig: vi.fn(),
  configureScenario: vi.fn(),
  startLiveCapture: vi.fn(),
  stopDesktopPerfRig: vi.fn(),
  parseRigArgs: vi.fn(),
}));

it("records a failed ps sample, stops the desktop rig and releases its lease", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "plvs-soak-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  vi.mocked(machineLeaseDirectory).mockReturnValue(root);
  const out = join(root, "run", "samples.jsonl");
  const rig = {
    app: { pid: 100, exitCode: null, signalCode: null },
    player: { exitCode: null, signalCode: null },
    session: {
      platform: "darwin",
      control: () => ({ features: { window: { minimize: true } } }),
      readPerformanceSnapshot: () => ({ renderer: { animationFrame: {} } }),
    },
  };
  vi.mocked(launchDesktopPerfRig).mockImplementationOnce(async () => {
    expect(existsSync(leasePath(root))).toBe(true);
    return rig;
  });
  vi.mocked(spawnSync).mockImplementation((command) => {
    if (command === "git") return { stdout: "commit" };
    expect(command).toBe("ps");
    return { status: null, signal: "SIGTERM", error: { code: "ENOBUFS" } };
  });
  const reason =
    "ps failed (status=null, signal=SIGTERM, code=ENOBUFS, stdoutBytes=0, stderrBytes=0)";
  await expect(
    runDesktopSoak({ scenario: "heavy", seconds: 1, every: 1, out }, vi.fn())
  ).rejects.toThrow(reason);
  const rows = (await readFile(out, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(rows).toMatchObject([{ type: "meta" }, { type: "failure", reason }]);
  expect(existsSync(join(root, "run", "result.json"))).toBe(false);
  expect(stopDesktopPerfRig).toHaveBeenCalledExactlyOnceWith(rig);
  expect(existsSync(leasePath(root))).toBe(false);
});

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
  it.for([undefined, 14400])(
    "configures and verifies retention %s independently of duration",
    async (requested, { onTestFinished }) => {
      const directory = await mkdtemp(join(tmpdir(), "plvs-soak-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const expected = requested ?? 600;
      const panelIds = [
        "levelMeter",
        "loudness",
        "spatial-scope",
        "spectrogram",
        "spectrum",
        "stats",
        "stereo-map",
        "vectorscope",
        "waveform",
      ];
      let retention = expected;
      const session = {
        inspect: () => ({
          revision: 2,
          workspace: {
            layout: { children: panelIds.map((panelId) => ({ type: "panel", panelId })) },
          },
        }),
        control: ([family, command]) => {
          if (family === "settings" && command === "inspect")
            return { historyRetentionSec: retention };
          if (family === "axis")
            return {
              panels: [
                { id: "waveform", axes: { time: { range: { windowSec: 60, offsetSec: 0 } } } },
              ],
            };
        },
      };
      await expect(configureStereoSoak(session, directory, requested)).resolves.toMatchObject({
        historyRetentionSec: expected,
        visibleSeconds: 60,
      });
      expect(JSON.parse(await readFile(join(directory, "settings.json"), "utf8"))).toEqual({
        historyRetentionSec: expected,
      });
      retention = 7200;
      await expect(configureStereoSoak(session, directory, requested)).rejects.toThrow(/history/);
    }
  );

  it("requires a fresh signal on both lanes and a continuous capture session", () => {
    const reading = {
      source: { state: "running", sessionGeneration: 3 },
      sample: { freshness: "fresh" },
      topology: { channelCount: 2 },
      levels: { channels: [{ peakDbfs: -20 }, { peakDbfs: -26 }] },
    };
    expect(stereoCaptureFailure(reading, 3)).toBeNull();
    expect(stereoCaptureFailure({ ...reading, source: { state: "running" } })).toMatch(
      /generation/
    );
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

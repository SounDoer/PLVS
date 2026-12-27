import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  LINUX_DEFAULT_EXE,
  MACOS_DEFAULT_EXE,
  conflictingMacDevPids,
  defaultDesktopExecutable,
  macConsoleIsLocked,
  matchCaptureDeviceId,
  parseRigArgs,
  removeDesktopPerfProfile,
} from "./desktop-perf-rig.mjs";

describe("parseRigArgs", () => {
  it("selects the native optimized executable", () => {
    expect(defaultDesktopExecutable("darwin")).toBe(MACOS_DEFAULT_EXE);
    expect(defaultDesktopExecutable("linux")).toBe(LINUX_DEFAULT_EXE);
    expect(defaultDesktopExecutable("win32")).toMatch(/plvs\.exe$/);
  });

  it("finds conflicting dev applications without matching unrelated PLVS identities", () => {
    expect(
      conflictingMacDevPids(
        `
          10 /repo/src-tauri/target/release/bundle/macos/PLVS Dev.app/Contents/MacOS/plvs
          11 /Applications/PLVS.app/Contents/MacOS/plvs
          12 /repo/src-tauri/target/release/bundle/macos/PLVS Dev.app/Contents/MacOS/plvs --flag
        `,
        "/repo/src-tauri/target/release/bundle/macos/PLVS Dev.app/Contents/MacOS/plvs"
      )
    ).toEqual([10, 12]);
  });

  it("recognizes the public macOS console-lock state", () => {
    expect(macConsoleIsLocked('"IOConsoleLocked" = Yes')).toBe(true);
    expect(macConsoleIsLocked('"IOConsoleLocked" = No')).toBe(false);
  });

  it("resolves a Linux monitor label to the listed device id", () => {
    const devices = [
      {
        id: "lb-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        label: "Monitor of Built-in Audio Analog Stereo",
      },
      { id: "lb-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", label: "Monitor of plvs_rig_test" },
      { id: "cap-cccccccccccccccccccccccccccccccc", label: "Built-in Audio Analog Stereo" },
    ];
    expect(matchCaptureDeviceId(devices, "plvs_rig_test")).toBe(
      "lb-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    );
    expect(matchCaptureDeviceId(devices, "lb-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(
      "lb-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    );
    expect(() => matchCaptureDeviceId(devices, "missing")).toThrow(/matched 0 devices/);
  });

  it("parses the shared desktop performance options", () => {
    const options = parseRigArgs([
      "--port=9333",
      "--scenario",
      "heavy",
      "--seconds",
      "60",
      "--every=5",
      "--browser-args=--disable-gpu",
    ]);
    expect(options).toMatchObject({
      port: 9333,
      scenario: "heavy",
      seconds: 60,
      every: 5,
      browserArgs: "--disable-gpu",
    });
  });

  it.each([
    [7200, 600],
    [14400, 14400],
    [28800, 14400],
    [86400, 600],
    [10800, 1800],
    [10800, 0],
  ])(
    "runs for %i seconds independently of %i seconds of history",
    (seconds, historyRetentionSec) => {
      const defaults = { historyRetentionSec: 600, seconds: 7200 };
      expect(
        parseRigArgs(
          [
            "--seconds",
            String(seconds),
            "--history-seconds",
            String(historyRetentionSec),
            "--wait",
          ],
          defaults
        )
      ).toMatchObject({ seconds, historyRetentionSec, wait: true });
    }
  );

  it("changes only the requested timing and rejects unsupported history before launch", () => {
    const defaults = { historyRetentionSec: 600, seconds: 7200 };
    expect(parseRigArgs(["--history-seconds=3600"], defaults)).toMatchObject({
      seconds: 7200,
      historyRetentionSec: 3600,
    });
    expect(parseRigArgs(["--seconds", "9900"], defaults)).toMatchObject({
      seconds: 9900,
      historyRetentionSec: 600,
    });
    expect(() => parseRigArgs(["--history-seconds", "123"], defaults)).toThrow(/history-seconds/);
    expect(() =>
      parseRigArgs(["--history-seconds", "600", "--scenario", "heavy"], defaults)
    ).toThrow(/stereo/);
    expect(() => parseRigArgs(["--profile", "unknown"], defaults)).toThrow(/unknown argument/);
  });

  it("rejects an unknown scenario and non-positive timing", () => {
    expect(() => parseRigArgs(["--scenario", "unknown"])).toThrow(/scenario/);
    expect(() => parseRigArgs(["--seconds", "0"])).toThrow(/positive/);
  });
});

describe("desktop performance profile cleanup", () => {
  it("requests bounded filesystem retries and propagates a persistent lock", async () => {
    const folder = join(tmpdir(), "plvs-desktop-perf-test");
    const locked = Object.assign(new Error("busy"), { code: "EBUSY" });
    const remove = vi.fn().mockRejectedValue(locked);
    await expect(removeDesktopPerfProfile(folder, remove)).rejects.toBe(locked);
    expect(remove).toHaveBeenCalledWith(folder, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 150,
    });
  });

  it("never removes unrelated or nested directories", async () => {
    const remove = vi.fn();
    for (const folder of [tmpdir(), join(tmpdir(), "other", "plvs-desktop-perf-test")]) {
      await expect(removeDesktopPerfProfile(folder, remove)).rejects.toThrow(/unexpected/);
    }
    expect(remove).not.toHaveBeenCalled();
  });
});

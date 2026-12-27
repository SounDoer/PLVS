import { expect, it } from "vitest";
import { DEFAULT_HISTORY_RETENTION_SEC } from "../src/settings/defaults.js";
import { profileForArgs } from "./soak-profiles.mjs";

it("uses the app's ten-minute default for an unqualified soak", () => {
  expect(profileForArgs([])).toEqual({
    seconds: 7200,
    historyRetentionSec: DEFAULT_HISTORY_RETENTION_SEC,
  });
});

it.each([
  ["daily-2h", 7200, 600],
  ["legacy-4h", 14400, 14400],
  ["rollover-8h", 28800, 14400],
  ["endurance-24h", 86400, 600],
])("selects %s without changing the rig arguments", (name, seconds, historyRetentionSec) => {
  const args = ["--wait", "--profile", name, "--every", "2"];
  expect(profileForArgs(args)).toEqual({ seconds, historyRetentionSec });
  expect(args).toEqual(["--wait", "--every", "2"]);
});

it("refuses unknown and conflicting profile arguments", () => {
  expect(() => profileForArgs(["--profile", "weekly"])).toThrow(/Unknown/);
  expect(() => profileForArgs(["--profile", "daily-2h", "--seconds", "720"])).toThrow(/either/);
});

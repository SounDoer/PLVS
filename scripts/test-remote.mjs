#!/usr/bin/env node
// Exercise the shipping host by default on supported platforms.
// Cargo otherwise accepts a filter with zero matching tests.
import process from "node:process";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

if (!["win32", "darwin"].includes(process.platform)) {
  throw new Error("Remote Display tests require Windows or macOS.");
}
const { values } = parseArgs({
  options: {
    identity: { type: "string", default: "stable" },
    seconds: { type: "string", default: "0" },
    "multi-seconds": { type: "string", default: "0" },
    cycles: { type: "string", default: "1" },
  },
});
for (const key of ["seconds", "multi-seconds"]) {
  if (!/^\d+$/.test(values[key]) || Number(values[key]) > 0xffffffff) {
    throw new Error(`Expected --${key} followed by a nonnegative whole number.`);
  }
}
if (
  !/^\d+$/.test(values.cycles) ||
  Number(values.cycles) < 1 ||
  Number(values.cycles) > 0xffffffff
) {
  throw new Error("Expected --cycles followed by a positive whole number.");
}

if (!["stable", "preview", "dev"].includes(values.identity))
  throw new Error("Unknown app identity");
const result = spawnSync(
  "cargo",
  [
    "test",
    "--locked",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "-p",
    "plvs",
    "--lib",
    ...(values.identity === "stable" ? [] : ["--features", values.identity + "-identity"]),
    "remote_display::",
    "--",
    "--test-threads=1",
    "--show-output",
    "--color=never",
  ],
  {
    env: {
      ...process.env,
      PLVS_REMOTE_SOAK_SECONDS: values.seconds,
      PLVS_REMOTE_MULTI_SECONDS: values["multi-seconds"],
      PLVS_REMOTE_RECOVERY_CYCLES: values.cycles,
    },
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  }
);
if (result.error) throw result.error;
process.stdout.write(result.stdout);
if (result.status !== 0) process.exit(result.status ?? 1);
if (
  !result.stdout.includes(
    "::remote_recovers_after_network_loss_wake_and_abrupt_disconnect ... ok"
  ) ||
  !result.stdout.includes(
    "::simultaneous_devices_transfer_revoke_and_restore_independent_views ... ok"
  ) ||
  !result.stdout.includes(
    "::legacy_pairing_keeps_pin_secret_and_first_assignment_after_restart ... ok"
  ) ||
  !result.stdout.includes(
    "::another_process_retires_a_round_trip_assignment_before_publish ... ok"
  ) ||
  !result.stdout.includes("::three_readers_keep_progress_during_congestion_and_transfer ... ok") ||
  !result.stdout.includes("Remote trio:") ||
  !result.stdout.includes("Remote stream:") ||
  !result.stdout.includes(`Remote recoveries: ${Number(values.cycles) * 3} completed`)
) {
  throw new Error("The automated Remote client did not run successfully.");
}

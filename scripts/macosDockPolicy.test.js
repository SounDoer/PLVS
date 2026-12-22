import process from "node:process";
import { execFileSync } from "node:child_process";
import { it } from "vitest";

it.skipIf(process.platform !== "darwin")(
  "keeps macOS Dock geometry and visibility safe across Spaces",
  () => {
    execFileSync(process.execPath, ["scripts/macos/check-dock-policy.mjs"], { stdio: "inherit" });
  }
);

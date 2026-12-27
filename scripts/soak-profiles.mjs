// The capture workflow runs with Node built-ins only. Keep duration independent
// of desktop retention and pin each reviewed workload even if app defaults change.
export const SOAK_PROFILES = {
  "daily-2h": { seconds: 7200, historyRetentionSec: 600 },
  "legacy-4h": { seconds: 14400, historyRetentionSec: 14400 },
  "rollover-8h": { seconds: 28800, historyRetentionSec: 14400 },
  "endurance-24h": { seconds: 86400, historyRetentionSec: 600 },
};

export function soakProfile(name = "daily-2h") {
  if (!Object.hasOwn(SOAK_PROFILES, name)) throw new Error(`Unknown soak profile: ${name}`);
  return SOAK_PROFILES[name];
}

export function profileForArgs(args) {
  const index = args.indexOf("--profile");
  if (args.some((arg) => arg.startsWith("--profile=")) || index !== args.lastIndexOf("--profile"))
    throw new Error("Specify one --profile NAME.");
  if (index < 0) return soakProfile();
  if (
    !args[index + 1] ||
    args.includes("--seconds") ||
    args.some((arg) => arg.startsWith("--seconds="))
  )
    throw new Error("Use either --profile NAME or --seconds N.");
  const [, name] = args.splice(index, 2);
  return soakProfile(name);
}

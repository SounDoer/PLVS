import process from "node:process";
import { execFileSync } from "node:child_process";

// Preview builds create immutable `preview-*` tags on ordinary development commits. Those tags are
// delivery records, not release baselines, and must never shorten a since-last-release comparison.
export const STABLE_RELEASE_TAG_GLOB = "v[0-9]*.[0-9]*.[0-9]*";

// A cherry-picked fix does not make the shipped tag an ancestor of main. Compare
// both trees directly, including the last patch when it lives on a separate branch.
export function latestStableTag(cwd = process.cwd()) {
  return execFileSync(
    "git",
    ["tag", "--sort=-version:refname", "--list", STABLE_RELEASE_TAG_GLOB],
    {
      cwd,
      encoding: "utf8",
    }
  )
    .split(/\r?\n/)
    .find((tag) => /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag));
}

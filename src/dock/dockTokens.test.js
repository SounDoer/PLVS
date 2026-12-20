import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { UI_PREFERENCES } from "../preferences/data.js";
import { DOCK_PAD_X, DOCK_PAD_Y, DOCK_STATS_ROW_GAP } from "./dockSizing.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const dockTokensCss = readFileSync(join(currentDir, "dockTokens.css"), "utf8");

describe("Dock spacing tokens", () => {
  it("uses one spacing set that the minimum-height calculation shares", () => {
    const [, gap, inset] = UI_PREFERENCES.spaceRem.map((rem) => rem * 16);
    expect([DOCK_PAD_X, DOCK_PAD_Y, DOCK_STATS_ROW_GAP]).toEqual([inset, gap, gap]);
    expect(dockTokensCss).not.toMatch(/@media \((min|max)-height/);
  });
});

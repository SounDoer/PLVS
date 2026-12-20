import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UI_PREFERENCES } from "../preferences/data.js";
import { resolveInterfacePreferencesForSurface } from "../preferences/interfaceSize.js";
import {
  DOCK_DEFAULT_HEIGHT,
  clampDockHeight,
  dockHeightFromPointer,
  dockHeightKeyboardDelta,
  dockMinHeight,
} from "./dockSizing.js";

describe("dock sizing", () => {
  it("keeps large requested heights until native display fitting", () => {
    expect(clampDockHeight(20)).toBe(68);
    expect(clampDockHeight(96.4)).toBe(96);
    expect(clampDockHeight(999)).toBe(999);
  });

  it("falls back to the 150-pixel first-run height", () => {
    expect(clampDockHeight(undefined)).toBe(150);
    expect(clampDockHeight("tall")).toBe(150);
  });

  it("matches Rust's default Dock height", () => {
    const dockRs = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src-tauri", "src", "dock.rs"),
      "utf8"
    );
    const match = dockRs.match(/pub const DOCK_DEFAULT_LOGICAL_HEIGHT: u32 = (\d+);/);
    expect(match).not.toBeNull();
    expect(Number(match[1])).toBe(DOCK_DEFAULT_HEIGHT);
  });

  it("grows toward the inside edge for top and bottom docks", () => {
    expect(
      dockHeightFromPointer({ edge: "bottom", startHeight: 72, startY: 100, currentY: 80 })
    ).toBe(92);
    expect(
      dockHeightFromPointer({ edge: "top", startHeight: 72, startY: 100, currentY: 120 })
    ).toBe(92);
  });

  it("maps keyboard motion to the physical divider direction", () => {
    expect(dockHeightKeyboardDelta("bottom", "ArrowUp", 4)).toBe(4);
    expect(dockHeightKeyboardDelta("bottom", "ArrowDown", 4)).toBe(-4);
    expect(dockHeightKeyboardDelta("top", "ArrowDown", 16)).toBe(16);
  });

  it("derives the minimum from three single-line Stats rows at the interface size", () => {
    expect(dockMinHeight("small")).toBe(78);
    expect(dockMinHeight("default")).toBe(84);
    expect(dockMinHeight("large")).toBe(91);
    expect(dockMinHeight("extra-large")).toBe(102);
    expect(clampDockHeight(70, dockMinHeight("large"))).toBe(91);
    expect(
      dockHeightFromPointer({
        edge: "bottom",
        startHeight: 90,
        startY: 0,
        currentY: 40,
        minHeight: 98,
      })
    ).toBe(98);
  });
});

describe("Dock header height", () => {
  it("shares the active scale and native maximum", () => {
    const heights = ["small", "default", "large", "extra-large"].map(
      (size) =>
        resolveInterfacePreferencesForSurface(UI_PREFERENCES, size, "dock-header").scale.heightL
    );
    expect(heights).toEqual([32, 34, 36, 40]);
    const here = dirname(fileURLToPath(import.meta.url));
    const dockRs = readFileSync(join(here, "../../src-tauri/src/dock.rs"), "utf8");
    expect(dockRs).toContain(
      "pub const DOCK_MAX_HEADER_HEIGHT: f64 = " + Math.max(...heights) + ".0;"
    );
  });
});

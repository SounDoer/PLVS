import { describe, expect, it } from "vitest";
import { developmentStatusItems, STATUS_FIXTURE_NAMES } from "./developmentStatusFixtureData.js";

describe("read-only status review inputs", () => {
  it("provides all eight bounded walkthrough scenes without changing measurement state", () => {
    const scenes = [
      "layout",
      "summary",
      "details",
      "speaker-layout",
      "capture-failed",
      "update",
      "update-ready",
      "update-failed",
    ];
    expect(STATUS_FIXTURE_NAMES).toEqual(
      Object.fromEntries(scenes.map((name) => [name, "status." + name]))
    );
    for (const phase of scenes) {
      const items = developmentStatusItems(phase);
      expect(items.length).toBeGreaterThan(0);
      expect(items.some((item) => item.requiresAttention)).toBe(
        ["capture-failed", "speaker-layout"].includes(phase)
      );
    }
    expect(developmentStatusItems("summary")).toEqual(developmentStatusItems("details"));
    expect(developmentStatusItems("layout")).toHaveLength(1);
    expect(developmentStatusItems("details")).toHaveLength(3);
  });
});

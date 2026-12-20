import { describe, it, expect } from "vitest";
import { UI_PREFERENCES } from "./data.js";

describe("UI_PREFERENCES loudness history", () => {
  it("defaults the shared history window to 1 minute", () => {
    expect(UI_PREFERENCES.modules.loudness.history.defaultWindowSec).toBe(60);
  });
});

it("shares the four spacing steps with layout calculations", () => {
  expect(UI_PREFERENCES.spaceRem.map((rem) => rem * 16)).toEqual([0, 4, 8, 12]);
});
describe("UI_PREFERENCES settings drawer", () => {
  it("uses the Small profile width as the compact baseline", () => {
    expect(UI_PREFERENCES.scale.widthS).toBe(288);
  });
});

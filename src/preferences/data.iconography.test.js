import { describe, expect, it } from "vitest";
import { interfaceScale } from "./interfaceScale.js";

describe("icon sizing", () => {
  it("keeps standalone icons legible and inside a square target", () => {
    for (const profile of ["small", "default", "large", "extra-large"]) {
      const { icon, heightS, fontM } = interfaceScale(profile);
      expect(icon).toBeGreaterThanOrEqual(Math.max(14, fontM));
      expect(heightS - icon).toBeGreaterThanOrEqual(10);
    }
  });
});

import { expect, it } from "vitest";
import { spatialBalance } from "./spatialBalance.js";

it("follows the measured channel order and excludes LFE from the energy centre", () => {
  const scene = spatialBalance(["Rtf", "LFE", "L"], [-20, 0, -Infinity]);
  expect(scene.lfe).toBe(0);
  const rightTop = scene.channels.find((ch) => ch.label === "Rtf");
  expect(rightTop.upper).toBe(true);
  rightTop.vector.forEach((v, k) => expect(scene.centre[k]).toBeCloseTo(v));
  const quiet = spatialBalance(["L", "Rtf", "LFE"], [-Infinity, -40, 0]);
  expect(quiet.channels.find((ch) => ch.label === "Rtf").radius).toBeLessThan(rightTop.radius);
  expect(quiet.centre[1]).toBeCloseTo(scene.centre[1]);
});

it("hides the centre below the fixed floor and leaves missing directions unassigned", () => {
  expect(spatialBalance(["L", "R"], [null, -61]).centre).toBeNull();
  expect(spatialBalance(["Ch 1", "Ch 2"], [-12, -12])).toBeNull();
});

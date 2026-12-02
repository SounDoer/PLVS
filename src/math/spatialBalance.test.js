import { expect, it } from "vitest";
import { spatialBalance, spatialSpokeHull } from "./spatialBalance.js";

it("follows the measured channel order and excludes LFE from the energy centre", () => {
  const scene = spatialBalance(["Rtf", "LFE", "L"], [-20, 0, -Infinity]);
  expect(scene.channels.map((ch) => ch.channelIndex)).toEqual([2, 0]);
  const rightTop = scene.channels.find((ch) => ch.label === "Rtf");
  expect(rightTop.upper).toBe(true);
  rightTop.vector.forEach((v, k) => expect(scene.centres[1][k]).toBeCloseTo(v));
  const quiet = spatialBalance(["L", "Rtf", "LFE"], [-Infinity, -40, 0]);
  expect(quiet.channels.find((ch) => ch.label === "Rtf").radius).toBeLessThan(rightTop.radius);
  expect(quiet.centres[1][1]).toBeCloseTo(scene.centres[1][1]);
});

it("hides the centre below the fixed floor and leaves missing directions unassigned", () => {
  expect(spatialBalance(["L", "R"], [null, -85]).centres).toEqual([null, null]);
  const quiet = spatialBalance(["C"], [-72]);
  expect(quiet.channels[0].radius).toBeCloseTo(12 / 84);
  expect(quiet.centres[0]).toEqual([0, 0, 1]);
  expect(spatialBalance(["Ch 1", "Ch 2"], [-12, -12])).toBeNull();
});

it("uses equal horizontal radii and independent energy centres in Layered Top", () => {
  const { channels, centres } = spatialBalance(
    ["C", "Ctf", "L", "LFE"],
    [-18, -18, -Infinity, 0],
    true
  );
  expect(centres).toEqual([
    [0, 0, 1],
    [0, 0, 1],
  ]);
  const front = channels.filter((ch) => ch.azimuth === 0);
  expect(front[0].radius).toBe(front[1].radius);
  expect(front[0].vector).toEqual(front[1].vector);
  expect(spatialBalance(["C", "Ctf"], [-18, -84], true).centres[1]).toBeNull();
});

it("collapses silent, coincident and collinear projected spokes", () => {
  const origin = [50, 50];
  expect(spatialSpokeHull(origin, [])).toEqual([]);
  expect(spatialSpokeHull(origin, [origin, origin])).toEqual([origin]);
  expect(
    spatialSpokeHull(origin, [
      [30, 50],
      [70, 50],
      [60, 50 + 1e-14],
      [70, 50],
    ])
  ).toEqual([
    [30, 50],
    [70, 50],
  ]);
});

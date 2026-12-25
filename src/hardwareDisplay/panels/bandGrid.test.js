import { applyBandGrid } from "../../lib/tauriFrameApply.js";
import { describe, expect, it } from "vitest";
import { deviceBandGrid } from "./bandGrid.js";

/** More log-spaced centers than the wire carries, so neighbouring samples share a bin. */
function denseCenters(count = 4000) {
  return Array.from({ length: count }, (_, i) => 20 * Math.pow(1000, i / (count - 1)));
}

function binsHoldingSeveralSamples(centers, project) {
  // Tag each sample with its index; a dense bin reports the highest index it merged.
  const projected = project(centers.map((_, i) => i));
  return projected
    .map((last, bin) => ({ bin, last, first: bin === 0 ? 0 : projected[bin - 1] + 1 }))
    .filter(({ first, last }) => last > first);
}

describe("deviceBandGrid", () => {
  it("keeps a bin's peak when one of its samples is unavailable", () => {
    const centers = denseCenters();
    const { project } = deviceBandGrid(centers, { min: 20, max: 20000 });
    const [{ bin, first, last }] = binsHoldingSeveralSamples(centers, project);
    const values = centers.map(() => -90);
    values[first] = -12;
    values[last] = NaN;

    expect(project(values)[bin]).toBe(-12);

    values[first] = NaN;
    values[last] = -12;
    expect(project(values)[bin]).toBe(-12);
  });

  it("leaves a bin unavailable only when none of its samples is available", () => {
    const centers = denseCenters();
    const { project } = deviceBandGrid(centers, { min: 20, max: 20000 });
    const [{ bin, first, last }] = binsHoldingSeveralSamples(centers, project);
    const values = centers.map(() => -90);
    for (let i = first; i <= last; i++) values[i] = NaN;

    expect(project(values)[bin]).toBeNaN();
  });

  it("still lets a caller's own reducer decide, as Stereo Map's gating does", () => {
    const centers = denseCenters();
    const { project } = deviceBandGrid(centers, { min: 20, max: 20000 });
    const [{ bin, first }] = binsHoldingSeveralSamples(centers, project);
    const values = centers.map(() => -90);
    values[first] = NaN;

    expect(project(values, (a, b) => a + b)[bin]).toBeNaN();
  });
});

it("reuses a delivered uniform grid until an interior frequency changes", () => {
  const cache = { id: 0, centers: null };
  const centers = denseCenters(96);
  const range = { min: 20, max: 20000 };
  const deliver = () => applyBandGrid({ bandGridId: 1, bandGridCentersHz: centers }, cache);
  deliver();
  const first = deviceBandGrid(centers, range);
  const values = centers.map((_, i) => i);
  expect(first.project(values)).toBe(values);
  expect(deviceBandGrid(centers, range)).toBe(first);
  centers[40] = (centers[39] + centers[41]) / 2;
  deliver();
  const second = deviceBandGrid(centers, range);
  expect(second.project(values)).toHaveLength(958);
  expect(second).not.toBe(first);
});

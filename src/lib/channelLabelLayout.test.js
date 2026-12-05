import { expect, it } from "vitest";
import {
  fitChannelLabelRail,
  fitChannelLabels,
  minimumChannelLabels,
} from "./channelLabelLayout.js";

it.each([
  [1, 1],
  [2, 2],
  [3, 3],
  [4, 3],
  [7, 4],
  [12, 6],
  [16, 8],
])("requires %i channels to have at least %i visible labels", (count, minimum) =>
  expect(minimumChannelLabels(count)).toBe(minimum)
);

it("keeps a 12-channel rail at six complete labels and removes it below that", () => {
  const extents = Array(12).fill(10);
  expect(fitChannelLabels(98, 7.5, 0, extents).filter(Boolean)).toHaveLength(6);
  expect(fitChannelLabels(60, 5, 0, extents).filter(Boolean)).toHaveLength(0);
});

it("fits clipped names within their channel cells and frees the row below the threshold", () => {
  const metrics = [7, 8, 9, 15].map((minWidth) => ({ width: 24, height: 12, minWidth }));
  const fit = (thickness) =>
    fitChannelLabelRail({
      placement: "bottom",
      span: thickness * metrics.length,
      thickness,
      widthLimit: 0,
      metrics,
    });
  expect(fit(9)).toEqual([true, true, true, false]);
  expect(fit(8)).toEqual([false, false, false, false]);
});

it("can clip wide labels on the left while thinning the rows by height", () => {
  const metrics = Array.from({ length: 6 }, () => ({ width: 40, height: 12, minWidth: 14 }));
  expect(
    fitChannelLabelRail({ placement: "left", span: 72, thickness: 12, widthLimit: 24, metrics })
  ).toEqual([true, false, false, true, false, true]);
});

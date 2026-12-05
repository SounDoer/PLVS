import { expect, it } from "vitest";
import { fitChannelLabels, minimumChannelLabels } from "./channelLabelLayout.js";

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

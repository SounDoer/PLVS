/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { measureStatsViewport } from "./statsViewport.js";

function listAt({ height, scrollTop }) {
  const list = document.createElement("div");
  Object.defineProperties(list, {
    clientHeight: { value: height },
    scrollHeight: { value: 100 },
    scrollTop: { value: scrollTop },
  });
  list.getBoundingClientRect = () => new DOMRect(8, 40, 180, height);
  for (let i = 0; i < 5; i++) {
    const row = document.createElement("div");
    row.dataset.statsRow = `metric-${i}`;
    const top = 40 + i * 20 - scrollTop;
    row.getBoundingClientRect = () => new DOMRect(8, top, 180, 20);
    const label = document.createElement("span");
    label.dataset.statsLabel = "";
    label.getBoundingClientRect = () => new DOMRect(8, top + 4, 40, 12);
    const hiddenLabel = document.createElement("span");
    hiddenLabel.dataset.statsLabel = "";
    hiddenLabel.getBoundingClientRect = () => new DOMRect();
    const value = document.createElement("span");
    value.dataset.statValue = "";
    value.getBoundingClientRect = () => new DOMRect(108, top + 2, 40, 15);
    row.append(hiddenLabel, label, value);
    list.append(row);
  }
  return list;
}

describe("Stats viewport", () => {
  it("excludes partial rows while preserving the scrollbar's proportional position", () => {
    expect(measureStatsViewport(listAt({ height: 55, scrollTop: 15 }))).toEqual({
      ids: ["metric-0", "metric-1", "metric-2", "metric-3", "metric-4"],
      first: 1,
      count: 2,
      progress: 333,
      extent: 550,
    });
  });

  it("reports every row and a full scrollbar extent when the list fits", () => {
    expect(measureStatsViewport(listAt({ height: 100, scrollTop: 0 }))).toMatchObject({
      first: 0,
      count: 5,
      progress: 0,
      extent: 1000,
    });
  });

  it("includes the bottom row when the label and value fit but the row padding is clipped", () => {
    expect(measureStatsViewport(listAt({ height: 98, scrollTop: 0 }))).toMatchObject({
      first: 0,
      count: 5,
      extent: 980,
    });
  });

  it("excludes a bottom row if its label fits but its value is clipped", () => {
    expect(measureStatsViewport(listAt({ height: 96, scrollTop: 0 }))).toMatchObject({
      first: 0,
      count: 4,
    });
  });

  it("ignores an unmeasurable list while the window is hidden", () => {
    expect(measureStatsViewport(listAt({ height: 0, scrollTop: 0 }))).toBeNull();
  });
});

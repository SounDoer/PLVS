/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import {
  measureStatsViewport,
  publishStatsViewport,
  scrollStatsFromDisplay,
  getStatsViewport,
  forgetStatsViewport,
  statsViewportVersion,
} from "./statsViewport.js";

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

function resizableList(round = Math.round) {
  const list = document.createElement("div");
  let height = 100;
  let top = 0;
  let maximum = 0;
  Object.defineProperties(list, {
    clientHeight: { get: () => height },
    scrollHeight: { value: 100 },
    scrollTop: {
      get: () => top,
      set: (value) => {
        top = Math.min(maximum, round(value));
      },
    },
  });
  return {
    list,
    resize: (value, max = 100 - value) => {
      height = value;
      maximum = max;
      top = Math.min(top, max);
    },
  };
}

it("keeps a desktop scroll that arrives in the same frame as a resize", () => {
  const { list, resize } = resizableList();
  const panel = "stats-resize";
  resize(60);
  publishStatsViewport(panel, list);
  resize(50);
  list.scrollTop = 25;
  publishStatsViewport(panel, list);
  expect(getStatsViewport(panel).progress).toBe(500);
  resize(80);
  list.scrollTop = 20; // Browser clamps the previous offset to the new range.
  publishStatsViewport(panel, list);
  expect(list.scrollTop).toBe(10);
  resize(90);
  list.scrollTop = 9;
  publishStatsViewport(panel, list);
  expect(list.scrollTop).toBe(9);
  expect(getStatsViewport(panel).progress).toBe(900);
  forgetStatsViewport(panel, list);
});

it("distinguishes a fractional browser clamp from a subsequent desktop scroll", () => {
  const { list, resize } = resizableList((value) => value);
  const panel = "stats-zoom";
  resize(20);
  publishStatsViewport(panel, list);
  scrollStatsFromDisplay(panel, 800);
  resize(50, 49.6);
  publishStatsViewport(panel, list);
  expect(list.scrollTop).toBe(40);
  expect(getStatsViewport(panel).progress).toBe(800);
  list.scrollTop = 49.6;
  publishStatsViewport(panel, list);
  expect(getStatsViewport(panel).progress).toBe(1000);
  resize(1);
  publishStatsViewport(panel, list);
  scrollStatsFromDisplay(panel, 500);
  expect(list.scrollTop).toBe(49.5);
  resize(50, 49.2);
  publishStatsViewport(panel, list);
  expect(list.scrollTop).toBe(25);
  expect(getStatsViewport(panel).progress).toBe(500);
  forgetStatsViewport(panel, list);
});

it("recognizes fractional resizes when the integer scroll range stays at one pixel", () => {
  const { list, resize } = resizableList((value) => value);
  const panel = "stats-fractional";
  resize(99);
  let height = 99;
  list.getBoundingClientRect = () => new DOMRect(0, 0, 100, height);
  publishStatsViewport(panel, list);
  scrollStatsFromDisplay(panel, 1000);
  scrollStatsFromDisplay(panel, 750);
  resize(99, 0.6);
  publishStatsViewport(panel, list, undefined, true);
  expect(getStatsViewport(panel).progress).toBe(750);
  resize(99);
  scrollStatsFromDisplay(panel, 1000);
  height = 99.4;
  resize(99, 0.6);
  publishStatsViewport(panel, list);
  expect(getStatsViewport(panel).progress).toBe(1000);
  list.scrollTop = 0.3;
  publishStatsViewport(panel, list);
  expect(getStatsViewport(panel).progress).toBe(300);
  list.scrollTop = 0.6;
  publishStatsViewport(panel, list);
  expect(getStatsViewport(panel).progress).toBe(1000);
  resize(50);
  height = 50;
  publishStatsViewport(panel, list);
  expect(list.scrollTop).toBe(50);
  forgetStatsViewport(panel, list);
});

it("keeps progress through consecutive overflowing resizes", () => {
  const { list, resize } = resizableList();
  const panel = "stats-divider";
  resize(50);
  publishStatsViewport(panel, list);
  scrollStatsFromDisplay(panel, 800);
  for (const height of [90, 50]) {
    resize(height);
    publishStatsViewport(panel, list);
    expect(getStatsViewport(panel).progress).toBe(800);
  }
  expect(list.scrollTop).toBe(40);
  forgetStatsViewport(panel, list);
});

it("reprojects the last position after a hidden list loses its pixel offset", () => {
  const { list, resize } = resizableList();
  const panel = "stats-hidden";
  resize(50);
  publishStatsViewport(panel, list);
  scrollStatsFromDisplay(panel, 1000);
  resize(0);
  list.scrollTop = 0;
  publishStatsViewport(panel, list);
  resize(50);
  publishStatsViewport(panel, list);
  expect(list.scrollTop).toBe(50);
  expect(getStatsViewport(panel).progress).toBe(1000);
  forgetStatsViewport(panel, list);
});

it("preserves the shared offset through a full desktop list, resize and rounded scroll events", () => {
  const { list, resize } = resizableList();
  const panel = "stats-a";
  const refresh = () => publishStatsViewport(panel, list);
  refresh();
  scrollStatsFromDisplay(panel, 1000);
  refresh();
  expect(list.scrollTop).toBe(0);
  expect(getStatsViewport(panel)).toMatchObject({ progress: 1000, extent: 1000 });
  resize(71);
  refresh();
  expect(list.scrollTop).toBe(29);
  scrollStatsFromDisplay(panel, 333);
  expect(list.scrollTop).toBe(10);
  const version = statsViewportVersion();
  refresh();
  expect(statsViewportVersion()).toBe(version);
  expect(getStatsViewport(panel).progress).toBe(333);
  list.scrollTop = 20;
  refresh();
  expect(getStatsViewport(panel).progress).toBe(690);
  resize(100);
  list.scrollTop = 0;
  refresh();
  expect(getStatsViewport(panel).progress).toBe(690);
  resize(50);
  refresh();
  expect(list.scrollTop).toBe(35);
  resize(0);
  scrollStatsFromDisplay(panel, 1000);
  expect(getStatsViewport(panel).progress).toBe(1000);
  resize(50);
  refresh();
  expect(list.scrollTop).toBe(50);
  forgetStatsViewport(panel, list);
  scrollStatsFromDisplay(panel, 0);
  expect(list.scrollTop).toBe(50);
});

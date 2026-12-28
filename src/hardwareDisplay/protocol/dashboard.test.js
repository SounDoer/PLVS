import { expect, it, vi } from "vitest";
import { dashboardDelivery } from "./dashboard.js";

const display = { dashboard: true, body: { width: 1016, height: 540 } };
const labels = {
  footer: { sourceLabel: "Mic", loudnessProfileName: "Studio", activePresetName: "夜间" },
  summary: {
    fileName: "音频.wav",
    metadata: "Stereo",
    warnings: ["private error"],
    path: "private path",
    metrics: [
      { label: "LRA", value: "2.1", unit: "LU" },
      { label: "Integrated", value: null, unit: "LUFS" },
    ],
  },
};

it("repeats a bounded label set until acknowledged and refreshes it after changes or reconnect", () => {
  const render = vi.fn(() => ({ width: 1, pixels: Array(24).fill(0) }));
  const cache = dashboardDelivery(render);
  const file = (revision, data = labels) =>
    cache.config(revision, display, "default", [2, 34, 56], data);
  const first = file(7);
  expect(first.dashboard.rows).toEqual([2, 34, 56, 7]);
  expect(first.dashboard.labels).toEqual([
    "Mic",
    "Studio",
    "夜间",
    "音频.wav",
    "Stereo",
    true,
    [
      ["LRA", "2.1", "LU"],
      ["Integrated", "-", ""],
    ],
  ]);
  expect(first.dashboard.masks.slice(0, 2)).toEqual([null, null]);
  expect(JSON.stringify(first)).not.toContain("private");
  expect(render).toHaveBeenCalledWith("夜间", 237, 11, 400);
  expect(render).toHaveBeenCalledWith("音频.wav", 304, 14);
  cache.confirm(999);
  cache.confirm(6);
  expect(file(8)).toEqual(first);
  cache.confirm(8);
  expect(file(9)).toEqual({ dashboard: { rows: [2, 34, 56, 7] } });
  expect(render).toHaveBeenCalledTimes(2);
  expect(
    file(10, { ...labels, footer: { ...labels.footer, sourceLabel: "USB" } }).dashboard.rows
  ).toEqual([2, 34, 56, 10]);
  expect(
    dashboardDelivery(render).config(1, display, "default", [2, 34, 56], labels)
  ).toHaveProperty("dashboard.labels");
});

it("omits all new fields for legacy peers and drops stale File fields in Live", () => {
  const cache = dashboardDelivery(() => null);
  expect(cache.config(1, {}, "default", [2, 34, 56], labels)).toEqual({});
  const live = cache.config(2, display, "default", [0, 34, 0], labels);
  expect(live.dashboard.labels.slice(3)).toEqual(["", "", false, []]);
  expect(live).not.toHaveProperty("dashboard.masks");
});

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
  expect(render).toHaveBeenCalledWith("音频.wav", 460, 14);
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

it("leaves long native labels intact for device-side fitting within the UTF-8 buffer", () => {
  const render = vi.fn();
  const cache = dashboardDelivery(render);
  const fileName =
    "Multi Display Reference - Long filename for the selected position and whole file summary - stereo 48kHz.wav";
  const footer = { sourceLabel: "Output · " + "b".repeat(70), activePresetName: "Studio" };
  const file = (revision, name) =>
    cache.config(revision, display, "default", [2, 34, 56], {
      footer,
      summary: { ...labels.summary, fileName: name },
    }).dashboard;
  expect(file(1, fileName).labels.slice(0, 4)).toEqual([
    footer.sourceLabel,
    "",
    "Studio",
    fileName,
  ]);
  expect(file(2, "a".repeat(223)).labels[3]).toHaveLength(223);
  const long = file(3, "a".repeat(230) + "version-08.wav").labels[3];
  expect(new TextEncoder().encode(long)).toHaveLength(223);
  expect(long.endsWith("08.wav")).toBe(true);
  expect(render).not.toHaveBeenCalled();
  const unicode = file(4, "🎛".repeat(80) + ".wav").labels[3];
  expect(new TextEncoder().encode(unicode).length).toBeLessThanOrEqual(223);
  expect(unicode.endsWith(".wav")).toBe(true);
  expect(new TextDecoder().decode(new TextEncoder().encode(unicode))).toBe(unicode);
});

it("reserves complete columns and the warning before rasterizing a multilingual filename", () => {
  const render = vi.fn();
  const cache = dashboardDelivery(render);
  const dense = { ...labels.summary, metrics: Array(10).fill(labels.summary.metrics[1]) };
  const setup = (revision, summary) =>
    cache.config(revision, display, "default", [2, 34, 56], {
      footer: { sourceLabel: "音源" },
      summary,
    });
  setup(1, dense);
  expect(render).toHaveBeenCalledWith("音源", 460, 11, 400);
  expect(render).toHaveBeenCalledWith("音频.wav", 304, 14);
  setup(2, { ...dense, warnings: [] });
  expect(render).toHaveBeenLastCalledWith("音频.wav", 324, 14);
  setup(3, { ...dense, metrics: [] });
  expect(render).toHaveBeenLastCalledWith("音频.wav", 460, 14);
});

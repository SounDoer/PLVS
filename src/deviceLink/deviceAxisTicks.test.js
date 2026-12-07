import { describe, expect, it } from "vitest";
import { buildAdaptiveDbTicks, buildAdaptiveFreqTicks } from "../config/scales.js";
import { deviceAxisTicks, deviceGrid, deviceTimeExtent } from "./deviceAxisTicks.js";

const labels = (ticks) => ticks.map((t) => t.label);

describe("deviceAxisTicks", () => {
  it("thins a short Spectrum's dB labels to what fits, as the desktop does for that length", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 20, max: 20000 } };
    // A 100 px frame leaves a 44 px plot: room for the two ends only.
    const short = deviceAxisTicks("spectrum", controls, { width: 700, height: 100 }, {}, []);
    expect(labels(short.valueTicks)).toEqual(["-12", "-84"]);
    // A tall one gets the desktop's interior ticks for its 344 px plot.
    const tall = deviceAxisTicks("spectrum", controls, { width: 700, height: 400 }, {}, []);
    expect(tall.valueTicks).toEqual(
      buildAdaptiveDbTicks(-84, -12, 344).map(({ v, lb }) => ({ v, label: lb }))
    );
    expect(tall.freqTicks).toEqual(
      buildAdaptiveFreqTicks(20, 20000, 648).map(({ v, lb }) => ({ v, label: lb }))
    );
  });

  it("labels a Stereo Map in Position mode with its channel pair", () => {
    const ticks = deviceAxisTicks(
      "stereo-map",
      { mode: "position", range: { min: -1, max: 1 }, freqRange: { min: 20, max: 20000 } },
      { width: 600, height: 120 },
      { stereoMapPair: { x: 2, y: 3 } },
      ["L", "R", "C", "LFE"]
    );
    expect(ticks.valueTicks).toEqual([
      { v: 1, label: "C" },
      { v: -1, label: "LFE" },
    ]);
  });

  it("shows a numbered channel pair as numbers, as the desktop's label rail does", () => {
    const ticks = deviceAxisTicks(
      "stereo-map",
      { mode: "position", range: { min: -1, max: 1 }, freqRange: { min: 20, max: 20000 } },
      { width: 600, height: 120 },
      { stereoMapPair: { x: 10, y: 11 } },
      Array.from({ length: 12 }, (_, i) => `Ch ${i + 1}`)
    );
    expect(labels(ticks.valueTicks)).toEqual(["11", "12"]);
  });

  it("labels only whole kilohertz above 10 kHz on a Spectrogram's frequency rail", () => {
    const controls = { mode: "heatmap", freqRange: { min: 10300, max: 20000 } };
    const ticks = deviceAxisTicks("spectrogram", controls, { width: 600, height: 340 }, {}, []);
    expect(labels(ticks.freqTicks).length).toBeGreaterThan(2);
    for (const label of labels(ticks.freqTicks)) expect(label).toMatch(/^(\d+k)?$/);
  });

  it("lets an unnamed range end take no room from its neighbour", () => {
    const controls = { mode: "heatmap", freqRange: { min: 9300, max: 18700 } };
    // A 200 px plot puts 18k 11 px below the unnamed 18.7k end: room for half a line only.
    const ticks = deviceAxisTicks("spectrogram", controls, { width: 600, height: 256 }, {}, [], {
      freq: [
        { v: 9300, lb: "9.3k" },
        { v: 18000, lb: "18k" },
        { v: 18700, lb: "" },
      ],
    });
    expect(labels(ticks.freqTicks)).toEqual(["9.3k", "18k", ""]);
  });

  it("measures a Level Meter along its bars", () => {
    const controls = { orientation: "bottom-to-top", range: { min: -60, max: 0 } };
    const ticks = deviceAxisTicks("levelMeter", controls, { width: 120, height: 400 }, {}, []);
    expect(ticks.valueTicks).toEqual(
      buildAdaptiveDbTicks(-60, 0, 338).map(({ v, lb }) => ({ v, label: lb }))
    );
  });

  it("shows the ticks the desktop panel shows, dropping only those that collide here", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 20, max: 20000 } };
    const tick = (v) => ({ v, lb: String(v) });
    // The default layout's Spectrum: the desktop shows -12, -50 and -84, and a 44 px plot here
    // still has room for all three.
    const shown = deviceAxisTicks("spectrum", controls, { width: 700, height: 100 }, {}, [], {
      value: [tick(-12), tick(-50), tick(-84)],
    });
    expect(labels(shown.valueTicks)).toEqual(["-12", "-50", "-84"]);
    // Every 12 dB on a 44 px plot is 7 px apart: every other label, about 15 px apart, stays.
    const crowded = deviceAxisTicks("spectrum", controls, { width: 700, height: 100 }, {}, [], {
      value: [-12, -24, -36, -48, -60, -72, -84].map(tick),
    });
    expect(labels(crowded.valueTicks)).toEqual(["-12", "-36", "-60", "-84"]);
  });

  it("keeps 0 dB, as the desktop's own thinning does", () => {
    const controls = { range: { min: -60, max: 6 }, freqRange: { min: 20, max: 20000 } };
    const ticks = deviceAxisTicks("loudness", controls, { width: 400, height: 80 }, {}, [], {
      value: [6, 0, -12, -60].map((v) => ({ v, lb: String(v) })),
    });
    expect(labels(ticks.valueTicks)).toContain("0");
  });

  it("draws the grid at every interior tick the desktop shows, labels or not", () => {
    const controls = {
      range: { min: -84, max: -12 },
      freqRange: { min: 20, max: 20000 },
      valueTicks: [{ v: -12 }, { v: -84 }],
    };
    const published = {
      value: [-12, -24, -36, -48, -60, -72, -84].map((v) => ({ v, lb: String(v) })),
      freq: [20, 100, 1000, 10000, 20000].map((v) => ({ v, lb: String(v) })),
    };
    expect(deviceGrid("spectrum", controls, { spectrumGrid: false }, published)).toEqual({});
    expect(deviceGrid("spectrum", controls, { spectrumGrid: true }, published)).toEqual({
      // The ranges' ends are the plot's edges, which draw no line.
      grid: { values: [-24, -36, -48, -60, -72], freqs: [100, 1000, 10000] },
    });
  });

  it("leaves the reference value out of the Loudness grid while its line is shown", () => {
    const controls = { range: { min: -48, max: 0 }, layers: ["momentary", "ref"], reference: -24 };
    const published = { value: [0, -12, -24, -36, -48].map((v) => ({ v, lb: String(v) })) };
    expect(deviceGrid("loudness", controls, { loudnessGrid: true }, published).grid).toEqual({
      values: [-12, -36],
      freqs: [],
    });
  });

  it("sends nothing when the panel's frame is unknown", () => {
    expect(deviceAxisTicks("loudness", { range: { min: -48, max: 0 } }, undefined, {}, [])).toEqual(
      {}
    );
  });
});

describe("deviceTimeExtent", () => {
  const size = { width: 400, height: 200 };

  it("runs along the plot's height in the vertical orientations, but not in 3D", () => {
    expect(deviceTimeExtent("loudness", { orientation: "right-to-left" }, size)).toBe(348);
    expect(deviceTimeExtent("waveform", { orientation: "bottom-to-top" }, size)).toBe(144);
    const controls = { orientation: "top-to-bottom", mode: "heatmap" };
    expect(deviceTimeExtent("spectrogram", controls, size)).toBe(144);
    expect(deviceTimeExtent("spectrogram", { ...controls, mode: "lines" }, size)).toBe(348);
    expect(deviceTimeExtent("loudness", controls, undefined)).toBeUndefined();
  });
});

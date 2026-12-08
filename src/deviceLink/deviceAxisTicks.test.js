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

  it.each([true, false])(
    "prioritizes the Stereo Map zero label (published ticks: %s)",
    (published) => {
      const controls = {
        mode: "msRatioDb",
        range: { min: -40, max: 4 },
        freqRange: { min: 20, max: 20000 },
      };
      const source = published
        ? {
            value: [
              { v: 4, lb: "+4" },
              { v: 0, lb: "0" },
              { v: -40, lb: "-40" },
            ],
          }
        : undefined;
      const short = deviceAxisTicks(
        "stereo-map",
        controls,
        { width: 1008, height: 128 },
        {},
        [],
        source
      );
      expect(JSON.parse(JSON.stringify(short.valueTicks))).toEqual([
        { v: 4, label: "" },
        { v: 0, label: "0" },
        { v: -40, label: "-40" },
      ]);
      expect(
        deviceGrid("stereo-map", { ...controls, ...short }, { stereoMapGrid: true }, source).grid
          .values
      ).toContain(0);
      const tall = deviceAxisTicks(
        "stereo-map",
        controls,
        { width: 1008, height: 420 },
        {},
        [],
        source
      );
      expect(labels(tall.valueTicks)).toEqual(expect.arrayContaining(["+4", "0", "-40"]));
    }
  );

  it("keeps the fixed Stereo Map correlation labels together", () => {
    const controls = {
      mode: "correlation",
      range: { min: -1, max: 1 },
      freqRange: { min: 20, max: 20000 },
    };
    const short = deviceAxisTicks("stereo-map", controls, { width: 400, height: 96 }, {}, []);
    expect(labels(short.valueTicks)).toEqual(["", "", ""]);
    const tall = deviceAxisTicks("stereo-map", controls, { width: 400, height: 125 }, {}, []);
    expect(labels(tall.valueTicks)).toEqual(["+1", "0", "-1"]);
  });

  it("labels only whole kilohertz above 10 kHz on a Spectrogram's frequency rail", () => {
    const controls = { mode: "heatmap", freqRange: { min: 10300, max: 20000 } };
    const ticks = deviceAxisTicks("spectrogram", controls, { width: 600, height: 340 }, {}, []);
    expect(labels(ticks.freqTicks).length).toBeGreaterThan(2);
    for (const label of labels(ticks.freqTicks)) expect(label).toMatch(/^(\d+k)?$/);
  });

  it("lets an unnamed range end take no room from its neighbour", () => {
    const controls = { mode: "heatmap", freqRange: { min: 9300, max: 18400 } };
    // A 200 px plot puts 18k 6 px below the unnamed 18.4k end, less than half a line.
    const ticks = deviceAxisTicks("spectrogram", controls, { width: 600, height: 256 }, {}, [], {
      freq: [
        { v: 9300, lb: "9.3k" },
        { v: 18000, lb: "18k" },
        { v: 18400, lb: "" },
      ],
    });
    expect(labels(ticks.freqTicks)).toEqual(["9.3k", "18k", ""]);
  });

  it.each([true, false])(
    "keeps both frequency endpoints when only one label fits (published: %s)",
    (published) => {
      const controls = { range: { min: -84, max: -12 }, freqRange: { min: 9800, max: 19800 } };
      const freq = [
        { v: 9800, lb: "9.8k" },
        { v: 19800, lb: "19.8k" },
      ];
      const source = published ? { freq } : undefined;
      const narrow = deviceAxisTicks(
        "spectrum",
        controls,
        { width: 112, height: 160 },
        {},
        [],
        source
      );
      expect(narrow.freqTicks).toEqual([
        { v: 9800, label: "9.8k" },
        { v: 19800, label: "" },
      ]);
      const wide = deviceAxisTicks(
        "spectrum",
        controls,
        { width: 250, height: 160 },
        {},
        [],
        source
      );
      expect(wide.freqTicks[0]).toEqual({ v: 9800, label: "9.8k" });
      expect(wide.freqTicks.at(-1)).toEqual({ v: 19800, label: "19.8k" });
    }
  );

  it("fits frequency labels against the edges of the display plot", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 9800, max: 19800 } };
    const freq = [
      { v: 9800, lb: "9.8k" },
      { v: 12500, lb: "12.5k" },
      { v: 19800, lb: "19.8k" },
    ];
    const ticks = deviceAxisTicks("spectrum", controls, { width: 167, height: 160 }, {}, [], {
      freq,
    });
    expect(ticks.freqTicks).toEqual([
      { v: 9800, label: "9.8k" },
      { v: 12500, label: "" },
      { v: 19800, label: "19.8k" },
    ]);
    expect(
      deviceGrid("spectrum", { ...controls, ...ticks }, { spectrumGrid: true }, { freq }).grid.freqs
    ).toEqual([12500]);
  });

  it("uses the available space beside a hidden frequency endpoint", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 9800, max: 19800 } };
    const freq = [
      { v: 9800, lb: "9.8k" },
      { v: 18000, lb: "18k" },
      { v: 19800, lb: "19.8k" },
    ];
    const ticks = deviceAxisTicks("spectrum", controls, { width: 117, height: 160 }, {}, [], {
      freq,
    });
    expect(ticks.freqTicks).toEqual([
      { v: 9800, label: "9.8k" },
      { v: 18000, label: "18k" },
      { v: 19800, label: "" },
    ]);
  });

  it("retains visible frequency labels ahead of unnamed ticks when capping a dense axis", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 20, max: 20000 } };
    const freq = Array.from({ length: 25 }, (_, i) => {
      const v = Math.round(20 * 1000 ** (i / 24));
      return { v, lb: String(v) };
    });
    const { freqTicks } = deviceAxisTicks(
      "spectrum",
      controls,
      { width: 271, height: 160 },
      {},
      [],
      { freq }
    );
    expect(freqTicks).toHaveLength(24);
    expect(freqTicks[0].v).toBe(20);
    expect(freqTicks.at(-1).v).toBe(20000);
    expect(freqTicks).toContainEqual({ v: 632, label: "632" });
  });

  it("measures a Level Meter along its bars", () => {
    const controls = { orientation: "bottom-to-top", range: { min: -60, max: 0 } };
    const ticks = deviceAxisTicks("levelMeter", controls, { width: 120, height: 400 }, {}, []);
    expect(ticks.valueTicks).toEqual(
      buildAdaptiveDbTicks(-60, 0, 338).map(({ v, lb }) => ({ v, label: lb }))
    );
  });

  it("fits both Level Meter range ends and zero inside the firmware tick limit", () => {
    const controls = { mode: "peak", orientation: "left-to-right", range: { min: -60, max: 3 } };
    const value = buildAdaptiveDbTicks(-60, 3, 3000);
    const { valueTicks } = deviceAxisTicks(
      "levelMeter",
      controls,
      { width: 1008, height: 153 },
      {},
      [],
      { value }
    );
    expect(valueTicks).toHaveLength(24);
    expect(valueTicks[0].v).toBe(3);
    expect(valueTicks.at(-1).v).toBe(-60);
    expect(valueTicks.some(({ v }) => v === 0)).toBe(true);
  });

  it.each(["left-to-right", "right-to-left", "bottom-to-top", "top-to-bottom"])(
    "prioritizes zero over a nearby Level Meter endpoint (%s)",
    (orientation) => {
      const controls = { mode: "peak", orientation, range: { min: -60, max: 3 } };
      const { valueTicks } = deviceAxisTicks(
        "levelMeter",
        controls,
        { width: 220, height: 165 },
        {},
        []
      );
      expect(valueTicks[0]).toEqual({ v: 3, label: "" });
      expect(labels(valueTicks)).toContain("0");
      expect(valueTicks.at(-1)).toEqual({ v: -60, label: "-60" });
    }
  );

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

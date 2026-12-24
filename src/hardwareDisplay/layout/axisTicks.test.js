import { describe, expect, it } from "vitest";
import { buildAdaptiveDbTicks, buildAdaptiveFreqTicks } from "../../config/scales.js";
import { deviceAxisTicks, deviceGrid, deviceTimeExtent } from "./axisTicks.js";
import { displayFromHello } from "../protocol/capabilities.js";

const labels = (ticks) => ticks.map((t) => t.label);

describe("display-owned label layout", () => {
  const freqRange = { min: 20, max: 20000 };
  const range = { min: -60, max: 3 };
  const frame = { width: 167, height: 160 };
  const display = displayFromHello({});

  it.each([
    ["levelMeter", { range, orientation: "left-to-right" }],
    ["loudness", { range, orientation: "top-to-bottom" }],
    ["spectrum", { range, freqRange }],
    ["stereo-map", { mode: "correlation", range: { min: -1, max: 1 }, freqRange }],
    ["spectrogram", { mode: "heatmap", orientation: "right-to-left", freqRange }],
    ["spectrogram", { mode: "heatmap", orientation: "bottom-to-top", freqRange }],
  ])("does not estimate label collisions for %s %j", (moduleId, controls) => {
    const ticks = (device) => deviceAxisTicks(moduleId, controls, frame, {}, ["L", "R"], device);
    const large = displayFromHello({ label: [100, 100] });
    expect(ticks(large)).toEqual(ticks(display));
    expect(
      Object.values(ticks(large))
        .flat()
        .every((tick) => tick.label)
    ).toBe(true);
  });

  it("preserves blank scale labels", () => {
    const vertical = deviceAxisTicks(
      "spectrogram",
      { mode: "lines", freqRange: { min: 10300, max: 20000 } },
      { width: 400, height: 340 },
      {},
      [],
      display
    );
    expect(vertical.freqTicks[0]).toEqual({ v: 10300, label: "" });
  });
});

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
      buildAdaptiveFreqTicks(20, 20000, 648, { priorityOrder: true }).map(({ v, lb }) => ({
        v,
        label: lb,
      }))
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

  it("sends Stereo Map zero alongside a nearby endpoint", () => {
    const controls = {
      mode: "msRatioDb",
      range: { min: -40, max: 4 },
      freqRange: { min: 20, max: 20000 },
    };
    const short = deviceAxisTicks("stereo-map", controls, { width: 1008, height: 128 }, {}, []);
    expect(short.valueTicks).toEqual([
      { v: 4, label: "+4" },
      { v: 0, label: "0" },
      { v: -40, label: "-40" },
    ]);
    expect(
      deviceGrid("stereo-map", { ...controls, ...short }, { stereoMapGrid: true }).grid.values
    ).toContain(0);
    const tall = deviceAxisTicks("stereo-map", controls, { width: 1008, height: 420 }, {}, []);
    expect(labels(tall.valueTicks)).toEqual(expect.arrayContaining(["+4", "0", "-40"]));
  });

  it("keeps the fixed Stereo Map correlation labels together", () => {
    const controls = {
      mode: "correlation",
      range: { min: -1, max: 1 },
      freqRange: { min: 20, max: 20000 },
    };
    const short = deviceAxisTicks("stereo-map", controls, { width: 400, height: 96 }, {}, []);
    expect(labels(short.valueTicks)).toEqual(["+1", "0", "-1"]);
    const tall = deviceAxisTicks("stereo-map", controls, { width: 400, height: 125 }, {}, []);
    expect(labels(tall.valueTicks)).toEqual(["+1", "0", "-1"]);
  });

  it("labels only whole kilohertz above 10 kHz on a Spectrogram's frequency rail", () => {
    const controls = { mode: "heatmap", freqRange: { min: 10300, max: 20000 } };
    const ticks = deviceAxisTicks("spectrogram", controls, { width: 600, height: 340 }, {}, []);
    expect(labels(ticks.freqTicks).length).toBeGreaterThan(2);
    for (const label of labels(ticks.freqTicks)) expect(label).toMatch(/^(\d+k)?$/);
  });

  it("keeps both frequency endpoints when only one label fits", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 9800, max: 19800 } };
    const narrow = deviceAxisTicks("spectrum", controls, { width: 112, height: 160 }, {}, []);
    expect(narrow.freqTicks).toEqual([
      { v: 9800, label: "9.8k" },
      { v: 19800, label: "19.8k" },
    ]);
    const wide = deviceAxisTicks("spectrum", controls, { width: 250, height: 160 }, {}, []);
    expect(wide.freqTicks.at(-1)).toEqual({ v: 19800, label: "19.8k" });
  });

  it("keeps a crowded frequency candidate in both the scale and the grid", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 20, max: 20000 } };
    const ticks = deviceAxisTicks("spectrum", controls, { width: 167, height: 160 }, {}, []);
    expect(ticks.freqTicks).toContainEqual({ v: 100, label: "100" });
    expect(
      deviceGrid("spectrum", { ...controls, ...ticks }, { spectrumGrid: true }).grid.freqs
    ).toContain(100);
    const wide = deviceAxisTicks("spectrum", controls, { width: 700, height: 160 }, {}, []);
    expect(wide.freqTicks).toContainEqual({ v: 100, label: "100" });
    expect(wide.freqTicks.length).toBeGreaterThan(ticks.freqTicks.length);
  });

  it.each(["spectrum", "stereo-map"])(
    "keeps major %s ticks when the dense tier exceeds capacity",
    (moduleId) => {
      const controls = { range: { min: -84, max: -12 }, freqRange: { min: 20, max: 20000 } };
      const values = (width) =>
        deviceAxisTicks(moduleId, controls, { width, height: 180 }, {}, []).freqTicks.map(
          (t) => t.v
        );
      const dense = values(812);
      expect(dense).toHaveLength(24);
      // Firmware places both ends first and measures interiors in wire order.
      for (const width of [812, 813]) {
        const ticks = values(width);
        expect([ticks[0], ...ticks.slice(1, 9), ticks.at(-1)]).toEqual(values(811));
      }
      expect(dense).toEqual(expect.arrayContaining([...values(811), 100, 10000]));
    }
  );

  it("limits a dense frequency axis and preserves both range boundaries", () => {
    const controls = { range: { min: -84, max: -12 }, freqRange: { min: 20, max: 20000 } };
    const { freqTicks } = deviceAxisTicks(
      "spectrum",
      controls,
      { width: 2400, height: 160 },
      {},
      []
    );
    expect(freqTicks).toHaveLength(24);
    expect(freqTicks[0].v).toBe(20);
    expect(freqTicks.at(-1).v).toBe(20000);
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
    const { valueTicks } = deviceAxisTicks(
      "levelMeter",
      controls,
      { width: 3000, height: 153 },
      {},
      []
    );
    expect(valueTicks).toHaveLength(24);
    expect(valueTicks[0].v).toBe(3);
    expect(valueTicks.at(-1).v).toBe(-60);
    expect(valueTicks.some(({ v }) => v === 0)).toBe(true);
  });

  it.each(["left-to-right", "right-to-left", "bottom-to-top", "top-to-bottom"])(
    "sends zero alongside a nearby Level Meter endpoint (%s)",
    (orientation) => {
      const controls = { mode: "peak", orientation, range: { min: -60, max: 3 } };
      const { valueTicks } = deviceAxisTicks(
        "levelMeter",
        controls,
        { width: 220, height: 165 },
        {},
        []
      );
      expect(valueTicks[0]).toEqual({ v: 3, label: "+3" });
      expect(labels(valueTicks)).toContain("0");
      expect(valueTicks.at(-1)).toEqual({ v: -60, label: "-60" });
    }
  );

  it("fits the Loudness dB axis to its available height and keeps zero", () => {
    const controls = { range: { min: -60, max: 6 }, orientation: "right-to-left" };
    const short = deviceAxisTicks("loudness", controls, { width: 400, height: 120 }, {}, []);
    const tall = deviceAxisTicks("loudness", controls, { width: 400, height: 400 }, {}, []);
    expect(labels(short.valueTicks)).toEqual(["+6", "0", "-60"]);
    expect(labels(tall.valueTicks)).toEqual(expect.arrayContaining(["+6", "0", "-24", "-60"]));
  });

  it("leaves the reference value out of the Loudness grid while its line is shown", () => {
    const controls = {
      range: { min: -48, max: 0 },
      layers: ["momentary", "ref"],
      reference: -24,
      valueTicks: [0, -12, -24, -36, -48].map((v) => ({ v, label: String(v) })),
    };
    expect(deviceGrid("loudness", controls, { loudnessGrid: false })).toEqual({});
    expect(deviceGrid("loudness", controls, { loudnessGrid: true }).grid).toEqual({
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

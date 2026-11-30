import { describe, expect, it } from "vitest";
import { spectrumRequestKeyFromControls } from "../analysis/analysisRequests.js";
import {
  buildDeviceSpectrum,
  createSpectrumHolds,
  quantiseLevels,
  spectrumDeviceControls,
} from "./deviceSpectrum.js";

// Four bands an octave apart around the 1 kHz tilt pivot.
const centers = [250, 500, 1000, 2000];
const controls = (overrides = {}) => ({
  spectrumYMinDb: -96,
  spectrumYMaxDb: -12,
  spectrumTiltDbPerOctave: 0,
  spectrumMaxMode: "off",
  spectrumXMinFreq: 250,
  spectrumXMaxFreq: 2000,
  ...overrides,
});
const results = (panelControls, result) => ({
  [spectrumRequestKeyFromControls(panelControls)]: {
    bandCentersHz: centers,
    ...result,
  },
});
const build = (panelControls, result, holds = createSpectrumHolds(), generation = 1) =>
  buildDeviceSpectrum({
    generation,
    panel: 7,
    effectivePanelControls: panelControls,
    spectrumResultsByKey: results(panelControls, result),
    holds,
  });

describe("quantiseLevels", () => {
  it("scales the range to 0..254, clamping, with unavailable values at the bottom", () => {
    expect(quantiseLevels([-96, -54, -12, 0, -200, -Infinity, Number.NaN], -96, -12)).toEqual([
      0, 127, 254, 254, 0, 0, 0,
    ]);
  });
});

describe("buildDeviceSpectrum", () => {
  const smoothDb = [-90, -54, -30, -60];

  it("sends the panel's curve with band positions over its frequency range", () => {
    const sent = build(controls(), { smoothDb });
    expect(sent.type).toBe("panelData");
    expect(sent.panel).toBe(7);
    expect(sent.data.range).toEqual([-96, -12]);
    expect(sent.data.x[0]).toBeCloseTo(0);
    expect(sent.data.x[1]).toBeCloseTo(1);
    expect(sent.curves.line).toEqual(quantiseLevels(smoothDb, -96, -12));
    // Max Off: the primary fill sits under the line, so no fill edge travels.
    expect(sent.curves.fill).toBeUndefined();
  });

  it("does not clamp band positions, so the display can place every band", () => {
    const sent = build(controls({ spectrumXMinFreq: 500, spectrumXMaxFreq: 1000 }), { smoothDb });
    expect(sent.data.x[0]).toBeCloseTo(-1);
    expect(sent.data.x[1]).toBeCloseTo(2);
  });

  it("applies the panel's tilt around 1 kHz", () => {
    const sent = build(controls({ spectrumTiltDbPerOctave: 3 }), {
      smoothDb: [-54, -54, -54, -54],
    });
    expect(sent.curves.line).toEqual(quantiseLevels([-60, -57, -54, -51], -96, -12));
  });

  it("sends the peak rows as fill edges with Max Decay, for both curves", () => {
    const sent = build(controls({ spectrumMaxMode: "decay" }), {
      smoothDb,
      peakDb: [-80, -40, -20, -50],
      smoothDbB: smoothDb,
      peakDbB: [-70, -45, -25, -55],
    });
    expect(sent.curves.lineB).toEqual(sent.curves.line);
    expect(sent.curves.fill).toEqual(quantiseLevels([-80, -40, -20, -50], -96, -12));
    expect(sent.curves.fillB).toEqual(quantiseLevels([-70, -45, -25, -55], -96, -12));
  });

  it("holds the running maximum with Max Hold until the generation changes", () => {
    const holds = createSpectrumHolds();
    const hold = controls({ spectrumMaxMode: "hold" });
    build(hold, { smoothDb: [-50, -60, -70, -80] }, holds);
    const second = build(hold, { smoothDb: [-90, -40, -90, -90] }, holds);
    expect(second.curves.fill).toEqual(quantiseLevels([-50, -40, -70, -80], -96, -12));
    const afterClear = build(hold, { smoothDb: [-90, -40, -90, -90] }, holds, 2);
    expect(afterClear.curves.fill).toEqual(quantiseLevels([-90, -40, -90, -90], -96, -12));
  });

  it("draws nothing when the whole curve lies below the range, as the desktop drops it", () => {
    const sent = build(controls(), { smoothDb: [-120, -130, -140, -150] });
    expect(sent.curves.line).toBeUndefined();
  });

  it("keeps a Max fill while the live curve lies below the range, as the desktop does", () => {
    const below = [-120, -130, -140, -150];
    const decay = build(controls({ spectrumMaxMode: "decay" }), {
      smoothDb: below,
      peakDb: [-80, -40, -20, -50],
    });
    expect(decay.curves.line).toBeUndefined();
    expect(decay.curves.fill).toEqual(quantiseLevels([-80, -40, -20, -50], -96, -12));

    const holds = createSpectrumHolds();
    const hold = controls({ spectrumMaxMode: "hold" });
    build(hold, { smoothDb: [-50, -60, -70, -80] }, holds);
    const held = build(hold, { smoothDb: below }, holds);
    expect(held.curves.line).toBeUndefined();
    expect(held.curves.fill).toEqual(quantiseLevels([-50, -60, -70, -80], -96, -12));
  });

  it("drops each curve and fill on its own when it lies wholly below the range", () => {
    const below = [-120, -130, -140, -150];
    const sent = build(controls({ spectrumMaxMode: "decay" }), {
      smoothDb,
      peakDb: smoothDb,
      smoothDbB: below,
      peakDbB: below,
    });
    expect(sent.curves.line).toBeDefined();
    expect(sent.curves.lineB).toBeUndefined();
    expect(sent.curves.fillB).toBeUndefined();
  });

  it("sends nothing before the panel's analysis has a result", () => {
    expect(
      buildDeviceSpectrum({
        generation: 1,
        panel: 7,
        effectivePanelControls: controls(),
        spectrumResultsByKey: {},
        holds: createSpectrumHolds(),
      })
    ).toBeNull();
  });
});

describe("spectrumDeviceControls", () => {
  const resolveColor = (css) => css.length;

  it("follows the linked frequency viewport and the Snapshot colours", () => {
    const sent = spectrumDeviceControls(controls(), { min: 100, max: 8000 }, resolveColor, true);
    expect(sent.range).toEqual({ min: -96, max: -12 });
    expect(sent.freqRange).toEqual({ min: 100, max: 8000 });
    expect(sent.colors.primary).toBe("var(--ui-spectrum-primary-snap)".length);
  });
});

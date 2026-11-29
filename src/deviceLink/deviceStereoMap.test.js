import { describe, expect, it } from "vitest";
import { stereoMapRequestKeyFromControls } from "../analysis/analysisRequests.js";
import {
  STEREO_MAP_GAP,
  buildDeviceStereoMap,
  rgb565,
  stereoMapDeviceControls,
} from "./deviceStereoMap.js";

const themeColors = {
  primary: "#d97700",
  secondary: "#008ad9",
  primarySnapshot: "#947200",
  secondarySnapshot: "#5a62b3",
  good: "#34d399",
  warning: "#fbbf24",
  critical: "#f97373",
};
const controls = (overrides = {}) => ({
  stereoMapMode: "position",
  stereoMapXMinFreq: 100,
  stereoMapXMaxFreq: 800,
  stereoMapEnergyFadePercent: 0,
  ...overrides,
});
// Bands an octave apart: first channel only, both equal and in phase, second only, invalid.
const row = {
  bandCentersHz: [100, 200, 400, 800],
  pl: [1, 1, 0, Number.NaN],
  pr: [0, 1, 1, 1],
  c: [0, 1, 0, 0],
};
const build = (panelControls, extra = {}) =>
  buildDeviceStereoMap({
    generation: 3,
    panel: 5,
    effectivePanelControls: panelControls,
    // Keyed as the panel keys it: from the effective controls as they are.
    stereoMapResultsByKey: { [stereoMapRequestKeyFromControls(panelControls)]: row },
    themeColors,
    ...extra,
  });

describe("buildDeviceStereoMap", () => {
  it("sends each band's Position over the full range, with a gap where the desktop breaks", () => {
    const sent = build(controls());
    expect(sent).toMatchObject({ type: "panelData", generation: 3, panel: 5 });
    expect(sent.data.range).toEqual([-1, 1]);
    expect(sent.data.x[0]).toBeCloseTo(0);
    expect(sent.data.x[1]).toBeCloseTo(1);
    expect(sent.curves.value).toEqual([254, 127, 0, STEREO_MAP_GAP]);
  });

  it("colours bands as the panel does: the first channel's colour at +1", () => {
    const sent = build(controls());
    const first = rgb565("rgb(217, 119, 0)");
    expect(sent.curves.color.slice(0, 2)).toEqual([first & 0xff, first >> 8]);
    const second = rgb565("rgb(0, 138, 217)");
    expect(sent.curves.color.slice(4, 6)).toEqual([second & 0xff, second >> 8]);
  });

  it("sends nothing before the panel's analysis has a result", () => {
    expect(build(controls(), { stereoMapResultsByKey: {} })).toBeNull();
  });
});

describe("stereoMapDeviceControls", () => {
  it("sends the mode's range and the linked frequency viewport", () => {
    const sent = stereoMapDeviceControls(
      controls({ stereoMapMode: "monoLossDb", stereoMapMonoLossYMinDb: -30 }),
      { min: 50, max: 5000 }
    );
    expect(sent).toMatchObject({
      mode: "monoLossDb",
      range: { min: -30, max: 0 },
      freqRange: { min: 50, max: 5000 },
      fillOpacity: 0.2,
    });
  });
});

describe("rgb565", () => {
  it("packs 8-bit channels into 5-6-5 bits", () => {
    expect(rgb565("rgb(255, 255, 255)")).toBe(0xffff);
    expect(rgb565("rgb(255, 0, 0)")).toBe(0xf800);
    expect(rgb565("nonsense")).toBe(0);
  });
});

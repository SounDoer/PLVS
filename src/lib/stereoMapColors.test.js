import { describe, expect, it } from "vitest";
import { gradientStopColor, resolveColors, segmentColor, withAlpha } from "./stereoMapColors.js";
import { STEREO_MAP_MODES as MODE } from "../math/stereoMapMath.js";

const theme = {
  primary: "#ff0000",
  secondary: "#0000ff",
  primarySnapshot: "#800000",
  secondarySnapshot: "#000080",
  critical: "#ff0000",
  warning: "#ffff00",
  good: "#00ff00",
  criticalHistory: "#800000",
  warningHistory: "#808000",
  goodHistory: "#008000",
  grid: "#888888",
};

describe("shared Stereo Map curve and readout colors", () => {
  const live = resolveColors(theme, "live");
  const snap = resolveColors(theme, "snap");
  it("matches live and snapshot readout colors at every gradient stop", () => {
    const opaqueColors = new Map();
    for (const palette of [live, snap]) {
      for (const mode of [MODE.POSITION, MODE.CORRELATION, MODE.MONO_LOSS_DB]) {
        const range =
          mode === MODE.MONO_LOSS_DB
            ? { lowerBound: -24, upperBound: 0 }
            : { lowerBound: -1, upperBound: 1 };
        for (const value of [-24, -12, -1, -0.3, 0, 0.2, 1]) {
          const color = segmentColor(mode, value, range, palette, 50);
          for (const alpha of [1, -1, 0, 0.125, 0.999999, 1, 2]) {
            expect(gradientStopColor(mode, value, range, palette, 50, alpha, opaqueColors)).toBe(
              withAlpha(color, alpha)
            );
          }
        }
      }
    }
  });

  it("uses the channel blend setting for Position", () => {
    const range = { lowerBound: -1, upperBound: 1 };
    expect(segmentColor(MODE.POSITION, 0, range, live, 50)).toBe("rgb(128, 0, 128)");
    expect(segmentColor(MODE.POSITION, -0.1, range, live, 0)).toBe("rgb(0, 0, 255)");
    expect(segmentColor(MODE.POSITION, 0.1, range, live, 0)).toBe("rgb(255, 0, 0)");
    // At this half-channel boundary, skipping the percentage conversion rounds red to 119.
    const position = -3 / 85;
    expect(segmentColor(MODE.POSITION, position, range, live, 50)).toBe("rgb(118, 0, 137)");
    expect(gradientStopColor(MODE.POSITION, position, range, live, 50, 0.375, new Map())).toBe(
      "rgba(118, 0, 137, 0.375)"
    );
  });
  it("distinguishes Mid and Side in both live and snapshot palettes", () => {
    const range = { lowerBound: -48, upperBound: 24 };
    expect(segmentColor(MODE.MS_RATIO_DB, -3, range, live)).toBe("rgb(255, 0, 0)");
    expect(segmentColor(MODE.MS_RATIO_DB, 3, range, live)).toBe("rgb(0, 0, 255)");
    expect(segmentColor(MODE.MS_RATIO_DB, -3, range, snap)).toBe("rgb(128, 0, 0)");
    expect(segmentColor(MODE.MS_RATIO_DB, 3, range, snap)).toBe("rgb(0, 0, 128)");
  });
  it("uses signal colors for correlation and mono loss instead of channel colors", () => {
    expect(segmentColor(MODE.CORRELATION, 1, {}, live)).toBe("rgb(0, 255, 0)");
    expect(segmentColor(MODE.CORRELATION, 0, {}, live)).toBe("rgb(255, 255, 0)");
    expect(segmentColor(MODE.CORRELATION, -1, {}, snap)).toBe("rgb(128, 0, 0)");
    const range = { lowerBound: -24, upperBound: 0 };
    expect(segmentColor(MODE.MONO_LOSS_DB, -12, range, live)).toBe("rgb(255, 255, 0)");
    expect(segmentColor(MODE.MONO_LOSS_DB, 0, range, snap)).toBe("rgb(0, 128, 0)");
  });
});

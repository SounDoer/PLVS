import { describe, it, expect } from "vitest";
import {
  peakFrac,
  peakFromTopFrac,
  PEAK_DB_MIN,
  PEAK_DB_MAX,
  loudnessFromTopFrac,
  LOUDNESS_DB_MIN,
  LOUDNESS_DB_MAX,
  spectrumDbToYViewBox,
  spectrumDbToYProjector,
  spectrumDbToTopFrac,
  buildSpectrumYTicks,
  SPEC_VIEW_H,
  freqToXFrac,
  rangedFreqToXFrac,
  rangedFreqToYFrac,
  buildAdaptiveDbTicks,
  buildAdaptiveFreqTicks,
  buildRtaBands,
} from "./scales";

describe("peakFrac", () => {
  it("maps max dB to 1", () => expect(peakFrac(PEAK_DB_MAX)).toBe(1));
  it("maps min dB to 0", () => expect(peakFrac(PEAK_DB_MIN)).toBe(0));
  it("clamps values above max", () => expect(peakFrac(100)).toBe(1));
  it("clamps values below min", () => expect(peakFrac(-200)).toBe(0));
  it("maps midpoint to 0.5", () => {
    const mid = (PEAK_DB_MAX + PEAK_DB_MIN) / 2;
    expect(peakFrac(mid)).toBeCloseTo(0.5);
  });
});

describe("peakFromTopFrac", () => {
  it("max dB maps to 0 (top of meter)", () => expect(peakFromTopFrac(PEAK_DB_MAX)).toBe(0));
  it("min dB maps to 1 (bottom of meter)", () => expect(peakFromTopFrac(PEAK_DB_MIN)).toBe(1));
  it("is the inverse of peakFrac", () => {
    expect(peakFromTopFrac(-12)).toBeCloseTo(1 - peakFrac(-12));
  });
});

describe("loudnessFromTopFrac", () => {
  it("max (0 dB) maps to 0 (top)", () => expect(loudnessFromTopFrac(LOUDNESS_DB_MAX)).toBe(0));
  it("min (-64 dB) maps to 1 (bottom)", () => expect(loudnessFromTopFrac(LOUDNESS_DB_MIN)).toBe(1));
  it("clamps values above max", () => expect(loudnessFromTopFrac(10)).toBe(0));
  it("clamps values below min", () => expect(loudnessFromTopFrac(-100)).toBe(1));
  it("maps midpoint to 0.5", () => {
    const mid = (LOUDNESS_DB_MAX + LOUDNESS_DB_MIN) / 2;
    expect(loudnessFromTopFrac(mid)).toBeCloseTo(0.5);
  });
});

describe("spectrumDbToYViewBox", () => {
  // The range maps onto the full height, edge to edge, as every other panel's range does.
  it("-12 dB maps to the viewBox top", () => expect(spectrumDbToYViewBox(-12)).toBe(0));
  it("-96 dB maps to the viewBox bottom", () => {
    expect(spectrumDbToYViewBox(-96)).toBe(SPEC_VIEW_H);
  });
  it("clamps values above -12 dB", () => expect(spectrumDbToYViewBox(10)).toBe(0));
  it("clamps values below -96 dB", () => {
    expect(spectrumDbToYViewBox(-200)).toBe(SPEC_VIEW_H);
  });
  it("-54 dB maps to the vertical midpoint", () => {
    expect(spectrumDbToYViewBox(-54)).toBeCloseTo(SPEC_VIEW_H / 2);
  });
  it("supports a custom display range", () => {
    expect(spectrumDbToYViewBox(-24, { yMaxDb: -24, yRangeDb: 60 })).toBe(0);
    expect(spectrumDbToYViewBox(-84, { yMaxDb: -24, yRangeDb: 60 })).toBe(SPEC_VIEW_H);
  });
});

describe("spectrumDbToYProjector", () => {
  it("agrees with spectrumDbToYViewBox for every range it is given", () => {
    const ranges = [{}, { yMaxDb: -24, yRangeDb: 60 }, { yMaxDb: 0, yMinDb: -60 }];
    for (const range of ranges) {
      const project = spectrumDbToYProjector(range);
      for (const db of [10, 0, -12, -40, -96, -200, Number.NaN]) {
        expect(project(db)).toBe(spectrumDbToYViewBox(db, range));
      }
    }
  });
});

describe("spectrumDbToTopFrac", () => {
  it("-12 dB maps to the top edge", () => {
    expect(spectrumDbToTopFrac(-12)).toBeCloseTo(0);
  });
  it("-96 dB maps to the bottom edge", () => {
    expect(spectrumDbToTopFrac(-96)).toBeCloseTo(1);
  });
  it("consistent with spectrumDbToYViewBox", () => {
    expect(spectrumDbToTopFrac(-40)).toBeCloseTo(spectrumDbToYViewBox(-40) / SPEC_VIEW_H);
  });
});

describe("buildSpectrumYTicks", () => {
  it("generates default -12..-96 dB ticks", () => {
    expect(buildSpectrumYTicks({ yMaxDb: -12, yRangeDb: 84 }).map((tick) => tick.v)).toEqual([
      -12, -24, -36, -48, -60, -72, -84, -96,
    ]);
  });

  it("always includes top and bottom for custom ranges", () => {
    expect(buildSpectrumYTicks({ yMaxDb: -18, yRangeDb: 48 }).map((tick) => tick.v)).toEqual([
      -18, -30, -42, -54, -66,
    ]);
  });
});

describe("freqToXFrac", () => {
  it("20 Hz maps to 0 (left edge)", () => expect(freqToXFrac(20)).toBe(0));
  it("20000 Hz maps to 1 (right edge)", () => expect(freqToXFrac(20000)).toBe(1));
  it("clamps below 20 Hz", () => expect(freqToXFrac(1)).toBe(0));
  it("clamps above 20000 Hz", () => expect(freqToXFrac(30000)).toBe(1));
  it("1 kHz falls at ~56.6% on a log scale", () => {
    expect(freqToXFrac(1000)).toBeCloseTo(0.566, 2);
  });
  it("is monotonically increasing", () => {
    expect(freqToXFrac(100)).toBeLessThan(freqToXFrac(1000));
    expect(freqToXFrac(1000)).toBeLessThan(freqToXFrac(10000));
  });
});

describe("range-aware frequency helpers", () => {
  it("maps custom ranges to full axis extents", () => {
    expect(rangedFreqToXFrac(1000, 1000, 4000)).toBe(0);
    expect(rangedFreqToXFrac(4000, 1000, 4000)).toBe(1);
    expect(rangedFreqToYFrac(4000, 1000, 4000)).toBe(0);
    expect(rangedFreqToYFrac(1000, 1000, 4000)).toBe(1);
  });
});

describe("adaptive tick builders", () => {
  it("returns dB ticks within range and reduces count for short axes", () => {
    const wide = buildAdaptiveDbTicks(-96, -12, 400);
    const narrow = buildAdaptiveDbTicks(-96, -12, 64);
    expect(wide[0].v).toBe(-12);
    expect(wide.at(-1).v).toBe(-96);
    expect(narrow.length).toBeLessThan(wide.length);
  });

  it("keeps dB ticks integer-labeled across zoom ranges", () => {
    const axisPx = 300;
    const full = buildAdaptiveDbTicks(-96, -12, axisPx);
    const zoomed = buildAdaptiveDbTicks(-36, -24, axisPx);

    expect(zoomed.length).toBeLessThanOrEqual(full.length);
    for (const tick of [...full, ...zoomed]) {
      expect(Number.isInteger(tick.v)).toBe(true);
      expect(tick.lb).not.toContain(".");
    }
  });

  it("returns frequency ticks within range", () => {
    const ticks = buildAdaptiveFreqTicks(1000, 4000, 500);
    expect(ticks[0].v).toBe(1000);
    expect(ticks.at(-1).v).toBe(4000);
    expect(ticks.length).toBeGreaterThan(2);
  });

  it("uses the canonical 1-2-5 labels for the default frequency range", () => {
    const labels = buildAdaptiveFreqTicks(20, 20000, 700).map((tick) => tick.lb);
    expect(labels).toEqual(["20", "50", "100", "200", "500", "1k", "2k", "5k", "10k", "20k"]);
  });

  it("labels only whole kilohertz above 10 kHz for the y-axis label rail", () => {
    const ticks = buildAdaptiveFreqTicks(10300, 20000, 300, { wholeKilo: true });
    expect(ticks[0]).toEqual({ v: 10300, lb: "" });
    expect(ticks.at(-1)).toEqual({ v: 20000, lb: "20k" });
    const interior = ticks.slice(1, -1).map((tick) => tick.lb);
    expect(interior.length).toBeGreaterThan(1);
    for (const label of interior) expect(label).toMatch(/^\d+k$/);
    expect(buildAdaptiveFreqTicks(10300, 20000, 300).some(({ lb }) => lb.includes("."))).toBe(true);
  });

  it("does not let an unnamed range end crowd out a whole-kilohertz label", () => {
    const labels = buildAdaptiveFreqTicks(9300, 18700, 320, { wholeKilo: true }).map(
      (tick) => tick.lb
    );
    expect(labels.at(-1)).toBe("");
    expect(labels).toContain("18k");
  });

  it("keeps sub-10 kHz labels as the vertical frequency axis grows", () => {
    const ticks = (height) => buildAdaptiveFreqTicks(5000, 20000, height, { wholeKilo: true });
    const lowTicks = (height) =>
      ticks(height)
        .filter(({ v }) => v < 10000)
        .map(({ lb }) => lb);
    expect(lowTicks(440)).toEqual(["5k", "6.3k", "8k"]);
    expect(lowTicks(480)).toEqual(lowTicks(440));
    expect(
      ticks(480)
        .filter(({ v }) => v >= 10000)
        .every(({ v }) => v % 1000 === 0)
    ).toBe(true);
  });

  it("leaves ranges below 10 kHz unchanged in whole-kilohertz mode", () => {
    for (const [min, max, px] of [
      [20, 20000, 700],
      [1000, 4000, 500],
      [211, 423, 160],
      [5000, 9900, 300],
    ]) {
      const plain = buildAdaptiveFreqTicks(min, max, px).filter(({ v }) => v < 10000);
      const whole = buildAdaptiveFreqTicks(min, max, px, { wholeKilo: true }).filter(
        ({ v }) => v < 10000
      );
      expect(whole).toEqual(plain);
    }
  });

  it("uses panel height to choose frequency tick count", () => {
    const tall = buildAdaptiveFreqTicks(211, 423, 850);
    const short = buildAdaptiveFreqTicks(211, 423, 160);

    expect(tall.length).toBeGreaterThan(short.length);
  });

  it("adds frequency labels without replacing earlier ones when the axis grows", () => {
    for (const [min, max] of [
      [20, 20000],
      [5000, 20000],
      [9300, 18700],
      [211, 423],
    ]) {
      for (const wholeKilo of [true, false]) {
        let previous = [];
        for (let px = 60; px <= 1000; px++) {
          const ticks = buildAdaptiveFreqTicks(min, max, px, { wholeKilo }).filter((t) => t.lb);
          const labels = new Map(ticks.map((t) => [t.v, t.lb]));
          if (previous.some((t) => labels.get(t.v) !== t.lb))
            throw new Error(`Lost label at ${px}px in ${min}-${max}`);
          previous = ticks;
        }
        expect(previous.length).toBeGreaterThan(2);
      }
    }
  });

  it("keeps reduced frequency ticks spread out on a short log axis", () => {
    const ticks = buildAdaptiveFreqTicks(20, 20000, 160);

    expect(ticks.map((tick) => tick.v)).toEqual([20, 100, 500, 2000, 20000]);
  });

  it("does not repeat adjacent frequency labels on narrow zoomed ranges", () => {
    for (const [min, max, px] of [
      [1000, 2000, 600],
      [1000, 2000, 300],
      [4000, 8000, 600],
    ]) {
      const labels = buildAdaptiveFreqTicks(min, max, px).map((tick) => tick.lb);
      for (let i = 1; i < labels.length; i += 1) {
        expect(labels[i]).not.toBe(labels[i - 1]);
      }
    }
  });

  it("drops frequency ticks that would overlap zoomed range endpoints", () => {
    const axisPx = 850;
    const ticks = buildAdaptiveFreqTicks(95, 6600, axisPx);
    const values = ticks.map((tick) => tick.v);

    expect(values[0]).toBe(95);
    expect(values.at(-1)).toBe(6600);
    expect(values).not.toContain(100);
    expect(values).not.toContain(6300);
    for (let i = 1; i < ticks.length; i += 1) {
      const prevTop = rangedFreqToYFrac(ticks[i - 1].v, 95, 6600) * axisPx;
      const nextTop = rangedFreqToYFrac(ticks[i].v, 95, 6600) * axisPx;
      expect(Math.abs(nextTop - prevTop)).toBeGreaterThanOrEqual(24);
    }
  });

  it("drops dB ticks that would overlap custom range endpoints", () => {
    const axisPx = 300;
    const ticks = buildAdaptiveDbTicks(-50, -10, axisPx);
    const values = ticks.map((tick) => tick.v);

    expect(values[0]).toBe(-10);
    expect(values.at(-1)).toBe(-50);
    expect(values).not.toContain(-12);
    expect(values).not.toContain(-48);
    for (let i = 1; i < ticks.length; i += 1) {
      const prevTop = ((-10 - ticks[i - 1].v) / 40) * axisPx;
      const nextTop = ((-10 - ticks[i].v) / 40) * axisPx;
      expect(Math.abs(nextTop - prevTop)).toBeGreaterThanOrEqual(24);
    }
  });

  it("uses integer dB labels for fractional display ranges", () => {
    const ticks = buildAdaptiveDbTicks(-47.1, -13.6, 850);

    expect(ticks.length).toBeGreaterThan(2);
    for (const tick of ticks) {
      expect(Number.isInteger(tick.v)).toBe(true);
      expect(tick.lb).not.toContain(".");
    }
  });
});

describe("buildRtaBands", () => {
  it("returns at least one band for a valid range", () => {
    expect(buildRtaBands(20, 20000, "1/3").length).toBeGreaterThan(0);
  });
  it("each band satisfies fLow <= fCenter <= fHigh with positive width", () => {
    for (const b of buildRtaBands(20, 20000, "1/6")) {
      expect(b.fLow).toBeLessThanOrEqual(b.fCenter);
      expect(b.fCenter).toBeLessThanOrEqual(b.fHigh);
      expect(b.fLow).toBeLessThan(b.fHigh);
    }
  });
  it("finer resolution produces more bands than coarser", () => {
    const coarse = buildRtaBands(20, 20000, "1/3");
    const fine = buildRtaBands(20, 20000, "1/24");
    expect(fine.length).toBeGreaterThan(coarse.length);
  });
  it("band edges stay within the requested range", () => {
    const bands = buildRtaBands(20, 20000, "1/3");
    expect(bands[0].fLow).toBeGreaterThanOrEqual(20);
    expect(bands[bands.length - 1].fHigh).toBeLessThanOrEqual(20001);
  });
});

it("fits five equal intervals in 180px on dB and LU scales", () => {
  for (const step of [6, 12])
    expect(buildAdaptiveDbTicks(-5 * step, 0, 180).map((t) => t.v)).toEqual([
      0,
      -step,
      -2 * step,
      -3 * step,
      -4 * step,
      -5 * step,
    ]);
});

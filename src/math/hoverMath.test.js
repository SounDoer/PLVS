import { describe, expect, it } from "vitest";
import {
  formatHoverOffset,
  formatSpectrumFreq,
  computeHistoryHoverPoint,
  computeSpectrumHoverIndex,
  computeWaveformHoverPoint,
  computeSpectrogramHoverPoint,
  findMarkerNoteAtX,
  formatStereoMapEnergy,
  formatStereoMapHoldValue,
  formatStereoMapValue,
  freqToNote,
} from "./hoverMath";

describe("formatStereoMapEnergy", () => {
  it("labels the shared live/history readout as approximate", () => {
    expect(formatStereoMapEnergy(-42.25)).toBe("Energy ≈ -42.3 dB");
  });

  it("explains energy beyond the retained range and keeps invalid data distinct", () => {
    expect(formatStereoMapEnergy(-Infinity)).toBe("Energy: Below Gate");
    expect(formatStereoMapEnergy(null)).toBe("Energy: -");
  });
});

function viewOf(rows) {
  return {
    get length() {
      return rows.length;
    },
    version: 0,
    timestampAt: (i) => (i >= 0 && i < rows.length ? rows[i].timestampMs : NaN),
    rowAt: (i) => (i >= 0 && i < rows.length ? rows[i] : undefined),
  };
}

describe("formatHoverOffset", () => {
  it("formats sub-10s with one decimal", () => {
    expect(formatHoverOffset(3.4)).toBe("3.4s ago");
  });

  it("formats >= 10s with no decimal", () => {
    expect(formatHoverOffset(15.7)).toBe("16s ago");
  });

  it("formats >= 60s as m+s, remainder >= 10s has no decimal", () => {
    expect(formatHoverOffset(90)).toBe("1m 30s ago");
  });

  it("formats >= 60s, remainder < 10s keeps one decimal", () => {
    expect(formatHoverOffset(63)).toBe("1m 3.0s ago");
  });

  it("clamps negative input to 0", () => {
    expect(formatHoverOffset(-5)).toBe("0.0s ago");
  });
});

describe("formatSpectrumFreq", () => {
  it("formats Hz below 1kHz as integer Hz", () => {
    expect(formatSpectrumFreq(440)).toBe("440 Hz");
  });

  it("formats >= 1kHz as kHz with two decimals when < 10kHz", () => {
    expect(formatSpectrumFreq(2500)).toBe("2.50 kHz");
  });

  it("formats >= 10kHz with one decimal", () => {
    expect(formatSpectrumFreq(12000)).toBe("12.0 kHz");
  });

  it("returns '-' for non-finite input", () => {
    expect(formatSpectrumFreq(NaN)).toBe("-");
    expect(formatSpectrumFreq(Infinity)).toBe("-");
  });
});

describe("computeHistoryHoverPoint", () => {
  it("keeps raw readings and falls back to the visible short-term trace", () => {
    const read = (st) =>
      computeHistoryHoverPoint(1, [{ m: -65, st }], 0, 1, 0.1, { min: -40, max: 0 }, [
        "momentary",
        "shortTerm",
      ]);
    expect(read(-20)).toMatchObject({ topPct: 50, momentary: -65 });
    expect(read(1).topPct).toBeNull();
  });
  it("matches the File cursor in a zoomed interval and skips empty leading space", () => {
    const rows = Array.from({ length: 123 }, (_, i) => ({
      timestampMs: (i + 1) * 100,
      m: -i,
      st: -i,
    }));
    expect(
      computeHistoryHoverPoint(0.2, rows, 0, 50, 0.1, {}, ["momentary"], true)?.momentary
    ).toBe(-82);
    expect(computeHistoryHoverPoint(0, rows, 0, 50, 0.1, {}, ["momentary"], true)).toBeNull();
  });
  it("uses the plotted checkpoint and its media time for File history", () => {
    const rows = [
      { timestampMs: 7100, m: -24, st: -24 },
      { timestampMs: 7350, m: -18, st: -24 },
      { timestampMs: 7700, m: -12, st: -24 },
    ];
    expect(computeHistoryHoverPoint(0.5, rows, 0, 3, 0.1, {}, ["momentary"], true)).toMatchObject({
      momentary: -18,
      offsetLabel: "00:00:07.350",
    });
  });

  const samples = [
    { m: -23, st: -24 },
    { m: -22, st: -23 },
    { m: -21, st: -22 },
  ];

  it("returns null for empty list", () => {
    expect(computeHistoryHoverPoint(0, [], 0, 10, 0.1)).toBeNull();
  });

  it("returns a hover object at a valid position", () => {
    const result = computeHistoryHoverPoint(0.5, samples, 0, 3, 0.1);
    expect(result).not.toBeNull();
    expect(result).toHaveProperty("leftPct");
    expect(result).toHaveProperty("offsetLabel");
  });

  it("leftPct is between 0 and 100", () => {
    const r = computeHistoryHoverPoint(0.5, samples, 0, 3, 0.1);
    expect(r.leftPct).toBeGreaterThanOrEqual(0);
    expect(r.leftPct).toBeLessThanOrEqual(100);
  });

  it("exposes momentary and shortTerm values", () => {
    const r = computeHistoryHoverPoint(0, samples, 0, 3, 0.1);
    expect(typeof r.momentary).toBe("number");
    expect(typeof r.shortTerm).toBe("number");
  });

  it("returns null when hovering before the earliest real sample", () => {
    const r = computeHistoryHoverPoint(0, samples, 0, 30, 0.1, {}, ["momentary"]);
    expect(r).toBeNull();
  });

  it("uses momentary as the y guide when it is the only visible curve", () => {
    const r = computeHistoryHoverPoint(0, samples, 0, 3, 0.1, {}, ["momentary"]);
    expect(r.topPct).toBeCloseTo((23 / 64) * 100);
  });

  it("uses the first visible curve in option order as the y guide", () => {
    const r = computeHistoryHoverPoint(0, samples, 0, 3, 0.1, {}, ["shortTerm", "momentary"]);
    expect(r.topPct).toBeCloseTo((23 / 64) * 100);
  });

  it("resolves against real timestamps instead of a nominal-cadence sample count", () => {
    // Rows are nominally 100ms apart, but a 200ms gap between idx7 and idx8 means idx8 and idx9 are
    // 100ms later, in real time, than a fixed sampleSec=0.1 count from the newest row would predict.
    const timestamps = [0, 100, 200, 300, 400, 500, 600, 700, 900, 1000];
    const jittery = timestamps.map((timestampMs, i) => ({ m: -20 - i, st: -30 - i, timestampMs }));
    // The 1.6 second window puts the 600 ms offset at xFrac=0.625,
    // visibleSamples=16 -> a naive `length-1-round(fromEndSamples)` index would land on idx3 (real
    // ms-ago 700), but the real nearest-in-time row to "600ms before the newest timestamp" is idx4.
    const r = computeHistoryHoverPoint(0.625, jittery, 0, 16, 0.1);
    expect(r.momentary).toBe(-24);
    expect(r.shortTerm).toBe(-34);
  });
});

describe("computeSpectrumHoverIndex", () => {
  const bands = [{ fCenter: 100 }, { fCenter: 1000 }, { fCenter: 10000 }];

  it("returns the nearest band index for a pointer near the left", () => {
    const idx = computeSpectrumHoverIndex(0, bands);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(bands.length);
  });

  it("returns an index within bounds for any xFrac", () => {
    for (const xFrac of [0, 0.5, 1]) {
      const idx = computeSpectrumHoverIndex(xFrac, bands);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(bands.length);
    }
  });
});

describe("computeWaveformHoverPoint", () => {
  it("shows no reading inside a Live gap", () => {
    const mins = [[-0.5, 0, -0.5]];
    const maxes = [[0.5, 0, 0.5]];
    const gaps = [false, true, false];
    const hoverAt = (/** @type {number} */ xFrac) =>
      computeWaveformHoverPoint(xFrac, mins, maxes, 3, 0, 3, 0.04, ["L"], 0, 2, null, gaps);
    expect(hoverAt(0.5)).toBeNull();
    expect(hoverAt(0)?.channels[0].dbFs).toBeCloseTo(-6.02, 1);
  });

  it("labels File waveform positions in media time between checkpoints", () => {
    const history = [{ timestampMs: 10100 }, { timestampMs: 10500 }];
    const point = computeWaveformHoverPoint(0.5, [[-1]], [[1]], 1, 0, 2, 0.1, ["L"], 0, 0, history);
    expect(point.timeLabel).toBe("00:00:10.300");
  });

  it("reads dBFS from the column under xFrac and time from the window", () => {
    const columns = 1000;
    const maxes = [new Array(columns).fill(0)];
    const mins = [new Array(columns).fill(0)];
    maxes[0][columns - 1] = 1.0; // right edge = 0 dBFS

    const r = computeWaveformHoverPoint(1, mins, maxes, columns, 0, 50, 0.1, ["L"]);
    expect(r.channels[0].dbFs).toBeCloseTo(0, 3);
    // xFrac=1 → newest → 0s ago (offset 0, right edge).
    expect(r.timeLabel).toBe("0.0s ago");
    expect(r.leftPct).toBe(100);
  });

  it("reports the larger absolute peak independently for each channel", () => {
    const point = computeWaveformHoverPoint(
      0,
      [[-0.5], [-0.125]],
      [[0.125], [0.25]],
      1,
      0,
      1,
      0.1,
      ["L", "R"]
    );
    expect(point.channels[0].dbFs).toBeCloseTo(-6.02);
    expect(point.channels[1].dbFs).toBeCloseTo(-12.04);
  });

  it("reports a silent column as no reading rather than the log floor", () => {
    const columns = 4;
    const maxes = [new Array(columns).fill(0), new Array(columns).fill(1e-12)];
    const mins = [new Array(columns).fill(0), new Array(columns).fill(0)];
    const r = computeWaveformHoverPoint(0.5, mins, maxes, columns, 0, 50, 0.1, ["L", "R"]);
    expect(r.channels[0].dbFs).toBeNull();
    // Non-zero amplitude is still a reading, clamped as before.
    expect(r.channels[1].dbFs).toBeCloseTo(-180, 3);
  });

  it("returns null for empty columns", () => {
    expect(computeWaveformHoverPoint(0.5, [[]], [[]], 0, 0, 50, 0.1, ["L"])).toBeNull();
  });

  it("returns null when hovering outside the real waveform bucket range", () => {
    const columns = 10;
    const maxes = [new Array(columns).fill(0)];
    const mins = [new Array(columns).fill(0)];
    maxes[0][5] = 0.5;

    expect(
      computeWaveformHoverPoint(0.1, mins, maxes, columns, 0, 50, 0.1, ["L"], 4, 8)
    ).toBeNull();
    expect(
      computeWaveformHoverPoint(0.5, mins, maxes, columns, 0, 50, 0.1, ["L"], 4, 8)
    ).not.toBeNull();
  });
});

describe("computeSpectrogramHoverPoint", () => {
  const testBands = [{ fCenter: 100 }, { fCenter: 1000 }, { fCenter: 10000 }];
  const testDbList = [-50, -30, -20];
  const OLD = 0;
  const NEW = 1000;
  const SMS = 40;
  const makeSnaps = (extra = {}) => {
    const out = [];
    for (let ts = OLD; ts <= NEW; ts += SMS) {
      out.push({ timestampMs: ts, bands: testBands, dbList: testDbList, ...extra });
    }
    return out;
  };
  const snaps = viewOf(makeSnaps());

  it("labels the File spectrogram cursor in media time even in a scrolled window", () => {
    const point = computeSpectrogramHoverPoint(
      0.5,
      0.5,
      snaps,
      200,
      800,
      SMS,
      [],
      20,
      20000,
      2000,
      true
    );
    expect(point.timeLabel).toBe("00:00:00.500");
  });

  it("returns null for empty snaps array", () => {
    expect(computeSpectrogramHoverPoint(0.5, 0.5, viewOf([]), OLD, NEW, SMS)).toBeNull();
  });

  it("leftPct equals xFrac * 100", () => {
    const r = computeSpectrogramHoverPoint(0.4, 0.5, snaps, OLD, NEW, SMS);
    expect(r).not.toBeNull();
    expect(r.leftPct).toBeCloseTo(40);
  });

  it("topPct equals yFrac * 100", () => {
    const r = computeSpectrogramHoverPoint(0.5, 0.3, snaps, OLD, NEW, SMS);
    expect(r).not.toBeNull();
    expect(r.topPct).toBeCloseTo(30);
  });

  it("timeLabel is a string", () => {
    const r = computeSpectrogramHoverPoint(0.5, 0.5, snaps, OLD, NEW, SMS);
    expect(r).not.toBeNull();
    expect(typeof r.timeLabel).toBe("string");
    expect(r.timeLabel).toMatch(/ago/);
  });

  it("keeps cursor age stable across asynchronous visual and master-clock updates", () => {
    for (const newestRow of [10000, 10040, 10080, 10120, 10160, 10200, 10240, 10280]) {
      const rows = [];
      for (let timestampMs = 0; timestampMs <= newestRow; timestampMs += SMS) {
        rows.push({ timestampMs, bands: testBands, dbList: testDbList });
      }
      const newestMs = Math.floor(newestRow / 100) * 100;
      const point = computeSpectrogramHoverPoint(
        0.495,
        0.5,
        viewOf(rows),
        newestMs - 10000,
        newestMs,
        SMS
      );
      expect(point.timeLabel).toBe("5.0s ago");
      expect(point.dbLabel).toBe("-30.0 dB");
    }
  });

  it("includes offscreen history in age without using the nearest row's timestamp", () => {
    const frozen = viewOf([
      { timestampMs: 4960, bands: testBands, dbList: [-50, -31.25, -20] },
      { timestampMs: 20080, bands: testBands, dbList: [-50, -90, -20] },
    ]);
    const point = computeSpectrogramHoverPoint(
      0.495,
      0.5,
      frozen,
      0,
      10000,
      SMS,
      undefined,
      20,
      20000,
      20000
    );
    expect(point.timeLabel).toBe("15s ago");
    expect(point.dbLabel).toBe("-31.3 dB");
    expect(
      computeSpectrogramHoverPoint(0.8, 0.5, frozen, 0, 10000, SMS, undefined, 20, 20000, 20000)
    ).toBeNull();
  });

  it("keeps decimal rounding stable with large fractional absolute timestamps", () => {
    for (let i = 0; i < 20; i += 1) {
      const newestMs = 1793100000000.125 + i * 100.1;
      const rows = viewOf([{ timestampMs: newestMs - 5040, bands: testBands, dbList: testDbList }]);
      expect(
        computeSpectrogramHoverPoint(0.495, 0.5, rows, newestMs - 10000, newestMs, SMS).timeLabel
      ).toBe("5.0s ago");
    }
  });

  it("freqLabel is a string containing Hz or kHz", () => {
    const r = computeSpectrogramHoverPoint(0.5, 0.5, snaps, OLD, NEW, SMS);
    expect(r).not.toBeNull();
    expect(typeof r.freqLabel).toBe("string");
    expect(r.freqLabel).toMatch(/Hz/);
  });

  it("dbLabel is in -XX.X dB format", () => {
    const r = computeSpectrogramHoverPoint(0.5, 0.5, snaps, OLD, NEW, SMS);
    expect(r).not.toBeNull();
    expect(r.dbLabel).toMatch(/^-?\d+\.\d dB$/);
  });

  it("returns null when the nearest frame has no bands", () => {
    expect(
      computeSpectrogramHoverPoint(0.5, 0.5, viewOf(makeSnaps({ bands: [] })), OLD, NEW, SMS)
    ).toBeNull();
  });

  it("returns null when the nearest frame has no dbList", () => {
    expect(
      computeSpectrogramHoverPoint(0.5, 0.5, viewOf(makeSnaps({ dbList: [] })), OLD, NEW, SMS)
    ).toBeNull();
  });

  it("returns null when hovering a time gap with no nearby frame", () => {
    const sparse = viewOf([{ timestampMs: 950, bands: testBands, dbList: testDbList }]);
    // cursor at xFrac 0.1 → ts ~100, far from the only frame at 950 → gap.
    expect(computeSpectrogramHoverPoint(0.1, 0.5, sparse, OLD, NEW, SMS)).toBeNull();
  });

  it("includes a note label in spectrogram hover", () => {
    const single = viewOf([{ timestampMs: 500, bands: [{ fCenter: 440 }], dbList: [-20] }]);
    const out = computeSpectrogramHoverPoint(0.5, 0.5, single, OLD, NEW, SMS);
    expect(out).not.toBeNull();
    expect(typeof out.noteLabel).toBe("string");
    expect(out.noteLabel).not.toBe("");
  });

  it("includes a marker note when hovering near a spectrogram marker", () => {
    const r = computeSpectrogramHoverPoint(0.5, 0.5, snaps, OLD, NEW, SMS, [
      { xFrac: 0.5, label: "L+R -> C" },
    ]);
    expect(r.markerNoteLabel).toBe("L+R -> C");
  });
});

describe("findMarkerNoteAtX", () => {
  it("returns the nearest marker label within the hit radius", () => {
    expect(
      findMarkerNoteAtX(0.502, [
        { xFrac: 0.2, label: "Data starts here" },
        { xFrac: 0.5, label: "L+R -> C" },
      ])
    ).toBe("L+R -> C");
  });

  it("returns null outside the hit radius", () => {
    expect(findMarkerNoteAtX(0.6, [{ xFrac: 0.5, label: "L+R -> C" }])).toBeNull();
  });
});

describe("freqToNote", () => {
  it("maps standard pitches at A4=440", () => {
    expect(freqToNote(440)).toBe("A4");
    expect(freqToNote(880)).toBe("A5");
    expect(freqToNote(261.6256)).toBe("C4"); // middle C
  });
  it("shows cents offset when off-pitch", () => {
    expect(freqToNote(445)).toMatch(/^A4 \+\d+¢$/);
    expect(freqToNote(437)).toMatch(/^A4 -\d+¢$/);
  });
  it("handles invalid input", () => {
    expect(freqToNote(0)).toBe("-");
    expect(freqToNote(NaN)).toBe("-");
  });
});

describe("Stereo Map hover readings", () => {
  const labels = { firstLabel: "L", secondLabel: "R" };

  it("puts the channel before the Position share", () => {
    expect(formatStereoMapValue("position", { state: "finite", value: 0.42 }, labels)).toBe(
      "L 42%"
    );
    expect(formatStereoMapValue("position", { state: "finite", value: -0.68 }, labels)).toBe(
      "R 68%"
    );
    expect(formatStereoMapValue("position", { state: "finite", value: 0 }, labels)).toBe("0%");
    expect(
      formatStereoMapHoldValue("position", 0.5, { lowerBound: -1, upperBound: 1 }, labels)
    ).toBe("L 50%");
  });

  it("leaves the readings not tied to a channel unlabelled", () => {
    expect(formatStereoMapValue("monoLossDb", { state: "finite", value: -3.2 })).toBe("-3.2 dB");
    expect(formatStereoMapValue("correlation", { state: "finite", value: 0.42 })).toBe("0.42");
    expect(formatStereoMapValue("msRatioDb", { state: "finite", value: -12 })).toBe("-12.0 dB");
  });
});

it("keeps the first measurement and a midpoint tie aligned with click during startup", () => {
  const rows = Array.from({ length: 42 }, (_, i) => ({
    timestampMs: (i + 1) * 100,
    m: -i - 1,
    st: -20,
  }));
  const hover = (x) => computeHistoryHoverPoint(x / 500, rows, 0, 50, 0.1);
  expect(hover(90)?.momentary).toBe(-1);
  expect(hover(145)?.momentary).toBe(-7);
  expect(hover(89.9999)).toBeNull();
});

it("reads File Waveform hover time and amplitude from the painted grid", () => {
  const point = computeWaveformHoverPoint(
    0.5,
    [[0, 0, 0]],
    [[0, 0.25, 1]],
    3,
    0,
    50,
    0.1,
    ["L"],
    0,
    2,
    [{ timestampMs: 7067 }],
    null,
    { pixelWidth: 2, fracPhase: 0.4, fileTimeRange: { startSec: 2.067, endSec: 7.067 } }
  );
  expect(point.timeLabel).toBe("00:00:04.567");
  expect(point.channels[0].dbFs).toBeCloseTo(-12.0412);
});

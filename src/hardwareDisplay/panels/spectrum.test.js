import { createLivePanelPeaks } from "../../lib/livePanelPeaks.js";
import { createLiveSpectrumHolds } from "../../lib/liveSpectrumHolds.js";
import { describe, expect, it } from "vitest";
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../../lib/panelEmptyMessages.js";
import { buildDeviceLayout } from "../layout/layout.js";
import {
  buildDeviceSpectrum,
  createSpectrumPeaks,
  quantiseLevels,
  spectrumDeviceControls,
} from "./spectrum.js";

// Four bands an octave apart around the 1 kHz tilt pivot.
const centers = [250, 500, 1000, 2000];
const controls = (overrides = {}) => ({
  spectrumYMinDb: -96,
  spectrumYMaxDb: -12,
  spectrumTiltDbPerOctave: 0,
  spectrumMaxHold: "off",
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
const build = (
  panelControls,
  result,
  holds = createLiveSpectrumHolds(),
  generation = 1,
  { id = 7, panelId = "spectrum", trackOnly = false } = {}
) => {
  const key = spectrumRequestKeyFromControls(panelControls);
  holds.reconcile([{ panelId, key, mode: panelControls.spectrumMaxHold }]);
  holds.ingest(results(panelControls, result), 100);
  if (trackOnly) return null;
  return buildDeviceSpectrum({
    generation,
    panel: id,
    panelId,
    effectivePanelControls: panelControls,
    spectrumResultsByKey: results(panelControls, result),
    liveSpectrumHolds: holds,
  });
};

it("uses the desktop panel peak even when no slot saw the loudest input", () => {
  const c = controls({ spectrumMaxHold: "hold" });
  const key = spectrumRequestKeyFromControls(c);
  const liveSpectrumHolds = createLiveSpectrumHolds();
  liveSpectrumHolds.reconcile(["A", "B"].map((panelId) => ({ panelId, key })));
  const input = (db) => results(c, { smoothDb: centers.map(() => db) });
  liveSpectrumHolds.ingest(input(-15), 100);
  liveSpectrumHolds.read("B", key).clear();
  liveSpectrumHolds.ingest(input(-65), 200);
  const send = (panelId) =>
    buildDeviceSpectrum({
      panel: 1,
      panelId,
      generation: 1,
      effectivePanelControls: c,
      spectrumResultsByKey: results(c, { smoothDb: centers.map(() => -65) }),
      liveSpectrumHolds,
    });
  expect(send("B").curves.fill).toEqual(centers.map(() => 94));
  expect(send("A").curves.fill).toEqual(centers.map(() => 245));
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

  it("waits for the reader instead of seeding peaks and Hold from a USB frame", () => {
    const c = controls({ spectrumPeakMarkers: true, spectrumMaxHold: "hold" });
    const input = {
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: c,
      peaks: createSpectrumPeaks(),
      spectrumResultsByKey: results(c, { smoothDb }),
    };
    for (const owner of [null, { read: () => null }]) {
      const { curves } = buildDeviceSpectrum({
        ...input,
        livePanelPeaks: owner,
        liveSpectrumHolds: owner,
      });
      expect(curves.line).toBeDefined();
      expect(curves.fill).toBeUndefined();
      expect(curves.peaks).toBeUndefined();
    }
  });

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

  it("sends the secondary live area even when Max Hold is off", () => {
    const sent = build(controls(), { smoothDb, smoothDbB: smoothDb });
    expect(sent.curves.lineB).toBeDefined();
    expect(sent.curves.fillB).toEqual(sent.curves.lineB);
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
    const holds = createLiveSpectrumHolds();
    const mode = controls({ spectrumMaxHold: "decay" });
    build(mode, { smoothDb: [-80, -40, -20, -50], smoothDbB: [-70, -45, -25, -55] }, holds, 1, {
      trackOnly: true,
    });
    const sent = build(mode, { smoothDb, smoothDbB: smoothDb }, holds);
    expect(sent.curves.lineB).toEqual(sent.curves.line);
    expect(sent.curves.fill).toEqual(quantiseLevels([-80, -40, -20, -50], -96, -12));
    expect(sent.curves.fillB).toEqual(quantiseLevels([-70, -45, -25, -55], -96, -12));
  });

  it("holds the running maximum with Max Hold until the generation changes", () => {
    const holds = createLiveSpectrumHolds();
    const hold = controls({ spectrumMaxHold: "hold" });
    build(hold, { smoothDb: [-50, -60, -70, -80] }, holds);
    const second = build(hold, { smoothDb: [-90, -40, -90, -90] }, holds);
    expect(second.curves.fill).toEqual(quantiseLevels([-50, -40, -70, -80], -96, -12));
    holds.reset();
    const afterClear = build(hold, { smoothDb: [-90, -40, -90, -90] }, holds, 2);
    expect(afterClear.curves.fill).toEqual(quantiseLevels([-90, -40, -90, -90], -96, -12));
  });

  it("holds a peak from a displayed frame that was skipped for USB", () => {
    const holds = createLiveSpectrumHolds();
    const hold = controls({ spectrumMaxHold: "hold" });
    const quiet = { smoothDb: [-80, -80, -80, -80] };
    build(hold, quiet, holds);
    expect(
      build(hold, { smoothDb: [-80, -30, -80, -80] }, holds, 1, { trackOnly: true })
    ).toBeNull();
    expect(build(hold, quiet, holds).curves.fill).toEqual(
      quantiseLevels([-80, -30, -80, -80], -96, -12)
    );
  });

  it("reshapes both preserved curves with the current tilt after Snapshot inspection", () => {
    const holds = createLiveSpectrumHolds();
    const hold = controls({ spectrumMaxHold: "hold" });
    build(hold, { smoothDb: [-40, -40, -40, -40], smoothDbB: [-50, -50, -50, -50] }, holds);
    buildDeviceSpectrum({
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: hold,
      resolveSnapshot: () => ({ missing: true }),
    });
    const quiet = [-80, -80, -80, -80];
    const { curves } = build(
      { ...hold, spectrumTiltDbPerOctave: 3 },
      { smoothDb: quiet, smoothDbB: quiet },
      holds
    );
    expect(curves.fill).toEqual(quantiseLevels([-46, -43, -40, -37], -96, -12));
    expect(curves.fillB).toEqual(quantiseLevels([-56, -53, -50, -47], -96, -12));
  });

  it("starts a fresh hold when another tab takes the same display slot", () => {
    const activePanel = (activeTab) => {
      const layout = buildDeviceLayout({
        state: {
          tree: { type: "leaf", tabs: ["first", "second"], activeTab },
          panelsById: { first: { moduleId: "spectrum" }, second: { moduleId: "spectrum" } },
        },
        width: 800,
        height: 480,
        dividerPx: 0,
        moduleTitle: () => "Spectrum",
      });
      if ("error" in layout) throw new Error(layout.error);
      return layout.panels[0];
    };
    const first = activePanel("first");
    const second = activePanel("second");
    expect(first.id).toBe(second.id);
    const holds = createLiveSpectrumHolds();
    const hold = controls({ spectrumMaxHold: "hold" });
    build(hold, { smoothDb: [-50, -60, -70, -80] }, holds, 1, first);
    const smoothDb = [-90, -40, -90, -90];
    expect(build(hold, { smoothDb }, holds, 1, second).curves.fill).toEqual(
      quantiseLevels(smoothDb, -96, -12)
    );
  });

  it("draws nothing when the whole curve lies below the range, as the desktop drops it", () => {
    const sent = build(controls(), { smoothDb: [-120, -130, -140, -150] });
    expect(sent.curves.line).toBeUndefined();
  });

  it("keeps a Max fill while the live curve lies below the range, as the desktop does", () => {
    const below = [-120, -130, -140, -150];
    const decays = createLiveSpectrumHolds();
    const mode = controls({ spectrumMaxHold: "decay" });
    build(mode, { smoothDb: [-80, -40, -20, -50] }, decays);
    const decay = build(mode, { smoothDb: below }, decays);
    expect(decay.curves.line).toBeUndefined();
    expect(decay.curves.fill).toEqual(quantiseLevels([-80, -40, -20, -50], -96, -12));

    const holds = createLiveSpectrumHolds();
    const hold = controls({ spectrumMaxHold: "hold" });
    build(hold, { smoothDb: [-50, -60, -70, -80] }, holds);
    const held = build(hold, { smoothDb: below }, holds);
    expect(held.curves.line).toBeUndefined();
    expect(held.curves.fill).toEqual(quantiseLevels([-50, -60, -70, -80], -96, -12));
  });

  it("drops each curve and fill on its own when it lies wholly below the range", () => {
    const below = [-120, -130, -140, -150];
    const sent = build(controls({ spectrumMaxHold: "decay" }), {
      smoothDb,
      peakDb: smoothDb,
      smoothDbB: below,
      peakDbB: below,
    });
    expect(sent.curves.line).toBeDefined();
    expect(sent.curves.lineB).toBeUndefined();
    expect(sent.curves.fillB).toBeUndefined();
  });

  it("replaces old slot content when the new request has no result", () => {
    expect(
      buildDeviceSpectrum({
        generation: 1,
        panel: 7,
        panelId: "spectrum",
        effectivePanelControls: controls(),
        spectrumResultsByKey: {},
      })
    ).toMatchObject({ type: "panelData", data: {}, curves: {} });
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

describe("Peak Markers", () => {
  const smoothDb = [-90, -54, -30, -60];
  const send = (panelControls, frames) => {
    const input = {
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: panelControls,
      peaks: createSpectrumPeaks(),
    };
    const livePanelPeaks = createLivePanelPeaks();
    livePanelPeaks.reconcile([
      {
        kind: "markers",
        panelId: "spectrum",
        key: spectrumRequestKeyFromControls(panelControls),
        min: 250,
        max: 2000,
        tilt: 0,
      },
    ]);
    for (const frame of frames)
      livePanelPeaks.ingest(
        { spectrumResultsByKey: results(panelControls, { smoothDb: frame }) },
        100
      );
    return buildDeviceSpectrum({
      ...input,
      livePanelPeaks,
      spectrumResultsByKey: results(panelControls, { smoothDb: frames.at(-1) }),
    });
  };

  it("keeps close candidates for the display to measure", () => {
    const panelControls = controls({ spectrumPeakMarkers: true });
    const sent = buildDeviceSpectrum({
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: panelControls,
      spectrumResultsByKey: results(panelControls, { smoothDb }),
      peaks: createSpectrumPeaks(),
      livePanelPeaks: {
        read: () => ({
          tracker: {
            peaks: [
              { index: 1, freq: 500, db: -54 },
              { index: 2, freq: 510, db: -54 },
            ],
          },
        }),
      },
    });
    expect(sent.data.peakText).toHaveLength(2);
    expect(sent.curves.peaks).toHaveLength(6);
  });

  it("filters tracked dots outside the plot instead of pinning them to its edges", () => {
    const config = controls({ spectrumPeakMarkers: true, spectrumYMinDb: -48 });
    const sent = buildDeviceSpectrum({
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: config,
      spectrumResultsByKey: results(config, { smoothDb: [-80, -60, -20, -4] }),
      peaks: createSpectrumPeaks(),
      livePanelPeaks: {
        read: () => ({
          tracker: {
            peaks: [
              { index: 1, freq: 500 },
              { index: 2, freq: Math.sqrt(500 * 1000) },
              { index: 3, freq: 2000 },
            ],
          },
        }),
      },
    });
    expect(sent.data.peakText).toHaveLength(1);
    // Halfway in log frequency, the plotted level is -40 dB, not the -20 dB bin.
    expect(sent.curves.peaks[2]).toBe(Math.round((8 / 36) * 254));
  });

  it("updates labels after zooming the same frozen result", () => {
    const panelControls = controls({ spectrumPeakMarkers: true });
    const input = {
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: panelControls,
      resolveSnapshot: () => ({
        data: { bands: centers.map((fCenter) => ({ fCenter })), dbList: smoothDb },
      }),
      peaks: createSpectrumPeaks(),
    };
    const before = buildDeviceSpectrum(input);
    expect(before.data.peakText).toHaveLength(1);
    expect(
      buildDeviceSpectrum({ ...input, frequencyViewport: { min: 250, max: 600 } }).data.peakText
    ).toEqual([]);
    expect(buildDeviceSpectrum(input).data.peakText).toEqual(before.data.peakText);
  });

  it("sends each peak's place, the live level under it and its frequency", () => {
    const sent = send(controls({ spectrumPeakMarkers: true }), [smoothDb]);
    expect(sent.data.peakText).toHaveLength(1);
    const [lo, hi, level] = sent.curves.peaks;
    const x = (lo | (hi << 8)) / 65535;
    expect(x).toBeGreaterThan(0.5);
    expect(x).toBeLessThan(0.8);
    // The fitted dot lies on the segment between the 500 Hz and 1 kHz samples.
    const db = -54 + (x * 3 - 1) * 24;
    expect(level).toBe(Math.round(((db + 96) / 84) * 254));
  });

  it("keeps a label on the averaged curve while its dot follows the live one", () => {
    const sent = send(controls({ spectrumPeakMarkers: true }), [smoothDb, [-90, -54, -40, -60]]);
    const [lo, hi, level] = sent.curves.peaks;
    const x = (lo | (hi << 8)) / 65535;
    const db = -54 + (x * 3 - 1) * 14;
    expect(level).toBe(Math.round(((db + 96) / 84) * 254));
  });

  it("sends none with Peak Markers off", () => {
    const sent = send(controls(), [smoothDb]);
    expect(sent.curves.peaks).toBeUndefined();
    expect(sent.data.peakText).toBeUndefined();
  });
});

describe("buildDeviceSpectrum in a Snapshot", () => {
  const bands = centers.map((fCenter) => ({ fCenter }));
  const snap = (panelControls, resolved) =>
    buildDeviceSpectrum({
      generation: 1,
      panel: 7,
      panelId: "spectrum",
      effectivePanelControls: panelControls,
      resolveSnapshot: () => resolved,
    });
  const data = { bands, dbList: [-90, -54, -30, -60], dbListB: [] };

  it("labels the selected row independently of earlier seeks and filters hidden peaks", () => {
    const peaks = createSpectrumPeaks();
    const seek = (dbList) =>
      buildDeviceSpectrum({
        generation: 1,
        panel: 7,
        panelId: "spectrum",
        effectivePanelControls: controls({ spectrumPeakMarkers: true, spectrumYMinDb: -60 }),
        peaks,
        resolveSnapshot: () => ({ data: { bands, dbList } }),
      });
    const a = [-90, -30, -90, -90];
    const b = [-90, -90, -30, -90];
    const first = seek(a);
    expect(first.data.peakText).toEqual(["500 Hz"]);
    expect(seek(b).data.peakText).toEqual(["1.00 kHz"]);
    expect(seek(a)).toEqual(first);
    expect(seek([-90, -70, -90, -90]).data.peakText).toEqual([]);
  });

  it("uses only the current curve for Snapshot Decay", () => {
    const result = { missing: false, data, maxHold: { dbList: [-10, -10, -10, -10] } };
    expect(snap(controls({ spectrumMaxHold: "decay" }), result)).toEqual(snap(controls(), result));
  });

  it("sends the retained row, and the hold rebuilt for that moment", () => {
    const sent = snap(controls({ spectrumMaxHold: "hold" }), {
      missing: false,
      data,
      maxHold: { dbList: [-50, -50, -20, -50], dbListB: [] },
    });
    expect(sent.curves.line).toEqual(quantiseLevels(data.dbList, -96, -12));
    expect(sent.curves.lineB).toBeUndefined();
    expect(sent.curves.fill).toEqual(quantiseLevels([-50, -50, -20, -50], -96, -12));
  });

  it("blanks the panel without a row at that moment", () => {
    const sent = snap(controls(), { missing: true, data: null, maxHold: null });
    expect(sent).toMatchObject({
      panel: 7,
      data: { message: SNAPSHOT_NO_DATA_MESSAGE },
      curves: {},
    });
  });
});

it("places a narrow native peak and Hold on the log axis inside the frame budget", () => {
  const c = controls({ spectrumXMinFreq: 20, spectrumXMaxFreq: 20000, spectrumMaxHold: "hold" });
  const bandCentersHz = Array.from({ length: 1999 }, (_, i) => 20 + i * 10);
  const smoothDb = bandCentersHz.map((hz) => (hz === 1000 ? -12 : -96));
  const holds = createLiveSpectrumHolds();
  const first = build(c, { bandCentersHz, smoothDb }, holds);
  const expected = Math.round((Math.log(50) / Math.log(1000)) * 957);
  expect(first.curves.line).toHaveLength(958);
  expect(first.curves.line.indexOf(254)).toBe(expected);
  const next = build(c, { bandCentersHz, smoothDb: smoothDb.map(() => -60) }, holds);
  expect(next.curves.fill.indexOf(254)).toBe(expected);
});

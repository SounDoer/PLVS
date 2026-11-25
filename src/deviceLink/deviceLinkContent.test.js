import { describe, expect, it } from "vitest";
import {
  STAT_IDS,
  THEME_ROLE_COLORS,
  buildDeviceConfig,
  buildDeviceMeasure,
  buildDeviceState,
  planDeviceAction,
} from "./deviceLinkContent.js";
import { LEVEL_METER_GRADIENT_COLORS } from "../lib/levelMeterColors.js";

// Stands in for reading the Theme: each CSS value maps to a distinct, recognisable number.
const palette = new Map();
function resolveColor(css) {
  if (!palette.has(css)) palette.set(css, 0x100000 + palette.size);
  return palette.get(css);
}

describe("buildDeviceConfig", () => {
  const layout = {
    layout: {
      split: "row",
      ratios: [0.3, 0.4, 0.3],
      children: [{ panel: 1 }, { panel: 2 }, { panel: 3 }],
    },
    panels: [
      { id: 1, panelId: "m", moduleId: "levelMeter", title: "Level Meter" },
      { id: 2, panelId: "s", moduleId: "stats", title: "Stats" },
      { id: 3, panelId: "sp", moduleId: "spectrum", title: "Spectrum" },
    ],
  };
  const controlsById = {
    m: {},
    s: { statsVisibleIds: ["truePeak", "integrated"], statsOrder: ["truePeak", "integrated"] },
  };
  const config = buildDeviceConfig({
    revision: 4,
    resolveColor,
    channelLabels: ["L", "R"],
    layout,
    getControls: (panelId) => controlsById[panelId] ?? {},
  });

  it("sends the translated layout with each panel's own controls", () => {
    expect(config.layout).toBe(layout.layout);
    expect(config.layoutError).toBeNull();
    const [meter, stats, spectrum] = config.panels;
    expect(meter).toMatchObject({ id: 1, module: "levelMeter", title: "Level Meter" });
    expect(meter.controls.mode).toBe("peak");
    expect(meter.controls.range).toEqual({ min: -60, max: 3 });
    // The panel's own visible stats, in its own order.
    expect(stats.controls.metrics).toEqual([13, 3]);
    // Modules the display does not draw keep their place, with only a title.
    expect(spectrum).toEqual({ id: 3, module: "spectrum", title: "Spectrum", controls: {} });
    expect(config.channels).toEqual(["L", "R"]);
  });

  it("follows a Level Meter's mode, range and Level Zones", () => {
    const zoned = buildDeviceConfig({
      revision: 1,
      resolveColor,
      channelLabels: [],
      layout: { layout: { panel: 1 }, panels: [layout.panels[0]] },
      getControls: () => ({
        levelMeterMode: "rms",
        levelMeterOrientation: "left-to-right",
        levelMeterBarColors: "levelZones",
        levelMeterYMinDb: -48,
        levelMeterYMaxDb: 0,
      }),
    }).panels[0].controls;
    expect(zoned).toMatchObject({
      mode: "rms",
      orientation: "left-to-right",
      range: { min: -48, max: 0 },
      fillKind: "zones",
    });
    expect(zoned.fill[0].db).toBeNull();
  });

  it("sends a layout the display cannot show as an explanation", () => {
    const refused = buildDeviceConfig({
      revision: 2,
      resolveColor,
      channelLabels: [],
      layout: { error: "This layout is too complex for this display" },
      getControls: () => ({}),
    });
    expect(refused).toMatchObject({
      layout: null,
      panels: [],
      layoutError: "This layout is too complex for this display",
    });
  });

  it("sends the desktop's Gradient as resolved colour stops in dB", () => {
    const { fill, fillKind } = config.panels[0].controls;
    expect(fillKind).toBe("gradient");
    expect(fill).toEqual([
      { db: null, color: resolveColor(LEVEL_METER_GRADIENT_COLORS.bottom) },
      { db: -60 + 0.6 * 63, color: resolveColor(LEVEL_METER_GRADIENT_COLORS.mid) },
      { db: 3, color: resolveColor(LEVEL_METER_GRADIENT_COLORS.top) },
    ]);
  });

  it("resolves every device colour role from the Theme", () => {
    expect(Object.keys(config.theme)).toEqual(Object.keys(THEME_ROLE_COLORS));
    // Profile ok stays at the foreground colour, as in the desktop Stats panel.
    expect(config.theme.statusOk).toBe(config.theme.text);
  });
});

describe("buildDeviceMeasure", () => {
  const displayAudio = {
    peakDb: [-12, -Infinity],
    rmsDb: [-20, -24],
    momentary: -21,
    shortTerm: -22,
    integrated: -23.5,
    mMax: -18,
    stMax: -20,
    lra: 6,
    tpMax: -0.5,
    correlation: 0.9,
    sideToMidDb: -14,
  };

  it("sends every stat by id, with PLVS's derived values and null for unavailable ones", () => {
    const measure = buildDeviceMeasure({ generation: 3, displayAudio });
    expect(measure.generation).toBe(3);
    expect(measure.peak).toEqual([-12, null]);
    expect(measure.rms).toEqual([-20, -24]);
    expect(measure.stats[STAT_IDS.integrated]).toBe(-23.5);
    // PSR and PLR come from PLVS's buildStatsValues, not from the device.
    expect(measure.stats[STAT_IDS.psr]).toBeCloseTo(-0.5 - -22);
    expect(measure.stats[STAT_IDS.plr]).toBeCloseTo(-0.5 - -23.5);
    expect(measure.stats[STAT_IDS.dialogueIntegrated]).toBeNull();
    expect(measure.status).toEqual({});
  });

  it("sends Profile statuses for judged metrics only", () => {
    const profileDocument = {
      id: "p",
      name: "P",
      referenceLufs: null,
      rules: [
        { metricId: "truePeak", op: ">", value: -1, severity: "fail" },
        { metricId: "shortTerm", op: ">", value: -30, severity: "warn" },
      ],
    };
    const { status } = buildDeviceMeasure({ generation: 1, displayAudio, profileDocument });
    expect(status).toEqual({ [STAT_IDS.truePeak]: 3, [STAT_IDS.shortTerm]: 2 });
  });

  it("falls back to the L/R sample peaks when a frame has no per-channel peaks", () => {
    const measure = buildDeviceMeasure({
      generation: 1,
      displayAudio: { sampleL: -6, sampleR: -7 },
    });
    expect(measure.peak).toEqual([-6, -7]);
    expect(measure.rms).toEqual([]);
  });
});

describe("buildDeviceState", () => {
  it("reports Live with the running clock, and Snapshot with its own time", () => {
    expect(buildDeviceState({ generation: 2, running: true, elapsedMs: 1234.6 })).toEqual({
      type: "state",
      generation: 2,
      running: true,
      elapsedMs: 1235,
      view: 0,
      snapshotMs: null,
    });
    expect(
      buildDeviceState({ generation: 3, running: true, elapsedMs: 9000, snapshotMs: 4000 })
    ).toMatchObject({ view: 1, snapshotMs: 4000 });
  });
});

describe("planDeviceAction", () => {
  const live = {
    sourceMode: "live",
    liveLifecycle: "running",
    snapshotActive: false,
    canClear: true,
  };

  it("runs each button only where it means something", () => {
    expect(planDeviceAction("liveStop", live)).toEqual({ run: "stopLive" });
    expect(planDeviceAction("liveStart", { ...live, liveLifecycle: "stopped" })).toEqual({
      run: "startLive",
    });
    expect(planDeviceAction("liveClear", live)).toEqual({ run: "clear" });
    expect(planDeviceAction("snapshotClear", { ...live, snapshotActive: true })).toEqual({
      run: "returnToLive",
    });
  });

  it("refuses with a reason instead of toggling", () => {
    // The desktop's start and stop share one toggle; a stale Start must not stop a running capture.
    expect(planDeviceAction("liveStart", live)).toEqual({ refuse: "Already running" });
    expect(planDeviceAction("liveStop", { ...live, liveLifecycle: "stopped" })).toEqual({
      refuse: "Not running",
    });
    expect(planDeviceAction("liveStop", { ...live, liveLifecycle: "stopping" })).toEqual({
      refuse: "PLVS is changing state",
    });
    expect(planDeviceAction("liveClear", { ...live, canClear: false })).toEqual({
      refuse: "Nothing to clear",
    });
    expect(planDeviceAction("liveStart", { ...live, sourceMode: "file" })).toEqual({
      refuse: "PLVS is showing a file",
    });
    expect(planDeviceAction(null, live)).toEqual({ refuse: "Unknown action" });
  });
});

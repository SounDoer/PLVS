import displayStatsFixture from "../../../fixtures/display-stats.json";
import { STATS_META, statDecimals } from "../../lib/statsCatalog.js";
import { describe, expect, it } from "vitest";
import {
  STAT_IDS,
  THEME_ROLE_COLORS,
  buildDeviceConfig,
  buildDeviceHeader,
  buildDeviceHistory,
  buildDeviceMeasure,
  statsDeviceControls,
  buildDeviceState,
  historyColorResolver,
  loudnessDeviceControls,
  levelMeterDeviceControls,
  planDeviceAction,
} from "./content.js";
import { displayFromHello } from "./capabilities.js";
import { LEVEL_METER_GRADIENT_COLORS } from "../../lib/levelMeterColors.js";

it("matches the firmware Stats IDs, labels, units and precision", () => {
  const rows = Object.entries(STAT_IDS)
    .sort((a, b) => a[1] - b[1])
    .map(([key, id]) => {
      const { label, shortLabel, unit } = STATS_META[key];
      return [id, label, shortLabel, unit, statDecimals(key)];
    });
  expect(rows).toEqual(displayStatsFixture);
});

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
      { id: 3, panelId: "wf", moduleId: "waveform", title: "Waveform" },
    ],
  };
  const unknown = buildDeviceConfig({
    revision: 4,
    resolveColor,
    channelLabels: [],
    layout: {
      layout: { panel: 1 },
      panels: [{ id: 1, panelId: "x", moduleId: "future", title: "Future" }],
    },
    getControls: () => ({}),
  });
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

  it("maps the panel surface and sends clock positions only when supported", () => {
    const positioned = buildDeviceConfig({
      revision: 5,
      resolveColor,
      channelLabels: ["L", "R"],
      layout,
      getControls: () => ({}),
      getTimeViewport: () => ({ windowSec: 30, offsetSec: 0 }),
      frameSizes: new Map([[3, { width: 434, height: 200 }]]),
      display: displayFromHello({ positionedTimeTicks: true }),
    });
    expect(positioned.theme.panel).toBe(resolveColor("var(--ui-surface-panel)"));
    expect(positioned.panels[2].controls.timeTicks).toEqual([
      "30s",
      "25s",
      "20s",
      "15s",
      "10s",
      "5s",
      "0s",
    ]);
    expect(positioned.panels[2].controls.timePositions).toHaveLength(7);
    expect(config.panels[2].controls).not.toHaveProperty("timePositions");
  });

  it("sends release speed and the sample marker role independently of true-peak rules", () => {
    for (const [release, rate] of [
      ["slow", 12],
      ["medium", 24],
      ["fast", 48],
    ]) {
      for (const profile of [null, { rules: [] }]) {
        expect(
          levelMeterDeviceControls({ levelMeterRelease: release }, profile, resolveColor)
        ).toMatchObject({ releaseDb: rate, holdNeutral: Boolean(profile) });
      }
    }
  });

  it("sends the translated layout with each panel's own controls", () => {
    expect(config.layout).toBe(layout.layout);
    expect(config.layoutError).toBeNull();
    const [meter, stats, waveform] = config.panels;
    expect(meter).toMatchObject({ id: 1, module: "levelMeter", title: "Level Meter" });
    expect(meter.controls.mode).toBe("peak");
    expect(meter.controls.range).toEqual({ min: -60, max: 3 });
    // The panel's own visible stats, in its own order.
    expect(stats.controls.metrics).toEqual([13, 3]);
    expect(waveform).toMatchObject({ id: 3, module: "waveform", title: "Waveform" });
    expect(waveform.controls).toMatchObject({ orientation: "right-to-left", windowSec: 60 });
    // Modules the display does not draw keep their place, with only a title.
    expect(unknown.panels[0]).toEqual({ id: 1, module: "future", title: "Future", controls: {} });
    expect(config.channels).toEqual(["L", "R"]);
  });

  it("names numbered channels by their number, as the desktop charts do", () => {
    const numbered = buildDeviceConfig({
      revision: 1,
      resolveColor,
      layout,
      getControls: () => ({}),
      channelLabels: ["Ch 1", "Ch 12", "LFE"],
    });
    expect(numbered.channels).toEqual(["1", "12", "LFE"]);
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

  it("uses the desktop Header surface and transport interaction colours", () => {
    expect(config.theme).toMatchObject({
      headerSurface: resolveColor("var(--ui-surface-panel)"),
      headerStartPressed: resolveColor("var(--ui-primary-hover)"),
      headerLive: resolveColor("var(--ui-live-active)"),
      headerLivePressed: resolveColor("var(--ui-live-hover)"),
      headerSnapshot: resolveColor("var(--ui-snapshot-active)"),
      headerSnapshotPressed: resolveColor("var(--ui-snapshot-hover)"),
      headerClearPressed: resolveColor("var(--ui-neutral-hover)"),
    });
  });

  it("resolves every device colour role from the Theme", () => {
    expect(Object.keys(config.theme)).toEqual(Object.keys(THEME_ROLE_COLORS));
    expect(config.theme.annotation).toBe(resolveColor("var(--ui-text-annotation)"));
    expect(config.theme.annotation).not.toBe(config.theme.mutedText);
    expect(config.theme.accent).toBe(resolveColor("var(--primary)"));
    expect(config.theme.accentText).toBe(resolveColor("var(--primary-foreground)"));
    // Profile ok stays at the foreground colour, as in the desktop Stats panel.
    expect(config.theme.statusOk).toBe(config.theme.text);
    expect(config.theme.statusWarn).toBe(resolveColor("var(--ui-stats-warning-value)"));
    expect(config.theme.feedbackSuccess).toBe(resolveColor("var(--ui-feedback-success)"));
    expect(config.theme.feedbackWarning).toBe(resolveColor("var(--ui-feedback-warning)"));
    expect(config.theme.feedbackDanger).toBe(resolveColor("var(--ui-feedback-danger)"));
  });
});

describe("Loudness panel", () => {
  const layout = {
    layout: { panel: 1 },
    panels: [{ id: 1, panelId: "l", moduleId: "loudness", title: "Loudness" }],
  };
  const build = ({ viewport = null, snapshot = false, referenceLufs = -23 } = {}) =>
    buildDeviceConfig({
      revision: 1,
      resolveColor,
      channelLabels: ["L", "R"],
      layout,
      getControls: () => ({
        loudnessYMinDb: -48,
        loudnessYMaxDb: -6,
        loudnessHistoryVisibleLayerIds: ["shortTerm", "ref"],
        loudnessOrientation: "left-to-right",
        historyWindowSec: 30,
      }),
      getTimeViewport: () => viewport,
      profileDocument: referenceLufs === null ? null : { referenceLufs },
      snapshot,
    }).panels[0].controls;

  it("sends what its history chart shows", () => {
    const controls = build();
    expect(controls).toMatchObject({
      orientation: "left-to-right",
      range: { min: -48, max: -6 },
      layers: ["shortTerm", "ref"],
      windowSec: 30,
      reference: -23,
    });
    expect(controls.colors.momentary).toBe(resolveColor("var(--ui-loudness-momentary)"));
    expect(controls.colors.reference).toBe(resolveColor("var(--ui-loudness-reference)"));
  });

  it("follows the linked time viewport, the Snapshot colours and a Profile that is Off", () => {
    const controls = build({ viewport: { windowSec: 600 }, snapshot: true, referenceLufs: null });
    expect(controls.windowSec).toBe(600);
    expect(controls.reference).toBeNull();
    expect(controls.colors.shortTerm).toBe(resolveColor("var(--ui-loudness-shortterm-snap)"));
  });
});

describe("buildDeviceHistory", () => {
  // A history whose oldest retained row is lifetime row 40.
  const rows = [
    { m: -20.5, st: -22 },
    { m: -Infinity, st: -21.5 },
    { m: -19, st: Number.NaN },
  ];
  const history = {
    length: rows.length,
    retainedStartSequence: 40,
    valueAt: (index, key) => rows[index][key],
  };

  it("sends every retained row numbered by lifetime sequence, null where unavailable", () => {
    const sent = buildDeviceHistory({ generation: 3, history, fromSequence: 0 });
    expect(sent.message).toEqual({
      type: "history",
      generation: 3,
      start: 40,
      momentary: [-20.5, null, -19],
      shortTerm: [-22, -21.5, null],
    });
    expect(sent.nextSequence).toBe(43);
  });

  it("keeps actual timestamps for incremental rows including a partial File tail", () => {
    const timed = { ...history, timestampAt: (i) => [4100, 4200, 4243][i] };
    expect(
      buildDeviceHistory({ generation: 3, history: timed, fromSequence: 41 }).message
    ).toMatchObject({ times: [4200, 4243] });
  });

  it("sends only rows not sent yet, and nothing when up to date", () => {
    expect(buildDeviceHistory({ generation: 3, history, fromSequence: 42 }).message).toMatchObject({
      start: 42,
      momentary: [-19],
    });
    expect(buildDeviceHistory({ generation: 3, history, fromSequence: 43 })).toBeNull();
    expect(buildDeviceHistory({ generation: 3, history: null, fromSequence: 0 })).toBeNull();
  });
});

it("sends whether the Profile watches each selected Stats metric even before readings exist", () => {
  const controls = statsDeviceControls(
    { statsVisibleIds: ["integrated", "momentary"] },
    { rules: [{ metricId: "integrated" }, { metricId: "truePeak" }] }
  );
  expect(controls.watched).toEqual([STAT_IDS.integrated]);
});

describe("Loudness trace bands", () => {
  it("uses the desktop's worst threshold and the theme's Snapshot colours", () => {
    const profileDocument = {
      rules: [
        { metricId: "momentary", op: ">", value: -20, severity: "warn" },
        { metricId: "momentary", op: ">", value: -10, severity: "fail" },
        { metricId: "momentary", op: "<", value: -40, severity: "warn" },
        { metricId: "momentary", op: ">", value: -15, severity: "warn" },
        { metricId: "shortTerm", op: "<", value: 5, severity: "fail" },
      ],
    };
    const config = loudnessDeviceControls(
      { loudnessYMinDb: -50, loudnessYMaxDb: 0 },
      null,
      null,
      historyColorResolver(resolveColor),
      true,
      profileDocument
    );
    const warning = resolveColor("var(--ui-waveform-warning-range-history)");
    const critical = resolveColor("var(--ui-waveform-critical-range-history)");
    expect(config.momentaryBands).toEqual([
      [0, critical],
      [0.2, warning],
      [0.4, config.colors.momentary],
      [0.8, warning],
    ]);
    expect(config.shortTermBands).toEqual([[0, critical]]);
  });
});

describe("buildDeviceMeasure", () => {
  it("sends dialogue activity from the displayed frame, independently of coverage", () => {
    expect(
      buildDeviceMeasure({ generation: 1, displayAudio: { dialogueActiveNow: true } })
        .dialogueActive
    ).toBe(true);
    expect(
      buildDeviceMeasure({ generation: 1, displayAudio: { dialoguePercent: 80 } }).dialogueActive
    ).toBe(false);
  });
  it("distinguishes disabled detection from inactivity and unavailable readings", () => {
    const displayAudio = {
      dialoguePercent: 0,
      dialogueIntegrated: -25,
      dialogueLra: 2,
      integrated: -20,
    };
    const live = buildDeviceMeasure({ generation: 1, displayAudio });
    expect(live.dialogueActive).toBe(false);
    expect(live).not.toHaveProperty("dialogueOff");
    expect(live.stats).toMatchObject({ 9: 0, 10: -25, 11: 2, 12: 5 });
    expect(buildDeviceMeasure({ generation: 1, displayAudio: null })).not.toHaveProperty(
      "dialogueOff"
    );
    const off = buildDeviceMeasure({
      generation: 1,
      dialogueOff: true,
      displayAudio: { ...displayAudio, dialogueActiveNow: true },
    });
    expect(off).toMatchObject({
      dialogueActive: false,
      dialogueOff: true,
      stats: { 3: -20, 9: null, 10: null, 11: null, 12: null },
    });
  });
  it("sends as many channels as the display reported it draws", () => {
    const peakDb = Array.from({ length: 20 }, (_, i) => -(i + 1));
    const displayAudio = { peakDb, rmsDb: peakDb };
    expect(buildDeviceMeasure({ generation: 1, displayAudio }).peak).toHaveLength(16);
    const narrow = buildDeviceMeasure({ generation: 1, displayAudio, maxChannels: 8 });
    expect(narrow.peak).toHaveLength(8);
    expect(narrow.rms).toHaveLength(8);
    expect(buildDeviceMeasure({ generation: 1, displayAudio, maxChannels: 24 }).peak).toHaveLength(
      20
    );
  });

  it("keeps the stereo Peak fallback within the display's channels", () => {
    const displayAudio = { sampleL: -3, sampleR: -4 };
    expect(buildDeviceMeasure({ generation: 1, displayAudio }).peak).toHaveLength(2);
    expect(buildDeviceMeasure({ generation: 1, displayAudio, maxChannels: 1 }).peak).toHaveLength(
      1
    );
  });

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

  it("masks Stats at the display floor without removing raw measurements", () => {
    const quiet = {
      ...displayAudio,
      peakDb: [-90, -96],
      momentary: -99.96,
      shortTerm: -99.94,
    };
    const measure = buildDeviceMeasure({ generation: 3, displayAudio: quiet });
    expect(measure.hiddenStats).toBe(
      (1 << STAT_IDS.momentary) | (1 << STAT_IDS.correlation) | (1 << STAT_IDS.sideToMid)
    );
    expect(measure.stats).toMatchObject({
      [STAT_IDS.momentary]: -99.96,
      [STAT_IDS.correlation]: 0.9,
      [STAT_IDS.sideToMid]: -14,
    });
    expect(
      buildDeviceMeasure({
        generation: 3,
        displayAudio: { ...quiet, peakDb: [-89.99] },
      }).hiddenStats
    ).toBe(1 << STAT_IDS.momentary);
  });

  it("marks estimates on capable displays and removes the mask when settled", () => {
    const args = { generation: 1, approximateStats: true, displayAudio };
    const measure = buildDeviceMeasure({
      ...args,
      displayAudio: { ...displayAudio, precisionLimited: 1, dialogueIntegrated: -25 },
    });
    expect(measure.approximateStats).toBe(
      (1 << STAT_IDS.integrated) | (1 << STAT_IDS.plr) | (1 << STAT_IDS.loudnessToDialogueRatio)
    );
    expect(measure.stats[STAT_IDS.integrated]).toBe(-23.5);
    expect(buildDeviceMeasure(args)).not.toHaveProperty("approximateStats");
  });

  it("withholds only uncertain numbers on a screen without an approximation mark", () => {
    const measure = buildDeviceMeasure({
      generation: 1,
      displayAudio: {
        ...displayAudio,
        precisionLimited: 7,
        dialogueIntegrated: -25,
        dialogueLra: 3,
      },
      profileDocument: {
        rules: [{ metricId: "integrated", op: ">", value: -24, severity: "warn" }],
      },
    });
    expect(measure.stats).toMatchObject({
      [STAT_IDS.integrated]: null,
      [STAT_IDS.plr]: null,
      [STAT_IDS.loudnessToDialogueRatio]: null,
      [STAT_IDS.lra]: null,
      [STAT_IDS.dialogueRange]: null,
      [STAT_IDS.dialogueIntegrated]: -25,
      [STAT_IDS.truePeak]: -0.5,
    });
    expect(measure.status[STAT_IDS.integrated]).toBe(2);
  });

  it("keeps USB float rounding on the same side of a rule as the displayed reading", () => {
    const { stats, status } = buildDeviceMeasure({
      generation: 1,
      displayAudio: { ...displayAudio, integrated: -16.35, momentary: -21.123, correlation: 0.125 },
      profileDocument: {
        rules: [{ metricId: "integrated", op: "<", value: -16.31, severity: "fail" }],
      },
    });
    expect(status[STAT_IDS.integrated]).toBe(1);
    expect(Math.fround(stats[STAT_IDS.integrated]).toFixed(1)).toBe("-16.3");
    expect(stats[STAT_IDS.correlation]).toBe(0.13);
    expect(stats[STAT_IDS.momentary]).toBe(-21.123);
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

  it("keeps a pending dashboard Snapshot out of Live until its clock arrives", () => {
    const state = buildDeviceState({
      generation: 4,
      running: true,
      elapsedMs: 10000,
      pendingSnapshot: true,
      selectionPositions: [
        [0, 3],
        [2, 500001],
      ],
    });
    expect(state).toMatchObject({ view: 1, snapshotMs: null });
    expect(state).not.toHaveProperty("selectionPositions");
  });

  it("carries where a Snapshot stands in the history", () => {
    const at = { generation: 3, running: true, elapsedMs: 0, snapshotMs: 4000 };
    const selectionPositions = [
      [0, 3],
      [2, 500001],
    ];
    expect(buildDeviceState({ ...at, selectionPositions }).selectionPositions).toEqual(
      selectionPositions
    );
    expect(buildDeviceState({ ...at, snapshotMs: null, selectionPositions })).not.toHaveProperty(
      "selectionPositions"
    );
  });
});

describe("historyColorResolver", () => {
  it("takes the colours the Snapshot surface takes, and leaves others", () => {
    const resolve = historyColorResolver(/** @type {any} */ ((css) => css));
    expect(resolve("var(--ui-level-warning)")).toBe("var(--ui-level-warning-history)");
    expect(resolve("var(--ui-meter-gradient-top)")).toBe("var(--ui-level-critical-history)");
    expect(resolve("var(--ui-stats-critical-value)")).toBe(
      "var(--ui-stats-critical-value-history)"
    );
    expect(resolve("var(--ui-level-neutral)")).toBe("var(--ui-level-neutral)");
    expect(resolve("var(--foreground)")).toBe("var(--foreground)");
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

describe("buildDeviceHeader", () => {
  it.each(["starting", "stopping"])(
    "disables Live controls during %s without sending a status label",
    (liveLifecycle) => {
      const header = buildDeviceHeader({
        sourceMode: "live",
        liveLifecycle,
        canClear: true,
        fileSession: { fileName: "background.wav", state: "analyzing" },
      });
      expect(header).toMatchObject({
        file: false,
        busy: true,
        canClear: true,
        status: "",
        name: "",
      });
    }
  );

  it("reports only the file the Workbench is showing", () => {
    const header = (fields) =>
      buildDeviceHeader({
        sourceMode: "file",
        liveLifecycle: "idle",
        canClear: true,
        ...fields,
      });
    expect(header({ preparingFileId: "background" })).toMatchObject({
      name: "No File Selected",
      namePlaceholder: true,
      status: "",
      canClear: false,
    });
    expect(header({ importing: true })).toMatchObject({ name: "", status: "Opening…" });
    const fileSession = {
      id: "shown",
      fileName: "Current.wav",
      state: "complete",
      summary: { durationMs: 96000 },
    };
    expect(header({ fileSession, preparingFileId: "background" })).toMatchObject({
      name: "Current.wav",
      status: "Duration",
      value: "00:01:36",
    });
    expect(header({ fileSession, positionMs: 42000 })).toMatchObject({
      status: "",
      value: "00:00:42 / 00:01:36",
    });
    expect(header({ fileSession: { ...fileSession, state: "analyzing" } })).toMatchObject({
      status: "Analyzing…",
      value: "",
    });
    expect(header({ fileSession: { ...fileSession, state: "error" } })).toMatchObject({
      status: "Analysis Failed",
      warning: true,
    });
  });

  it("distinguishes a real filename from the empty File label", () => {
    expect(
      buildDeviceHeader({
        sourceMode: "file",
        liveLifecycle: "idle",
        canClear: false,
        fileSession: { fileName: "No File Selected", state: "ready" },
      })
    ).toMatchObject({ name: "No File Selected", namePlaceholder: false });
  });

  it("keeps the name within the firmware UTF-8 budget and retains its suffix", () => {
    const { name } = buildDeviceHeader({
      sourceMode: "file",
      liveLifecycle: "idle",
      canClear: false,
      fileSession: { fileName: "🎵".repeat(80) + ".wav" },
    });
    expect(name).toContain("…");
    expect(name.endsWith(".wav")).toBe(true);
    expect(new TextEncoder().encode(name).length).toBeLessThan(224);
  });
});

it("labels Stereo Map with the effective pair after a source change", () => {
  const stored = { stereoMapPair: { x: 10, y: 11 }, stereoMapMode: "position" };
  const config = buildDeviceConfig({
    revision: 1,
    resolveColor,
    channelLabels: ["L", "R"],
    channelTopology: { channelCount: 2 },
    layout: {
      layout: { panel: 1 },
      panels: [{ id: 1, panelId: "s", moduleId: "stereo-map", title: "Stereo Map" }],
    },
    frameSizes: new Map([[1, { width: 600, height: 120 }]]),
    getControls: () => stored,
  });
  expect(config.panels[0].controls.valueTicks.map((t) => t.label)).toEqual(["L", "R"]);
  expect(stored.stereoMapPair).toEqual({ x: 10, y: 11 });
});

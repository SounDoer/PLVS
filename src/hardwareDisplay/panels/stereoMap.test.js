import { createLivePanelPeaks } from "../../lib/livePanelPeaks.js";
import { notifyPanelHoldClear, subscribePanelHoldClear } from "../../lib/panelHoldClear.js";
import { clearDeviceHold } from "./holdClear.js";
import { describe, expect, it } from "vitest";
import { stereoMapRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../../lib/panelEmptyMessages.js";
import {
  STEREO_MAP_GAP,
  buildDeviceStereoMap,
  buildDeviceStereoMapHold,
  createStereoMapHolds,
  restartStereoMapDelivery,
  rgb565,
  stereoMapDeviceControls,
} from "./stereoMap.js";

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
  it.each([
    ["msRatioDb", [0, 169, 254, STEREO_MAP_GAP]],
    ["monoLossDb", [254, 222, 0, STEREO_MAP_GAP]],
  ])(
    "clips finite %s extremes without losing the frame or filling gaps",
    (stereoMapMode, expected) => {
      const config = controls({ stereoMapMode });
      const frame = {
        ...row,
        pl: [1, 1, 1, NaN],
        pr: [1, 1, 1, 1],
        c: [0.9999999, 0, -0.9999999, 0],
      };
      const sent = build(config, {
        stereoMapResultsByKey: { [stereoMapRequestKeyFromControls(config)]: frame },
      });
      expect(sent.curves.value).toEqual(expected);
    }
  );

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

  it("replaces old slot content when the new request has no result", () => {
    expect(build(controls(), { stereoMapResultsByKey: {} })).toMatchObject({
      type: "panelData",
      data: { message: "" },
      curves: {},
    });
  });
});

describe("stereoMapDeviceControls", () => {
  it("sends the mode's range and the linked frequency viewport", () => {
    const sent = stereoMapDeviceControls(
      controls({
        stereoMapMode: "monoLossDb",
        stereoMapMonoLossYMinDb: -30,
        stereoMapMaxHold: "hold",
      }),
      { min: 50, max: 5000 },
      (css) => (css === "#d97700" ? 0xd97700 : 0),
      "#d97700"
    );
    expect(sent).toMatchObject({
      mode: "monoLossDb",
      range: { min: -30, max: 0 },
      freqRange: { min: 50, max: 5000 },
      fillOpacity: 0.16,
      hold: true,
      colors: { primary: 0xd97700 },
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

describe("buildDeviceStereoMapHold", () => {
  const correlationRow = (value) => ({
    ...row,
    pl: [1, 1, 1, NaN],
    pr: [1, 1, 1, 1],
    c: [value, 0, -1, 0],
  });
  const owners = new WeakMap();
  const hold = (panelControls, frame, extra = {}) => {
    const {
      panel = 5,
      panelId = "map-" + panel,
      holds = createStereoMapHolds(),
      nowMs = 0,
    } = extra;
    const key = stereoMapRequestKeyFromControls(panelControls);
    if (!owners.has(holds)) owners.set(holds, new Map());
    const readers = owners.get(holds);
    if (!readers.has(panelId)) readers.set(panelId, createLivePanelPeaks());
    const reader = readers.get(panelId);
    reader.reconcile([
      {
        panelId,
        key,
        kind: "stereo",
        mode: panelControls.stereoMapMode ?? "position",
        choice: panelControls.stereoMapMaxHold,
      },
    ]);
    const stereoMapResultsByKey = { [key]: frame };
    reader.ingest({ stereoMapResultsByKey }, nowMs);
    return buildDeviceStereoMapHold({
      generation: 3,
      panel,
      panelId,
      effectivePanelControls: panelControls,
      stereoMapResultsByKey,
      livePanelPeaks: reader,
      holds,
      nowMs,
      ...extra,
    });
  };

  it("clears both held planes when the slot loses its analysis", () => {
    const holds = createStereoMapHolds();
    const on = controls({ stereoMapMaxHold: "hold" });
    hold(on, row, { holds });
    expect(hold(on, null, { holds }).curves).toEqual({ holdA: [], holdB: [] });
    expect(hold(on, row, { holds }).curves.holdA).toHaveLength(4);
  });

  it("reads the desktop extremes on reconnect and clears both planes with the panel", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "correlation" });
    const live = {
      config: { mode: "correlation", choice: "hold" },
      peaks: { values: { minimum: [-1], maximum: [1] } },
    };
    const extra = {
      panelId: "map",
      livePanelPeaks: { read: (id) => (id === "map" ? live : null) },
    };
    const first = hold(on, correlationRow(-1), extra);
    expect(first.curves.holdB[0]).toBe(254);
    live.peaks = null;
    const clear = hold(on, correlationRow(-1), extra);
    expect(clear.curves.holdA[0]).toBe(STEREO_MAP_GAP);
    expect(clear.curves.holdB[0]).toBe(STEREO_MAP_GAP);
  });

  it("replays File extrema on reconnect without reseeding them from the last frame", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "correlation" });
    const holds = createStereoMapHolds();
    hold(on, correlationRow(-1), { holds });
    const both = hold(on, correlationRow(1), { holds, nowMs: 150 });
    restartStereoMapDelivery(holds);
    const replay = hold(on, correlationRow(1), { holds, nowMs: 151 });
    expect(replay.curves).toEqual(both.curves);
    expect(replay.curves).not.toEqual(hold(on, correlationRow(1)).curves);
  });

  it("sends fresh peaks immediately when another panel takes the slot", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "correlation" });
    const holds = createStereoMapHolds();
    hold(on, correlationRow(-1), { holds, panelId: "one" });
    const next = hold(on, correlationRow(1), { holds, panelId: "two", nowMs: 1 });
    expect(next.curves).toEqual(hold(on, correlationRow(1)).curves);
  });

  it("refreshes Polar Level without a second local clear", () => {
    const events = [];
    clearDeviceHold(
      "v",
      [{ panelId: "v", moduleId: "vectorscope", id: 7 }],
      null,
      ({ immediately }) => events.push(immediately)
    );
    expect(events).toEqual([true]);
  });

  it("sends nothing while Max Hold is off", () => {
    expect(hold(controls({ stereoMapMaxHold: "off" }), null)).toBeNull();
  });

  it("sends the cleared slot immediately without erasing another panel's maximum", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "correlation" });
    const holds = createStereoMapHolds();
    const slots = [5, 6].map((id) => ({ id, panelId: "map-" + id, moduleId: "stereo-map" }));
    for (const { id } of slots) hold(on, correlationRow(-1), { holds, panel: id });
    const sent = [];
    const unsubscribe = subscribePanelHoldClear((id) =>
      clearDeviceHold(id, slots, holds, ({ immediately }) => {
        expect(immediately).toBe(true);
        sent.push(hold(on, correlationRow(1), { holds, nowMs: 1 }).curves.holdA);
      })
    );
    try {
      notifyPanelHoldClear("unlinked");
      owners.get(holds).get("map-5").clear("map-5", stereoMapRequestKeyFromControls(on));
      notifyPanelHoldClear("map-5");
    } finally {
      unsubscribe();
    }
    expect(sent).toEqual([[127, 127, 0, STEREO_MAP_GAP]]);
    expect(hold(on, correlationRow(1), { holds, panel: 6, nowMs: 1100 }).curves.holdA[0]).toBe(0);
  });

  it("sends Position's two extremes, with gaps where nothing is held", () => {
    const on = controls({ stereoMapMaxHold: "hold" });
    const holds = createStereoMapHolds();
    hold(on, row, { holds });
    const sent = hold(on, { ...row, pl: [0, 1, 1, NaN], pr: [1, 1, 0, 1] }, { holds, nowMs: 110 });
    expect(sent.curves).toEqual({
      holdA: [254, 127, 254, STEREO_MAP_GAP],
      holdB: [0, 127, 0, STEREO_MAP_GAP],
    });
  });
  it("keeps both correlation directions while the negative edge decays", () => {
    const on = controls({ stereoMapMaxHold: "decay", stereoMapMode: "correlation" });
    const holds = createStereoMapHolds();
    expect(hold(on, correlationRow(-1), { holds }).curves).toEqual({
      holdA: [0, 127, 0, STEREO_MAP_GAP],
      holdB: [127, 127, 127, STEREO_MAP_GAP],
    });
    expect(hold(on, correlationRow(1), { holds, nowMs: 1300 }).curves).toEqual({
      holdA: [6, 127, 0, STEREO_MAP_GAP],
      holdB: [254, 127, 127, STEREO_MAP_GAP],
    });
  });
  it("keeps both M/S extremes including perfect cancellation", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "msRatioDb" });
    const holds = createStereoMapHolds();
    hold(on, correlationRow(-1), { holds });
    const { curves } = hold(on, correlationRow(1), { holds, nowMs: 120 });
    expect(curves.holdA[0]).toBe(254);
    expect(curves.holdB[0]).toBe(0);
  });
  it("keeps a transient between paced sends", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "correlation" });
    const holds = createStereoMapHolds();
    hold(on, correlationRow(0), { holds });
    expect(hold(on, correlationRow(1), { holds, nowMs: 50 })).toBeNull();
    const sent = hold(on, correlationRow(0), { holds, nowMs: 120 });
    expect(sent.curves.holdB[0]).toBe(254);
  });
  it("sends changes at most every 100 ms and repeats an unchanged hold every second", () => {
    const on = controls({ stereoMapMaxHold: "hold", stereoMapMode: "correlation" });
    const holds = createStereoMapHolds();
    const at = (nowMs, value) => hold(on, correlationRow(value), { holds, nowMs }) !== null;
    expect(at(0, -0.5)).toBe(true);
    expect(at(50, 0.2)).toBe(false);
    expect(at(120, 0.2)).toBe(true);
    expect(at(300, 0.2)).toBe(false);
    expect(at(1200, 0.2)).toBe(true);
  });
});

describe("buildDeviceStereoMap in a Snapshot", () => {
  const points = [
    { value: 1, state: "valid", opacity: 1 },
    { value: 0, state: "valid", opacity: 1 },
  ];
  const resolved = {
    missing: false,
    bandCentersHz: [100, 800],
    derived: { points },
    hold: { maximum: [1, 0], minimum: [0, -1] },
  };
  const input = (value) => ({
    generation: 3,
    panel: 5,
    effectivePanelControls: controls({ stereoMapMaxHold: "hold" }),
    themeColors,
    resolveSnapshot: () => value,
    holds: createStereoMapHolds(),
    nowMs: 0,
  });

  it("sends the current Stereo Map without a separate Decay edge", () => {
    const frame = {
      ...input(resolved),
      effectivePanelControls: controls({ stereoMapMaxHold: "decay" }),
    };
    expect(buildDeviceStereoMap(frame).curves.value).toEqual([254, 127]);
    expect(buildDeviceStereoMapHold(frame)).toBeNull();
  });

  it("keeps Snapshot M/S Ratio in the same byte range as Hold on a narrow axis", () => {
    const frame = {
      ...input({
        ...resolved,
        derived: {
          points: [
            { ...points[0], value: -25 },
            { ...points[1], value: 13 },
          ],
        },
        hold: { minimum: [-25, 0], maximum: [0, 13] },
      }),
      effectivePanelControls: controls({
        stereoMapMode: "msRatioDb",
        stereoMapMaxHold: "hold",
        stereoMapMsRatioYMinDb: -24,
        stereoMapMsRatioYMaxDb: 12,
      }),
    };
    const sent = buildDeviceStereoMap(frame);
    expect(sent.data.range).toEqual([-24, 12]);
    expect(sent.curves.value).toEqual([0, 254]);
    const { holdA, holdB } = buildDeviceStereoMapHold(frame).curves;
    expect([holdB[0], holdA[1]]).toEqual([0, 254]);
  });

  it("sends the retained row in the Snapshot colours, and its hold", () => {
    const sent = buildDeviceStereoMap(input(resolved));
    expect(sent.curves.value).toEqual([254, 127]);
    const first = rgb565("rgb(148, 114, 0)");
    expect(sent.curves.color.slice(0, 2)).toEqual([first & 0xff, first >> 8]);
    const { holdPalette, ...edges } = buildDeviceStereoMapHold(input(resolved)).curves;
    expect(holdPalette).toHaveLength(510);
    expect(holdPalette.slice(-2)).toEqual([first & 255, first >> 8]);
    expect(edges).toEqual({
      holdA: [254, 127],
      holdB: [127, 0],
    });
  });

  it("blanks the panel and its hold without a row at that moment", () => {
    const missing = { missing: true, bandCentersHz: null, derived: null, hold: null };
    expect(buildDeviceStereoMap(input(missing))).toMatchObject({
      data: { message: SNAPSHOT_NO_DATA_MESSAGE },
      curves: {},
    });
    expect(buildDeviceStereoMapHold(input(missing)).curves).toEqual({ holdA: [], holdB: [] });
  });
});

it("shows the panel's mono message for a single-channel source", () => {
  const sent = build(controls(), { channelCount: 1 });
  expect(sent.data.message).toBe("Mono input - Stereo Map requires a channel pair.");
  expect(build(controls(), { channelCount: 0 }).data.message).toBeUndefined();
});

it("projects Stereo Map, gaps and both Hold planes onto the linked log viewport", () => {
  const c = controls({ stereoMapMaxHold: "hold" });
  const bandCentersHz = [100, 180, 200, 400, 600, 800, 1200];
  const frequencyViewport = { min: 200, max: 800 };
  const resolveSnapshot = () => ({
    bandCentersHz,
    derived: {
      points: [0, 0, 0, 1, null, 0, 0].map((value) =>
        value === null ? { state: "invalid" } : { state: "finite", value }
      ),
    },
    hold: { maximum: [0, 0, 0, 1, null, 0, 0], minimum: [0, 0, 0, -1, null, 0, 0] },
  });
  const sent = build(c, { resolveSnapshot, frequencyViewport });
  const held = buildDeviceStereoMapHold({
    generation: 3,
    panel: 5,
    effectivePanelControls: c,
    holds: createStereoMapHolds(),
    nowMs: 0,
    resolveSnapshot,
    frequencyViewport,
  });
  expect(sent.data.x).toEqual([0, 1]);
  const middle = sent.curves.value.indexOf(254);
  expect(middle / 957).toBeCloseTo(0.5, 2);
  expect(held.curves.holdA[middle]).toBe(254);
  expect(held.curves.holdB[middle]).toBe(0);
  const gap = Math.round((Math.log(3) / Math.log(4)) * 957);
  expect(sent.curves.value[gap]).toBe(STEREO_MAP_GAP);
  expect(held.curves.holdA[gap]).toBe(STEREO_MAP_GAP);
});

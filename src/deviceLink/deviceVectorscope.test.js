import { describe, expect, it } from "vitest";
import { vectorscopeRequestKeyFromControls } from "../analysis/analysisRequests.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../lib/panelEmptyMessages.js";
import {
  buildDeviceVectorscope,
  createCorrelationFilters,
  createPolarStates,
  quantisePath,
  vectorscopeDeviceControls,
} from "./deviceVectorscope.js";

const controls = { vectorscopeMode: "lissajous", vectorscopePair: { x: 0, y: 1 } };
const build = (result, extra = {}) =>
  buildDeviceVectorscope({
    generation: 2,
    panel: 9,
    panelId: "vectorscope",
    effectivePanelControls: controls,
    // Keyed as the panel keys it: from the effective controls as they are.
    vectorscopeResultsByKey: { [vectorscopeRequestKeyFromControls(controls)]: result },
    peakDb: [-12, -14],
    channelLabels: ["L", "R"],
    correlationFilters: createCorrelationFilters(),
    ...extra,
  });

describe("quantisePath", () => {
  it("turns the engine's SVG path into one byte per coordinate over the 260-unit box", () => {
    expect(quantisePath("M 0.00 260.00 L 130.00 65.50")).toEqual([0, 254, 127, 64]);
    expect(quantisePath("")).toEqual([]);
  });
});

describe("buildDeviceVectorscope", () => {
  const result = { path: "M 130 130 L 260 0", correlation: 0.8, pairX: 0, pairY: 1 };

  it("sends the Lissajous trace, the correlation and the pair's channel names", () => {
    const sent = build(result);
    expect(sent).toMatchObject({ type: "panelData", generation: 2, panel: 9 });
    expect(sent.curves.points).toEqual([127, 127, 254, 0]);
    expect(sent.data.correlation).toBeCloseTo(0.8);
    expect(sent.data.labels).toEqual(["L", "R"]);
  });

  it("hides the correlation marker without signal, as the panel does", () => {
    expect(build(result, { peakDb: [-120, -120] }).data.correlation).toBeNull();
  });

  it("smooths the marker with the panel's display filter", () => {
    const filters = createCorrelationFilters();
    build(result, { correlationFilters: filters });
    const next = build({ ...result, correlation: 0 }, { correlationFilters: filters });
    expect(next.data.correlation).toBeCloseTo(0.6);
  });

  it("starts the correlation marker over when the slot changes desktop panels", () => {
    const filters = createCorrelationFilters();
    build(result, { panelId: "first", correlationFilters: filters });
    const next = build(
      { ...result, correlation: -0.8 },
      { panelId: "second", correlationFilters: filters }
    );
    expect(next.data.correlation).toBeCloseTo(-0.8);
  });

  it("starts the correlation marker over after the slot is cleared and reused", () => {
    const filters = createCorrelationFilters();
    build(result, { correlationFilters: filters });
    filters.drop(9);
    const next = build({ ...result, correlation: -0.8 }, { correlationFilters: filters });
    expect(next.data.correlation).toBeCloseTo(-0.8);
  });

  it("sends nothing before the panel's analysis has a result", () => {
    expect(build(result, { vectorscopeResultsByKey: {} })).toBeNull();
  });
});

describe("buildDeviceVectorscope, polar modes", () => {
  // A history of 40 ms rows of 100 in-phase pairs (pointing straight up), louder each row.
  const slab = (count) => ({
    length: count,
    timestampAt: (i) => 1000 + i * 40,
    rowAt: (i) => ({ pairs: Array.from({ length: 200 }, () => 0.1 * (i + 1)) }),
  });
  const polar = (mode, extra = {}) => {
    const panelControls = { ...controls, vectorscopeMode: mode, ...extra };
    return (history, polarStates, panelId = "polar") =>
      buildDeviceVectorscope({
        generation: 2,
        panel: 9,
        panelId,
        effectivePanelControls: panelControls,
        vectorscopeResultsByKey: {
          [vectorscopeRequestKeyFromControls(panelControls)]: {
            correlation: 1,
            pairX: 0,
            pairY: 1,
          },
        },
        peakDb: [-12, -14],
        channelLabels: ["L", "R"],
        correlationFilters: createCorrelationFilters(),
        getHistory: () => history,
        polarStates,
      });
  };

  it("sends Polar Level's 64 directions, loudest straight up, and its Max hold when on", () => {
    const states = createPolarStates();
    const sent = polar("polarLevel", { vectorscopePolarLevelPeakHold: "hold" })(slab(5), states);
    expect(sent.curves.level).toHaveLength(64);
    const peak = Math.max(...sent.curves.level);
    expect(sent.curves.level.indexOf(peak)).toBeGreaterThanOrEqual(31);
    expect(sent.curves.level.indexOf(peak)).toBeLessThanOrEqual(32);
    expect(sent.curves.hold).toEqual(sent.curves.level);
  });

  it("sends each Polar Sample row once, with its time", () => {
    const states = createPolarStates();
    const build = polar("polarSample", { vectorscopePolarSamplePersistenceMs: 400 });
    const first = build(slab(2), states);
    expect(first.curves.dots).toHaveLength(400);
    expect(first.data.rowTimes).toEqual([0, 40]);
    expect(first.data.persistenceMs).toBe(400);
    // Straight up: the middle of the angle range.
    expect(first.curves.dots[0]).toBe(127);
    expect(build(slab(2), states).curves.dots).toBeUndefined();
    const third = build(slab(3), states);
    expect(third.curves.dots).toHaveLength(200);
    expect(third.data.rowTimes).toEqual([80]);
  });

  it("keeps the Polar Level hold separate when another tab reuses its slot", () => {
    const states = createPolarStates();
    const build = polar("polarLevel", { vectorscopePolarLevelPeakHold: "hold" });
    const loud = build(slab(8), states, "first");
    const quiet = build(slab(1), states, "second");
    expect(quiet.curves.hold).toEqual(quiet.curves.level);
    expect(Math.max(...quiet.curves.hold)).toBeLessThan(Math.max(...loud.curves.hold));
  });

  it("starts Polar Level with a fresh hold after a switch through Lissajous", () => {
    const states = createPolarStates();
    const buildPolar = polar("polarLevel", { vectorscopePolarLevelPeakHold: "hold" });
    const loud = buildPolar(slab(8), states);
    build({ path: "M 0 0 L 1 1" }, { panelId: "polar", polarStates: states });
    const quiet = buildPolar(slab(1), states);
    expect(quiet.curves.hold).toEqual(quiet.curves.level);
    expect(Math.max(...quiet.curves.hold)).toBeLessThan(Math.max(...loud.curves.hold));
  });

  it("replaces Snapshot rows on return to Live even if no new history arrived", () => {
    const states = createPolarStates();
    const live = polar("polarSample");
    live(slab(2), states);
    build(null, {
      panelId: "polar",
      effectivePanelControls: { ...controls, vectorscopeMode: "polarSample" },
      polarStates: states,
      resolveSnapshot: () => ({ missing: false, pairs: [0.5, 0.5] }),
    });
    const resumed = live(slab(2), states);
    expect(resumed.data).toMatchObject({ reset: true, rowTimes: [0, 40] });
    expect(resumed.curves.dots).toHaveLength(400);
  });

  it("sends a reset for a fresh Polar Sample stream with no rows", () => {
    const states = createPolarStates();
    const live = polar("polarSample");
    expect(live(null, states).data).toMatchObject({ reset: true, rowTimes: [] });
    expect(live(null, states).data.reset).toBeUndefined();
  });
});

describe("vectorscopeDeviceControls", () => {
  it("sends the mode and the trace's Snapshot colour in a Snapshot", () => {
    const resolveColor = (css) => css.length;
    const sent = vectorscopeDeviceControls({ vectorscopeMode: "polarLevel" }, resolveColor, true);
    expect(sent.mode).toBe("polarLevel");
    expect(sent.colors.trace).toBe("var(--ui-vectorscope-trace-snap)".length);
  });
});

describe("buildDeviceVectorscope in a Snapshot", () => {
  const row = { missing: false, path: "M 130 130 L 260 0", pairs: [0.5, 0.5], correlation: 0.4 };
  const snap = (mode, resolved, extra = {}) =>
    build(null, {
      effectivePanelControls: { ...controls, vectorscopeMode: mode },
      resolveSnapshot: () => resolved,
      ...extra,
    });

  it("sends the retained row's trace, with its own signal gate and no filter", () => {
    const sent = snap("lissajous", { ...row, hasSignal: true });
    expect(sent.curves.points).toEqual([127, 127, 254, 0]);
    expect(sent.data.correlation).toBe(0.4);
    expect(snap("lissajous", { ...row, hasSignal: false }).data.correlation).toBeNull();
  });

  it("replaces the kept Polar Sample rows, and again on return to Live", () => {
    const polarStates = createPolarStates();
    const sent = snap("polarSample", row, { polarStates });
    expect(sent.data).toMatchObject({ reset: true, rowTimes: [0] });
    expect(sent.curves.dots).toHaveLength(2);
  });

  it("blanks the panel without a row at that moment", () => {
    const sent = snap("lissajous", { missing: true });
    expect(sent.data.message).toBe(SNAPSHOT_NO_DATA_MESSAGE);
    expect(sent.curves).toEqual({});
  });
});

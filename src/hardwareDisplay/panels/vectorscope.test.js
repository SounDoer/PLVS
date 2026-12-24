import { createLivePanelPeaks } from "../../lib/livePanelPeaks.js";
import { describe, expect, it } from "vitest";
import { vectorscopeRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { SNAPSHOT_NO_DATA_MESSAGE } from "../../lib/panelEmptyMessages.js";
import {
  buildDeviceVectorscope,
  buildDeviceVectorscopeFrames,
  createPolarStates,
  quantisePath,
  vectorscopeDeviceControls,
} from "./vectorscope.js";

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

  it("uses the latest input even when the link skips a frame, and resets after silence", () => {
    const livePanelPeaks = createLivePanelPeaks();
    const key = vectorscopeRequestKeyFromControls(controls);
    const ingest = (correlation, peakDb = [-12, -14]) =>
      livePanelPeaks.ingest(
        { peakDb, vectorscopeResultsByKey: { [key]: { ...result, correlation } } },
        0
      );
    for (const value of [0, 1, 1, 0]) ingest(value);
    expect(build({ ...result, correlation: 0 }, { livePanelPeaks }).data).toMatchObject({
      correlation: 0,
      correlationBand: 1,
    });
    ingest(0, [-120, -120]);
    ingest(-1);
    expect(livePanelPeaks.correlation(key)).toBe(-1);
    livePanelPeaks.ingest({ vectorscopeResultsByKey: {} }, 1);
    expect(livePanelPeaks.correlation(key)).toBeUndefined();
    ingest(0.35);
    expect(build({ ...result, correlation: 0.35 }, { livePanelPeaks }).data.correlationBand).toBe(
      2
    );
    livePanelPeaks.reset();
    expect(livePanelPeaks.correlation(key)).toBeUndefined();
  });

  it("replaces old slot content when the new request has no result", () => {
    expect(build(result, { vectorscopeResultsByKey: {} })).toMatchObject({
      type: "panelData",
      data: { correlation: null },
      curves: {},
    });
  });
});

describe("buildDeviceVectorscope, polar modes", () => {
  // A history of 40 ms rows of 100 in-phase pairs (pointing straight up), louder each row.
  const slab = (count) => ({
    length: count,
    timestampAt: (i) => 1000 + i * 40,
    rowAt: (i) => ({ pairs: Array.from({ length: 200 }, () => 0.1 * (i + 1)) }),
  });
  const readers = new WeakMap();
  const polar = (mode, extra = {}) => {
    const panelControls = {
      ...controls,
      vectorscopeMode: mode,
      vectorscopePolarLevelMaxHold: "off",
      ...extra,
    };
    return (history, polarStates, panelId = "polar", livePanelPeaks = null) => {
      if (mode === "polarLevel" && !livePanelPeaks) {
        const key = vectorscopeRequestKeyFromControls(panelControls);
        if (!readers.has(polarStates)) readers.set(polarStates, createLivePanelPeaks());
        livePanelPeaks = readers.get(polarStates);
        livePanelPeaks.reconcile([
          { panelId, key, kind: "polar", choice: panelControls.vectorscopePolarLevelMaxHold },
        ]);
        livePanelPeaks.ingestPolar(key, history, history.timestampAt(history.length - 1));
      }
      return buildDeviceVectorscope({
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
        getHistory: () => history,
        polarStates,
        livePanelPeaks,
      });
    };
  };

  it("uses the panel fan and isolated Hold after the wire slot changes", () => {
    const send = polar("polarLevel", { vectorscopePolarLevelMaxHold: "hold" });
    const live = {
      config: { choice: "hold" },
      envelope: Array(64).fill(0),
      held: Array(64).fill(Math.SQRT2),
    };
    const read = (id) => (id === "scope" ? live : null);
    const first = send(slab(1), createPolarStates(), "scope", { read });
    expect(first.curves.level).toEqual(Array(64).fill(0));
    expect(first.curves.hold).toEqual(Array(64).fill(254));
    live.held = null;
    expect(send(slab(2), createPolarStates(), "scope", { read }).curves.hold).toBeUndefined();
  });

  it("sends Polar Level's 64 directions, loudest straight up, and its Max hold when on", () => {
    const states = createPolarStates();
    const sent = polar("polarLevel", { vectorscopePolarLevelMaxHold: "hold" })(slab(5), states);
    expect(sent.curves.level).toHaveLength(64);
    const peak = Math.max(...sent.curves.level);
    expect(sent.curves.level.indexOf(peak)).toBeGreaterThanOrEqual(31);
    expect(sent.curves.level.indexOf(peak)).toBeLessThanOrEqual(32);
    expect(sent.curves.hold).toEqual(sent.curves.level);
  });

  it("retains the live fan on a local clear or a Hold mode change", () => {
    const states = createPolarStates();
    const hold = polar("polarLevel", { vectorscopePolarLevelMaxHold: "hold" });
    const quiet = slab(8);
    hold(quiet, states);
    Object.assign(quiet, {
      length: 1,
      timestampAt: () => 1320,
      rowAt: () => ({ pairs: Array(200).fill(0.001) }),
    });
    const before = hold(quiet, states).curves;
    expect(before.hold).not.toEqual(before.level);
    readers.get(states).clear("polar", vectorscopeRequestKeyFromControls(controls));
    const after = hold(quiet, states).curves;
    expect(after.level).toEqual(before.level);
    // The quiet row is below the plot floor. The earlier peak remains in the
    // moving outline, but Clear prevents it from seeding the new Hold.
    expect(after.hold).toEqual(Array(64).fill(0));
    const off = polar("polarLevel", { vectorscopePolarLevelMaxHold: "off" })(quiet, states);
    expect(off.curves.level).toEqual(before.level);
    expect(off.curves.hold).toBeUndefined();
  });

  it("restores the full one-second trail in two ordered USB frames", () => {
    const input = {
      generation: 2,
      panel: 9,
      panelId: "polar",
      channelLabels: ["L", "R"],
      effectivePanelControls: {
        ...controls,
        vectorscopeMode: "polarSample",
        vectorscopePolarSamplePersistenceMs: 1000,
      },
      polarStates: createPolarStates(),
      getHistory: () => slab(26),
    };
    const frames = buildDeviceVectorscopeFrames(input);
    expect(frames.map((f) => f.curves.dots.length)).toEqual([3600, 1600]);
    expect(frames.flatMap((f) => f.data.rowTimes)).toEqual(
      Array.from({ length: 26 }, (_, i) => i * 40)
    );
    expect(frames[0].polarEpoch).toBe(frames[1].polarEpoch);
    expect(frames[0].data.reset).toBe(true);
    expect(frames[1].data).toMatchObject({ reset: false, trailTail: true });
    expect(buildDeviceVectorscopeFrames(input)[0].curves.dots).toBeUndefined();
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
    const build = polar("polarLevel", { vectorscopePolarLevelMaxHold: "hold" });
    const loud = build(slab(8), states, "first");
    const quiet = build(slab(1), states, "second");
    expect(quiet.curves.hold).toEqual(quiet.curves.level);
    expect(Math.max(...quiet.curves.hold)).toBeLessThan(Math.max(...loud.curves.hold));
  });

  it("starts Polar Level with a fresh hold after a switch through Lissajous", () => {
    const states = createPolarStates();
    const buildPolar = polar("polarLevel", { vectorscopePolarLevelMaxHold: "hold" });
    const loud = buildPolar(slab(8), states);
    readers.get(states).reconcile([]);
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

  it("replays the entire polar window after rejection and ignores late failures", () => {
    const states = createPolarStates();
    const live = polar("polarSample");
    const first = live(slab(2), states);
    states.reject(first.panel, first.polarEpoch);
    const recovered = live(slab(2), states);
    expect(recovered.polarEpoch).toBeGreaterThan(first.polarEpoch);
    expect(recovered.data).toMatchObject({ reset: true, rowTimes: [0, 40] });
    states.reject(first.panel, first.polarEpoch);
    expect(live(slab(2), states).data.reset).toBeUndefined();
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
    expect(sent.fillOpacity).toBe(0.16);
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

  it("sends the recovered envelope independently of the selected pairs and raw Hold", () => {
    const frame = snap(
      "polarLevel",
      {
        ...row,
        envelope: new Float64Array(64).fill(0),
        maxHold: new Float64Array(64).fill(Math.SQRT2),
        hasSignal: true,
      },
      {
        effectivePanelControls: {
          ...controls,
          vectorscopeMode: "polarLevel",
          vectorscopePolarLevelMaxHold: "hold",
        },
      }
    );
    expect(frame.curves.level).toEqual(Array(64).fill(0));
    expect(frame.curves.hold).toEqual(Array(64).fill(254));
    expect(frame.data.correlation).toBe(0.4);
  });

  it("keeps only the current Polar Level fan for Snapshot Decay", () => {
    const frame = snap(
      "polarLevel",
      { ...row, maxHold: new Float64Array(64).fill(1) },
      {
        effectivePanelControls: {
          ...controls,
          vectorscopeMode: "polarLevel",
          vectorscopePolarLevelMaxHold: "decay",
        },
      }
    );
    expect(frame.curves.level).toHaveLength(64);
    expect(frame.curves.hold).toBeUndefined();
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

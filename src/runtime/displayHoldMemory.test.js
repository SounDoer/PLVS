import { expect, it, vi } from "vitest";
import { readerSession } from "../testing/readerSession.js";
import { openLiveReader } from "./liveReader.js";
import { createDisplayHoldMemory } from "./displayHoldMemory.js";

function setup() {
  const native = readerSession();
  const memory = createDisplayHoldMemory();
  const tabs = ["spectrum", "stereo-map", "vectorscope", "levelMeter"];
  const workspace = {
    tree: { type: "leaf", activeTab: tabs[0], tabs },
    panelOrder: tabs,
    panelsById: Object.fromEntries(tabs.map((moduleId) => [moduleId, { moduleId }])),
    panelControlsById: {
      spectrum: { spectrumMaxHold: "hold" },
      "stereo-map": { stereoMapMode: "correlation", stereoMapMaxHold: "hold" },
      vectorscope: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "hold" },
      levelMeter: { levelMeterMode: "peak", levelMeterMaxHold: "hold" },
    },
  };
  async function open({
    holdMemory = memory,
    signal = undefined,
    settings = {},
    readStopped = undefined,
  } = {}) {
    const reader = await openLiveReader({
      attach: native.attach,
      signal,
      holdMemory,
      readStopped,
      publish: vi.fn(),
      settings: { workspace, historyRetentionSec: 0, ...settings },
    });
    const client = native.clients.at(-1);
    const { spectrum, stereoMap, vectorscope } = client.requests;
    const spec = spectrum[0].key,
      map = stereoMap[0].key,
      polar = vectorscope[0].key;
    const instruments = reader.read().instruments;
    function send(n, loud = true) {
      const v = loud ? 1 : 0.125;
      client.send(n, n, {
        bandGridId: 1,
        spectrumResultsByKey: {
          [spec]: { smoothDb: [loud ? -4 : -30], smoothDbB: [loud ? -6 : -36] },
        },
        stereoMapResultsByKey: { [map]: { pl: [1], pr: [1], c: [v] } },
        visualHistTick: {
          timestampMs: n * 100,
          vectorscopeByKey: { [polar]: { pairs: [v, v], correlation: 1 } },
        },
      });
    }
    function peaks() {
      const spectrum = instruments.liveSpectrumHolds.read("spectrum", spec);
      const held = instruments.livePanelPeaks.read("vectorscope", polar)?.held;
      return {
        spec: spectrum?.primary?.[0],
        secondary: spectrum?.secondary?.[0],
        map: instruments.livePanelPeaks.read("stereo-map", map)?.peaks?.values.maximum[0],
        polar: held && Math.max(...held),
        meter: instruments.peakRuntime.checkpoint("levelMeter")?.[1],
      };
    }
    return { ...reader, peaks, send, client, spec, polar };
  }
  return { native, open, workspace };
}

it("restores independent peaks before the first frame and survives a resumed stream's new slab", async () => {
  const { native, open } = setup();
  const controller = new AbortController();
  const a = await open({ signal: controller.signal });
  a.send(20);
  const before = a.peaks();
  expect(before).toMatchObject({ spec: -4, secondary: -6, map: 1, meter: -2 });
  expect(before.polar).toBeGreaterThan(1);
  controller.abort();
  expect(a.client.detach).toHaveBeenCalledOnce();
  native.control({ streamId: 2 });
  const b = await open();
  expect(b.peaks()).toEqual(before);
  expect(b.read().intake.getLoudnessHistory()).toHaveLength(0);
  b.send(1, false);
  expect(b.peaks()).toEqual(before);
  b.clearHold("spectrum", b.spec, "hold");
  await b.detach();
  const c = await open();
  expect(c.peaks()).toEqual({ ...before, spec: undefined, secondary: undefined });
  await c.detach();
});

it("separates views and ignores an obsolete connection's cleanup", async () => {
  const { open } = setup();
  const a = await open();
  a.send(1);
  const separate = await open({ holdMemory: createDisplayHoldMemory() });
  expect(separate.peaks().spec).toBeUndefined();
  const b = await open();
  expect(b.peaks().spec).toBe(-4);
  b.clearHold("spectrum", b.spec, "hold");
  await b.detach();
  await a.detach();
  const c = await open();
  expect(c.peaks().spec).toBeUndefined();
  expect(c.peaks().map).toBe(1);
  await separate.detach();
  await c.detach();
});

it("honors partial resets and discards the old measurement even if the panel IDs survive", async () => {
  const { native, open } = setup();
  const a = await open();
  a.send(1);
  await a.detach();
  native.control({ resetVersion: 2, samplePeakReset: 2 });
  const b = await open();
  expect(b.peaks().meter).toBeUndefined();
  expect(b.peaks().spec).toBe(-4);
  await b.detach();
  native.control({ resetVersion: 3, measurementId: 2 });
  const c = await open();
  expect(c.peaks().spec).toBeUndefined();
  expect(c.peaks().map).toBeUndefined();
  expect(c.peaks().polar).toBeNull();
  await c.detach();
});

it("rejects a changed frequency grid and panel pair independently", async () => {
  const { native, open, workspace } = setup();
  const a = await open();
  a.send(1);
  await a.detach();
  native.state({ bandGridCentersHz: [2000] });
  const b = await open();
  expect(b.peaks().spec).toBeUndefined();
  expect(b.peaks().map).toBeUndefined();
  expect(b.peaks().polar).toBeGreaterThan(1);
  await b.detach();
  const controls = workspace.panelControlsById;
  const c = await open({
    settings: {
      workspace: {
        ...workspace,
        panelControlsById: {
          ...controls,
          vectorscope: { ...controls.vectorscope, vectorscopePair: { x: 2, y: 3 } },
        },
      },
    },
  });
  expect(c.peaks().polar).toBeNull();
  expect(c.peaks().meter).toBe(-2);
  await c.detach();
});

it("does not let a delayed attach replace a newer view's checkpoint", () => {
  const memory = createDisplayHoldMemory();
  const slow = memory.reserve();
  const current = memory.reserve();
  const stale = vi.fn();
  current.install(() => "current");
  expect(slow.install(stale)).toBeNull();
  slow.release();
  current.release();
  expect(memory.reserve().install(() => null)).toBe("current");
  expect(stale).not.toHaveBeenCalled();
});

it("restores its own stopped curves on reconnect until Live has run again", async () => {
  const { native, open } = setup();
  let elapsed = 100;
  const readStopped = () => ({
    displayAudio: { spectrumResultsByKey: { desktop: { smoothDb: [-9] } } },
    getElapsedMs: () => elapsed,
  });
  const curves = (reader) => reader.read().displayAudio;
  const envelope = (reader) =>
    reader.read().instruments.livePanelPeaks.read("vectorscope", reader.polar)?.envelope;
  const a = await open({ readStopped });
  a.send(1);
  native.control({ streamId: null });
  await vi.waitFor(() => expect(a.read().boundary.streamId).toBeNull());
  const before = structuredClone(curves(a));
  const fan = structuredClone(envelope(a));
  expect(Math.max(...fan)).toBeGreaterThan(1);
  expect(before.spectrumResultsByKey[a.spec].smoothDb).toEqual([-4]);
  await a.detach();

  const b = await open({ readStopped });
  expect(envelope(b)).toEqual(fan);
  for (const name of ["spectrumResultsByKey", "stereoMapResultsByKey"])
    expect(curves(b)[name], name).toEqual(before[name]);
  await b.detach();

  // The display missed audio while it was away, so its last curve is no longer the stopped one.
  elapsed = 900;
  const c = await open({ readStopped });
  expect(curves(c).spectrumResultsByKey).toEqual({});
  expect(envelope(c)).toBeNull();
  await c.detach();
});

it("never restores stopped curves into another measurement", async () => {
  const { native, open } = setup();
  const readStopped = () => ({ displayAudio: {}, getElapsedMs: () => 100 });
  const a = await open({ readStopped });
  a.send(1);
  native.control({ streamId: null });
  await vi.waitFor(() => expect(a.read().boundary.streamId).toBeNull());
  await a.detach();
  native.control({ measurementId: 2, resetVersion: 2 });
  const b = await open({ readStopped });
  expect(b.read().displayAudio.spectrumResultsByKey).toEqual({});
  await b.detach();
});

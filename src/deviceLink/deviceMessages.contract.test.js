import { describe, expect, it } from "vitest";
import {
  spectrumRequestKeyFromControls,
  stereoMapRequestKeyFromControls,
  vectorscopeRequestKeyFromControls,
} from "../analysis/analysisRequests.js";
import { buildDeviceLayout, deviceFrameSizes } from "./deviceLayout.js";
import { buildDeviceLevelMeter } from "./deviceLevelMeter.js";
import {
  DEVICE_MODULES,
  buildDeviceConfig,
  buildDeviceHeader,
  buildDeviceHistory,
  buildDeviceMeasure,
  buildDeviceState,
  buildDeviceStatsViewport,
  statsScrollTarget,
} from "./deviceLinkContent.js";
import {
  buildDeviceSpatialScope,
  buildDeviceSpatialScopeScene,
  createSpatialScopeScenes,
} from "./deviceSpatialScope.js";
import { buildDeviceSpectrogramRows, createSpectrogramStreams } from "./deviceSpectrogram.js";
import { buildDeviceSpectrum, createSpectrumHolds } from "./deviceSpectrum.js";
import { buildDeviceStereoMap } from "./deviceStereoMap.js";
import { buildDeviceVectorscope, createCorrelationFilters } from "./deviceVectorscope.js";
import { buildDeviceWaveformRows, createWaveformStreams } from "./deviceWaveform.js";

/**
 * What the builders hand to Rust, one of each message, as the JSON that crosses the IPC. The
 * fixture is also read by the Rust tests (`link_tests.rs`), which send each message to a stand-in
 * display: a builder and `Outgoing` cannot drift apart without one of the two failing. After an
 * intended change, run this test with `-u` and the Rust tests again.
 */
const FIXTURE = "../../src-tauri/src/device_link/fixtures/messages.json";

const generation = 3;

function messages() {
  const modules = [...DEVICE_MODULES, "waveform"];
  const layout = buildDeviceLayout({
    state: {
      tree: {
        type: "split",
        direction: "h",
        sizes: [0.5, 0.5],
        children: [modules.slice(0, 5), modules.slice(5)].map((half, i) => ({
          type: "split",
          direction: "v",
          sizes: half.map(() => null),
          children: half.map((_, j) => ({
            type: "leaf",
            tabs: [`p${i * 5 + j}`],
            activeTab: `p${i * 5 + j}`,
          })),
        })),
      },
      panelsById: Object.fromEntries(modules.map((moduleId, i) => [`p${i}`, { moduleId }])),
    },
    width: 1200,
    height: 800,
    dividerPx: 8,
    limits: { maxPanels: 16, maxNodes: 64, maxChildren: 8 },
    modulePanels: { waveform: 1 },
    moduleTitle: (moduleId) => moduleId,
  });
  if ("error" in layout) throw new Error(layout.error);
  const config = (result, revision) =>
    buildDeviceConfig({
      revision,
      resolveColor: () => 0x336699,
      channelLabels: ["L", "R"],
      layout: result,
      getControls: () => ({}),
      frameSizes: "error" in result ? null : deviceFrameSizes(result.layout),
      // Hide Axes & Labels on, in the second.
      axes: revision !== 2,
    });

  const spectrum = { spectrumMaxHold: "off" };
  const stereoMap = { stereoMapMode: "position" };
  const vectorscope = { vectorscopeMode: "lissajous", vectorscopePair: { x: 0, y: 1 } };
  const bands = Array.from({ length: 8 }, (_, i) => ({ fCenter: 20 * 1000 ** (i / 7) }));
  return [
    config(layout, 1),
    config({ error: "This layout has no panels" }, 2),
    buildDeviceState({ generation, running: true, elapsedMs: 1234.5 }),
    buildDeviceState({
      generation,
      running: false,
      elapsedMs: 0,
      header: buildDeviceHeader({ sourceMode: "file", liveLifecycle: "idle", canClear: false }),
    }),
    buildDeviceState({
      generation,
      running: false,
      elapsedMs: 0,
      header: buildDeviceHeader({
        sourceMode: "file",
        liveLifecycle: "idle",
        canClear: false,
        fileSession: { fileName: "Mix.wav", state: "complete", summary: { durationMs: 96000 } },
      }),
    }),
    buildDeviceState({
      generation,
      running: false,
      elapsedMs: 0,
      snapshotMs: 5000,
      selectionPositions: [
        [0, 3],
        [1, 450001],
      ],
    }),
    buildDeviceMeasure({
      generation,
      displayAudio: { peakDb: [-6, -Infinity], rmsDb: [-12, -18], momentary: -20, truePeak: -1.5 },
    }),
    buildDeviceHistory({
      generation,
      history: {
        length: 2,
        valueAt: (i, field) => (field === "st" ? -21 : i === 0 ? -20 : -Infinity),
      },
      fromSequence: 0,
    })?.message,
    buildDeviceStatsViewport({
      generation,
      revision: 1,
      panel: 2,
      metrics: [1, 2, 3, 4, 5, 6, 7, 8],
      viewport: {
        ids: [
          "momentary",
          "shortTerm",
          "integrated",
          "momentaryMax",
          "shortTermMax",
          "lra",
          "psr",
          "plr",
        ],
        first: 1,
        count: 2,
        progress: 500,
        extent: 600,
      },
    }),
    buildDeviceLevelMeter({
      generation,
      panel: 1,
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
      displayAudio: { peakDb: [-6, -6], tpMax: -0.5 },
      readings: [-6, -Infinity],
      envelope: [-6, -3, 1500, -6, null, 0],
    }),
    buildDeviceSpectrum({
      generation,
      panel: 4,
      panelId: "spectrum",
      effectivePanelControls: spectrum,
      spectrumResultsByKey: {
        [spectrumRequestKeyFromControls(spectrum)]: {
          bandCentersHz: [250, 500, 1000, 2000],
          smoothDb: [-90, -54, -30, -60],
        },
      },
      holds: createSpectrumHolds(),
    }),
    buildDeviceStereoMap({
      generation,
      panel: 5,
      effectivePanelControls: stereoMap,
      stereoMapResultsByKey: {
        [stereoMapRequestKeyFromControls(stereoMap)]: {
          bandCentersHz: [100, 200, 400],
          pl: [1, 1, Number.NaN],
          pr: [0, 1, 1],
          c: [0, 1, 0],
        },
      },
      themeColors: { primary: "#d97700", secondary: "#008ad9" },
    }),
    buildDeviceVectorscope({
      generation,
      panelId: "vectorscope",
      panel: 6,
      effectivePanelControls: vectorscope,
      vectorscopeResultsByKey: {
        [vectorscopeRequestKeyFromControls(vectorscope)]: {
          path: "M 130 130 L 260 0",
          correlation: 0.8,
          pairX: 0,
          pairY: 1,
        },
      },
      peakDb: [-12, -14],
      channelLabels: ["L", "R"],
      correlationFilters: createCorrelationFilters(),
    }),
    ...buildDeviceSpectrogramRows({
      generation,
      panel: 7,
      effectivePanelControls: { historyWindowSec: 5 },
      getHistory: () => ({
        bands,
        length: 2,
        retainedStartSequence: 0,
        rowAt: (i) => ({ dbAt: () => -60 + 10 * i }),
        timestampAt: (i) => 5000 + 48 * i,
      }),
      streams: createSpectrogramStreams(),
    }),
    ...buildDeviceWaveformRows({
      generation,
      panel: 8,
      panelControls: { historyWindowSec: 10 },
      history: Array.from({ length: 20 }, (_, i) => ({
        timestampMs: 1000 + 100 * i,
        waveformMin: [-i / 100, -i / 200],
        waveformMax: [i / 100, i / 200],
      })),
      channelCount: 2,
      streams: createWaveformStreams(),
      timeExtent: 100,
    }),
    buildDeviceSpatialScopeScene({
      generation,
      panel: 9,
      panelControls: { spatialScopeView: "spatial" },
      rmsDb: [-12, -18],
      peakLabelContext: { overrideLabels: ["L", "R"] },
      size: { width: 200, height: 160 },
      scenes: createSpatialScopeScenes(),
      nowMs: 0,
    }),
    buildDeviceSpatialScope({
      generation,
      panel: 9,
      panelControls: { spatialScopeEnergyCenters: true, spatialScopeFrequencyBands: true },
      rmsDb: [-12, -18],
      peakLabelContext: { overrideLabels: ["L", "R"] },
      visualWaveformHist: [
        { timestampMs: 0, spatialBands: Uint8Array.from({ length: 60 }, (_, i) => (i * 5) % 256) },
      ],
    }),
    buildDeviceSpatialScope({
      generation,
      panel: 9,
      panelControls: { spatialScopeFrequencyBands: true },
      rmsDb: [-12, -18],
      peakLabelContext: { overrideLabels: ["L", "R"] },
      visualWaveformHist: [],
    }),
    { type: "actionResult", request: 4, outcome: 1, message: "Already running" },
  ].map((message) => (message?.type === "panelRows" ? { ...message, epoch: 1 } : message));
}

describe("the messages handed to Rust", () => {
  it("waits for the Stats viewport and Config to agree on the metric order", () => {
    expect(
      buildDeviceStatsViewport({
        generation,
        revision: 1,
        panel: 2,
        metrics: [2, 1],
        viewport: {
          ids: ["momentary", "shortTerm"],
          first: 0,
          count: 2,
          progress: 0,
          extent: 1000,
        },
      })
    ).toBeNull();
  });
  it("cover every kind and match the fixture the Rust tests send", async () => {
    const built = messages();
    expect([...new Set(built.map((message) => message?.type))].sort()).toEqual([
      "actionResult",
      "config",
      "history",
      "measure",
      "panelData",
      "panelRows",
      "state",
    ]);
    const lines = built.map((message) => JSON.stringify(message));
    await expect(`[\n${lines.join(",\n")}\n]\n`).toMatchFileSnapshot(FIXTURE);
  });
});

it("routes a touch only to the same connection, revision and ordered Stats panel", () => {
  const event = { connectionId: 71, revision: 9, panel: 2 };
  const panels = [{ id: 2, moduleId: "stats", panelId: "stats-b" }];
  const target = (changes, metrics = [1, 2]) =>
    statsScrollTarget({ ...event, ...changes }, 71, 9, panels, new Map([[2, metrics]]), () => ({
      ids: ["momentary", "shortTerm"],
    }));
  expect(target({})).toBe("stats-b");
  expect(target({ revision: 8 })).toBeNull();
  expect(target({ connectionId: 70 })).toBeNull();
  expect(target({ panel: 1 })).toBeNull();
  expect(target({}, [2, 1])).toBeNull();
});

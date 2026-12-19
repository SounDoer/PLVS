import { describe, expect, it } from "vitest";
import {
  deriveAnalysisRequests,
  deriveRetainedAnalysisKeys,
} from "../analysis/analysisRequests.js";
import {
  DOCK_SPECTRUM_KEY,
  DOCK_STEREO_MAP_KEY,
  DOCK_VECTORSCOPE_KEY,
  dockSpectrumKey,
  dockStereoMapKey,
  dockVectorscopeKey,
  mergeDockAnalysisRequests,
  mergeDockRetainedKeys,
  mergeDockSpectrumRequest,
} from "./dockAnalysisRequest.js";

import { standIn } from "../testing/standIn.js";
const EMPTY_DERIVED = deriveAnalysisRequests(
  /** @type {Parameters<typeof deriveAnalysisRequests>[0]} */ ({
    tree: null,
    panelsById: {},
    panelOrder: [],
  })
);

it("collects spatial frequency bands for a Dock-only Spatial Scope with the overlay off", () => {
  const panels = [
    {
      panelId: "scope",
      moduleId: "spatial-scope",
      controls: { spatialScopeFrequencyBands: false },
    },
  ];
  expect(mergeDockAnalysisRequests(EMPTY_DERIVED, panels).spatialFrequency).toBe(true);
  expect(mergeDockAnalysisRequests(EMPTY_DERIVED, []).spatialFrequency).toBeUndefined();
});

describe("mergeDockSpectrumRequest", () => {
  it("is a no-op when dock spectrum is inactive", () => {
    expect(mergeDockSpectrumRequest(EMPTY_DERIVED, false)).toBe(EMPTY_DERIVED);
  });

  it("adds the default spectrum request when active", () => {
    const merged = mergeDockSpectrumRequest(EMPTY_DERIVED, true);
    expect(merged.spectrumRequests).toHaveLength(1);
    const req = merged.spectrumRequests[0];
    expect(req.key).toBe(DOCK_SPECTRUM_KEY);
    expect(req.panelIds).toEqual(["dock:spectrum"]);
    expect(req.channel).toBeTruthy();
    expect(typeof req.speedPercent).toBe("number");
    expect(req.octaveSmoothing).toBe("off");
  });

  it("does not duplicate an existing request with the same key", () => {
    const derived = {
      ...EMPTY_DERIVED,
      spectrumRequests: [{ key: DOCK_SPECTRUM_KEY, panelIds: ["panel-1"] }],
    };
    const merged = mergeDockSpectrumRequest(derived, true);
    expect(merged.spectrumRequests).toHaveLength(1);
    expect(merged.spectrumRequests[0].panelIds).toEqual(["panel-1"]);
  });

  it("derives distinct requests from Dock spectrum and spectrogram channels", () => {
    const spectrum = { channel: { type: "pair", x: 0, y: 1 }, view: "lr" };
    const spectrogram = { channel: { type: "single", ch: 3 } };
    const merged = mergeDockSpectrumRequest(EMPTY_DERIVED, { spectrum, spectrogram });
    expect(merged.spectrumRequests.map((request) => request.key)).toEqual([
      dockSpectrumKey(spectrum),
      dockSpectrumKey(spectrogram),
    ]);
    expect(merged.spectrumRequests[1].panelIds).toEqual(["dock:spectrogram"]);
  });

  it("appends the Dock request after more than four Workspace requests", () => {
    const full = Array.from({ length: 5 }, (_, i) => ({
      key: `panel-key-${i}`,
      panelIds: [`panel-${i}`],
    }));
    const derived = { ...EMPTY_DERIVED, spectrumRequests: full };
    const merged = mergeDockSpectrumRequest(derived, true);

    expect(merged.spectrumRequests).toHaveLength(6);
    expect(merged.spectrumRequests.at(-1)?.key).toBe(DOCK_SPECTRUM_KEY);
    expect(merged.spectrumRequests.slice(0, 5)).toEqual(full);
  });
});

describe("mergeDockAnalysisRequests", () => {
  it("shares one request with Dock Waveform even when both overlays are hidden", () => {
    const panels = [
      {
        panelId: "waveform",
        moduleId: "waveform",
        controls: { frequencyColor: false, centroid: false },
      },
    ];
    const merged = mergeDockAnalysisRequests(EMPTY_DERIVED, panels);
    expect(merged.spectralWaveform).toBe(true);
    expect(mergeDockAnalysisRequests(merged, panels)).toBe(merged);
    expect(mergeDockAnalysisRequests(EMPTY_DERIVED, []).spectralWaveform).toBe(false);
  });

  it("adds a configured Dock vectorscope request", () => {
    const controls = { pair: { x: 2, y: 3 } };
    const merged = mergeDockAnalysisRequests(EMPTY_DERIVED, [
      { panelId: "vectorscope", moduleId: "vectorscope", controls },
    ]);
    expect(merged.vectorscopeRequests).toEqual([
      {
        key: dockVectorscopeKey(controls),
        panelIds: ["dock:vectorscope"],
        pair: { x: 2, y: 3 },
      },
    ]);
  });

  it("deduplicates matching Dock vectorscope pairs", () => {
    const merged = mergeDockAnalysisRequests(EMPTY_DERIVED, [
      { panelId: "vectorscope", moduleId: "vectorscope", controls: { pair: { x: 0, y: 1 } } },
      {
        panelId: "vectorscope-2",
        moduleId: "vectorscope",
        controls: { pair: { x: 0, y: 1 } },
      },
    ]);
    expect(merged.vectorscopeRequests).toEqual([
      {
        key: DOCK_VECTORSCOPE_KEY,
        panelIds: ["dock:vectorscope", "dock:vectorscope-2"],
        pair: { x: 0, y: 1 },
      },
    ]);
  });

  it("appends a Dock vectorscope request after more than four Workspace requests", () => {
    const derived = {
      ...EMPTY_DERIVED,
      vectorscopeRequests: Array.from({ length: 5 }, (_, index) => ({
        key: `vectorscope:pair:${index}:${index + 1}`,
        panelIds: [`panel-${index}`],
      })),
    };
    const merged = mergeDockAnalysisRequests(derived, [
      {
        panelId: "vectorscope",
        moduleId: "vectorscope",
        controls: { pair: { x: 8, y: 9 } },
      },
    ]);
    expect(merged.vectorscopeRequests).toHaveLength(6);
    expect(merged.vectorscopeRequests.at(-1)?.key).toBe("vectorscope:pair:8:9");
  });

  it("adds a configured Dock Stereo Map request", () => {
    const controls = { pair: { x: 2, y: 3 } };
    const merged = mergeDockAnalysisRequests(EMPTY_DERIVED, [
      { panelId: "stereo-map", moduleId: "stereo-map", controls },
    ]);
    expect(merged.stereoMapRequests).toEqual([
      {
        key: dockStereoMapKey(controls),
        panelIds: ["dock:stereo-map"],
        pair: { first: 2, second: 3 },
        speedPercent: 50,
        octaveSmoothing: "1/12",
      },
    ]);
  });

  it("deduplicates matching Dock Stereo Map Pair + Speed + Smoothing onto one request", () => {
    const merged = mergeDockAnalysisRequests(EMPTY_DERIVED, [
      {
        panelId: "stereo-map",
        moduleId: "stereo-map",
        controls: { pair: { x: 0, y: 1 }, speedPercent: 40, octaveSmoothing: "1/6" },
      },
      {
        panelId: "stereo-map-2",
        moduleId: "stereo-map",
        controls: { pair: { x: 0, y: 1 }, speedPercent: 40, octaveSmoothing: "1/6" },
      },
    ]);
    expect(merged.stereoMapRequests).toHaveLength(1);
    expect(merged.stereoMapRequests[0].panelIds).toEqual(["dock:stereo-map", "dock:stereo-map-2"]);
  });

  it("does not fold Dock Stereo Map requests that differ only by Mode, Hold, or range into one key", () => {
    // The Analysis Key is Pair + Speed + Smoothing only (Mode/Hold/ranges are frontend-only), so
    // two panels differing solely by Mode/Hold/X-Y range must still land on the same request.
    const merged = mergeDockAnalysisRequests(EMPTY_DERIVED, [
      {
        panelId: "stereo-map",
        moduleId: "stereo-map",
        controls: {
          pair: { x: 0, y: 1 },
          mode: "correlation",
          hold: false,
          minFreq: 20,
          maxFreq: 20000,
        },
      },
      {
        panelId: "stereo-map-2",
        moduleId: "stereo-map",
        controls: {
          pair: { x: 0, y: 1 },
          mode: "msRatioDb",
          hold: true,
          minFreq: 200,
          maxFreq: 2000,
        },
      },
    ]);
    expect(merged.stereoMapRequests).toHaveLength(1);
    expect(merged.stereoMapRequests[0].key).toBe(DOCK_STEREO_MAP_KEY);
    expect(merged.stereoMapRequests[0].panelIds).toEqual(["dock:stereo-map", "dock:stereo-map-2"]);
  });

  it("appends a Dock Stereo Map request after more than four Workspace requests", () => {
    const derived = {
      ...EMPTY_DERIVED,
      stereoMapRequests: Array.from({ length: 5 }, (_, index) => ({
        key: `stereoMap:pair:${index}:${index + 1}:sp50:sm12`,
        panelIds: [`panel-${index}`],
      })),
    };
    const merged = mergeDockAnalysisRequests(derived, [
      {
        panelId: "stereo-map",
        moduleId: "stereo-map",
        controls: { pair: { x: 8, y: 9 } },
      },
    ]);
    expect(merged.stereoMapRequests).toHaveLength(6);
    expect(merged.stereoMapRequests.at(-1)?.key).toBe("stereoMap:pair:8:9:sp50:sm12");
  });
});

describe("mergeDockRetainedKeys", () => {
  const EMPTY_RETAINED = { spectrum: new Set(), vectorscope: new Set(), stereoMap: new Set() };

  it("is a no-op without dock panels", () => {
    expect(mergeDockRetainedKeys(EMPTY_RETAINED, [])).toBe(EMPTY_RETAINED);
    expect(mergeDockRetainedKeys(EMPTY_RETAINED, undefined)).toBe(EMPTY_RETAINED);
  });

  it("adds a key for each dock module family", () => {
    const merged = mergeDockRetainedKeys(EMPTY_RETAINED, [
      { panelId: "spectrum", moduleId: "spectrum", controls: {} },
      { panelId: "vectorscope", moduleId: "vectorscope", controls: {} },
      { panelId: "stereoMap", moduleId: "stereo-map", controls: {} },
      // Non-default controls: a leaked module has to produce a *different* key than the
      // legitimate spectrum panel's for the size assertion below to catch it. With {} here,
      // dockSpectrumKey({}) would collide with the spectrum panel's key and the leak would
      // hide inside the same Set entry.
      { panelId: "level", moduleId: "levelMeter", controls: { spectrumSpeedPercent: 99 } },
    ]);
    expect(merged.spectrum).toContain(dockSpectrumKey({}));
    expect(merged.vectorscope).toContain(dockVectorscopeKey({}));
    expect(merged.stereoMap).toContain(dockStereoMapKey({}));
    expect(merged.spectrum.size).toBe(1);
    expect(merged.vectorscope.size).toBe(1);
    expect(merged.stereoMap.size).toBe(1);
  });

  it("keeps the workspace keys and does not mutate the input", () => {
    const retained = {
      spectrum: new Set(["panel-key"]),
      vectorscope: new Set(),
      stereoMap: new Set(),
    };
    const merged = mergeDockRetainedKeys(retained, [
      { panelId: "spectrum", moduleId: "spectrum", controls: {} },
    ]);
    expect(merged.spectrum).toContain("panel-key");
    expect(merged.spectrum.size).toBe(2);
    expect(retained.spectrum.size).toBe(1);
  });

  it("puts a dock Spectrogram module in the Spectrum family", () => {
    const merged = mergeDockRetainedKeys(EMPTY_RETAINED, [
      { panelId: "spectrogram", moduleId: "spectrogram", controls: {} },
    ]);
    expect(merged.spectrum.size).toBe(1);
  });
});

describe("subset invariant: every dock-merged computed key is retained", () => {
  // Dock-inclusive counterpart of the invariant test in analysisRequests.test.js. Lives here
  // because it needs mergeDockAnalysisRequests / mergeDockRetainedKeys, which live in this module;
  // deriveAnalysisRequests / deriveRetainedAnalysisKeys alone are covered over there.
  function leaf(ids) {
    return { type: "leaf", tabs: ids, activeTab: ids[0] };
  }

  function workspaceState() {
    const panelsById = {
      spectrum: { id: "spectrum", moduleId: "spectrum" },
      vectorscope: { id: "vectorscope", moduleId: "vectorscope" },
      map: { id: "map", moduleId: "stereo-map" },
    };
    const panelOrder = Object.keys(panelsById);
    return {
      tree: leaf(panelOrder),
      panelsById,
      panelOrder,
      panelControlsById: {
        map: {
          stereoMapPair: { x: 0, y: 1 },
          stereoMapSpeedPercent: 25,
          stereoMapOctaveSmoothing: "1/12",
        },
      },
    };
  }

  const dockPanels = [
    {
      panelId: "dock-spectrum",
      moduleId: "spectrum",
      controls: { spectrumChannel: { type: "single", ch: 3 } },
    },
    {
      panelId: "dock-vec",
      moduleId: "vectorscope",
      controls: { vectorscopePair: { x: 2, y: 3 } },
    },
    {
      panelId: "dock-map",
      moduleId: "stereo-map",
      controls: {
        stereoMapPair: { x: 4, y: 5 },
        stereoMapSpeedPercent: 25,
        stereoMapOctaveSmoothing: "1/12",
      },
    },
  ];

  const FAMILIES = [
    { requestField: "spectrumRequests", retainedField: "spectrum" },
    { requestField: "vectorscopeRequests", retainedField: "vectorscope" },
    { requestField: "stereoMapRequests", retainedField: "stereoMap" },
  ];

  it("keeps every dock-merged computed key inside the dock-merged retained set", () => {
    const workspace = workspaceState();
    const requested = mergeDockAnalysisRequests(
      deriveAnalysisRequests(standIn(workspace), { channelCount: 6 }),
      dockPanels
    );
    const retained = mergeDockRetainedKeys(deriveRetainedAnalysisKeys(workspace), dockPanels);

    for (const { requestField, retainedField } of FAMILIES) {
      const requestedKeys = requested[requestField].map((request) => request.key);
      expect(requestedKeys.length).toBeGreaterThan(0);
      const missing = requestedKeys.filter((key) => !retained[retainedField].has(key));
      expect(
        missing,
        `${requestField} key(s) missing from retained.${retainedField}: ${JSON.stringify(missing)}`
      ).toEqual([]);
    }
  });
});
